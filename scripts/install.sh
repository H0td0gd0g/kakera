#!/usr/bin/env bash
# Adds Kakera to the menu and the desktop, and the `kakera` command. `install.sh remove` takes them away.
set -euo pipefail
here=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
menu="${XDG_DATA_HOME:-$HOME/.local/share}/applications/kakera.desktop"
command="$HOME/.local/bin/kakera"
desktop=$(xdg-user-dir DESKTOP 2>/dev/null || true)
[ -d "$desktop" ] && [ "$desktop" != "$HOME" ] && icon="$desktop/kakera.desktop" || icon=''
if [ "${1:-}" = remove ]; then
  rm -f "$menu" ${icon:+"$icon"}
  if [ -L "$command" ]; then rm "$command"; fi
  exit
fi
mkdir -p "$(dirname "$menu")" "$(dirname "$command")"
cat >"$menu" <<END
[Desktop Entry]
Type=Application
Name=Kakera
Comment=Win32 development on Linux, one part of a file at a time
Comment[ja]=ファイルを部分ごとに開く、Win32開発用のエディタ
Exec="$here/kakera"
Icon=$here/web/public/icon.svg
Terminal=false
Categories=Development;
StartupWMClass=Kakera
END
if [ -n "$icon" ]; then
  install -m 755 "$menu" "$icon"
  # Xfce and GNOME ask before starting an icon they do not know.
  gio set -t string "$icon" metadata::xfce-exe-checksum "$(sha256sum "$icon" | cut -d' ' -f1)" 2>/dev/null || true
  gio set "$icon" metadata::trusted true 2>/dev/null || true
fi
if [ ! -e "$command" ] || [ -L "$command" ]; then ln -sfn "$here/kakera" "$command"; fi
update-desktop-database "$(dirname "$menu")" 2>/dev/null || true
