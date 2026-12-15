#!/usr/bin/env python3
"""One-off backfill: set takenAt on existing PHOTO items.

Sources, first hit wins:

1. exif:      the original's EXIF (DateTimeOriginal, DateTimeDigitized, DateTime), the
              same parsing the processor uses for new uploads.
2. instagram: the Instagram archive indexes (archives/<id>/index.json). A photo matches a
              post when its filename stem is the post's media id, the media file's name,
              or that name without the trailing _<mediaId> (the names the old local
              importer used). takenAt there is the post date shown in the export, not the
              capture time; it is the best date Instagram keeps (EXIF is stripped).
              The export writes those dates in US Pacific wall time (no zone shown;
              its posting-hour histogram has the overnight gap at 17-21 h), so they are
              converted to the local zone of the machine running the script, which is
              what EXIF and camera names use. --ig-tz '' keeps them as written.
3. filename:  a date in the filename: IMG_YYYYMMDD_HHMMSS-style camera names, or a 13-digit
              epoch-milliseconds name.

Dry run by default (reads only, writes nothing). Run locally with AWS credentials:

    source scripts/aws-credentials.sh
    python3 scripts/backfill-taken-at.py --table <catalog-table> --bucket <images-bucket> --report out.csv
    python3 scripts/backfill-taken-at.py --table <catalog-table> --bucket <images-bucket> --apply

--table and --bucket default to $CATALOG_TABLE and $IMAGE_BUCKET. Items that already
carry a non-empty takenAt are skipped. Writes are conditional on takenAt being absent or
empty, so a value stored in the meantime (Instagram import, processor) is never overwritten.
"""

from __future__ import annotations

import argparse
import csv
import io
import itertools
import json
import os
import re
import sys
import time
from datetime import datetime
from typing import Any, Iterator
from zoneinfo import ZoneInfo

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
# Read before the processor import below, which needs IMAGE_BUCKET set at import time.
ENV_BUCKET = os.environ.get("IMAGE_BUCKET", "")
ENV_TABLE = os.environ.get("CATALOG_TABLE", "")
os.environ.setdefault("IMAGE_BUCKET", "unused")
sys.path.insert(0, os.path.join(REPO_ROOT, "lambda", "processor"))

import boto3  # noqa: E402
from boto3.dynamodb.conditions import Key  # noqa: E402
from botocore.exceptions import ClientError  # noqa: E402
from PIL import Image  # noqa: E402

import handler  # noqa: E402  (reuses the processor's EXIF parsing)

REGION = os.environ.get("AWS_REGION") or os.environ.get("AWS_DEFAULT_REGION") or "eu-west-1"
IGARCHIVE_PK = "IGARCHIVE"
IG_EXPORT_TZ = "America/Los_Angeles"
SOURCES = ("exif", "instagram", "filename")
COUNTERS = ("scanned", "already", *SOURCES, "missing", "unreadable", "errors", "updated")

_TAKEN_RE = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$")
_CDN_NAME_RE = re.compile(r"^(.+)_(\d{15,20})$")  # <cdn name>_<mediaId>
# Camera names: IMG_20260711_095532, PXL_20240101_101010123, Screenshot_20240101-101010.
_CAMERA_NAME_RE = re.compile(r"(?<!\d)((?:19|20)\d{2})(\d{2})(\d{2})[_-](\d{2})(\d{2})(\d{2})")
_EPOCH_MS_RE = re.compile(r"^(\d{13})$")


def _stem(name: str) -> str:
    return os.path.splitext(os.path.basename(name or ""))[0]


def _query_all(table, pk: str) -> Iterator[dict[str, Any]]:
    kwargs: dict[str, Any] = {"KeyConditionExpression": Key("pk").eq(pk)}
    while True:
        page = table.query(**kwargs)
        yield from page.get("Items", [])
        last = page.get("LastEvaluatedKey")
        if not last:
            return
        kwargs["ExclusiveStartKey"] = last


