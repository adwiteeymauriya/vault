#!/usr/bin/env bash
# Shared release arguments and asset names.
set -euo pipefail

release_error() { printf 'Release: %s\n' "$*" >&2; exit 1; }
require_version() {
  [[ "${1:-}" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || release_error "Expected MAJOR.MINOR.PATCH, got ${1:-<empty>}"
}
release_platforms() { printf '%s\n' darwin_amd64 darwin_arm64 linux_amd64 linux_arm64; }
archive_name() { printf 'dopbase_%s_%s.tar.gz\n' "$1" "$2"; }
release_assets() {
  local version=$1 platform
  require_version "$version"
  while IFS= read -r platform; do archive_name "$version" "$platform"; done < <(release_platforms)
}
archive_members() { printf '%s\n' dopbase CHANGELOG.md LICENSE NOTICE; }
list_archive() { tar -tzf "$1"; }
expected_members() { archive_members; }
test_archive() { gzip -t "$1"; }
