# Kakeraの手引き

[READMEに戻る](../README.ja.md) / [English](guide.md)

## 起動

```sh
./kakera                 # 最近開いたフォルダから選ぶ
./kakera ~/tools/MyTool  # フォルダを直接開く
scripts/install.sh       # メニューとデスクトップのアイコン、kakera コマンドを追加（remove で取り消し）
```

ウィンドウを閉じると終わります。書いた内容は自動で保存されます。
表示する言語は、右上の「日本語」「EN」で切り替えます。最初はシステムの言語に合わせます。

## 必要なもの

| もの | 使うところ | 入れ方 |
|---|---|---|
| Node.js 20.11以降、ChromeかChromium | 起動 | `sudo apt install nodejs chromium` |
| npm | 最初の `npm ci` | `sudo apt install npm` |
| MinGW-w64 | ビルド、関数の一覧 | `sudo apt install mingw-w64` |
| CMake | `CMakeLists.txt` のあるフォルダのビルド | `sudo apt install cmake` |
| Python 3 | ターミナル | `sudo apt install python3` |
| Wine | 実行 | `sudo apt install wine` |
| clangd | 補完、間違いの表示 | `sudo apt install clangd`。`.tools/bin/clangd` があれば、そちらを先に使う |

## debパッケージ

`scripts/deb.sh` で `dist/kakera_<版>_all.deb` ができます。版は `package.json` の `version` です。
Debian 13やKaliなど、Node.js 20.11以降がaptにある環境なら、`sudo apt install ./kakera_<版>_all.deb` で必要なものも一緒に入ります。

## 操作

| キー | すること |
|---|---|
| 一覧をクリック / Ctrl+クリック / ドラッグ | 開く / 横に並べる / 好きな位置に置く |
| Alt+F12 | ターミナルを開く、エディタに戻る |
| Alt+1、左上のボタン | ファイル一覧を閉じる、開く |
| 右クリック | その場所でできることの一覧（エディタ、枠の見出し、左の一覧） |
| Shift+F10、Ctrl+F2 | ビルドして実行、停止（F5、Shift+F5でも可） |
| Ctrl+F9 | ビルド（F7でも可） |
| Ctrl+Shift+E | 選んだ範囲だけを開く |
| Alt+Enter | カーソルの行のWin32呼び出しに、エラー処理を付ける |
| Ctrl+B、Ctrl+クリック | 定義へ移動 |
| Ctrl+Alt+←、→ | 戻る、進む |
| Alt+F7、Shift+F6 | 使っている場所を探す、名前を変える |
| F2、Shift+F2 | 次の問題、前の問題 |
| Alt+Insert | 関数を追加 |
| Ctrl+P | 引数を表示 |
| Ctrl+D、Ctrl+Shift+↑↓、Ctrl+/ | 行を複製、行を移動、コメント |
| Ctrl+W | 選択を広げる |
| Shiftを2回、Ctrl+N | 関数やファイルを名前で開く |
| Ctrl+F | 全ファイルから検索（「ファイル全体」の中では、そのファイルの検索と置換） |
| Ctrl+F4 | 今の枠を閉じる |
| Ctrl+Z、Ctrl+Shift+ZかCtrl+Y | 元に戻す、やり直す（CLionのCtrl+Yは行の削除） |

## ファイルとフォルダ

左の一覧で、フォルダは押すと開閉します。閉じているフォルダの右の数字は、中のエラーの数です。
ファイルとフォルダは、一覧の右上のボタンか、フォルダを右クリックして追加します。
ファイルの「名前を変える」で `src/util.cpp` のように書くと、別のフォルダへ移せます。
`build`、`cmake-build-*`、`node_modules`、`.` で始まるフォルダは表示しません。

## 編集する範囲を決める

- 行を選んで右クリックし「選んだ範囲だけを開く」。行番号をドラッグすると、行ごと選べます。
- 枠の上下にある「上に○行」「下に○行」をドラッグすると、見える範囲が広がったり、せばまったりします。

決めた範囲は一覧に残り、右クリックで名前を変えたり外したりできます。外しても本文は消えません。

## ビルドのしかた

- `CMakeLists.txt` があるフォルダは、そのとおりにCMakeでビルドします。できたものは `cmake-build-x64` か `cmake-build-x86` に入ります。プログラムが複数あるときは、開いているファイルを使うものを実行します。
- ないフォルダは、自動でビルドします。設定の「CMakeLists.txtを作る」で、同じ内容のCMakeに切り替えられます。

実行時の引数とインクルードパスは、設定で決めます。インクルードパスは補完とビルドの両方に使い、CMakeのフォルダでは `CMakeLists.txt` に書いた場所の後に探します。`add_custom_command` などで直接コンパイラを呼んでいるところには効きません。

## ターミナル

下の欄の「ターミナル」で、開いているフォルダのまま、いつものシェルを使えます。ほかのタブに移っても動き続け、別のフォルダを開くかウィンドウを閉じると終わります。
ターミナルにいる間は、Ctrl+RやF5などのキーもシェルに届きます。コピーはCtrl+Shift+C、貼り付けはCtrl+Shift+Vです。

## 自動でやること

- 使った関数に必要な `#include` を足す（`winsock2.h` は `windows.h` より前に置く）
- 必要な `-l` を、できたオブジェクトファイルから調べてリンクする
- `#include <Windows.h>` のような大文字のヘッダー名を、ソースを変えずに通す
- `#pragma comment(lib, "...")` を読む
- `main` のあるファイルが複数あるフォルダでは、開いているほうだけをビルドする
- Shift_JIS、BOM、CRLFのファイルは、元の形のまま保存する

リンクするライブラリ、`#pragma comment`、`main` の選び方、`UNICODE` の定義は、CMakeを使わないときの動きです。できたプログラムは `build/x64` か `build/x86` に入ります。フォルダごとの設定は `kakera.json` です。

## 仕組み

`server/` は127.0.0.1だけで待ち受け、起動時に開いたウィンドウ以外からの操作を断ります。外部への通信はしません。
関数とヘッダーとライブラリの対応表は、入っているMinGWから作り、`~/.cache/kakera` に置きます。

| 場所 | 中身 |
|---|---|
| `shared/scan.ts` | ファイルを部分に分ける |
| `shared/win32.ts` | `#include` とエラー処理 |
| `web/shown.ts`、`web/docs.ts` | 一部だけを見せる、元に戻す、保存 |
| `server/build.ts`、`server/toolchain.ts` | ビルド、実行、対応表 |
| `server/terminal.ts`、`server/pty.py`、`web/terminal.ts` | ターミナル |
| `web/i18n.ts` | 画面の文言（日本語と英語） |
| `server/cmake.ts` | CMakeでのビルド、`CMakeLists.txt` を作る |

## 開発

React、CodeMirror、Node.jsで作っています。テストには `/usr/bin/chromium`、MinGW-w64、CMake、clangdが必要です。

```sh
scripts/build.sh  # ソースを変えたら作り直す
scripts/test.sh   # テスト
```

npmを入れずに、Dockerで `npm ci` を実行することもできます。

```sh
docker run --rm -u "$(id -u):$(id -g)" -e HOME=/tmp -v "$PWD:/w" -w /w node:24-slim npm ci
```

`@codemirror/view` は6.44.3に固定しています。6.44.4には、隠した部分の上の行に打つと固まる不具合があります。