def build_ig_index(posts_by_archive: dict[str, list[dict[str, Any]]]) -> tuple[dict[str, str], int]:
    """Map filename stems to takenAt. Returns (index, ambiguous) where ambiguous counts
    stems dropped because posts disagree on the date."""
    dates: dict[str, set[str]] = {}
    for posts in posts_by_archive.values():
        for post in posts if isinstance(posts, list) else ():
            if not isinstance(post, dict):
                continue
            taken = post.get("takenAt")
            if not isinstance(taken, str) or not _TAKEN_RE.match(taken):
                continue
            keys = {str(post.get("mediaId") or "")}
            src = _stem(str(post.get("src") or ""))
            if src:
                keys.add(src)
                m = _CDN_NAME_RE.match(src)
                if m:
                    keys.add(m.group(1))
            for key in keys - {""}:
                dates.setdefault(key, set()).add(taken)
    index = {k: next(iter(v)) for k, v in dates.items() if len(v) == 1}
    return index, len(dates) - len(index)


def load_ig_index(table, s3, bucket: str, log=print) -> dict[str, str]:
    posts_by_archive: dict[str, list[dict[str, Any]]] = {}
    for archive in _query_all(table, IGARCHIVE_PK):
        aid = archive.get("sk")
        try:
            raw = s3.get_object(Bucket=bucket, Key=f"archives/{aid}/index.json")["Body"].read()
            posts_by_archive[aid] = json.loads(raw).get("posts", [])
        except Exception as err:  # noqa: BLE001 - a missing index only loses that archive
            log(f"warning: archive {aid}: no usable index.json ({err})")
    index, ambiguous = build_ig_index(posts_by_archive)
    n_posts = sum(len(p) for p in posts_by_archive.values())
    log(f"instagram: {len(posts_by_archive)} archives, {n_posts} posts, {len(index)} keys"
        + (f", {ambiguous} ambiguous keys dropped" if ambiguous else ""))
    return index


def to_local(taken: str, source_tz: str) -> str:
    """Wall time in source_tz -> wall time in this machine's local zone."""
    if not source_tz:
        return taken
    local = datetime.fromisoformat(taken).replace(tzinfo=ZoneInfo(source_tz)).astimezone()
    return local.strftime("%Y-%m-%dT%H:%M")


def taken_from_filename(filename: str, now: float | None = None) -> str | None:
    stem = _stem(filename)
    m = _CAMERA_NAME_RE.search(stem)
    if m:
        y, mo, d, h, mi, s = m.groups()
        return handler._parse_exif_datetime(f"{y}:{mo}:{d} {h}:{mi}:{s}")
    m = _EPOCH_MS_RE.match(stem)
    if m:
        secs = int(m.group(1)) / 1000
        if 946684800 <= secs <= (now or time.time()) + 86400:  # 2000-01-01 .. tomorrow
            # ponytail: local time of the machine running the backfill, to match EXIF and camera
            # names (local, no zone). Run it in the zone the photos were taken in.
            return time.strftime("%Y-%m-%dT%H:%M", time.localtime(secs))
    return None


def _taken_from_original(s3, bucket: str, item: dict[str, Any]) -> str | None:
    if not item.get("sk") or not item.get("ext"):
        raise ValueError("item has no sk/ext")
    key = f"{handler.ORIGINALS_PREFIX}{item['sk']}.{item['ext']}"
    raw = s3.get_object(Bucket=bucket, Key=key)["Body"].read()
    with Image.open(io.BytesIO(raw)) as img:
        return handler._extract_taken_at(img)


def resolve(item: dict[str, Any], s3, bucket: str, ig_index: dict[str, str],
            log=print, ig_tz: str = IG_EXPORT_TZ) -> tuple[str | None, str | None, bool]:
    """Returns (takenAt, source, unreadable)."""
    unreadable = False
    try:
        taken = _taken_from_original(s3, bucket, item)
        if taken:
            return taken, "exif", False
    except Exception as err:  # noqa: BLE001 - fall through to the other sources
        unreadable = True
        log(f"unreadable original {item.get('sk')}: {err}")
    stem = _stem(str(item.get("filename") or ""))
    if stem in ig_index:
        return to_local(ig_index[stem], ig_tz), "instagram", unreadable
    taken = taken_from_filename(stem)
    if taken:
        return taken, "filename", unreadable
    return None, None, unreadable


