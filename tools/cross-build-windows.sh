#!/usr/bin/env bash
# Build a Windows test installer of BSA Git on Linux (cross-compiled), without the release
# pipeline: no updater signing, no code signing, no outer setup. For trying a build on a
# Windows PC; releases come from .github/workflows/build.yml.
#
# Needs once:  sudo apt install nsis lld llvm clang
#              rustup target add x86_64-pc-windows-msvc x86_64-unknown-linux-musl
#              cargo install --locked cargo-xwin
#              (and clang-cl / llvm-lib on PATH, e.g. ln -s /usr/bin/clang-cl-18 ~/.local/bin/clang-cl)
#
#   tools/cross-build-windows.sh
#
# Writes src-tauri/target/x86_64-pc-windows-msvc/release/bundle/nsis/BSA Git_<version>_x64-setup.exe
# and, beside it, BSA-Git_<version>_x64-setup.zip (the installer zipped, easier to pass around).
set -euo pipefail
cd "$(dirname "$0")/.."
TARGET=x86_64-pc-windows-msvc
VERSION=$(node -p 'require("./package.json").version')

# The WSL helper, which the installer carries.
cargo build --release --target x86_64-unknown-linux-musl --manifest-path agent/Cargo.toml

# Terms for the installer, and the uninstall window (the setup without installers in it).
mkdir -p src-tauri/target/uninstall
node tools/terms-rtf.mjs src-tauri/target/TERMS.rtf
npm run setup:build
(cd src-tauri && BSA_GIT_VERSION="$VERSION" TAURI_CONFIG="{\"version\":\"$VERSION\"}" \
  cargo xwin build --release -p bsa-git-setup --features custom-protocol --target $TARGET)
cp "src-tauri/target/$TARGET/release/bsa-git-setup.exe" src-tauri/target/uninstall/bsa-git-uninstall.exe

# The app and its NSIS installer.
config=$(mktemp)
cat > "$config" <<EOF
{
  "version": "$VERSION",
  "bundle": {
    "createUpdaterArtifacts": false,
    "licenseFile": "$PWD/src-tauri/target/TERMS.rtf",
    "resources": {
      "target/uninstall/bsa-git-uninstall.exe": "bsa-git-uninstall.exe",
      "../agent/target/x86_64-unknown-linux-musl/release/bsa-git-agent": "bsa-git-agent"
    }
  }
}
EOF
npm run tauri build -- --runner cargo-xwin --target $TARGET --bundles nsis --config "$config"
rm -f "$config"
bundle="src-tauri/target/$TARGET/release/bundle/nsis"
rm -f "$bundle/BSA-Git_${VERSION}_x64-setup.zip"
(cd "$bundle" && cp "BSA Git_${VERSION}_x64-setup.exe" "BSA-Git_${VERSION}_x64-setup.exe" \
  && zip -q "BSA-Git_${VERSION}_x64-setup.zip" "BSA-Git_${VERSION}_x64-setup.exe" \
  && rm "BSA-Git_${VERSION}_x64-setup.exe")
ls -la "$bundle"
