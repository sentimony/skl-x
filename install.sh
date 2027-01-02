#!/bin/sh
# Installs skl from the npm package skl-x into ~/.local/share/skl, with a link in ~/.local/bin.
# Usage: install.sh [VERSION]; without VERSION, the latest one.
set -eu

fail() {
  echo "error: $*" >&2
  exit 1
}

# unlike mv, fails when another run has just put an install at $2
rename() {
  node -e 'fs.renameSync(process.argv[1], process.argv[2])' "$1" "$2" 2> /dev/null
}

# a function, so that a partly downloaded script runs nothing
main() {
  version=${1:-latest}
  dest="$HOME/.local/share/skl"
  link="$HOME/.local/bin/skl"
  # skl reads this file too, before it updates or removes the install
  marker=.install-sh

  for tool in curl tar node; do
    command -v "$tool" > /dev/null || fail "$tool is required"
  done
  node -e 'process.exit(parseInt(process.versions.node, 10) < 22 ? 1 : 0)' ||
    fail "Node.js 22 or newer is required, this is $(node -v)"

  # never replace what this script did not install
  if [ -e "$link" ] || [ -L "$link" ]; then
    [ "$(readlink "$link")" = "$dest/dist/cli.js" ] || fail "$link is not from this installer: remove it first"
  fi
  if [ -e "$dest" ] && [ ! -f "$dest/$marker" ]; then
    fail "$dest is not from this installer: remove it first"
  fi

  mkdir -p "$HOME/.local/share" "$HOME/.local/bin"
  # beside the target, so that the swap below is a rename
  tmp=$(mktemp -d "$HOME/.local/share/.skl.XXXXXX")
  trap 'rm -rf "$tmp"' EXIT

  curl -fsSL "https://registry.npmjs.org/skl-x/$version" -o "$tmp/meta.json" ||
    fail "could not get skl-x $version from registry.npmjs.org"
  url=$(node -p 'JSON.parse(fs.readFileSync(process.argv[1], "utf8")).dist.tarball' "$tmp/meta.json")
  curl -fsSL "$url" -o "$tmp/skl.tgz" || fail "could not download $url"
  node -e '
    const [meta, tgz] = process.argv.slice(1).map((path) => fs.readFileSync(path));
    const sum = crypto.createHash("sha512").update(tgz).digest("base64");
    process.exit(JSON.parse(meta).dist.integrity === "sha512-" + sum ? 0 : 1);
  ' "$tmp/meta.json" "$tmp/skl.tgz" || fail "the checksum of $url does not match"

  mkdir "$tmp/new"
  tar -xzf "$tmp/skl.tgz" -C "$tmp/new" --strip-components 1
  # an older skl does not know this install: it can neither update nor remove itself
  [ -f "$tmp/new/install.sh" ] || fail "this installer needs skl-x 0.4.19 or newer"
  chmod +x "$tmp/new/dist/cli.js"
  installed=$("$tmp/new/dist/cli.js" -v) || fail "the downloaded skl does not run"

  : > "$tmp/new/$marker"

  # an interrupt between the two moves would lose the old install
  trap '' HUP INT TERM
  if [ -e "$dest" ]; then mv "$dest" "$tmp/old"; fi
  if ! rename "$tmp/new" "$dest"; then
    # when the old install cannot go back either, keep it in $tmp
    [ -e "$dest" ] || [ ! -e "$tmp/old" ] || rename "$tmp/old" "$dest" || trap - EXIT
    fail "could not replace $dest"
  fi
  ln -sfn "$dest/dist/cli.js" "$link"
  echo "skl $installed installed: $link"

  found=$(command -v skl || true)
  if [ -z "$found" ]; then
    echo "Add $HOME/.local/bin to PATH to run it as skl."
  elif [ "$found" != "$link" ]; then
    echo "$found comes first in PATH: remove it to run this skl."
  fi
}

main "$@"
