#!/bin/sh
set -eu

# Tauri leaves Cargo's original bundle intact. This is the local, ad-hoc
# signed copy for running on the development Mac.
source_app="${CARGO_TARGET_DIR:-src-tauri/target}/release/bundle/macos/Helios.app"
destination="dist-desktop/Helios.app"
mkdir -p dist-desktop
ditto "$source_app" "$destination"
codesign --force --sign - --identifier app.helios.database "$destination"
codesign --verify --strict "$destination"
echo "Created $destination"
