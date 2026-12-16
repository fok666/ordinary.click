#!/usr/bin/env python3
"""Link photos from the old local importer to their Instagram media ids (spec D15).

The local hack pushed images from an Instagram export with no igMediaId and no IGMEDIA
ledger row. The /admin/ archive browser therefore shows those posts as "new", and importing
one creates a second PHOTO. This script matches each unlinked PHOTO to a post by filename,
with the matching of backfill-taken-at.py (media id, media file name, or the name without
the trailing _<mediaId>). A photo is linked only when the match is unambiguous:

- the filename key names exactly one post (one media id, over every archive index);
- no other photo already carries that media id, and no IGMEDIA row exists for it.

For a linked photo the ledger row goes first (state imported, photoId, archiveId, updatedAt),
conditional on no row existing; then the photo gets igMediaId, conditional on it being absent.
A failure in between leaves a ledger row that points at the photo, which the importer already
treats as imported. A rerun finds that row and only sets igMediaId ("resumed").

The conditional writes guard only this script's own writes. An importer or admin skip that writes
the same IGMEDIA row after this script's conditional put overwrites it (put_media_state is
unconditional), so run this script when no import is running.

--apply refuses to run when any archive's index.json cannot be read: without that archive's posts a
filename that is ambiguous across archives would look unique and link to the wrong post. The dry run
still reports, with a warning.

source and filename are not changed. source="instagram" marks a photo the importer created
(bytes and fields from the export); these photos came from the old hack, and their takenAt was
already set (and zone-converted) by backfill-taken-at.py, so they keep their own provenance. Nothing reads the ig- filename prefix except
the importer, which writes it.

Dry run by default (reads only, writes nothing). Run locally with AWS credentials:

    source scripts/aws-credentials.sh
    python3 scripts/link-ig-media.py --table <catalog-table> --bucket <images-bucket> --report out.csv
    python3 scripts/link-ig-media.py --table <catalog-table> --bucket <images-bucket> --apply

--table and --bucket default to $CATALOG_TABLE and $IMAGE_BUCKET. Outcomes per photo:
already, unmatched, ambiguous, claimed_ledger, claimed_photo, linked, resumed, and, with
--apply only, lost (a concurrent writer got there first) and error. A dry run reports linked
and resumed as the plan.
"""

from __future__ import annotations

import argparse
import csv
import importlib.util
import os
import re
import sys
import time
from typing import Any, Callable

# Read before the backfill import below, which sets IMAGE_BUCKET when it is unset.
ENV_BUCKET = os.environ.get("IMAGE_BUCKET", "")
ENV_TABLE = os.environ.get("CATALOG_TABLE", "")


