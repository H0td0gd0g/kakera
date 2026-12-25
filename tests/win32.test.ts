import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mask, scan } from '../shared/scan.ts';
import type { ApiIndex } from '../shared/types.ts';
import { addIncludes, callsBetween, type Edit, errorCheck, newFunction, placeForFunction } from '../shared/win32.ts';

const index: ApiIndex = {
  functions: {
    CreateFileW: { h: 'windows.h', r: 'HANDLE' }, ReadFile: { h: 'windows.h', r: 'WINBOOL' }, VirtualAlloc: { h: 'windows.h', r: 'LPVOID' },
    CreateToolhelp32Snapshot: { h: 'tlhelp32.h', r: 'HANDLE' }, WSAStartup: { h: 'winsock2.h', r: 'int' }, socket: { h: 'winsock2.h', r: 'SOCKET' },
    getaddrinfo: { h: 'ws2tcpip.h', r: 'int' }, ShellExecuteW: { h: 'shellapi.h', r: 'HINSTANCE' }, CoInitializeEx: { h: 'objbase.h', r: 'HRESULT' },
    RegOpenKeyExW: { h: 'windows.h', r: 'LONG' }, CloseHandle: { h: 'windows.h', r: 'WINBOOL' }, connect: { h: 'winsock2.h', r: 'int' },
  },
  includes: { 'windows.h': ['winuser.h'], 'windows.h+': ['shellapi.h', 'objbase.h'], 'ws2tcpip.h': ['winsock2.h'] },
};
const apply = (text: string, edits: Edit[]) => [...edits].sort((a, b) => b.from - a.from).reduce((t, e) => t.slice(0, e.from) + e.insert + t.slice(e.to), text);
const include = (text: string, names: string[], inherited: string[] = []) => apply(text, addIncludes(text, names, index, inherited, scan(text)).edits);
const check = (body: string, returns = 'int', path = 'a.cpp') => {
  const at = body.indexOf('|');
  const text = `#include <windows.h>\n${returns} f()\n{\n    ${body.replace('|', '')}\n}\n`;
  const found = errorCheck(text, text.indexOf('{') + 6 + at, scan(text), index, path);
  return found && apply(text, found.edits).split('\n').slice(3, -2).join('\n');
};

