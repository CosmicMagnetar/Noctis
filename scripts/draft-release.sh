#!/usr/bin/env bash
# Collect the built files and put them in a draft release: draft-release.sh v0.4.0 <folder with the build outputs>
# With DRY_RUN=1 it only collects and checks. A person publishes the draft.
set -euo pipefail
tag=${1:?Version tag, such as v0.4.0}
from=${2:?Folder with the build outputs}
cd "$(dirname "$0")/.."
for file in package.json app/package.json; do
  version=$(node -p "require('./$file').version")
  [[ "$tag" == "v$version" ]] || { echo "$file says $version, but the tag is $tag." >&2; exit 1; }
done
# The website and the installer link to these names under releases/latest, so none may be missing.
wanted=(
  Noctis-mac-arm64.dmg Noctis-mac-x64.dmg
  Noctis-win-x64.exe Noctis-win-arm64.exe
  Noctis-linux-x86_64.AppImage Noctis-linux-amd64.deb
  noctis-cli-darwin-arm64.tar.gz noctis-cli-darwin-arm64.tar.gz.sha256
)
out=$(mktemp -d)
for name in "${wanted[@]}"; do
  found=$(find "$from" -type f -name "$name")
  [[ -n "$found" && $(wc -l <<<"$found") -eq 1 ]] || { echo "Expected exactly one $name in $from." >&2; exit 1; }
  cp "$found" "$out/"
done
cp setup/install-cli.sh "$out/install.sh"
if command -v sha256sum >/dev/null; then sum=(sha256sum); else sum=(shasum -a 256); fi
(cd "$out" && "${sum[@]}" -- *.dmg *.exe *.AppImage *.deb *.tar.gz install.sh > SHA256SUMS)
cat "$out/SHA256SUMS"
[[ -z "${DRY_RUN:-}" ]] || exit 0
gh release create "$tag" "$out"/* --draft --verify-tag --title "Noctis ${tag#v}" --generate-notes
