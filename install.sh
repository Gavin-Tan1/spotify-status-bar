#!/usr/bin/env bash
# Install the Spotify Status Bar GNOME Shell extension for the current user.
set -euo pipefail

UUID="spotify-statusbar@gavin.local"
SRC="$(cd "$(dirname "$0")" && pwd)/$UUID"
DEST="$HOME/.local/share/gnome-shell/extensions/$UUID"

if [ ! -d "$SRC" ]; then
    echo "Source folder not found: $SRC" >&2
    exit 1
fi

echo "Installing $UUID"
rm -rf "$DEST"
mkdir -p "$DEST"
cp -r "$SRC/." "$DEST/"

echo "Compiling GSettings schema"
glib-compile-schemas "$DEST/schemas"

echo
echo "Installed to: $DEST"
echo
echo "Next steps:"
echo "  1. Log out and back in  (Wayland only loads new extensions after a session restart)."
echo "  2. Enable it:           gnome-extensions enable $UUID"
echo "  3. Open its settings:   gnome-extensions prefs $UUID"
echo "     - paste your Spotify Client ID"
echo "     - click \"Log in with Spotify\""
echo
echo "See README.md for how to create the Spotify app and get a Client ID."