def run(table, s3, bucket: str, *, apply: bool = False, limit: int | None = None,
        ig_index: dict[str, str] | None = None, ig_tz: str = IG_EXPORT_TZ, report=None,
        log=print) -> dict[str, int]:
    stats = dict.fromkeys(COUNTERS, 0)
    ig_index = ig_index or {}
    items: Iterator[dict[str, Any]] = _query_all(table, handler.PHOTO_PK)
    if limit is not None:
        items = itertools.islice(items, limit)

    for item in items:
        stats["scanned"] += 1
        sk = item.get("sk")
        if item.get("takenAt"):
            stats["already"] += 1
            continue
        taken, source, unreadable = resolve(item, s3, bucket, ig_index, log, ig_tz)
        stats["unreadable"] += unreadable
        if report is not None:
            report.writerow([sk, item.get("filename", ""), source or "", taken or ""])
        if not taken:
            stats["missing"] += 1
            continue
        stats[source] += 1
        if not apply:
            continue
        try:
            # Only write when takenAt is absent or empty; a value stored since the scan wins.
            table.update_item(
                Key={"pk": handler.PHOTO_PK, "sk": sk},
                UpdateExpression="SET takenAt = :t",
                ConditionExpression="attribute_not_exists(takenAt) OR takenAt = :empty",
                ExpressionAttributeValues={":t": taken, ":empty": ""},
            )
            stats["updated"] += 1
        except Exception as err:  # noqa: BLE001 - one bad write must not stop the run
            if isinstance(err, ClientError) and (
                err.response.get("Error", {}).get("Code") == "ConditionalCheckFailedException"
            ):
                stats["already"] += 1  # set by someone else after the scan read the item
                continue
            stats["errors"] += 1
            log(f"error {sk}: update failed: {err}")
    return stats


def main(argv: list[str] | None = None, table=None, s3=None) -> int:
    parser = argparse.ArgumentParser(description="Backfill PHOTO takenAt.")
    parser.add_argument("--table", default=ENV_TABLE)
    parser.add_argument("--bucket", default=ENV_BUCKET)
    parser.add_argument("--apply", action="store_true", help="write takenAt (default: dry run)")
    parser.add_argument("--limit", type=int, default=None, help="examine at most N items")
    parser.add_argument("--no-instagram", action="store_true", help="skip the archive indexes")
    parser.add_argument("--ig-tz", default=IG_EXPORT_TZ,
                        help="zone of the Instagram export's dates; '' stores them as written")
    parser.add_argument("--report", help="write a CSV (id, filename, source, takenAt) per photo")
    args = parser.parse_args(argv)

    if not args.bucket:
        parser.error("--bucket or $IMAGE_BUCKET is required")
    if args.limit is not None and args.limit < 1:
        parser.error("--limit must be >= 1")
    if args.ig_tz:
        try:
            ZoneInfo(args.ig_tz)
        except Exception:  # noqa: BLE001
            parser.error(f"unknown --ig-tz zone: {args.ig_tz}")
    if table is None:
        if not args.table:
            parser.error("--table or $CATALOG_TABLE is required")
        table = boto3.resource("dynamodb", region_name=REGION).Table(args.table)
    if s3 is None:
        s3 = boto3.client("s3", region_name=REGION)

    print("mode: " + ("apply" if args.apply else "dry run (no writes)")
          + (f"; instagram dates {args.ig_tz} -> local {datetime.now().astimezone().tzname()}"
             if args.ig_tz and not args.no_instagram else ""))
    ig_index = {} if args.no_instagram else load_ig_index(table, s3, args.bucket)
    out = open(args.report, "w", newline="") if args.report else None
    try:
        writer = None
        if out:
            writer = csv.writer(out)
            writer.writerow(["id", "filename", "source", "takenAt"])
        stats = run(table, s3, args.bucket, apply=args.apply, limit=args.limit,
                    ig_index=ig_index, ig_tz=args.ig_tz, report=writer, log=print)
    finally:
        if out:
            out.close()
    print(" ".join(f"{k}={stats[k]}" for k in COUNTERS))
    dated = stats["already"] + sum(stats[s] for s in SOURCES)
    if stats["scanned"]:
        print(f"coverage: {dated}/{stats['scanned']} = {dated / stats['scanned']:.1%}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
