#!/usr/bin/env bash
# Makes dist/kakera_<version>_all.deb, for Debian and what is made from it.
set -euo pipefail
cd "$(dirname "$0")/.."
version=$(node -p "require('./package.json').version")
scripts/build.sh
top=$(mktemp -d)
trap 'rm -rf "$top"' EXIT
chmod 755 "$top"
lib="$top/usr/lib/kakera"
install -Dm755 kakera "$lib/kakera"
install -Dm644 dist/server.js "$lib/dist/server.js"
cp -r dist/web "$lib/dist/web"
install -Dm644 server/pty.py "$lib/server/pty.py"
install -Dm644 web/public/icon.svg "$top/usr/share/icons/hicolor/scalable/apps/kakera.svg"
install -d "$top/usr/bin" "$top/usr/share/applications" "$top/usr/share/doc/kakera" "$top/DEBIAN"
ln -s ../lib/kakera/kakera "$top/usr/bin/kakera"
cat >"$top/usr/share/applications/kakera.desktop" <<'END'
[Desktop Entry]
Type=Application
Name=Kakera
Comment=A C and C++ editor that opens one part of a file at a time
Comment[ja]=ファイルを部分ごとに開く、CとC++のエディタ
Exec=kakera
Icon=kakera
Terminal=false
Categories=Development;
StartupWMClass=Kakera
END
# Its own license, and those of everything that is built into the page.
node >"$top/usr/share/doc/kakera/copyright" <<'END'
const { readdirSync, readFileSync } = require('node:fs');
const all = Object.entries(require('./package-lock.json').packages).filter(([path, p]) => path && (!p.dev || path === 'node_modules/tailwindcss'));
console.log(`${readFileSync('NOTICE', 'utf8')}\nLicensed under the Apache License, Version 2.0:\n\n${readFileSync('LICENSE', 'utf8').trimEnd()}\n\n${'='.repeat(72)}\nKakera contains the following works of others, each under its own license.`);
for (const [path, p] of all) {
  const file = readdirSync(path).find((f) => /^(?:licen[cs]e|copying)/i.test(f));
  if (!file && !/^@types\//.test(path.slice(13))) console.error(`no license text: ${path} (${p.license})`);
  console.log(`\n${'-'.repeat(72)}\n${path.replace(/^.*node_modules\//, '')} ${p.version} (${p.license})\n\n${file ? readFileSync(`${path}/${file}`, 'utf8').trim() : ''}`);
}
END
chmod -R u=rwX,go=rX "$top/usr"
cat >"$top/DEBIAN/control" <<END
Package: kakera
Version: $version
Architecture: all
Maintainer: Kakera <kakera@localhost>
Section: devel
Priority: optional
Installed-Size: $(du -sk "$top/usr" | cut -f1)
Depends: nodejs (>= 20.11), chromium | google-chrome-stable | chromium-browser | microsoft-edge-stable | brave-browser, mingw-w64, cmake, make, python3
Recommends: clangd, wine
Description: C and C++ editor that opens functions, not files
 Opens a file one part at a time, and builds Windows programs with MinGW-w64.
 Knows the Win32 API, but does not require it.
END
dpkg-deb --root-owner-group --build "$top" "dist/kakera_${version}_all.deb"
