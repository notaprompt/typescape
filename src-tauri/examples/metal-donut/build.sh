#!/bin/bash
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
app="${1:?Pass the path to the output .app bundle}"
case "${TAURI_ENV_ARCH:-$(uname -m)}" in
    arm64|aarch64) swift_arch=arm64; rust_arch=aarch64 ;;
    x86_64) swift_arch=x86_64; rust_arch=x86_64 ;;
    *) printf '%s\n' "Unsupported macOS helper architecture: ${TAURI_ENV_ARCH:-unknown}" >&2; exit 1 ;;
esac
temporary="$(mktemp -d)"
trap 'rm -rf "$temporary"' EXIT
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
rustc --edition 2021 -O "$here/mesh.rs" -o "$temporary/mesh"
"$temporary/mesh" "$app/Contents/Resources"
cp "$here/../../native/donut.metal" "$here/../../native/fields.metal" "$app/Contents/Resources/"
node "$here/courtyard-bake.mjs" "$temporary/courtyard.marks"
/usr/bin/compression_tool -encode -a lzfse -i "$temporary/courtyard.marks" -o "$app/Contents/Resources/courtyard.lzfse"
MACOSX_DEPLOYMENT_TARGET=13.0 rustc --edition 2021 --target "$rust_arch-apple-darwin" --crate-type staticlib -O "$here/pose.rs" -o "$temporary/libtypescape_donut.a"
for bridge in wallpaper_window wallpaper_power; do
    xcrun --sdk macosx clang -arch "$swift_arch" -mmacosx-version-min=13.0 -fobjc-arc -fblocks -Os \
        -c "$here/../../native/$bridge.m" -o "$temporary/$bridge.o"
done
xcrun swiftc -target "$swift_arch-apple-macosx13.0" -O -module-cache-path "$temporary/modules" -import-objc-header "$here/pose.h" \
    -L "$temporary" -ltypescape_donut -Xlinker -dead_strip \
    "$here/main.swift" "$here/field.swift" "$here/wave.swift" "$here/photo.swift" "$here/atmosphere.swift" "$here/playback.swift" \
    "$here/snapshot.swift" "$here/courtyard.swift" "$here/reef.swift" "$here/delay-line.swift" "$here/film.swift" \
    "$temporary/wallpaper_window.o" "$temporary/wallpaper_power.o" -o "$app/Contents/MacOS/TypescapeMetalDonut"
cat > "$app/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>CFBundleName</key><string>Typescape Metal Donut</string>
    <key>CFBundleExecutable</key><string>TypescapeMetalDonut</string>
    <key>CFBundleIdentifier</key><string>studio.typescape.metaldonut</string>
    <key>CFBundlePackageType</key><string>APPL</string>
    <key>NSHighResolutionCapable</key><true/>
</dict>
</plist>
PLIST
codesign --force --sign - --options runtime "$app"
codesign --verify --strict "$app"
