#!/bin/bash
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
stage="$here/../../target/native/metal-donut"
temporary="$(mktemp -d)"
trap 'rm -rf "$temporary"' EXIT
app="$temporary/Typescape Metal Donut.app"
bash "$here/build.sh" "$app"
mkdir -p "$stage"
ditto --noextattr "$app" "$stage"
