#!/usr/bin/env python3
"""One-off backfill: set takenAt on existing PHOTO items from their original's EXIF.

Dry run by default (reads originals, writes nothing). Run locally with AWS
credentials after the processor change is deployed:

    source scripts/aws-credentials.sh
    python3 scripts/backfill-taken-at.py --table <catalog-table> --bucket <images-bucket>
    python3 scripts/backfill-taken-at.py --table <catalog-table> --bucket <images-bucket> --apply

--table and --bucket default to $CATALOG_TABLE and $IMAGE_BUCKET. Items that
already carry a non-empty takenAt are skipped. Writes are conditional on takenAt being
absent or empty, so a value stored in the meantime (Instagram import, processor) is never
overwritten.
"""

from __future__ import annotations

import argparse
import io
import itertools
import os
import sys
from typing import Any, Iterator

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
# The processor module reads IMAGE_BUCKET at import time; this script takes the bucket from --bucket.
os.environ.setdefault("IMAGE_BUCKET", "unused")
sys.path.insert(0, os.path.join(REPO_ROOT, "lambda", "processor"))

import boto3  # noqa: E402
from boto3.dynamodb.conditions import Key  # noqa: E402
from botocore.exceptions import ClientError  # noqa: E402
from PIL import Image  # noqa: E402

import handler  # noqa: E402  (reuses the processor's EXIF parsing)

REGION = os.environ.get("AWS_REGION") or os.environ.get("AWS_DEFAULT_REGION") or "eu-west-1"
COUNTERS = ("scanned", "already", "found", "missing_exif", "errors", "updated")


def _iter_photos(table) -> Iterator[dict[str, Any]]:
    kwargs: dict[str, Any] = {"KeyConditionExpression": Key("pk").eq(handler.PHOTO_PK)}
    while True:
        page = table.query(**kwargs)
        yield from page.get("Items", [])
        last = page.get("LastEvaluatedKey")
        if not last:
            return
        kwargs["ExclusiveStartKey"] = last


def _taken_from_original(s3, bucket: str, item: dict[str, Any]) -> str | None:
    if not item.get("sk") or not item.get("ext"):
        raise ValueError("item has no sk/ext")
    key = f"{handler.ORIGINALS_PREFIX}{item['sk']}.{item['ext']}"
    raw = s3.get_object(Bucket=bucket, Key=key)["Body"].read()
    with Image.open(io.BytesIO(raw)) as img:
        return handler._extract_taken_at(img)


def run(table, s3, bucket: str, *, apply: bool = False, limit: int | None = None,
        log=print) -> dict[str, int]:
    stats = dict.fromkeys(COUNTERS, 0)
    items: Iterator[dict[str, Any]] = _iter_photos(table)
    if limit is not None:
        items = itertools.islice(items, limit)

    for item in items:
        stats["scanned"] += 1
        sk = item.get("sk")
        if item.get("takenAt"):
            stats["already"] += 1
            continue
        try:
            taken = _taken_from_original(s3, bucket, item)
        except Exception as err:  # noqa: BLE001 - one bad photo must not stop the run
            stats["errors"] += 1
            log(f"error {sk}: {err}")
            continue
        if not taken:
            stats["missing_exif"] += 1
            continue
        stats["found"] += 1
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
    parser = argparse.ArgumentParser(description="Backfill PHOTO takenAt from original EXIF.")
    parser.add_argument("--table", default=os.environ.get("CATALOG_TABLE", ""))
    parser.add_argument("--bucket", default=os.environ.get("IMAGE_BUCKET", ""))
    parser.add_argument("--apply", action="store_true", help="write takenAt (default: dry run)")
    parser.add_argument("--limit", type=int, default=None, help="examine at most N items")
    args = parser.parse_args(argv)

    if not args.bucket:
        parser.error("--bucket or $IMAGE_BUCKET is required")
    if args.limit is not None and args.limit < 1:
        parser.error("--limit must be >= 1")
    if table is None:
        if not args.table:
            parser.error("--table or $CATALOG_TABLE is required")
        table = boto3.resource("dynamodb", region_name=REGION).Table(args.table)
    if s3 is None:
        s3 = boto3.client("s3", region_name=REGION)

    print("mode: " + ("apply" if args.apply else "dry run (no writes)"))
    stats = run(table, s3, args.bucket, apply=args.apply, limit=args.limit, log=print)
    print(
        f"scanned={stats['scanned']} already={stats['already']} found={stats['found']} "
        f"missing_exif={stats['missing_exif']} errors={stats['errors']} updated={stats['updated']}"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
