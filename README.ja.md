<p align="center"><img src="web/public/icon.svg" alt="" width="160"></p>

<h1 align="center">Kakera</h1>

<p align="center">ファイルではなく関数を開く、Win32開発用のエディタです。<br>Linuxの上で書いて、ビルドして、実行できます。</p>

<p align="center"><a href="README.md">English</a></p>

![1つのファイルの関数2つとヘッダーを、別々の枠に並べた画面](docs/images/overview.png)

## 従来のエディタとの違い

従来のエディタは、ファイルを開いて、その中から目的の場所を探します。
Kakeraは、関数、ヘッダー、型・定数、変数といった部分を直接開きます。見えるのは、いま書く所だけです。

- **開く単位は、ファイルではなく部分。** 必要な部分だけを、好きな位置に並べます。
- **ファイルは分けない。** 中身は普通の `.cpp` のままなので、ほかのエディタでもそのまま開けます。
- **周りのことは任せる。** `#include` の追加やライブラリのリンクは、見えない所で済ませます。

<table>
<tr>
<td align="center"><img src="docs/images/edges.png" alt="関数の上下に、隠れている行数が出ている画面"><br>端を引いて範囲を変える</td>
<td align="center"><img src="docs/images/complete.png" alt="Win32の関数の候補と、必要なヘッダーの一覧"><br>ヘッダーは自動で入る</td>
<td align="center"><img src="docs/images/check.png" alt="LoadLibraryWの行の終わりに出た「エラー処理を付ける」ボタン"><br>エラー処理を付ける</td>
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

操作方法、ビルドの設定、debパッケージ、開発については[手引き](docs/guide.ja.md)にあります。

## ライセンス

Copyright 2026 H0td0gd0g。[Apache License 2.0](LICENSE) で公開しています。同梱フォントは SIL Open Font License 1.1 です。
