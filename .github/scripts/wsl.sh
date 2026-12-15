#!/usr/bin/env bash
# Sets up WSL for src-tauri/tests/wsl.rs on Windows: a Debian with git and Git LFS, who you are
# set only in its own git config, and Windows' drives mounted at /drives/ rather than the usual
# /mnt/; and an Alpine without git. Installs WSL itself first if it isn't there.
#
#   .github/scripts/wsl.sh    (in Git Bash)
#
# Then FORGEGIT_WSL_DISTRO=Debian-13 and FORGEGIT_WSL_BARE_DISTRO=Alpine-3.24 run the tests.
set -euo pipefail

debian=Debian-13
# The one `wsl --install Debian` downloads (Microsoft's list, distributions/DistributionInfo.json).
debian_url=https://salsa.debian.org/debian/WSL/-/jobs/9606244/artifacts/raw/Debian_WSL_AMD64_v1.26.0.0.wsl
alpine=Alpine-3.24
alpine_url=https://dl-cdn.alpinelinux.org/alpine/v3.24/releases/x86_64/alpine-minirootfs-3.24.2-x86_64.tar.gz

# Git Bash would turn the Linux paths given to wsl.exe into Windows ones.
wsl() { MSYS_NO_PATHCONV=1 wsl.exe "$@"; }
# What wsl.exe prints, as text: it prints UTF-16 unless WSL_UTF8 is set and it's recent enough.
wsl_says() { WSL_UTF8=1 wsl "$@" 2>&1 | tr -d '\0\r' || true; }
in_debian() { DEBIAN_FRONTEND=noninteractive WSLENV=DEBIAN_FRONTEND/u MSYS_NO_PATHCONV=1 wsl.exe --distribution "$debian" --exec "$@"; }
retry() {
  for attempt in 1 2 3; do
    "$@" && return
    echo "::warning::$* failed (attempt $attempt of 3)."
    sleep 10
  done
  return 1
}

# Windows Server 2025 comes without WSL.
installed() { [[ $(wsl_says --status) != *"is not installed"* ]]; }
if ! installed; then
  echo "Installing WSL"
  powershell -NoProfile -Command 'Start-Process wsl "--install --no-distribution"'
  for _ in $(seq 300); do
    installed && break
    sleep 1
  done
  installed || { echo "::error::WSL didn't install."; exit 1; }
fi
wsl --set-default-version 2
wsl_says --version

temp="$(cygpath -m "${RUNNER_TEMP:-$TEMP}")/wsl"
mkdir -p "$temp"

echo "Installing $debian"
curl -fsSL --retry 3 -o "$temp/debian.wsl" "$debian_url"
if [[ $(wsl_says --help) == *--from-file* ]]; then
  wsl --install --from-file "$(cygpath -w "$temp/debian.wsl")" --no-launch --name "$debian"
else
  wsl --import "$debian" "$(cygpath -w "$temp/$debian")" "$(cygpath -w "$temp/debian.wsl")"
fi
retry in_debian apt-get update
retry in_debian apt-get install --yes --no-install-recommends git git-lfs
printf '[automount]\nroot = /drives/\n' | in_debian sh -c 'cat > /etc/wsl.conf'
in_debian git config --global user.name "WSL Sam"
in_debian git config --global user.email sam@wsl.example
in_debian git lfs install --skip-repo
# wsl.conf is read when the distribution starts.
wsl --terminate "$debian"
in_debian sh -c 'whoami && git --version && git lfs version && ls -d /drives/c'

echo "Installing $alpine"
curl -fsSL --retry 3 -o "$temp/alpine.tar.gz" "$alpine_url"
wsl --import "$alpine" "$(cygpath -w "$temp/$alpine")" "$(cygpath -w "$temp/alpine.tar.gz")"
if wsl --distribution "$alpine" --exec sh -c 'command -v git'; then
  echo "::error::$alpine has git, and it's meant not to."
  exit 1
fi

wsl_says --list --verbose
