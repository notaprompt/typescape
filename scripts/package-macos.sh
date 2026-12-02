#!/bin/bash
set -euo pipefail

fail() { printf '%s\n' "$*" >&2; exit 1; }

usage() {
    cat <<'EOF'
Usage:
  bash scripts/package-macos.sh check
  bash scripts/package-macos.sh build
  bash scripts/package-macos.sh verify <release.dmg>
  bash scripts/package-macos.sh stage <Typescape.app> <test.dmg>
  bash scripts/package-macos.sh release <Typescape.app> <release.dmg>

Set TYPESCAPE_DEVELOPER_ID to the Developer ID Application certificate's
exact common name or SHA-1 fingerprint. Set TYPESCAPE_NOTARY_PROFILE to a
profile already stored by notarytool in the Keychain.
EOF
}

check_signing() {
    local identities developer_ids
    identities=$(/usr/bin/security find-identity -v -p codesigning) || fail 'Could not read the signing keychain.'
    developer_ids=$(printf '%s\n' "$identities" | /usr/bin/awk '/"Developer ID Application: /')
    [[ -n "$developer_ids" ]] || fail 'No valid Developer ID Application identity with a private key was found in the signing keychain.'
    if [[ -z "${TYPESCAPE_DEVELOPER_ID:-}" ]]; then
        printf '%s\n' "$developer_ids" >&2
        fail 'Set TYPESCAPE_DEVELOPER_ID to one of the identities above.'
    fi
    if ! printf '%s\n' "$developer_ids" | /usr/bin/awk -v identity="$TYPESCAPE_DEVELOPER_ID" '
        $2 == identity { found = 1 }
        index($0, "\"" identity "\"") { found = 1 }
        END { exit !found }
    '; then
        fail 'The specified identity is not a valid Developer ID Application identity in this keychain.'
    fi
    [[ -n "${TYPESCAPE_NOTARY_PROFILE:-}" ]] || fail 'Set TYPESCAPE_NOTARY_PROFILE to the Keychain notarization profile.'
}

helper='Contents/Helpers/Typescape Metal Donut.app'

check_bundle() {
    local app=$1 identifier
    [[ -d "$app" ]] || fail 'Typescape.app was not found.'
    identifier=$(/usr/bin/plutil -extract CFBundleIdentifier raw -o - "$app/Contents/Info.plist")
    [[ "$identifier" = studio.typescape.wallpaper ]] || fail 'The input bundle is not Typescape.'
    [[ -f "$app/$helper/Contents/MacOS/TypescapeMetalDonut" ]] || fail 'The Typescape Metal helper is missing.'
}

check_arm64() {
    local app=$1
    /usr/bin/lipo -verify_arch arm64 "$app/Contents/MacOS/typescape" ||
        fail 'The Typescape executable must include arm64 for the Apple silicon release.'
    /usr/bin/lipo -verify_arch arm64 "$app/$helper/Contents/MacOS/TypescapeMetalDonut" ||
        fail 'The Typescape Metal helper must include arm64 for the Apple silicon release.'
}

inspect_image() (
    local image=$1 mountpoint mounted=false app
    mountpoint=$(mktemp -d "${TMPDIR:-/tmp}/typescape-mount.XXXXXXXX")
    trap '
        if [[ "$mounted" = true ]] && ! /usr/bin/hdiutil detach "$mountpoint" -quiet; then
            printf "Unmount %s before removing it.\n" "$mountpoint" >&2
        else
            /bin/rmdir "$mountpoint"
        fi
    ' EXIT
    /usr/bin/hdiutil attach "$image" -mountpoint "$mountpoint" -nobrowse -readonly -quiet
    mounted=true
    [[ "$(/usr/bin/readlink "$mountpoint/Applications")" = /Applications ]] || fail 'The DMG is missing its Applications shortcut.'
    app="$mountpoint/Typescape.app"
    check_bundle "$app"
    /usr/bin/codesign --verify --deep --strict "$app"
    if [[ "${2:-}" = release ]]; then
        check_arm64 "$app"
        /usr/sbin/spctl --assess --type execute --verbose=2 "$app"
    fi
    /usr/bin/hdiutil detach "$mountpoint" -quiet
    mounted=false
)

verify_notarized_image() {
    local image=$1
    /usr/bin/codesign --verify --strict "$image"
    xcrun stapler validate "$image"
    /usr/sbin/spctl --assess --type open --context context:primary-signature --verbose=2 "$image"
}

