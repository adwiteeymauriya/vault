#!/usr/bin/env bash
# Install one archive from a GitHub release or an extracted verified-release.
set -euo pipefail
source_dir=${1:-"$(dirname "$0")"}
if [[ $# -eq 0 && ! -f "$source_dir/checksums.txt" ]]; then
  echo "Usage: install.sh OWNER/REPO|BUNDLE_DIRECTORY [VERSION]" >&2
  exit 1
fi
version=${2:-}
destination=${DOPBASE_BIN_DIR:-"$HOME/.local/bin"}
case "$(uname -s)" in
  Darwin) os=darwin ;;
  Linux) os=linux ;;
  *) echo "Only Linux and macOS are supported." >&2; exit 1 ;;
esac
case "$(uname -m)" in
  arm64|aarch64) arch=arm64 ;;
  x86_64|amd64) arch=amd64 ;;
  *) echo "Unsupported architecture" >&2; exit 1 ;;
esac
work=$(mktemp -d)
staged=
trap 'rm -rf "$work"; if [[ -n "$staged" ]]; then rm -f "$staged"; fi' EXIT
if [[ -d "$source_dir" ]]; then
  bundle=$(cd "$source_dir" && pwd)
  if [[ -z "$version" ]]; then
    version=$(awk -v suffix="_${os}_${arch}.tar.gz" 'index($2,suffix) {split($2,a,"_"); print a[2]}' "$bundle/checksums.txt")
  fi
else
  [[ "$source_dir" =~ ^[a-zA-Z0-9_.-]+/[a-zA-Z0-9_.-]+$ ]] || { echo "Expected OWNER/REPO or a bundle directory" >&2; exit 1; }
  bundle=$work
  if [[ -z "$version" ]]; then
    version=$(gh release view --repo "$source_dir" --json tagName --jq .tagName)
  fi
fi
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "Expected one numeric release version" >&2; exit 1; }
archive="dopbase_${version}_${os}_${arch}.tar.gz"
if [[ "$bundle" == "$work" ]]; then
  gh release download "$version" --repo "$source_dir" --dir "$bundle" --pattern "$archive" --pattern checksums.txt
fi
expected=$(awk -v name="$archive" '$2==name {print $1}' "$bundle/checksums.txt")
[[ "$expected" =~ ^[0-9a-f]{64}$ ]] || { echo "Invalid or missing archive checksum" >&2; exit 1; }
if command -v sha256sum >/dev/null; then
  actual=$(sha256sum < "$bundle/$archive")
else
  actual=$(shasum -a 256 < "$bundle/$archive")
fi
[[ "${actual%% *}" == "$expected" ]] || { echo "Checksum mismatch" >&2; exit 1; }
tar -xzf "$bundle/$archive" -C "$work" dopbase
[[ -f "$work/dopbase" && ! -L "$work/dopbase" && "$("$work/dopbase" --version)" == "v$version" ]] || exit 1
vault="$destination/vault"
if [[ -e "$vault" || -L "$vault" ]]; then
  if [[ ! -L "$vault" || "$(readlink "$vault")" != dopbase ]]; then
    printf 'Vault install would replace an existing command at %s. Set DOPBASE_BIN_DIR to a different directory.\n' "$vault" >&2
    exit 1
  fi
fi

mkdir -p "$destination"
[[ ! -d "$destination/dopbase" ]] || exit 1
staged=$(mktemp "$destination/.dopbase.XXXXXXXX")
install -m 755 "$work/dopbase" "$staged"
mv -f "$staged" "$destination/dopbase"
staged=
if [[ ! -L "$vault" ]]; then
  ln -s dopbase "$vault"
fi
printf 'Installed Vault v%s in %s (also available as dopbase)\n' "$version" "$vault"
