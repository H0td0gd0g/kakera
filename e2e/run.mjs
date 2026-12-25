// Drives the real window: the real server, compiler and clangd, on throwaway folders.
//   node e2e/run.mjs [part of a name]     KAKERA=/usr/lib/kakera tests the installed one
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright-core';

const HOME = resolve(import.meta.dirname, '..');
const base = mkdtempSync(join(tmpdir(), 'kakera-e2e-'));
const cache = join(HOME, '.cache/e2e'); // the index of MinGW takes a while to make, so it is kept
const SHOTS = process.env.SHOTS;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (what, test, ms = 15000) => {
  const end = Date.now() + ms;
  for (;;) {
    const value = await test();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await wait(60);
  }
};
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium' });
const WINE = process.env.FAKE_WINE || process.env.PATH.split(':').some((dir) => dir && existsSync(join(dir, 'wine')));
let count = 0;

async function open(files, { path, settings, crescode, locale = 'ja-JP' } = {}) {
  const n = count++;
  const root = path ?? join(base, `p${n}`, 'tool');
  mkdirSync(root, { recursive: true });
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(root, name, '..'), { recursive: true });
    writeFileSync(join(root, name), text);
  }
  if (settings) writeFileSync(join(root, 'kakera.json'), JSON.stringify(settings));
  const config = path ? join(root, '..', 'config') : join(base, `p${n}`, 'config');
  if (crescode) {
    mkdirSync(join(config, 'kakera'), { recursive: true });
    writeFileSync(join(config, 'kakera/crescode.json'), JSON.stringify({ url: crescode }));
  }
  const server = spawn('node', [join(process.env.KAKERA ?? HOME, 'dist/server.js'), root, '--no-window'], {
    env: { ...process.env, SHELL: '/bin/bash', XDG_CONFIG_HOME: config, XDG_CACHE_HOME: cache, XDG_DATA_HOME: join(base, 'data'), PATH: `${process.env.FAKE_WINE ?? ''}:${process.env.PATH}` },
  });
  let out = '';
  server.stdout.on('data', (d) => (out += d));
  server.stderr.on('data', (d) => (out += d));
  await until('server', () => out.includes('?key='));
  const address = out.trim().split('\n').find((l) => l.startsWith('http'));
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => m.type() === 'error' && !/status of 400/.test(m.text()) && errors.push(m.text()));
  await page.goto(address);
  await page.waitForSelector('nav');
  await page.waitForTimeout(150);
  const read = (name) => readFileSync(join(root, name), 'utf8');
  return {
    page, root, read, server, address,
    pane: (name) => page.locator(`section[aria-label="${name}"]`),
    row: (name) => page.locator('nav').getByRole('button', { name, exact: true }),
    file: (name, test) => until(`${name} saved`, () => existsSync(join(root, name)) && test(read(name)), 8000).catch((e) => { throw new Error(`${e.message}\n${read(name)}`); }),
    clangd: () => page.waitForFunction(() => !document.querySelector('footer').textContent.includes('補完を準備中')),
    shot: (name) => SHOTS && page.screenshot({ path: join(SHOTS, `${name}.png`) }),
    async close() {
      assert.deepEqual(errors, []);
      await context.close();
      server.kill();
    },
  };
}

const MAIN = `#include <windows.h>
#include <cstdio>

constexpr int LIMIT = 10;

static int g_count = 0;

bool ReadConfig(const wchar_t* path)
{
    return path != nullptr;
}

int wmain(int argc, wchar_t* argv[])
{
    if (!ReadConfig(L"a.ini"))
        return 1;
    wprintf(L"count %d\\n", g_count);
    return 0;
}
`;
const text = (pane) => pane.locator('.cm-content').evaluate((e) => [...e.querySelectorAll('.cm-line')].map((l) => l.textContent).join('\n'));
const end = async (page) => page.keyboard.press('Control+End');

