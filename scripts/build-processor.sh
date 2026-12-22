#!/usr/bin/env bash
# Builds terraform/build/processor: the processor's sources plus Pillow wheels
# for the Lambda runtime. Run by Terraform (null_resource.processor_build) and by
# the terraform workflow before plan.
# Usage: scripts/build-processor.sh <python-version> <platform>   (see locals in terraform/lambda.tf)
set -euo pipefail
python_version="${1:?python version, e.g. 3.14}"
platform="${2:?wheel platform, e.g. manylinux_2_28_aarch64}"
root="$(cd "$(dirname "$0")/.." && pwd)"
build_dir="$root/terraform/build/processor"

rm -rf "$build_dir" "$root/terraform/build/processor.zip"
mkdir -p "$build_dir"
cp "$root"/lambda/processor/*.py "$build_dir/"
# --no-compile: .pyc files would be for the build machine's Python, not Lambda's.
python3 -m pip install \
  --target "$build_dir" \
  --platform "$platform" \
  --implementation cp \
  --python-version "$python_version" \
  --only-binary=:all: \
  --upgrade \
  --no-compile \
  -r "$root/lambda/processor/requirements.txt"
