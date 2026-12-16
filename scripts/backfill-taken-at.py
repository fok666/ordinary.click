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

Instagram imports made before the importer converted dates (PHOTO_TZ) hold the export's
Pacific value. A photo with source=instagram whose takenAt still equals its post's export
value is converted the same way (counted as igfix); the write is conditional on that old
value, so a rerun never converts twice.

--geo also fills latitude/longitude on photos that have neither: from the original's EXIF
GPS, else the matched Instagram post's coordinates (unique across archives). The write is
conditional on both being absent.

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
from decimal import Decimal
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
GEO_SOURCES = ("geo_exif", "geo_instagram")
COUNTERS = ("scanned", "already", "igfix", *SOURCES, "missing", "unreadable", *GEO_SOURCES,
            "geo_missing", "errors", "updated")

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


def _posts(posts_by_archive: dict[str, Any]) -> Iterator[tuple[dict[str, Any], set[str]]]:
    """Each well-formed post with its lookup keys: media id, src name, cdn prefix."""
    for posts in posts_by_archive.values():
        for post in posts if isinstance(posts, list) else ():
            if not isinstance(post, dict):
                continue
            keys = {str(post.get("mediaId") or "")}
            src = _stem(str(post.get("src") or ""))
            if src:
                keys.add(src)
                m = _CDN_NAME_RE.match(src)
                if m:
                    keys.add(m.group(1))
            yield post, keys - {""}


def _unique(values: dict[str, set]) -> tuple[dict[str, Any], int]:
    index = {k: next(iter(v)) for k, v in values.items() if len(v) == 1}
    return index, len(values) - len(index)


def build_ig_index(posts_by_archive: dict[str, list[dict[str, Any]]]) -> tuple[dict[str, str], int]:
    """Map filename stems to takenAt. Returns (index, ambiguous) where ambiguous counts
    stems dropped because posts disagree on the date."""
    dates: dict[str, set[str]] = {}
    for post, keys in _posts(posts_by_archive):
        taken = post.get("takenAt")
        if isinstance(taken, str) and _TAKEN_RE.match(taken):
            for key in keys:
                dates.setdefault(key, set()).add(taken)
    return _unique(dates)


def _coords(lat: Any, lon: Any) -> tuple[float, float] | None:
    try:
        lat, lon = float(lat), float(lon)
    except (TypeError, ValueError):
        return None
    if -90 <= lat <= 90 and -180 <= lon <= 180 and (lat, lon) != (0.0, 0.0):
        return lat, lon
    return None


def build_ig_geo(posts_by_archive: dict[str, list[dict[str, Any]]]) -> tuple[dict[str, tuple], int]:
    """Map filename stems to (lat, lon); keys whose posts disagree are dropped."""
    coords: dict[str, set[tuple]] = {}
    for post, keys in _posts(posts_by_archive):
        c = _coords(post.get("latitude"), post.get("longitude"))
        if c:
            for key in keys:
                coords.setdefault(key, set()).add(c)
    return _unique(coords)


def load_ig_posts(table, s3, bucket: str, log=print, failed: list | None = None) -> dict[str, list[dict[str, Any]]]:
    """Posts per archive. An archive whose index.json cannot be read is left out and, when
    `failed` is given, its id is appended to it (callers that write must refuse to run)."""
    posts_by_archive: dict[str, list[dict[str, Any]]] = {}
    for archive in _query_all(table, IGARCHIVE_PK):
        aid = archive.get("sk")
        try:
            raw = s3.get_object(Bucket=bucket, Key=f"archives/{aid}/index.json")["Body"].read()
            posts_by_archive[aid] = json.loads(raw).get("posts", [])
        except Exception as err:  # noqa: BLE001 - a missing index only loses that archive
            log(f"warning: archive {aid}: no usable index.json ({err})")
            if failed is not None:
                failed.append(aid)
    n_posts = sum(len(p) for p in posts_by_archive.values() if isinstance(p, list))
    log(f"instagram: {len(posts_by_archive)} archives, {n_posts} posts")
    return posts_by_archive