mode=${1:-help}
root=$(cd "$(dirname "$0")/.." && pwd -P)
case "$mode" in
    help|-h|--help) usage; exit 0 ;;
    check)
        [[ $# -eq 1 ]] || fail 'The check command takes no arguments.'
        xcrun --find notarytool
        xcrun --find stapler
        check_signing
        xcrun notarytool history --keychain-profile "$TYPESCAPE_NOTARY_PROFILE" --output-format json >/dev/null
        printf '%s\n' 'Developer ID identity and notarization profile are ready.'
        exit 0 ;;
    build)
        [[ $# -eq 1 ]] || fail 'The build command takes no arguments.'
        # The web studio also hosts a source download. Leave that archive out
        # of the release binary without moving it out of the working tree.
        staging=$(mktemp -d "${TMPDIR:-/tmp}/typescape-frontend.XXXXXXXX")
        trap '/bin/rm -rf -- "$staging"' EXIT
        /usr/bin/rsync -a --exclude='*.zip' --exclude='.DS_Store' "$root/dist/" "$staging/frontend/"
        config=$(node -e 'process.stdout.write(JSON.stringify({
            build: { frontendDist: process.argv[1] },
            bundle: { macOS: { signingIdentity: "-" } }
        }))' "$staging/frontend")
        cd "$root"
        # Only the release command uses Apple credentials. Tauri otherwise
        # discovers certificates and notarization settings from the environment.
        unset APPLE_CERTIFICATE APPLE_CERTIFICATE_PASSWORD APPLE_SIGNING_IDENTITY
        unset APPLE_ID APPLE_PASSWORD APPLE_TEAM_ID APPLE_API_KEY APPLE_API_ISSUER APPLE_API_KEY_PATH
        npm run desktop:build -- --bundles app --config "$config"
        exit 0 ;;
    verify)
        [[ $# -eq 2 ]] || fail 'The verify command expects one DMG.'
        [[ "$2" = *.dmg && -f "$2" ]] || fail 'Choose an existing release DMG.'
        image="$(cd "$(dirname "$2")" && pwd -P)/$(basename "$2")"
        verify_notarized_image "$image"
        /usr/bin/hdiutil verify "$image" -quiet
        inspect_image "$image" release
        printf '%s\n' 'The notarized Apple silicon Typescape installer is ready.'
        exit 0 ;;
    stage|release) [[ $# -eq 3 ]] || { usage >&2; exit 2; } ;;
    *) usage >&2; exit 2 ;;
esac

source_app=$2
output=$3
[[ "$output" = *.dmg ]] || fail 'The destination must end in .dmg.'
[[ ! -e "$output" && ! -L "$output" ]] || fail 'Choose a new output path. The destination already exists.'
check_bundle "$source_app"

parent=$(cd "$(dirname "$output")" && pwd -P)
output="$parent/$(basename "$output")"
work=$(mktemp -d "${TMPDIR:-/tmp}/typescape-package.XXXXXXXX")
keep_work=false
publication=
cleanup() {
    if [[ -n "$publication" ]]; then /bin/rm -rf -- "$publication"; fi
    if [[ "$keep_work" = true ]]; then
        printf 'Signed image and notarization output are in %s\n' "$work" >&2
    else
        /bin/rm -rf -- "$work"
    fi
}
trap cleanup EXIT

/bin/mkdir "$work/payload"
app="$work/payload/Typescape.app"
/usr/bin/ditto --norsrc --noextattr --noacl --noqtn "$source_app" "$app"
if [[ "$mode" = release ]]; then
    check_arm64 "$app"
    check_signing
    /usr/bin/codesign --force --sign "$TYPESCAPE_DEVELOPER_ID" --timestamp --options runtime "$app/$helper"
    /usr/bin/codesign --force --sign "$TYPESCAPE_DEVELOPER_ID" --timestamp --options runtime \
        --entitlements "$root/src-tauri/Entitlements.plist" "$app"
fi
# A synced source directory can carry Finder metadata. Check the exact
# metadata-free bundle going into the DMG, including its original preview seal.
/usr/bin/codesign --verify --deep --strict "$app"
/bin/ln -s /Applications "$work/payload/Applications"
image="$work/Typescape.dmg"
/usr/bin/hdiutil create "$image" -srcfolder "$work/payload" -volname Typescape -fs APFS -format UDZO -quiet
/usr/bin/hdiutil verify "$image" -quiet
inspect_image "$image"

if [[ "$mode" = release ]]; then
    /usr/bin/codesign --sign "$TYPESCAPE_DEVELOPER_ID" --timestamp "$image"
    keep_work=true
    report="$work/notary.json"
    if xcrun notarytool submit "$image" --keychain-profile "$TYPESCAPE_NOTARY_PROFILE" \
        --wait --output-format json >"$report"; then
        status=$(/usr/bin/plutil -extract status raw -o - "$report")
        [[ "$status" = Accepted ]] || fail "Apple reported notarization status: $status. See notary.json for the submission ID."
    else
        fail 'Apple notarization did not finish successfully. Inspect notary.json and the notarytool error above.'
    fi
    xcrun stapler staple "$image"
    verify_notarized_image "$image"
    inspect_image "$image" release
fi

# Keep the mounted bundle out of synced folders. Publish the verified disk
# image atomically from a temporary file on the destination volume.
publication=$(mktemp -d "$parent/.typescape-publish.XXXXXXXX")
/bin/cp "$image" "$publication/Typescape.dmg"
/usr/bin/cmp -s "$image" "$publication/Typescape.dmg"
[[ ! -e "$output" && ! -L "$output" ]] || fail 'The requested output path appeared while packaging.'
/bin/link "$publication/Typescape.dmg" "$output"
keep_work=false
printf '%s\n' "$output"
