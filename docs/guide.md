# Kakera guide

[Back to the README](../README.md) / [日本語](guide.ja.md)

## Start

```sh
./kakera                 # choose from recent folders
./kakera ~/tools/MyTool  # open a folder directly
scripts/install.sh       # add menu and desktop icons and the kakera command ("remove" undoes it)
```

Closing the window ends Kakera. What you write is saved automatically.
Switch the language with 日本語 and EN at the top right. At first it follows your system.

## Requirements

| What | Used for | Install |
|---|---|---|
| Node.js 20.11 or later, Chrome or Chromium | Starting | `sudo apt install nodejs chromium` |
| npm | The first `npm ci` | `sudo apt install npm` |
| MinGW-w64 | Building, the list of functions | `sudo apt install mingw-w64` |
| CMake | Building folders with a `CMakeLists.txt` | `sudo apt install cmake` |
| Python 3 | The terminal | `sudo apt install python3` |
| Wine | Running programs | `sudo apt install wine` |
| clangd | Completion, marking mistakes | `sudo apt install clangd`. `.tools/bin/clangd` is used first if it exists |

## Deb package

`scripts/deb.sh` makes `dist/kakera_<version>_all.deb`, with the `version` in `package.json`.
Where apt has Node.js 20.11 or later, such as Debian 13 or Kali, `sudo apt install ./kakera_<version>_all.deb` also installs what it needs.

## Controls

| Key | Action |
|---|---|
| Click / Ctrl+click / drag in the list | Open / open beside / place where you like |
| Alt+F12 | Open the terminal, return to the editor |
| Alt+1, or the top left button | Close or open the file list |
| Right-click | What you can do there (editor, pane titles, file list) |
| Shift+F10, Ctrl+F2 | Build and run, stop (also F5, Shift+F5) |
| Ctrl+F9 | Build (also F7) |
| Ctrl+Shift+E | Open only the selected lines |
| Alt+Enter | Add error handling to the Win32 call on this line |
| Ctrl+B, Ctrl+click | Go to the definition |
| Ctrl+Alt+←, → | Back, forward |
| Alt+F7, Shift+F6 | Find uses, rename |
| F2, Shift+F2 | Next problem, previous problem |
| Alt+Insert | Add a function |
| Ctrl+P | Show parameters |
| Ctrl+D, Ctrl+Shift+↑↓, Ctrl+/ | Duplicate a line, move a line, comment |
| Ctrl+W | Expand the selection |
| Shift twice, Ctrl+N | Open a function or file by name |
| Ctrl+F | Search all files (in Whole file, search and replace in that file) |
| Ctrl+F4 | Close this pane |
| Ctrl+Z, Ctrl+Shift+Z or Ctrl+Y | Undo, redo (Ctrl+Y deletes a line in CLion) |

## Files and folders

Click a folder in the list to open or close it. The number beside a closed folder is how many errors are in it.
Add files and folders with the buttons at the top of the list, or by right-clicking a folder.
To move a file to another folder, choose Rename and type a path such as `src/util.cpp`.
`build`, `cmake-build-*`, `node_modules` and folders starting with `.` are not shown.

## Choose what to edit

- Select lines, right-click and choose Open only the selection. Dragging over line numbers selects whole lines.
- Drag the lines above or lines below label at the edges of a pane to show more or less.

The range stays in the list, where a right-click renames or removes it. Removing it does not delete any code.

## Building

- A folder with a `CMakeLists.txt` is built with CMake as written, into `cmake-build-x64` or `cmake-build-x86`. If it makes several programs, the one that uses the open file is run.
- Any other folder is built automatically. Create CMakeLists.txt in the settings switches to a CMake file that does the same.

Program arguments and include paths are in the settings. Include paths apply to both completion and building, and in CMake folders they are searched after those in `CMakeLists.txt`. They do not affect commands that call the compiler directly, such as `add_custom_command`.

## Terminal

Terminal at the bottom is your usual shell, in the open folder. It keeps running while you use other tabs, and ends when you open another folder or close the window.
Keys such as Ctrl+R and F5 go to the shell while you are in it. Copy with Ctrl+Shift+C and paste with Ctrl+Shift+V.

## What happens automatically

- Adds the `#include` lines for functions you use (`winsock2.h` goes before `windows.h`)
- Works out the `-l` options from the object files and links them
- Accepts header names in capitals, such as `#include <Windows.h>`, without changing the source
- Reads `#pragma comment(lib, "...")`
- Builds only the open one when several files in a folder have a `main`
- Keeps Shift_JIS, BOM and CRLF files in their original form

Linking libraries, `#pragma comment`, choosing a `main` and defining `UNICODE` apply when CMake is not used. Programs go into `build/x64` or `build/x86`. Settings for each folder are in `kakera.json`.

## How it works

`server/` listens only on 127.0.0.1 and refuses anything but the window it opened. It does not connect to the outside.
The table of functions, headers and libraries is made from the installed MinGW and kept in `~/.cache/kakera`.

| Place | Contents |
|---|---|
| `shared/scan.ts` | Divides a file into parts |
| `shared/win32.ts` | `#include` and error handling |
| `web/shown.ts`, `web/docs.ts` | Showing only a part, undo, saving |
| `server/build.ts`, `server/toolchain.ts` | Building, running, the table of functions |
| `server/terminal.ts`, `server/pty.py`, `web/terminal.ts` | Terminal |
| `web/i18n.ts` | The texts of the window, in Japanese and English |
| `server/cmake.ts` | Building with CMake, making `CMakeLists.txt` |

## Development

Made with React, CodeMirror and Node.js. The tests need `/usr/bin/chromium`, MinGW-w64, CMake and clangd.

```sh
scripts/build.sh  # rebuild after changing the source
scripts/test.sh   # run the tests
```

You can also run `npm ci` in Docker, without installing npm.

```sh
docker run --rm -u "$(id -u):$(id -g)" -e HOME=/tmp -v "$PWD:/w" -w /w node:24-slim npm ci
```

`@codemirror/view` is pinned to 6.44.3, because 6.44.4 hangs when you type on the line above a hidden part.
