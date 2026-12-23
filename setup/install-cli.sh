#!/usr/bin/env bash
# Installs a self-contained Noctis release. Run as your normal user.
set -euo pipefail

case "$(uname -s)" in
  Darwin) os=darwin ;;
  Linux) os=linux ;;
  *) echo 'Use the Noctis desktop installer on this platform.' >&2; exit 1 ;;
esac
case "$(uname -m)" in
  arm64|aarch64) arch=arm64 ;;
  x86_64|amd64) arch=x64 ;;
  *) echo 'No Noctis CLI bundle is available for this CPU.' >&2; exit 1 ;;
esac
base=${NOCTIS_RELEASE_URL:-https://github.com/CosmicMagnetar/Noctis/releases/latest/download}
root=${NOCTIS_INSTALL_DIR:-"${XDG_DATA_HOME:-$HOME/.local/share}/noctis"}
bin=${NOCTIS_BIN_DIR:-"$HOME/.local/bin"}
asset="noctis-cli-$os-$arch.tar.gz"
if ! curl -fsIL "$base/$asset" -o /dev/null; then
  echo "Could not find a Noctis CLI bundle for $os-$arch at $base." >&2
  echo 'Check your connection. If this platform has no bundle yet, build from source: https://github.com/CosmicMagnetar/Noctis/blob/main/CONTRIBUTING.md' >&2
  exit 1
fi
mkdir -p "$root" "$bin"
temp=$(mktemp -d "$root/.install.XXXXXX")
trap 'rm -rf "$temp"' EXIT
curl -fsSL "$base/$asset" -o "$temp/$asset"
curl -fsSL "$base/$asset.sha256" -o "$temp/$asset.sha256"
if command -v sha256sum >/dev/null; then
  (cd "$temp" && sha256sum -c "$asset.sha256")
else
  (cd "$temp" && shasum -a 256 -c "$asset.sha256")
fi
mkdir "$temp/release"
tar -xzf "$temp/$asset" -C "$temp/release"
version=$("$temp/release/node" "$temp/release/package/dist/src/cli/main.js" --version)
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo 'Invalid Noctis release version.' >&2; exit 1; }
release=$(mktemp -d "$root/$version.XXXXXX")
mv "$temp/release/node" "$temp/release/package" "$release/"
launcher=$(mktemp "$bin/.noctis.XXXXXX")
{
  printf '#!/usr/bin/env bash\n'
  printf 'exec %q %q "$@"\n' "$release/node" "$release/package/dist/src/cli/main.js"
} > "$launcher"
chmod +x "$launcher"
mv -f "$launcher" "$bin/noctis"
printf 'Installed Noctis %s.\n' "$version"
if [[ "$*" == '--no-launch' ]]; then exit 0; fi
if [[ -t 1 && -r /dev/tty ]]; then
  "$bin/noctis" </dev/tty
else
  printf 'Open Noctis with %s\n' "$bin/noctis"
fi
