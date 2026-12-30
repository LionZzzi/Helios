#!/bin/sh
set -eu

# Only replace the local app after the signature has been verified.
source_app="${CARGO_TARGET_DIR:-src-tauri/target}/release/bundle/macos/Helios.app"
destination="dist-desktop/Helios.app"
mkdir -p dist-desktop
stage="$(mktemp -d dist-desktop/.signing.XXXXXX)"
cleanup() {
  if [ -d "$stage/previous.app" ] && [ ! -e "$destination" ]; then
    mv "$stage/previous.app" "$destination"
  fi
  rm -rf "$stage"
}
trap cleanup EXIT
ditto "$source_app" "$stage/Helios.app"
node --input-type=module -e 'import { signLocal } from "./scripts/macos-signing.mjs"; signLocal(process.argv[1])' "$stage/Helios.app"
if [ -d "$destination" ]; then
  mv "$destination" "$stage/previous.app"
fi
mv "$stage/Helios.app" "$destination"
codesign --verify --strict "$destination"
echo "Created $destination"
