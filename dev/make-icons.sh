#!/bin/sh
# Draws the app icons in assets/ (for phone home screens and installed desktop apps) from assets/icon.svg, using Google
# Chrome. Run it from the repository's folder after changing icon.svg, then commit the PNGs:
#
#   sh dev/make-icons.sh
#
# On a computer where Chrome is somewhere else, give its path: CHROME=/path/to/chrome sh dev/make-icons.sh
set -eu

CHROME="${CHROME:-/Applications/Google Chrome.app/Contents/MacOS/Google Chrome}"
root="$(pwd)"
[ -f "$root/assets/icon.svg" ] || { echo "Run this from the repository's folder." >&2; exit 1; }
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

# draw FILE SIZE GLYPH BACKGROUND: the stopwatch GLYPH pixels across, centred on a SIZE-pixel square.
draw() {
  cat > "$work/icon.html" <<EOF
<!doctype html>
<body style="margin:0;background:$4">
<div style="width:$2px;height:$2px;display:flex;align-items:center;justify-content:center">
<img src="file://$root/assets/icon.svg" width="$3" height="$3" alt="">
</div>
EOF
  "$CHROME" --headless --disable-gpu --hide-scrollbars --force-device-scale-factor=1 \
    --default-background-color=00000000 --window-size="$2,$2" --user-data-dir="$work/profile" \
    --screenshot="$root/assets/$1" "file://$work/icon.html" >/dev/null 2>&1
  echo "assets/$1"
}

# Installed apps on computers and Chromebooks: the stopwatch alone, on a clear background, like the favicon.
draw icon-192.png 192 192 transparent
draw icon-512.png 512 512 transparent
# Android home screens crop icons to a circle, squircle or rounded square: a white tile, the stopwatch kept well inside
# the middle 80%, which every shape shows.
draw icon-maskable-512.png 512 320 '#ffffff'
# iPhone and iPad home screens: iOS rounds the corners itself, and fills anything clear with black, so a white tile.
draw apple-touch-icon.png 180 128 '#ffffff'
