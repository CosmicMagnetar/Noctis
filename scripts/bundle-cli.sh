#!/usr/bin/env bash
# Run on the target platform with an official standalone Node binary and a clean npm install.
set -euo pipefail
package=${1:?Path to the installed Noctis package directory}
runtime=${2:?Path to the standalone Node binary}
target=${3:?Output archive path}
target="$(cd "$(dirname "$target")" && pwd)/$(basename "$target")"
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
cp -R "$package" "$stage/package"
if [[ ! -d "$stage/package/node_modules" ]]; then
  echo 'Bundle the package with its installed production dependencies under node_modules.' >&2
  exit 1
fi
cp "$runtime" "$stage/node"
"$stage/node" "$stage/package/dist/src/cli/main.js" --version
tar -czf "$target" -C "$stage" node package
(cd "$(dirname "$target")" && shasum -a 256 "$(basename "$target")" > "$(basename "$target").sha256")