def _load_backfill():
    path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "backfill-taken-at.py")
    spec = importlib.util.spec_from_file_location("backfill_taken_at", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


backfill = _load_backfill()  # reuses its index loading, filename keys, and conditional write

import boto3  # noqa: E402
from botocore.exceptions import ClientError  # noqa: E402

PHOTO_PK = "PHOTO"
IGMEDIA_PK = "IGMEDIA"
COUNTERS = ("scanned", "already", "unmatched", "ambiguous", "claimed_ledger", "claimed_photo",
            "linked", "resumed", "lost", "error")
WRITE_OUTCOMES = ("linked", "resumed")
_MEDIA_ID_RE = re.compile(r"[0-9]{6,25}")


def build_link_index(posts_by_archive: dict[str, list[dict[str, Any]]]) -> tuple[dict[str, tuple[str, str]], set[str]]:
    """Filename key -> (mediaId, archiveId), for keys naming exactly one post; and the keys
    naming several. A post listed in several archives is still one post (archiveId: the first
    in sorted order)."""
    seen: dict[str, dict[str, set[str]]] = {}
    for aid, posts in posts_by_archive.items():
        for post, keys in backfill._posts({aid: posts}):
            mid = str(post.get("mediaId") or "")
            if not _MEDIA_ID_RE.fullmatch(mid):
                continue
            for key in keys:
                seen.setdefault(key, {}).setdefault(mid, set()).add(aid)
    index: dict[str, tuple[str, str]] = {}
    ambiguous: set[str] = set()
    for key, by_media in seen.items():
        if len(by_media) == 1:
            mid, aids = next(iter(by_media.items()))
            index[key] = (mid, min(aids))
        else:
            ambiguous.add(key)
    return index, ambiguous


def decide(item: dict[str, Any], index: dict[str, tuple[str, str]], ambiguous: set[str],
           ledger: dict[str, dict[str, Any]], claimed: dict[str, str]) -> tuple[str, str, str]:
    """(outcome, mediaId, archiveId) for one photo. claimed maps mediaId -> photo id."""
    if "igMediaId" in item:  # an empty value also makes the conditional write fail
        return "already", "", ""
    key = backfill._stem(str(item.get("filename") or ""))
    if key in ambiguous:
        return "ambiguous", "", ""
    if key not in index:
        return "unmatched", "", ""
    mid, aid = index[key]
    if claimed.get(mid, item["sk"]) != item["sk"]:
        return "claimed_photo", mid, aid
    row = ledger.get(mid)
    if row is None:
        return "linked", mid, aid
    if row.get("state") == "imported" and row.get("photoId") == item["sk"]:
        return "resumed", mid, aid
    return "claimed_ledger", mid, aid


def _link(table, sk: str, mid: str, aid: str, outcome: str, now: Callable[[], float]) -> str:
    """Writes for one linked photo. Returns the outcome, or 'lost' when a condition fails."""
    if outcome == "linked":
        try:
            table.put_item(Item={"pk": IGMEDIA_PK, "sk": mid, "state": "imported", "photoId": sk,
                                 "archiveId": aid, "updatedAt": int(now())},
                           ConditionExpression="attribute_not_exists(sk)")
        except ClientError as err:
            if err.response.get("Error", {}).get("Code") == "ConditionalCheckFailedException":
                return "lost"
            raise
    if backfill._write(table, sk, "SET igMediaId = :m", "attribute_not_exists(igMediaId)",
                       {":m": mid}) == "lost":
        return "lost"
    return outcome


def _cell(value: Any) -> str:
    """A CSV cell that spreadsheets will not read as a formula."""
    text = str(value)
    return "'" + text if text[:1] in ("=", "+", "-", "@") else text


def run(table, posts_by_archive: dict[str, list[dict[str, Any]]], *, apply: bool = False,
        now: Callable[[], float] = time.time, report=None, log=print) -> dict[str, int]:
    index, ambiguous = build_link_index(posts_by_archive)
    log(f"instagram: {len(index)} filename keys" + (f", {len(ambiguous)} ambiguous dropped" if ambiguous else ""))
    ledger = {i["sk"]: i for i in backfill._query_all(table, IGMEDIA_PK)}
    photos = list(backfill._query_all(table, PHOTO_PK))
    claimed = {p["igMediaId"]: p["sk"] for p in photos if p.get("igMediaId")}

    stats = dict.fromkeys(COUNTERS, 0)
    for item in photos:
        stats["scanned"] += 1
        sk = item["sk"]
        outcome, mid, aid = decide(item, index, ambiguous, ledger, claimed)
        if outcome in WRITE_OUTCOMES:
            claimed[mid] = sk  # a second photo with the same media id is claimed_photo
        final = outcome
        if apply and outcome in WRITE_OUTCOMES:
            try:
                final = _link(table, sk, mid, aid, outcome, now)
            except Exception as err:  # noqa: BLE001 - one bad write must not stop the run
                final = "error"
                log(f"error {sk}: link failed: {err}")
        stats[final] += 1
        if report is not None:
            report.writerow([sk, _cell(item.get("filename", "")), final, mid, aid])
    return stats


def main(argv: list[str] | None = None, table=None, s3=None) -> int:
    parser = argparse.ArgumentParser(description="Link old local-hack photos to Instagram media ids.")
    parser.add_argument("--table", default=ENV_TABLE)
    parser.add_argument("--bucket", default=ENV_BUCKET)
    parser.add_argument("--apply", action="store_true", help="write links (default: dry run)")
    parser.add_argument("--report", help="write a CSV row per photo")
    args = parser.parse_args(argv)

    if not args.bucket:
        parser.error("--bucket or $IMAGE_BUCKET is required")
    if table is None:
        if not args.table:
            parser.error("--table or $CATALOG_TABLE is required")
        table = boto3.resource("dynamodb", region_name=backfill.REGION).Table(args.table)
    if s3 is None:
        s3 = boto3.client("s3", region_name=backfill.REGION)

    print("mode: " + ("apply" if args.apply else "dry run (no writes)"))
    failed: list[str] = []
    posts = backfill.load_ig_posts(table, s3, args.bucket, failed=failed)
    if failed:
        msg = (f"{len(failed)} archive index(es) could not be read ({', '.join(map(str, failed))}); "
               "their posts are missing from the index")
        if args.apply:
            parser.error(msg + ". Refusing to write; rerun once every index loads.")
        print("warning: " + msg + ". This dry run is not a safe plan for --apply.")
    out = open(args.report, "w", newline="") if args.report else None
    try:
        writer = None
        if out:
            writer = csv.writer(out)
            writer.writerow(["id", "filename", "outcome", "mediaId", "archiveId"])
        stats = run(table, posts, apply=args.apply, report=writer)
    finally:
        if out:
            out.close()
    print(" ".join(f"{k}={stats[k]}" for k in COUNTERS))
    return 0


if __name__ == "__main__":
    sys.exit(main())
