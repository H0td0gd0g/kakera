<p align="center"><img src="web/public/icon.svg" alt="" width="160"></p>

<h1 align="center">Kakera</h1>

<p align="center">ファイルではなく関数を開く、CとC++のエディタです。<br>Linuxの上で書いて、ビルドして、実行できます。</p>

<p align="center"><a href="README.md">English</a></p>

![左にフォルダとファイルの一覧、右に1つのファイルの関数2つとヘッダーを別々の枠に並べた画面](docs/images/ja/overview.png)

## 従来のエディタとの違い

従来のエディタは、ファイルを開いて、その中から目的の場所を探します。
Kakeraは、関数、ヘッダー、型・定数、変数といった部分を直接開きます。見えるのは、いま書く所だけです。

- **開く単位は、ファイルではなく部分。** 必要な部分だけを、好きな位置に並べます。
- **ファイルは分けない。** 中身は普通の `.cpp` のままなので、ほかのエディタでもそのまま開けます。
- **周りのことは任せる。** `#include` の追加やライブラリのリンクは、見えない所で済ませます。

## Win32 API専用ではありません

標準のCやC++だけのプログラムも、同じように書けます。`windows.h` は要りません。
Win32 APIを使うと、必要なヘッダーの追加やエラー処理の補助が加わります。
ビルドにはMinGW-w64を使うので、できるのはWindows用のプログラム（`.exe`、`.dll`）です。Linuxでは、Wineで実行します。

<table>
<tr>
<td align="center"><img src="docs/images/ja/edges.png" alt="関数の上下に、隠れている行数が出ている画面"><br>端を引いて範囲を変える</td>
<td align="center"><img src="docs/images/ja/complete.png" alt="Win32の関数の候補と、必要なヘッダーの一覧"><br>Win32のヘッダーは自動で入る</td>
<td align="center"><img src="docs/images/ja/check.png" alt="LoadLibraryWの行の終わりに出た「エラー処理を付ける」ボタン"><br>Win32のエラー処理を付ける</td>
</tr>
</table>

## 始める

DebianやKaliでは、次のものを入れます。

```sh
sudo apt install nodejs npm chromium mingw-w64 cmake clangd python3 wine
```

このフォルダで、最初に一度だけ `npm ci` を実行してから起動します。

```sh
npm ci
./kakera
```

クリックで起動するアイコンも作れます。

```sh
scripts/install.sh
```

画面の表示は日本語と英語です。右上でいつでも切り替えられます。

操作方法、ビルドの設定、debパッケージ、開発については[手引き](docs/guide.ja.md)にあります。

## ライセンス

Copyright 2026 H0td0gd0g。[Apache License 2.0](LICENSE) で公開しています。同梱フォントは SIL Open Font License 1.1 です。
