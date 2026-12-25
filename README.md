<p align="center"><img src="web/public/icon.svg" alt="" width="160"></p>

<h1 align="center">Kakera</h1>

<p align="center">A C and C++ editor that opens functions, not files.<br>Write, build and run programs on Linux.</p>

<p align="center"><a href="README.ja.md">日本語</a></p>

![Folders and files on the left, and two functions and the headers of one file, each in a pane of its own](docs/images/en/overview.png)

## How it differs from other editors

Traditional editors open a file and leave you to find your place in it.
Kakera opens the part itself: a function, the headers, the types and constants, or the variables. You see only what you are working on.

- **You open parts, not files.** Put just the ones you need side by side, wherever you like.
- **Files stay whole.** They are still ordinary `.cpp` files that any other editor can open.
- **The rest is taken care of.** Adding `#include` lines and linking libraries happens out of sight.

## Not only for the Win32 API

Programs in plain C or C++ work just as well, with no `windows.h` needed.
If you do use the Win32 API, Kakera also adds the headers and helps with error handling.
It builds with MinGW-w64, so the result is a Windows program (`.exe` or `.dll`), which runs on Linux with Wine.

<table>
<tr>
<td align="center"><img src="docs/images/en/edges.png" alt="A function with the number of hidden lines above and below it"><br>Drag an edge to see more</td>
<td align="center"><img src="docs/images/en/complete.png" alt="Suggested Win32 functions, each with the header it needs"><br>Win32 headers are added for you</td>
<td align="center"><img src="docs/images/en/check.png" alt="A button at the end of a LoadLibraryW line that adds error handling"><br>Add Win32 error handling</td>
</tr>
</table>

## Get started

On Debian or Kali, install what it needs:

```sh
sudo apt install nodejs npm chromium mingw-w64 cmake clangd python3 wine
```

In this folder, run `npm ci` once, then start Kakera.

```sh
npm ci
./kakera
```

You can also add an icon that starts it with a click.

```sh
scripts/install.sh
```

The interface is in English and Japanese. Switch at the top right at any time.

The [guide](docs/guide.md) covers controls, build settings, the deb package and development.

## License

Copyright 2026 H0td0gd0g. Released under the [Apache License 2.0](LICENSE). The bundled fonts are under the SIL Open Font License 1.1.