const tests = {
  async 'parts open one by one, and beside each other'() {
    const app = await open({ 'main.cpp': MAIN });
    const main = app.pane('main.cpp wmain');
    await main.waitFor();
    assert.ok(!(await text(main)).includes('ReadConfig(const'));
    assert.match(await main.locator('.cm-gutters').innerText(), /13/);
    await app.row('ReadConfig').click({ modifiers: ['Control'] });
    await app.pane('main.cpp ReadConfig').waitFor();
    assert.equal(await app.page.locator('section[aria-label^="main.cpp"]').count(), 2);
    await app.row('ヘッダー').click();
    const header = app.pane('main.cpp ヘッダー');
    assert.equal((await text(header)).trim(), '#include <windows.h>\n#include <cstdio>');
    assert.equal(await app.pane('main.cpp ReadConfig').count(), 0, 'a plain click takes the place of the active pane');
    // Dragged to the lower edge of a pane.
    const target = await main.boundingBox();
    await app.row('変数').dragTo(main, { targetPosition: { x: target.width / 2, y: target.height - 20 } });
    const variables = await app.pane('main.cpp 変数').boundingBox();
    assert.ok(variables.y > target.y + 100 && Math.abs(variables.x - target.x) < 3);
    await app.shot('parts');
    await app.page.keyboard.press('Control+F4');
    assert.equal(await app.pane('main.cpp 変数').count(), 0);
    await app.close();
  },

  async 'chosen lines get a pane of their own, and are remembered'() {
    const app = await open({ 'main.cpp': MAIN });
    const main = app.pane('main.cpp wmain');
    // Lines 15 to 16, by dragging over their numbers.
    const number = (n) => main.locator('.cm-lineNumbers .cm-gutterElement', { hasText: new RegExp(`^${n}$`) });
    await number(15).hover();
    await app.page.mouse.down();
    await number(16).hover();
    await app.page.mouse.up();
    await main.locator('.cm-line').nth(2).click({ button: 'right', position: { x: 60, y: 8 } });
    await app.shot('menu');
    await app.page.getByRole('menuitem', { name: '選んだ範囲だけを開く' }).click();
    const part = app.pane('main.cpp wmain の一部');
    await part.waitFor();
    assert.equal(await text(part), '    if (!ReadConfig(L"a.ini"))\n        return 1;');
    await part.locator('.cm-line').last().click();
    await app.page.keyboard.press('End');
    await app.page.keyboard.type(' // no file');
    await app.file('main.cpp', (t) => t === MAIN.replace('return 1;', 'return 1; // no file'));
    await app.page.getByRole('button', { name: 'wmain の一部', exact: true }).click({ button: 'right' });
    await app.page.getByRole('menuitem', { name: '範囲の名前を変える' }).click();
    await app.page.keyboard.type('設定の確認\n');
    await app.pane('main.cpp 設定の確認').waitFor();
    await app.page.waitForTimeout(700);
    await app.shot('mine');
    await app.close();
    // Two lines were added above by another program meanwhile.
    writeFileSync(join(app.root, 'main.cpp'), '// a\n// b\n' + app.read('main.cpp'));
    const again = await open({}, { path: app.root });
    const kept = again.pane('main.cpp 設定の確認');
    await until('the lines', async () => (await text(kept)) === '    if (!ReadConfig(L"a.ini"))\n        return 1; // no file');
    await again.page.locator('nav').getByText('17–18行').waitFor();
    await again.page.getByRole('button', { name: '設定の確認', exact: true }).click({ button: 'right' });
    await again.page.getByRole('menuitem', { name: '範囲を一覧から外す' }).click();
    assert.equal(await kept.count(), 0);
    assert.ok(again.read('main.cpp').includes('// no file'));
    await again.close();
  },

  async 'typing between the pieces of one part'() {
    // @codemirror/view 6.44.4 never comes back from this, so the version is pinned.
    const scattered = MAIN.replace('constexpr', '#define A 1\n#include <string>\nconstexpr').replace('bool Read', '#include <vector>\n\nbool Read');
    const app = await open({ 'main.cpp': scattered });
    await app.row('変数').click();
    await app.row('ヘッダー').click();
    const pane = app.pane('main.cpp ヘッダー');
    await pane.locator('.cm-line', { hasText: 'string' }).click();
    await app.page.keyboard.press('End');
    await app.page.keyboard.type(' // s');
    await app.file('main.cpp', (t) => t === scattered.replace('<string>', '<string> // s'));
    await app.close();
  },

  async 'the edges of a pane can be dragged'() {
    const app = await open({ 'main.cpp': MAIN });
    await app.row('ReadConfig').click();
    const pane = app.pane('main.cpp ReadConfig');
    await pane.getByText('上に 7 行').waitFor();
    const drag = async (from, edge, lines) => {
      const box = await from.locator(`.cm-edge-${edge}`).boundingBox();
      await app.page.mouse.move(box.x + 100, box.y + 8);
      await app.page.mouse.down();
      await app.page.mouse.move(box.x + 100, box.y + 8 + lines * 10, { steps: 3 });
      await app.page.mouse.move(box.x + 100, box.y + 8 + lines * 20, { steps: 3 });
      await app.page.mouse.up();
    };
    await drag(pane, 'top', -2);
    const mine = app.pane('main.cpp ReadConfig の周り');
    await mine.waitFor();
    assert.equal(await text(mine), 'static int g_count = 0;\n\n' + MAIN.slice(MAIN.indexOf('bool Read'), MAIN.indexOf('\n\nint wmain')));
    await drag(mine, 'bottom', 3);
    assert.ok((await text(mine)).endsWith('}\n\nint wmain(int argc, wchar_t* argv[])\n{'));
    await app.shot('edges');
    await drag(mine, 'bottom', -20);
    assert.equal(await text(mine), 'static int g_count = 0;');
    // Typing goes to the right place, and moving a line never copies a hidden one.
    await mine.locator('.cm-line').first().click();
    await app.page.keyboard.press('Control+Shift+ArrowDown');
    await app.page.keyboard.press('End');
    await app.page.keyboard.type('//x');
    await app.file('main.cpp', (t) => t === MAIN.replace('g_count = 0;', 'g_count = 0;//x'));
    await app.row('ReadConfig').waitFor();
    await app.close();
  },

  async 'names, uses and the way back, from a right click'() {
    const app = await open({ 'main.cpp': '#include "util.h"\nint main()\n{\n    return Twice(2);\n}\n', 'util.h': '#pragma once\nint Twice(int a);\n', 'util.cpp': '#include "util.h"\nint Twice(int a)\n{\n    return a * 2;\n}\n' });
    await app.clangd();
    const main = app.pane('main.cpp main');
    const word = main.getByText('Twice').first();
    // clangd reads the other files in the background first.
    await until('uses', async () => {
      await word.click({ button: 'right' });
      await app.page.getByRole('menuitem', { name: '使っている場所を探す' }).click();
      await app.page.waitForTimeout(400);
      return (await app.page.locator('section[aria-label=結果]').innerText()).includes('3件');
    }, 25000);
    await app.shot('uses');
    await word.click({ button: 'right' });
    await app.page.getByRole('menuitem', { name: '名前を変える' }).click();
    await app.page.keyboard.type('Double\n');
    await app.file('main.cpp', (t) => t.includes('return Double(2)'));
    await app.file('util.h', (t) => t.includes('int Double(int a);'));
    await app.file('util.cpp', (t) => t.includes('int Double(int a)\n'));
    await main.locator('.cm-line').nth(2).click();
    await app.page.keyboard.press('End');
    await app.page.keyboard.press('ArrowLeft');
    await app.page.keyboard.press('ArrowLeft');
    await app.page.keyboard.press('ArrowLeft');
    await app.page.keyboard.press('ArrowLeft');
    await app.page.keyboard.press('Control+b');
    await until('definition', async () => (await app.page.locator('section[aria-label^="util."]').count()) === 1);
    await app.page.keyboard.press('Control+Alt+ArrowLeft');
    await main.waitFor();
    // The menu of a pane.
    await main.locator('header').click({ button: 'right' });
    await app.page.getByRole('menuitem', { name: '同じものを下に並べる' }).click();
    assert.equal(await main.count(), 2);
    await main.first().locator('header').click({ button: 'right' });
    await app.page.keyboard.press('Escape');
    assert.equal(await app.page.getByRole('menu').count(), 0);
    await app.close();
  },

  async 'typing changes only that part of the file, and is saved'() {
    const original = MAIN.replaceAll('\n', '\r\n');
    const app = await open({ 'main.cpp': original });
    await app.row('ReadConfig').click();
    const pane = app.pane('main.cpp ReadConfig');
    await pane.locator('.cm-content').click();
    await app.page.keyboard.press('Control+a');
    await app.page.keyboard.press('ArrowRight');
    await app.page.keyboard.type('\nint Other() { return 2; ');
    await app.file('main.cpp', (t) => t === original.replace('nullptr;\r\n}\r\n', 'nullptr;\r\n}\r\nint Other() { return 2; }\r\n'));
    await app.row('Other').waitFor();
    // Select everything and type: the rest of the file is untouched.
    await app.page.keyboard.press('Control+a');
    await app.page.keyboard.type('x');
    await app.file('main.cpp', (t) => t.includes('g_count = 0;\r\n\r\nx\r\n\r\nint wmain'));
    await app.page.keyboard.press('Control+z');
    await app.page.keyboard.press('Control+z');
    await app.file('main.cpp', (t) => t === original);
    await app.page.keyboard.press('Control+y');
    await app.file('main.cpp', (t) => t !== original);
    await app.page.keyboard.press('Control+z');
    await app.file('main.cpp', (t) => t === original);
    await app.page.keyboard.press('Control+Shift+z');
    await app.file('main.cpp', (t) => t !== original);
    await app.close();
  },

  async 'two panes of one file stay the same, and a renamed function keeps its pane'() {
    const app = await open({ 'main.cpp': MAIN });
    await app.row('ReadConfig').click();
    await app.row('ファイル全体').click({ modifiers: ['Control'] });
    const whole = app.pane('main.cpp ファイル全体');
    await app.pane('main.cpp ReadConfig').getByText('ReadConfig', { exact: false }).last().waitFor();
    await app.pane('main.cpp ReadConfig').locator('.cm-line').first().click({ position: { x: 5, y: 8 } });
    await app.page.keyboard.press('Home');
    for (let k = 0; k < 5; k++) await app.page.keyboard.press('ArrowRight');
    await app.page.keyboard.type('My');
    const renamed = app.pane('main.cpp MyReadConfig');
    await renamed.waitFor();
    assert.ok((await text(whole)).includes('bool MyReadConfig(const'));
    assert.ok(await renamed.locator('.cm-focused').count());
    await app.close();
  },

  async 'headers are added while typing, and undone together'() {
    const app = await open({ 'main.cpp': MAIN });
    await app.row('ReadConfig').click();
    await app.page.waitForTimeout(400); // the index of functions
    const pane = app.pane('main.cpp ReadConfig');
    await pane.locator('.cm-line').nth(1).click();
    await app.page.keyboard.press('End');
    await app.page.keyboard.type('\nHANDLE s = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);', { delay: 5 });
    await app.file('main.cpp', (t) => t.includes('#include <cstdio>\n#include <tlhelp32.h>\n') && t.includes('SNAPPROCESS, 0);'));
    assert.match(await app.page.locator('[role=status]').innerText(), /<tlhelp32\.h>/);
    // The check, from the button at the end of the line.
    await pane.getByText('エラー処理を付ける').waitFor();
    await app.shot('hint');
    await app.page.keyboard.press('Alt+Enter');
    await app.file('main.cpp', (t) => /0\);\n {4}if \(s == INVALID_HANDLE_VALUE\) \{\n {8}fwprintf\(stderr, L"CreateToolhelp32Snapshot: %lu\\n", \(unsigned long\)GetLastError\(\)\);\n {8}return false;\n {4}\}\n/.test(t));
    await app.page.waitForTimeout(500);
    assert.equal(await pane.getByText('エラー処理を付ける').count(), 0);
    await app.page.keyboard.press('Control+z');
    await app.file('main.cpp', (t) => !t.includes('INVALID_HANDLE'));
    await app.close();
  },

  async 'clangd completes, marks mistakes and jumps to definitions'() {
    const app = await open({ 'main.cpp': MAIN });
    await app.clangd();
    await app.row('ReadConfig').click();
    const pane = app.pane('main.cpp ReadConfig');
    await pane.locator('.cm-line').nth(1).click();
    await app.page.keyboard.press('End');
    await app.page.keyboard.type('\nCreateFi', { delay: 30 });
    const option = app.page.locator('.cm-tooltip-autocomplete li', { hasText: 'CreateFileW' }).first();
    await option.waitFor({ timeout: 20000 });
    await app.shot('complete');
    await option.click();
    await app.page.locator('.doc-tip', { hasText: 'lpFileName' }).waitFor();
    await app.shot('signature');
    await app.file('main.cpp', (t) => t.includes('    CreateFileW()\n'));
    await app.page.getByRole('tab', { name: '問題' }).filter({ hasText: /\d/ }).waitFor();
    await app.page.locator('section[aria-label=結果] button', { hasText: 'エラー' }).first().waitFor();
    // From main to the function, by Ctrl+click.
    await app.row('wmain').click();
    await app.pane('main.cpp wmain').getByText('ReadConfig').first().click({ modifiers: ['Control'] });
    await app.pane('main.cpp ReadConfig').waitFor();
    await app.close();
  },

  async 'builds, and shows a mistake in the function it is in'() {
    const app = await open({ 'main.cpp': MAIN.replace('return path != nullptr;', 'SOCKET s = socket(1, 2, 3);\n    return s;').replace('#include', '#include <Winsock2.h>\n#include') });
    await app.page.keyboard.press('Control+F9');
    const panel = app.page.locator('section[aria-label=結果]');
    await panel.getByText('ビルドできました').waitFor({ timeout: 40000 });
    await panel.getByText('ws2_32').waitFor();
    assert.ok(readFileSync(join(app.root, 'build/x64/tool.exe')).subarray(0, 2).equals(Buffer.from('MZ')));
    await app.page.getByRole('radio', { name: '32bit' }).click();
    await until('32bit', () => existsSync(join(app.root, 'kakera.json')));
    await app.page.keyboard.press('F7');
    await until('x86', () => existsSync(join(app.root, 'build/x86/tool.exe')), 30000);
    await app.row('ReadConfig').click();
    await app.pane('main.cpp ReadConfig').locator('.cm-line').nth(1).click();
    await app.page.keyboard.press('End');
    await app.page.keyboard.type('\nwrong;');
    await app.row('wmain').click();
    await app.page.keyboard.press('F7');
    const line = panel.locator('button', { hasText: "'wrong' was not declared" });
    await line.waitFor({ timeout: 30000 });
    assert.match(await line.innerText(), /ReadConfig/);
    await app.shot('error');
    await line.click();
    await app.pane('main.cpp ReadConfig').locator('.cm-focused').waitFor();
    await app.close();
  },

  async 'windows, DLLs, C, resources and several programs in one folder'() {
    const panelText = (app) => app.page.locator('section[aria-label=結果]').innerText();
    const build = async (app, exe) => {
      await app.page.keyboard.press('F7');
      await until('build', async () => /ビルドできま(した|せん)/.test(await panelText(app)), 40000);
      assert.match(await panelText(app), /ビルドできました/);
      assert.ok(existsSync(join(app.root, 'build/x64', exe)), exe);
    };
    const programs = [
      [{ 'main.cpp': MAIN, 'app.rc': '#include <windows.h>\n1 VERSIONINFO\nBEGIN\nEND\n' }, 'tool.exe'],
      [{ 'lib.cpp': '#include <windows.h>\nextern "C" __declspec(dllexport) int Add(int a, int b) { return a + b; }\nBOOL APIENTRY DllMain(HMODULE, DWORD, LPVOID) { return TRUE; }\n' }, 'tool.dll'],
      [{ 'a.c': '#include <stdio.h>\n#include "u.h"\nint main(void) { return twice(2); }\n', 'b.c': 'int main(void) { return 1; }\n', 'u.c': '#include "u.h"\nint twice(int a) { return a * 2; }\n', 'u.h': '#pragma once\nint twice(int a);\n' }, 'a.exe'],
    ];
    await Promise.all(programs.map(async ([files, exe]) => {
      const app = await open(files);
      await build(app, exe);
      await app.close();
    }));
  },

  async 'CMakeLists.txt decides how the folder is built'() {
    const lists = 'cmake_minimum_required(VERSION 3.20)\nproject(two C)\nadd_executable(first a.c u.c)\nadd_executable(second b.c)\ntarget_compile_definitions(second PRIVATE FROM_LISTS)\n';
    const app = await open({
      'CMakeLists.txt': lists,
      'a.c': '#include <Windows.h>\nint twice(int a);\nint main(void)\n{\n    return twice((int)GetTickCount());\n}\n',
      'b.c': '#ifndef FROM_LISTS\n#error not from the lists\n#endif\nint main(void)\n{\n    return 1;\n}\n',
      'u.c': 'int twice(int a) { return a * 2; }\n',
    });
    const { page } = app;
    const panel = page.locator('section[aria-label=結果]');
    await page.locator('nav').getByRole('button', { name: 'b.c', exact: true }).click();
    await app.row('main').last().click();
    await app.pane('b.c main').waitFor();
    await page.keyboard.press('F7');
    await panel.getByText('ビルドできました').waitFor({ timeout: 40000 });
    await panel.getByText('cmake-build-x64/second.exe').waitFor();
    assert.ok(existsSync(join(app.root, 'cmake-build-x64/first.exe')));
    assert.ok(!existsSync(join(app.root, 'build')));
    // A mistake in the program, and one in the lists.
    writeFileSync(join(app.root, 'u.c'), 'int twice(int a) { return wrong; }\n');
    await page.keyboard.press('F7');
    await panel.locator('button', { hasText: "'wrong' undeclared" }).getByText('u.c:1').waitFor({ timeout: 30000 });
    writeFileSync(join(app.root, 'CMakeLists.txt'), lists.replace('b.c', 'gone.c'));
    await page.keyboard.press('F7');
    const line = panel.locator('button', { hasText: 'gone.c' }).first();
    await line.getByText('CMakeLists.txt:4').waitFor({ timeout: 30000 });
    await line.click();
    await app.pane('CMakeLists.txt ファイル全体').waitFor();
    await app.close();
  },

  async 'include paths work for completion and for both ways to build'() {
    const app = await open({
      'main.c': '#include "own.h"\n#include <far.h>\nint main(void)\n{\n    Sleep(0);\n    return own_value() + FAR_VALUE;\n}\n',
      'my inc/own.h': '#pragma once\n#include <windows.h>\nstatic inline int own_value(void) { return 1; }\n',
      '../far/far.h': '#pragma once\n#define FAR_VALUE 2\n',
      'app.rc': '#include <windows.h>\n#include <far.h>\nFAR_VALUE VERSIONINFO\nBEGIN\nEND\n',
    });
    const { page } = app;
    const panel = page.locator('section[aria-label=結果]');
    const dialog = page.getByRole('dialog');
    const paths = async (text) => {
      await page.getByRole('button', { name: '設定' }).click();
      await dialog.getByLabel('インクルードパス').fill(text);
      await app.shot('settings-includes');
      await page.keyboard.press('Escape');
      await dialog.waitFor({ state: 'detached' });
    };
    await app.row('main').click();
    const missing = panel.locator('button', { hasText: 'file not found' });
    await missing.first().waitFor({ timeout: 20000 });
    await paths('my inc\nnowhere');
    await page.getByText('見つかりません: nowhere').waitFor();
    await paths('my inc\n\n ../far ');
    await app.file('kakera.json', (t) => JSON.stringify(JSON.parse(t).includes) === '["my inc","../far"]');
    await missing.first().waitFor({ state: 'detached', timeout: 20000 });
    const built = async (exe) => {
      await page.keyboard.press('F7');
      await panel.getByText('ビルドできました').waitFor({ timeout: 40000 });
      await panel.getByText(exe).waitFor();
    };
    await built('build/x64/tool.exe');
    // The header outside the folder opens, only to be read.
    await app.clangd();
    await app.pane('main.c main').locator('.cm-line', { hasText: 'FAR_VALUE' }).click();
    await page.keyboard.press('End');
    for (let k = 0; k < 4; k++) await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('Control+b');
    await page.getByText('読み取り専用').waitFor({ timeout: 20000 });
    // Lists that say nothing about the headers.
    writeFileSync(join(app.root, 'CMakeLists.txt'), 'cmake_minimum_required(VERSION 3.20)\nproject(tool C RC)\nadd_executable(tool main.c app.rc)\n');
    await app.row('CMakeLists.txt').waitFor();
    await built('cmake-build-x64/tool.exe');
    // Lists made from the settings hold the paths themselves.
    rmSync(join(app.root, 'CMakeLists.txt'));
    await app.row('CMakeLists.txt').waitFor({ state: 'detached' });
    await page.getByRole('button', { name: '設定' }).click();
    await dialog.getByRole('button', { name: 'CMakeLists.txtを作る' }).click();
    await dialog.waitFor({ state: 'detached', timeout: 40000 });
    assert.ok(app.read('CMakeLists.txt').includes(`PRIVATE \${CMAKE_SOURCE_DIR} "\${CMAKE_SOURCE_DIR}/my inc" "${join(app.root, '../far')}")`), app.read('CMakeLists.txt'));
    await built('cmake-build-x64/tool.exe');
    await app.close();
  },

  async 'CMakeLists.txt can be made, and builds the same'() {
    const app = await open({
      'main.cpp': MAIN.replace('#include <cstdio>', '#include <cstdio>\n#include <winsock2.h>').replace('    return 0;', '    WSACleanup();\n    return 0;').replace('#include <windows.h>\n', '#include <winsock2.h>\n#include <Windows.h>\n'),
      'app.rc': '#include <windows.h>\n1 VERSIONINFO\nBEGIN\nEND\n',
    }, { settings: { release: true, unicode: false, args: 'old' } });
    const { page } = app;
    await page.getByRole('button', { name: '設定' }).click();
    const dialog = page.getByRole('dialog');
    assert.equal(await dialog.getByText('配布用').count() + await dialog.getByText('UNICODE').count(), 0);
    assert.equal(await dialog.getByLabel('実行時の引数').inputValue(), 'old');
    await dialog.getByLabel('実行時の引数').fill('one "two three"');
    await app.shot('settings');
    await dialog.getByRole('button', { name: 'CMakeLists.txtを作る' }).click();
    await app.pane('CMakeLists.txt ファイル全体').waitFor({ timeout: 40000 });
    await dialog.waitFor({ state: 'detached' });
    assert.match(app.read('CMakeLists.txt'), /add_executable\(tool\n {4}"main\.cpp"\n {4}"app\.rc"\n\)[^]*-municode[^]*ws2_32/);
    await app.file('kakera.json', (t) => JSON.parse(t).args === 'one "two three"' && !('release' in JSON.parse(t)) && !('unicode' in JSON.parse(t)));
    for (const [arch, name] of [['x64', '64bit'], ['x86', '32bit']]) {
      await page.getByRole('radio', { name }).click();
      await page.keyboard.press('F7');
      await page.getByText(`cmake-build-${arch}/tool.exe`).waitFor({ timeout: 40000 });
      assert.ok(existsSync(join(app.root, `cmake-build-${arch}/tool.exe`)));
    }
    await page.getByRole('button', { name: '設定' }).click();
    await dialog.getByRole('button', { name: 'CMakeLists.txtを開く' }).waitFor();
    await app.shot('settings-cmake');
    await page.keyboard.press('Escape');
    await app.close();
  },

  async 'the terminal is a real one'() {
    const app = await open({ 'main.cpp': MAIN });
    const { page } = app;
    await app.pane('main.cpp wmain').locator('.cm-content').click();
    await page.keyboard.press('Alt+F12');
    const screen = page.locator('.xterm-rows');
    const shows = (what, ms) => until(what, async () => (await screen.innerText()).replace(/\u00a0/g, ' ').match(what), ms).catch(async (e) => { throw new Error(`${e.message}\n${await screen.innerText()}`); });
    await page.locator('.xterm-helper-textarea').waitFor({ state: 'attached' });
    const run = async (line) => (await page.keyboard.type(line), page.keyboard.press('Enter'));
    // What is typed in the same moment as Ctrl+C is thrown away by the system, as in every terminal.
    const interrupt = async () => (await wait(200), await page.keyboard.press('Control+c'), await wait(300));
    await wait(700);
    await run("PS1='> '; clear; [ -t 0 ] && echo in:$(basename $PWD) $((40+2)) 日本語");
    await shows(/in:tool 42 日本語/);
    // The size is told, and follows the panel.
    await run('stty size');
    const [, rows, columns] = await shows(/\n(\d+) (\d+)\s*\n/);
    assert.ok(Number(columns) > 100 && Number(rows) > 3, `${rows} ${columns}`);
    await page.keyboard.press('Alt+1');
    await wait(300);
    await run('clear; stty size');
    await until('wider', async () => Number(/^(\d+) (\d+)\s*$/m.exec(await screen.innerText())?.[2]) > Number(columns) + 20);
    await page.keyboard.press('Alt+1');
    // Keys of the editor belong to the shell here.
    await run('clear; echo first');
    await page.keyboard.press('Control+r');
    await page.keyboard.type('in:');
    await shows(/reverse-i-search/);
    await interrupt();
    await run('clear; sleep 60');
    await interrupt();
    await run('echo after-$?');
    await shows(/after-130/);
    // Without end, it neither stops the window nor loses Ctrl+C.
    await run('yes 0123456789012345678901234567890123456789');
    await wait(1500);
    await interrupt();
    await run('clear; echo still-$((1+1))');
    await shows(/still-2/, 20000);
    await app.shot('terminal');
    // It lives on behind another tab and through a reload.
    await run('NAME=kept');
    await page.getByRole('tab', { name: '問題' }).click();
    await page.getByRole('tab', { name: 'ターミナル' }).click();
    await wait(200);
    await run('clear; echo $NAME-1');
    await shows(/kept-1/);
    await page.reload();
    await page.getByRole('tab', { name: 'ターミナル' }).click();
    await shows(/kept-1/);
    await run('clear; echo $NAME-2');
    await shows(/kept-2/);
    await run('exit');
    await shows(/Enterで新しく始めます/);
    await page.keyboard.press('Enter');
    await wait(700);
    await run('echo new-$NAME-');
    await shows(/new--/);
    await page.keyboard.press('Alt+F12');
    assert.ok(await app.pane('main.cpp wmain').locator('.cm-content').evaluate((e) => e === document.activeElement));
    // Closing the window ends what runs in it.
    await page.keyboard.press('Alt+F12');
    const mark = 7000 + Math.floor(Math.random() * 90000);
    await wait(200);
    await run(`sleep ${mark}`);
    const alive = () => new Promise((r) => spawn('pgrep', ['-xf', `sleep ${mark}`]).on('close', (code) => r(code === 0)));
    await until('sleep runs', alive);
    await app.close();
    await until('sleep ended', async () => !(await alive()));
  },

  async 'a new window program, from the dialog'() {
    const app = await open({ 'main.cpp': MAIN });
    await app.page.getByRole('button', { name: '新規' }).click();
    const dialog = app.page.getByRole('dialog');
    await dialog.getByLabel('名前').fill('Hello');
    await dialog.getByRole('radio', { name: 'ウィンドウ' }).click();
    await dialog.getByLabel('場所', { exact: true }).fill(join(app.root, '..'));
    await dialog.getByRole('button', { name: '移動' }).click();
    await dialog.getByRole('button', { name: 'tool' }).waitFor();
    await app.shot('new');
    await dialog.getByRole('button', { name: '作る', exact: true }).click();
    await app.pane('main.cpp wWinMain').waitFor();
    await app.page.keyboard.press('F7');
    await app.page.getByText('ビルドできました').waitFor({ timeout: 40000 });
    assert.ok(existsSync(join(app.root, '../Hello/build/x64/Hello.exe')));
    await app.shot('window');
    await app.close();
  },

  async 'without Wine it says what to do'() {
    if (WINE) return 'skipped: Wine is here';
    const app = await open({ 'main.cpp': MAIN });
    await app.page.keyboard.press('Shift+F10');
    await app.page.getByText('sudo apt install wine').waitFor({ timeout: 40000 });
    await app.close();
  },

  async 'runs with Wine, takes input and can be stopped'() {
    if (!WINE) return 'skipped: no Wine';
    const app = await open({ 'main.cpp': '#include <windows.h>\n#include <cstdio>\nint main() {\n    char name[50];\n    printf("name?\\n"); fflush(stdout);\n    scanf("%49s", name);\n    printf("hello %s, 日本語\\n", name); fflush(stdout);\n    Sleep(INFINITE);\n}\n' });
    await app.page.keyboard.press('Shift+F10');
    const panel = app.page.locator('section[aria-label=結果]');
    await panel.getByText('name?').waitFor({ timeout: 60000 });
    await panel.getByLabel('プログラムへの入力').fill('kakera');
    await panel.getByLabel('プログラムへの入力').press('Enter');
    await panel.getByText('hello kakera, 日本語').waitFor();
    await app.shot('run');
    await app.page.keyboard.press('Control+F2');
    await panel.getByText('止めました').waitFor();
    await app.close();
  },

  async 'changes made elsewhere come in, and never overwrite what is typed'() {
    const app = await open({ 'main.cpp': MAIN });
    await app.row('ReadConfig').click();
    const pane = app.pane('main.cpp ReadConfig');
    writeFileSync(join(app.root, 'main.cpp'), MAIN.replace('return path != nullptr;', 'return true;'));
    await pane.getByText('return').locator('xpath=..').first().waitFor();
    await until('reloaded', async () => (await text(pane)).includes('return true;'));
    // Both at once.
    await pane.locator('.cm-line').nth(1).click();
    await app.page.keyboard.type('/* mine */');
    writeFileSync(join(app.root, 'main.cpp'), '// theirs\n' + MAIN);
    await pane.getByText('ほかの場所でも変更されました').waitFor();
    assert.ok(app.read('main.cpp').startsWith('// theirs'));
    assert.ok((await text(pane)).includes('/* mine */'));
    await pane.getByRole('button', { name: 'この画面の内容で保存' }).click();
    await app.file('main.cpp', (t) => t.includes('/* mine */') && !t.includes('theirs'));
    await app.close();
  },

  async 'a missing brace does not disturb the other parts, and mixed line ends survive'() {
    const mixed = MAIN.replace('10;\n', '10;\r\n');
    const app = await open({ 'main.cpp': mixed });
    await app.row('ReadConfig').click({ modifiers: ['Control'] });
    const pane = app.pane('main.cpp ReadConfig');
    await pane.locator('.cm-line').last().click();
    await app.page.keyboard.press('End');
    await app.page.keyboard.press('Backspace');
    await app.file('main.cpp', (t) => t === mixed.replace('nullptr;\n}', 'nullptr;\n'));
    await pane.getByText('かっこの数が合っていません').waitFor();
    assert.ok((await text(app.pane('main.cpp wmain'))).startsWith('int wmain'));
    assert.ok(!(await text(pane)).includes('wmain'));
    await app.row('wmain').waitFor();
    await app.page.keyboard.type('}');
    await app.file('main.cpp', (t) => t === mixed);
    assert.equal(await app.page.getByText('かっこの数が合っていません').count(), 0);
    await app.close();
  },

  async 'a long file is as quick as a short one'() {
    const long = MAIN + Array.from({ length: 900 }, (_, k) => `\nint f${k}(int a)\n{\n    if (a > ${k}) {\n        return a;\n    }\n    return 0;\n}\n`).join('');
    const app = await open({ 'main.cpp': long });
    await app.row('f880').click();
    await app.pane('main.cpp f880').locator('.cm-line').nth(2).click();
    await app.page.keyboard.press('End');
    const cdp = process.env.PROFILE && (await app.page.context().newCDPSession(app.page));
    if (cdp) await cdp.send('Profiler.enable').then(() => cdp.send('Profiler.start'));
    const started = Date.now();
    await app.page.keyboard.type('abcdefghijklmnopqrstuvwxyz1234');
    const each = (Date.now() - started) / 30;
    if (cdp) writeFileSync(process.env.PROFILE, JSON.stringify((await cdp.send('Profiler.stop')).profile));
    assert.ok(each < 60, `${each} ms for a key`);
    await app.file('main.cpp', (t) => t.includes('if (a > 880) {abcdefghijklmnopqrstuvwxyz1234\n'));
    await app.close();
    return `${Math.round(each)} ms for a key`;
  },

  async 'Shift_JIS stays Shift_JIS'() {
    const sjis = Buffer.concat([Buffer.from('#include <windows.h>\n// '), Buffer.from([0x90, 0xdd, 0x92, 0xe8]), Buffer.from('\nint main() { return 0; }\n')]);
    const app = await open({ 'main.cpp': sjis });
    const pane = app.pane('main.cpp main');
    await pane.getByText('設定').waitFor();
    await pane.locator('.cm-line').first().click();
    await app.page.keyboard.press('End');
    await app.page.keyboard.type('x');
    await until('saved', () => readFileSync(join(app.root, 'main.cpp')).equals(Buffer.concat([sjis.subarray(0, 28), Buffer.from('x'), sjis.subarray(28)])));
    await app.close();
  },

  async 'new files, functions and parts'() {
    const app = await open({ 'main.cpp': MAIN });
    await app.page.getByRole('button', { name: 'ファイルを追加' }).click();
    await app.page.keyboard.type('util.h\n');
    await app.file('util.h', (t) => t === '#pragma once\n');
    await app.row('wmain').click();
    await app.row('関数を追加').first().click();
    await app.page.keyboard.type('DWORD Count(int a)\n');
    await app.pane('main.cpp Count').locator('.cm-focused').waitFor();
    await app.page.keyboard.type('// here');
    await app.file('main.cpp', (t) => t.includes('DWORD Count(int a)\n{\n    // here\n    return 0;\n}\n\nint wmain('));
    // A part the file does not have yet.
    await app.page.locator('nav').getByRole('button', { name: '変数', exact: true }).last().click();
    await app.page.getByRole('button', { name: '書き始める' }).click();
    await app.page.keyboard.type('extern int g_x;');
    await app.file('util.h', (t) => /^#pragma once\n\nextern int g_x;\n$/.test(t));
    await app.close();
  },

  async 'the list of files closes, stays closed, and opens when it is needed'() {
    const app = await open({ 'main.cpp': MAIN });
    const { page } = app;
    const main = app.pane('main.cpp wmain');
    await main.locator('.cm-content').click();
    const before = await main.boundingBox();
    await page.getByRole('button', { name: 'ファイル一覧を閉じる' }).click();
    assert.equal(await page.locator('nav').count(), 0);
    const after = await main.boundingBox();
    assert.ok(after.x < 5 && after.width > before.width + 150, 'the editor takes the room');
    await app.shot('list-closed');
    // The keys work while typing, and leave the text and the cursor alone.
    await main.locator('.cm-content').click();
    await page.keyboard.press('Alt+1');
    await page.locator('nav').waitFor();
    assert.ok(Math.abs((await main.boundingBox()).width - before.width) < 1, 'as wide as it was');
    await page.keyboard.press('Alt+1');
    await until('closed', async () => !(await page.locator('nav').count()));
    assert.ok(await main.locator('.cm-content').evaluate((e) => e === document.activeElement));
    assert.equal(app.read('main.cpp'), MAIN);
    await page.waitForTimeout(400);
    await page.reload();
    await main.waitFor();
    assert.equal(await page.locator('nav').count(), 0, 'remembered');
    // The name of a new function is typed in the list.
    await main.locator('.cm-content').click();
    await page.keyboard.press('Alt+Insert');
    assert.ok(await page.getByPlaceholder('名前か bool Read(int n)').evaluate((e) => e === document.activeElement));
    await page.keyboard.press('Escape');
    await page.keyboard.press('Alt+1');
    await page.keyboard.press('Control+F4');
    await page.locator('main, div').getByRole('button', { name: 'ファイル一覧を開く' }).last().click();
    await page.locator('nav').waitFor();
    await app.close();
  },

  async 'folders are in the list, also empty ones, and can be made there'() {
    const app = await open({ 'main.cpp': MAIN, 'src/net/send.cpp': 'int Send() { return 1; }\n', 'src/log.h': '#pragma once\n' });
    const { page } = app;
    const nav = page.locator('nav');
    mkdirSync(join(app.root, 'empty'));
    await app.row('empty').waitFor();
    assert.equal(await app.row('log.h').count(), 0, 'closed at first');
    await app.row('src').click();
    await app.row('log.h').waitFor();
    const order = (await nav.locator('button[aria-expanded]').allInnerTexts()).map((x) => x.trim());
    assert.deepEqual(order, ['empty', 'src', 'net', 'log.h', 'main.cpp']);
    // Opened from elsewhere, a file is shown where it is.
    await page.keyboard.press('Control+n');
    await page.keyboard.type('Send');
    await page.getByRole('dialog').getByText('src/net/send.cpp').first().waitFor();
    await page.keyboard.press('Enter');
    await app.pane('src/net/send.cpp Send').waitFor();
    await app.row('send.cpp').waitFor();
    await page.waitForTimeout(700);
    assert.equal(app.read('src/net/send.cpp'), 'int Send() { return 1; }\n', 'the Enter that opened it is not typed into it');
    await app.shot('folders');
    await app.row('empty').click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'ここにファイルを追加' }).click();
    await page.keyboard.type('a.h\n');
    await app.file('empty/a.h', (t) => t === '#pragma once\n');
    await app.pane('empty/a.h ファイル全体').waitFor();
    await app.row('src').click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'ここにフォルダを追加' }).click();
    await page.keyboard.type('ui\n');
    await app.row('ui').waitFor();
    assert.ok(existsSync(join(app.root, 'src/ui')));
    await page.getByRole('button', { name: 'フォルダを追加', exact: true }).click();
    await page.keyboard.type('build\n');
    await page.getByText('この名前は使えません').waitFor();
    assert.ok(!existsSync(join(app.root, 'build')));
    await page.keyboard.press('Escape');
    await app.row('net').click();
    assert.equal(await app.row('send.cpp').count(), 0);
    await page.waitForTimeout(700);
    await page.reload();
    await app.row('ui').waitFor();
    assert.equal(await app.row('send.cpp').count(), 0, 'remembered');
    await app.close();
  },

  async 'English and Japanese, changed without losing the place'() {
    const app = await open({ 'main.cpp': MAIN }, { locale: 'en-US' });
    const { page } = app;
    const left = async () => (await page.locator('body').evaluate((e) => [e.innerText, ...[...e.querySelectorAll('[aria-label],[title],[placeholder]')].flatMap((x) => [x.ariaLabel, x.title, x.placeholder])].join('\n'))).replaceAll('日本語', '').match(/[ぁ-んァ-ヶ一-龠].*/g);
    await app.row('Headers').waitFor();
    const main = app.pane('main.cpp wmain');
    await main.locator('.cm-line').nth(4).click();
    await page.keyboard.press('End');
    await page.keyboard.type(' // a');
    assert.equal(await left(), null);
    await page.getByRole('button', { name: 'Settings' }).click();
    assert.equal(await left(), null);
    await page.keyboard.press('Escape');
    await main.locator('.cm-line').nth(4).click({ button: 'right' });
    assert.equal(await left(), null);
    await page.keyboard.press('Escape');
    await main.locator('.cm-line').nth(4).click();
    await page.keyboard.press('End');
    await page.getByRole('button', { name: '日本語' }).click();
    await app.row('ヘッダー').waitFor();
    await page.keyboard.type('b');
    await app.file('main.cpp', (t) => t.includes('g_count); // ab\n'));
    await page.keyboard.press('Control+z');
    await app.file('main.cpp', (t) => !t.includes('// ab'));
    await page.reload();
    await app.row('ヘッダー').waitFor();
    assert.equal(await page.locator('html').getAttribute('lang'), 'ja', 'remembered');
    await app.close();
  },

  async 'plain C and C++ need nothing of Win32'() {
    const app = await open({ 'main.cpp': '#include <iostream>\n#include <vector>\n\nint Sum(const std::vector<int>& all)\n{\n    int sum = 0;\n    for (int x : all) sum += x;\n    return sum;\n}\n\nint main()\n{\n    std::cout << Sum({ 1, 2 }) << "\\n";\n}\n' });
    await app.row('Sum').click();
    await app.pane('main.cpp Sum').waitFor();
    await app.page.keyboard.press('F7');
    await app.page.getByText('ビルドできました').waitFor({ timeout: 40000 });
    assert.ok(!app.read('main.cpp').includes('windows.h'));
    await app.close();
  },

  async 'the panes, their sizes and the theme are remembered'() {
    const app = await open({ 'main.cpp': MAIN });
    await app.row('ReadConfig').click({ modifiers: ['Control'] });
    const line = await app.page.locator('.divider-x').nth(1).boundingBox();
    await app.page.mouse.move(line.x + 2, line.y + 100);
    await app.page.mouse.down();
    await app.page.mouse.move(line.x + 202, line.y + 100, { steps: 4 });
    await app.page.mouse.up();
    const before = await app.pane('main.cpp ReadConfig').boundingBox();
    await app.page.getByRole('button', { name: '暗い画面にする' }).click();
    await app.page.waitForTimeout(700);
    await app.shot('dark');
    await app.close();
    const again = await open({}, { path: app.root });
    const after = await again.pane('main.cpp ReadConfig').boundingBox();
    assert.ok(Math.abs(before.width - after.width) < 3 && Math.abs(before.x - line.x) > 150);
    assert.equal(await again.page.locator('html').getAttribute('data-theme'), 'dark');
    await again.close();
  },

  async 'search and Ctrl+P lead to the function'() {
    const app = await open({ 'main.cpp': MAIN, 'util.cpp': 'int Helper() { return 42; }\n' });
    await app.page.keyboard.press('Control+f');
    await app.page.keyboard.type('return 42');
    await app.page.getByRole('button', { name: 'util.cpp:1' }).click();
    await app.pane('util.cpp Helper').waitFor();
    await app.page.keyboard.press('Shift');
    await app.page.keyboard.press('Shift');
    await app.page.getByRole('dialog').waitFor();
    await app.page.keyboard.type('readc');
    await app.page.keyboard.press('Enter');
    await app.pane('main.cpp ReadConfig').locator('.cm-focused').waitFor();
    await app.page.keyboard.press('Control+n');
    await app.page.mouse.click(10, 600);
    assert.equal(await app.page.getByRole('dialog').count(), 0, 'a click on the empty space closes it');
    await app.close();
  },

  async 'the design of Crescode is in the list'() {
    const design = {
      files: [{ id: 'f1', name: 'main.cpp' }, { id: 'f2', name: 'net.cpp' }],
      functions: [
        { id: 'a', fileId: 'f1', name: 'ReadConfig()', status: 'todo', role: '設定を読む', returns: 'bool', params: [] },
        { id: 'b', fileId: 'f1', name: 'SendReport', status: 'todo', role: '結果を送る', returns: 'BOOL', params: [{ name: 'port', type: 'int' }] },
      ],
      calls: [], steps: [],
    };
    const patches = [];
    const crescode = createServer((request, response) => {
      const reply = (x) => (response.setHeader('Content-Type', 'application/json'), response.end(JSON.stringify(x)));
      const project = { id: 'p', name: 'Tool', revision: patches.length };
      if (request.method === 'PATCH') {
        let body = '';
        request.on('data', (d) => (body += d));
        request.on('end', () => {
          patches.push([request.url, JSON.parse(body)]);
          design.functions.find((f) => request.url.endsWith(f.id)).status = JSON.parse(body).status;
          reply(project);
        });
      } else if (request.url === '/api/projects') reply([project]);
      else if (request.url.endsWith('/info')) reply(project);
      else reply({ project, design });
    });
    await new Promise((r) => crescode.listen(0, '127.0.0.1', r));
    const app = await open({ 'main.cpp': MAIN }, { crescode: `http://127.0.0.1:${crescode.address().port}` });
    await app.page.getByRole('button', { name: 'Crescodeとつなぐ' }).click();
    await app.page.getByRole('dialog').getByRole('button', { name: 'Tool' }).click();
    await app.page.locator('nav').getByRole('button', { name: /SendReport/ }).waitFor();
    await app.shot('crescode');
    await app.page.locator('nav').getByRole('button', { name: /SendReport/ }).click();
    await app.file('main.cpp', (t) => t.includes('// 結果を送る\nBOOL SendReport(int port)\n{\n    \n    return 0;\n}\n\nint wmain('));
    await app.page.getByRole('button', { name: 'ReadConfig の状態: 未着手' }).click();
    await app.page.getByRole('menuitem', { name: '完了' }).click();
    await app.page.getByRole('button', { name: 'ReadConfig の状態: 完了' }).waitFor();
    assert.deepEqual(patches, [['/api/projects/p/functions/a', { status: 'done' }]]);
    await app.page.getByRole('button', { name: '設計から作る' }).click();
    await until('net.cpp', () => existsSync(join(app.root, 'net.cpp')));
    await app.close();
    crescode.close();
  },

  async 'only this window may use the server, and it ends with the window'() {
    const app = await open({ 'main.cpp': MAIN });
    const { origin } = new URL(app.address);
    const post = (headers, path = '/api/read') => fetch(origin + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: '{"path":"main.cpp"}' }).then((r) => r.status);
    assert.equal(await post({}), 403);
    assert.equal((await fetch(app.address)).status, 403, 'the key works once');
    const cookie = (await app.page.context().cookies()).map((c) => `${c.name}=${c.value}`).join('; ');
    assert.equal(await post({ Cookie: cookie }), 200);
    assert.equal(await post({ Cookie: cookie, Origin: 'http://evil.example' }), 403);
    const outside = await fetch(`${origin}/api/read`, { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: '{"path":"../../../etc/passwd"}' });
    assert.equal((await outside.json()).error, 'OUTSIDE');
    await app.page.context().close();
    await until('server ends', () => app.server.exitCode !== null, 9000);
  },
};

const filter = process.argv[2] ?? '';
const queue = Object.entries(tests).filter(([name]) => name.includes(filter));
let failed = 0;
const TIMED = 'a long file is as quick as a short one';
const work = async (queue) => {
  while (queue.length) {
    const [name, test] = queue.shift();
    const started = Date.now();
    try {
      const note = await Promise.race([test(), wait(75000).then(() => { throw new Error('took too long'); })]);
      console.log(`PASS ${name} (${((Date.now() - started) / 1000).toFixed(1)}s)${note ? ` ${note}` : ''}`);
    } catch (error) {
      failed++;
      console.log(`FAIL ${name}\n  ${String(error.stack).split('\n').slice(0, 40).join('\n  ')}`);
    }
  }
};
const together = queue.filter(([name]) => name !== TIMED);
await Promise.all(Array.from({ length: 4 }, () => work(together)));
await work(queue.filter(([name]) => name === TIMED)); // alone, or the compilers of the others would be measured
await browser.close();
rmSync(base, { recursive: true, force: true });
process.exit(failed ? 1 : 0);
