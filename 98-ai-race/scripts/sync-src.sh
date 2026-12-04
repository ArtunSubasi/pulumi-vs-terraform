#!/usr/bin/env bash
# Copies the pre-written Lambda code from app/ into every arena and reference solution as src/.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

for dir in arena/terraform arena/pulumi reference/terraform reference/pulumi; do
  for fn in api writer; do
    dest="$root/$dir/src/$fn"
    rm -rf "$dest"
    mkdir -p "$dest"
    cp -R "$root/app/$fn/." "$dest/"
  done
  echo "synced $dir/src"
done