test('adds the header a function needs, once', () => {
  assert.equal(include('#include <windows.h>\nint main() {}', ['CreateToolhelp32Snapshot']), '#include <windows.h>\n#include <tlhelp32.h>\nint main() {}');
  assert.equal(include('#include <windows.h>\n', ['CreateFile', 'ShellExecute']), '#include <windows.h>\n');
  assert.equal(include('int main() {}', ['CreateFileW']), '#include <windows.h>\n\nint main() {}');
  assert.equal(include('#include <Windows.h>\n', ['CreateFileW']), '#include <Windows.h>\n');
});
test('knows what WIN32_LEAN_AND_MEAN leaves out', () => {
  assert.match(include('#define WIN32_LEAN_AND_MEAN\n#include <windows.h>\n', ['ShellExecuteW']), /windows\.h>\n#include <shellapi\.h>/);
});
test('sockets go in front of windows.h', () => {
  assert.equal(include('#include <windows.h>\n', ['socket']), '#include <winsock2.h>\n#include <windows.h>\n');
  assert.equal(include('#include <winsock2.h>\n#include <windows.h>\n', ['getaddrinfo']), '#include <winsock2.h>\n#include <ws2tcpip.h>\n#include <windows.h>\n');
  assert.equal(include('', ['getaddrinfo']), '#include <winsock2.h>\n#include <ws2tcpip.h>\n#include <windows.h>\n');
});
test('headers of the project count, and own functions do not', () => {
  assert.equal(include('#include "a.h"\n', ['CreateFileW'], ['windows.h']), '#include "a.h"\n');
  assert.equal(include('int connect(int a) { return a; }', ['connect']), 'int connect(int a) { return a; }');
});
test('goes below #pragma once and #define UNICODE', () => {
  assert.equal(include('#pragma once\n\nint f();\n', ['CreateFileW']), '#pragma once\n#include <windows.h>\n\nint f();\n');
});
test('methods and words in strings are not Windows functions', () => {
  const found = (text: string) => callsBetween(mask(text).code, 0, text.length, index);
  assert.deepEqual(found('a.connect(1); b->socket(2); std::connect(3); "ReadFile(1)"; // CloseHandle(h)'), []);
  assert.deepEqual(found('::CreateFile(a); if (!ReadFile (b)) {}'), ['CreateFile', 'ReadFile']);
});

test('writes the check that fits the function', () => {
  assert.equal(check('HANDLE h = CreateFileW(L"a;(", 0);|'), '    HANDLE h = CreateFileW(L"a;(", 0);\n    if (h == INVALID_HANDLE_VALUE) {\n        fwprintf(stderr, L"CreateFileW: %lu\\n", (unsigned long)GetLastError());\n        return -1;\n    }');
  assert.match(check('Read|File(h, 0);', 'bool')!, /if \(!ReadFile\(h, 0\)\) \{\n.*GetLastError.*\n {8}return false;/);
  assert.match(check('void* p = VirtualAlloc(0, 1);|', 'void')!, /if \(p == nullptr\) \{[^}]*return;/);
  assert.match(check('char* p = (char*)VirtualAlloc(0, 1);|', 'HANDLE', 'a.c')!, /if \(p == NULL\) \{[^}]*return NULL;/);
  assert.match(check('CoInitializeEx(0, 0);|', 'HRESULT')!, /HRESULT hr = CoInitializeEx\(0, 0\);\n {4}if \(FAILED\(hr\)\) \{\n.*0x%08lx.*\(unsigned long\)hr\);\n {8}return E_FAIL;/);
  assert.match(check('LONG r = RegOpenKeyExW(k);|')!, /if \(r != ERROR_SUCCESS\) \{\n.*\(unsigned long\)r\)/);
  assert.match(check('SOCKET s = socket(1, 2, 3);|')!, /s == INVALID_SOCKET.*\n.*WSAGetLastError/);
});
test('works on a call over several lines, from any of them', () => {
  assert.match(check('HANDLE h = CreateFileW(\n        L"a",|\n        0);')!, /0\);\n {4}if \(h == INVALID/);
});
test('stays silent when there is nothing to add', () => {
  for (const body of ['HANDLE h = CreateFileW(0);|\n    if (h == INVALID_HANDLE_VALUE) return 1;', 'if (!ReadFile(h)) return 1;|', 'CloseHandle(h);|', 'return ReadFile(h);|', 'int a = 1;|', 'CreateFileW(0);|', 'BOOL a = ReadFile(h) && b;|']) {
    assert.equal(check(body), undefined, body);
  }
});

test('a new function from its name or its whole first line', () => {
  assert.deepEqual(newFunction('Load', 'a.cpp'), { name: 'Load', text: 'void Load()\n{\n    \n}' });
  assert.equal(newFunction('bool Read(const wchar_t* p)', 'a.cpp')!.text, 'bool Read(const wchar_t* p)\n{\n    \n    return {};\n}');
  assert.equal(newFunction('char *Get', 'a.c')!.text, 'char *Get(void)\n{\n    \n    return 0;\n}');
  assert.equal(newFunction('main', 'a.c')!.text, 'int main(void)\n{\n    \n    return 0;\n}');
  assert.equal(newFunction('1a', 'a.c'), undefined);
  assert.equal(newFunction('Load', 'a.cpp', { role: '設定を読む', returns: '成功したか', params: [{ name: 'path', type: 'LPCWSTR' }, { name: '名前', type: 'int' }] })!.text, '// 設定を読む\nvoid Load(LPCWSTR path)\n{\n    \n}');
});
test('new functions go in front of main', () => {
  const text = '#include <a.h>\n\nint main() {}\n';
  const place = placeForFunction(text, scan(text), null);
  assert.equal(apply(text, [{ ...place, insert: place.insert.replace('$', 'void f() {}') }]), '#include <a.h>\n\nvoid f() {}\n\nint main() {}\n');
});
