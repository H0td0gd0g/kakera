import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { partsOf, scan } from '../shared/scan.ts';

const kinds = (text: string) => scan(text).items.map((x) => `${x.kind}:${x.name}`);
const fns = (text: string) => scan(text).items.filter((x) => x.kind === 'function').map((x) => x.name);

const WINDOW = `// My tool
#define UNICODE
#include <windows.h>
#pragma comment(lib, "user32.lib")

#define IDC_OK 1
constexpr int WIDTH = 640;
typedef struct _CFG { int a; } CFG, *PCFG;
struct State { HWND h; void f() { } };
LRESULT CALLBACK WndProc(HWND, UINT, WPARAM, LPARAM);

static HINSTANCE g_inst = nullptr; // set at start
int g_sizes[] = { 1, 2, 3 };
BOOL (WINAPI *g_real)(HANDLE) = nullptr;

/* Draws { things */
LRESULT CALLBACK WndProc(HWND h, UINT m, WPARAM w, LPARAM l)
{
    switch (m) { case WM_DESTROY: PostQuitMessage('}'); return 0; }
    return DefWindowProcW(h, m, w, l);
}

int WINAPI wWinMain(HINSTANCE inst, HINSTANCE, PWSTR, int show) {
    const wchar_t* s = L"} { \\" }";
    return 0;
}
`;

test('splits a window program', () => {
  assert.deepEqual(kinds(WINDOW), [
    'header:UNICODE', 'header:<windows.h>', 'header:comment(lib,', 'type:IDC_OK', 'type:WIDTH', 'type:CFG', 'type:State', 'type:WndProc',
    'variable:g_inst', 'variable:g_sizes', 'variable:g_real', 'function:WndProc', 'function:wWinMain',
  ]);
  const [w] = scan(WINDOW).items.filter((x) => x.kind === 'function');
  assert.equal(w.returns, 'LRESULT');
  assert.equal(w.params, 'HWND h, UINT m, WPARAM w, LPARAM l');
  assert.ok(WINDOW.slice(w.from, w.to).startsWith('/* Draws'));
  assert.ok(WINDOW.slice(w.from, w.to).endsWith('}'));
});

test('typedef of several names uses the last word', () => assert.deepEqual(kinds('typedef struct A { int x; } A;'), ['type:A']));

test('reads the many ways to write a function', () => {
  assert.deepEqual(fns('__declspec(dllexport) int WINAPI f(int a) { return a; }'), ['f']);
  assert.deepEqual(fns('template <typename T, class U = X<int>> T max2(T a) { return a; }'), ['max2']);
  assert.deepEqual(fns('Foo::Foo(int a) : a_(a), b_{2}, c{} { }\nFoo::~Foo() {}'), ['Foo::Foo', 'Foo::~Foo']);
  assert.deepEqual(fns('auto f() -> int { return 1; }\nbool A::operator==(const A& o) const { return 1; }'), ['f', 'A::operator==']);
  assert.deepEqual(fns('int A::operator()(int x) { return x; }'), ['A::operator()']);
  assert.deepEqual(fns('std::vector<std::pair<int,int>> g(std::map<int,int> m = {}) { return {}; }'), ['g']);
  assert.deepEqual(fns('struct P make(void) { struct P p; return p; }'), ['make']);
  assert.deepEqual(fns('extern "C" __declspec(dllexport) void go(void) { }'), ['go']);
  assert.deepEqual(fns('int main() try { } catch (...) { }\nint z() {}'), ['main', 'z']);
  assert.deepEqual(fns('[[nodiscard]] static inline HRESULT h() noexcept { return 0; }'), ['h']);
});

test('tells variables, constants and prototypes apart', () => {
  assert.deepEqual(kinds('std::string s("x");'), ['variable:s']);
  assert.deepEqual(kinds('int f(int);'), ['type:f']);
  assert.deepEqual(kinds('int x{3};'), ['variable:x']);
  assert.deepEqual(kinds('const wchar_t* g_name = L"a";'), ['variable:g_name']);
  assert.deepEqual(kinds('const int N = 3;'), ['type:N']);
  assert.deepEqual(kinds('auto cb = [](int a) { return a; };'), ['variable:cb']);
  assert.deepEqual(kinds('struct Foo;\nenum class E : int { A, B };'), ['type:Foo', 'type:E']);
  assert.deepEqual(kinds('struct Foo g_foo = { 0 };'), ['variable:g_foo']);
  assert.deepEqual(kinds('struct alignas(16) V { int a; };'), ['type:V']);
  assert.deepEqual(kinds('decltype(&CreateFileW) real = nullptr;'), ['variable:real']);
});