def load_ig_index(table, s3, bucket: str, log=print) -> dict[str, str]:
    index, ambiguous = build_ig_index(load_ig_posts(table, s3, bucket, log))
    log(f"instagram: {len(index)} date keys"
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


def _read_original(s3, bucket: str, item: dict[str, Any]) -> tuple[str | None, tuple | None]:
    """(EXIF takenAt, EXIF GPS) of the original; raises when it cannot be read."""
    if not item.get("sk") or not item.get("ext"):
        raise ValueError("item has no sk/ext")
    key = f"{handler.ORIGINALS_PREFIX}{item['sk']}.{item['ext']}"
    raw = s3.get_object(Bucket=bucket, Key=key)["Body"].read()
    with Image.open(io.BytesIO(raw)) as img:
        return handler._extract_taken_at(img), handler._extract_gps(img)


def _keys(item: dict[str, Any]) -> list[str]:
    return [k for k in (str(item.get("igMediaId") or ""), _stem(str(item.get("filename") or ""))) if k]


def resolve(item: dict[str, Any], exif_taken: str | None, ig_index: dict[str, str],
            ig_tz: str = IG_EXPORT_TZ) -> tuple[str | None, str | None]:
    """Returns (takenAt, source)."""
    if exif_taken:
        return exif_taken, "exif"
    stem = _stem(str(item.get("filename") or ""))
    if stem in ig_index:
        return to_local(ig_index[stem], ig_tz), "instagram"
    taken = taken_from_filename(stem)
    if taken:
        return taken, "filename"
    return None, None


def resolve_geo(item: dict[str, Any], exif_gps: tuple | None,
                ig_geo: dict[str, tuple]) -> tuple[tuple | None, str | None]:
    if exif_gps:
        return exif_gps, "geo_exif"
    for key in _keys(item):
        if key in ig_geo:
            return ig_geo[key], "geo_instagram"
    return None, None


def ig_fix(item: dict[str, Any], ig_index: dict[str, str], ig_tz: str) -> str | None:
    """Converted takenAt for an Instagram import still holding the export's Pacific value."""
    mid, taken = str(item.get("igMediaId") or ""), item.get("takenAt")
    if not ig_tz or item.get("source") != "instagram" or not mid or ig_index.get(mid) != taken:
        return None
    local = to_local(taken, ig_tz)
    return local if local != taken else None


def _write(table, sk: str, update: str, condition: str, values: dict[str, Any]) -> str:
    """'ok', 'lost' (condition failed: someone wrote first) or raises."""
    try:
        table.update_item(Key={"pk": handler.PHOTO_PK, "sk": sk}, UpdateExpression=update,
                          ConditionExpression=condition, ExpressionAttributeValues=values)
        return "ok"
    except ClientError as err:
        if err.response.get("Error", {}).get("Code") == "ConditionalCheckFailedException":
            return "lost"
        raise


def run(table, s3, bucket: str, *, apply: bool = False, limit: int | None = None,
        ig_index: dict[str, str] | None = None, ig_tz: str = IG_EXPORT_TZ, report=None,
        ig_geo: dict[str, tuple] | None = None, log=print) -> dict[str, int]:
    """ig_geo None: no geolocation fill (--geo off)."""
    stats = dict.fromkeys(COUNTERS, 0)
    ig_index = ig_index or {}
    items: Iterator[dict[str, Any]] = _query_all(table, handler.PHOTO_PK)
    if limit is not None:
        items = itertools.islice(items, limit)

    for item in items:
        stats["scanned"] += 1
        sk = item.get("sk")
        need_date = not item.get("takenAt")
        need_geo = ig_geo is not None and item.get("latitude") is None and item.get("longitude") is None
        fixed = None if need_date else ig_fix(item, ig_index, ig_tz)
        if not need_date:
            stats["igfix" if fixed else "already"] += 1
        if not (need_date or need_geo or fixed):
            continue

        exif_taken = exif_gps = None
        if need_date or need_geo:
            try:
                exif_taken, exif_gps = _read_original(s3, bucket, item)
            except Exception as err:  # noqa: BLE001 - fall through to the other sources
                stats["unreadable"] += 1
                log(f"unreadable original {sk}: {err}")

        taken, source = (fixed, "igfix") if fixed else (None, None)
        if need_date:
            taken, source = resolve(item, exif_taken, ig_index, ig_tz)
            stats[source or "missing"] += 1
        gps, geo_source = resolve_geo(item, exif_gps, ig_geo) if need_geo else (None, None)
        if need_geo:
            stats[geo_source or "geo_missing"] += 1
        if report is not None:
            report.writerow([sk, item.get("filename", ""), source or "", taken or "", geo_source or "",
                             *(gps or ("", ""))])
        if not apply:
            continue

        writes = []
        if taken and need_date:
            # Only when takenAt is absent or empty; a value stored since the scan wins.
            writes.append(("SET takenAt = :t", "attribute_not_exists(takenAt) OR takenAt = :empty",
                           {":t": taken, ":empty": ""}, (source, "already")))
        if fixed:
            writes.append(("SET takenAt = :t", "takenAt = :old", {":t": fixed, ":old": item["takenAt"]}, ("igfix", None)))
        if gps:
            writes.append(("SET latitude = :lat, longitude = :lon",
                           "attribute_not_exists(latitude) AND attribute_not_exists(longitude)",
                           {":lat": Decimal(str(round(gps[0], 6))), ":lon": Decimal(str(round(gps[1], 6)))}, (geo_source, None)))
        # lost: (planned counter to undo, counter to credit) when the condition fails because
        # someone else wrote after the scan read the item; their value stands.
        for update, condition, values, lost in writes:
            try:
                if _write(table, sk, update, condition, values) == "ok":
                    stats["updated"] += 1
                else:
                    stats[lost[0]] -= 1
                    if lost[1]:
                        stats[lost[1]] += 1
            except Exception as err:  # noqa: BLE001 - one bad write must not stop the run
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
    parser.add_argument("--geo", action="store_true",
                        help="also fill latitude/longitude where both are missing")
    parser.add_argument("--report", help="write a CSV per examined photo")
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
    posts = {} if args.no_instagram else load_ig_posts(table, s3, args.bucket)
    ig_index, ambiguous = build_ig_index(posts)
    ig_geo = build_ig_geo(posts)[0] if args.geo else None
    if posts:
        print(f"instagram: {len(ig_index)} date keys" + (f", {ambiguous} ambiguous dropped" if ambiguous else "")
              + (f", {len(ig_geo)} geo keys" if ig_geo is not None else ""))
    out = open(args.report, "w", newline="") if args.report else None
    try:
        writer = None
        if out:
            writer = csv.writer(out)
            writer.writerow(["id", "filename", "source", "takenAt", "geoSource", "latitude", "longitude"])
        stats = run(table, s3, args.bucket, apply=args.apply, limit=args.limit, ig_index=ig_index,
                    ig_tz=args.ig_tz, ig_geo=ig_geo, report=writer, log=print)
    finally:
        if out:
            out.close()
    print(" ".join(f"{k}={stats[k]}" for k in COUNTERS))
    dated = stats["already"] + stats["igfix"] + sum(stats[s] for s in SOURCES)
    if stats["scanned"]:
        print(f"coverage: {dated}/{stats['scanned']} = {dated / stats['scanned']:.1%}")
    if args.geo:
        print(f"geo filled: {sum(stats[s] for s in GEO_SOURCES)}, still without: {stats['geo_missing']}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