test('looks inside namespaces and extern "C"', () => {
  assert.deepEqual(kinds('namespace app {\nint f() { return 0; }\n}\nextern "C" {\nint g() { return 0; }\n}'), [
    'other:namespace app', 'function:f', 'other:}', 'other:extern "C"', 'function:g', 'other:}',
  ]);
});

test('keeps #if with what it surrounds', () => {
  assert.deepEqual(kinds('#ifndef A_H\n#define A_H\n#include <x.h>\nint f();\n#endif'), ['header:A_H', 'header:A_H', 'header:<x.h>', 'type:f', 'header:']);
  assert.deepEqual(kinds('#ifdef A\n#include <a.h>\n#else\n#include <b.h>\n#endif').map((k) => k.split(':')[0]), Array(5).fill('header'));
  assert.deepEqual(kinds('#ifdef A\nint f() { }\n#endif'), ['other:A', 'function:f', 'other:']);
});

test('branches that open the same brace twice do not confuse it', () => {
  const text = 'int f() {\n#ifdef A\n  if (a) {\n#else\n  if (b) {\n#endif\n  }\n}\nint g() { }';
  assert.equal(scan(text).broken, false);
  assert.deepEqual(fns(text), ['f', 'g']);
});

test('raw strings, digit separators and continued macros', () => {
  assert.deepEqual(fns('int f() { auto s = R"x(} " )")x"; return 1\'000; }\n#define M(a) { \\\n  a {\nint g() { }'), ['f', 'g']);
});

test('while a brace is missing, the functions after it are still found', () => {
  const text = 'int f() {\n  if (a) {\n  return 0;\n}\n\nint g() {\n  return 1;\n}\n';
  const found = scan(text);
  assert.equal(found.broken, true);
  assert.deepEqual(fns(text), ['f', 'g']);
});

test('comments go with what follows, and a last comment is not lost', () => {
  const text = '#include <a.h>\n\n// ---- helpers ----\n\n// adds\nint f() {}\n// end\n';
  const { items } = scan(text);
  assert.equal(text.slice(items[1].from, items[1].to), '// ---- helpers ----\n\n// adds\nint f() {}\n// end');
});

test('functions of the same name get their own keys', () => {
  const text = 'int f(int) {}\nint f(long) {}';
  assert.deepEqual(partsOf(text, scan(text)).filter((p) => p.kind === 'function').map((p) => p.key), ['fn:f', 'fn:f#2']);
});

function check(text: string) {
  const { items } = scan(text);
  let at = 0;
  for (const x of items) {
    assert.ok(x.from >= at && x.to >= x.from && x.to <= text.length);
    assert.equal(text.slice(at, x.from).trim().replace(/;/g, ''), '', 'nothing is left out');
    assert.ok(x.from === 0 || text[x.from - 1] === '\n');
    assert.ok(x.to === text.length || text[x.to] === '\n');
    at = x.to;
  }
  assert.equal(text.slice(at).trim(), '');
}

test('every line belongs to one part, however the text is cut or damaged', () => {
  let seed = 7;
  const random = (n: number) => (seed = (seed * 1103515245 + 12345) % 2 ** 31) % n;
  for (let k = 0; k <= WINDOW.length; k += 3) check(WINDOW.slice(0, k));
  for (let k = 0; k < 1500; k++) {
    const at = random(WINDOW.length);
    check(WINDOW.slice(0, at) + ['{', '}', '(', '"', '/*', '#if\n', ';', '\n'][random(8)] + WINDOW.slice(at + random(12)));
  }
});

test('real headers of MinGW are read completely', () => {
  const dir = '/usr/share/mingw-w64/include/';
  let files: string[] = [];
  try { files = readdirSync(dir).filter((f) => /^(?:win|shl|com|ps|tl)\w*\.h$/.test(f)); } catch { return; }
  for (const f of files) check(readFileSync(dir + f, 'latin1').replace(/\r/g, ''));
});
