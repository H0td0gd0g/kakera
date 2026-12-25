/** What the editor knows about calling Windows functions: which header they need and how they fail. */
import { closing, isC, type Item, mask, type Scan } from './scan.ts';
import type { Api, ApiIndex } from './types.ts';

export interface Edit {
  from: number;
  to: number;
  insert: string;
}

/** `CreateFile` is a macro for `CreateFileW` or `CreateFileA`. */
export function findApi(index: ApiIndex, name: string): { name: string; api: Api } | undefined {
  for (const full of [name, `${name}W`]) if (Object.hasOwn(index.functions, full)) return { name: full, api: index.functions[full] };
  return undefined;
}

/** Windows functions called between two places of the text. */
export function callsBetween(code: string, from: number, to: number, index: ApiIndex): string[] {
  const names = new Set<string>();
  for (const match of code.slice(from, to).matchAll(/(\.|->|::|\$)?\s*\b([A-Za-z_]\w*)\s*\(/g)) {
    const before = code.slice(0, from + match.index).trimEnd();
    if (match[1] && !(match[1] === '::' && !/[\w>]$/.test(before))) continue;
    if (findApi(index, match[2])) names.add(match[2]);
  }
  return [...names];
}

const BEFORE_WINDOWS = new Set(['winsock2.h', 'ws2tcpip.h', 'mswsock.h', 'ws2spi.h']);

function includesOf(text: string, inherited: string[]) {
  const own = mask(text).directives.flatMap((d) => {
    const line = text.slice(d.from, d.to);
    const name = d.name === 'include' && /[<"]([^>"]+)[>"]/.exec(line)?.[1];
    return name ? [{ name: name.toLowerCase(), from: d.from, to: d.to }] : [];
  });
  return { own, all: new Set([...own.map((x) => x.name), ...inherited]) };
}

/** Adds the headers these functions need, unless something already brings them along. */
export function addIncludes(text: string, functions: string[], index: ApiIndex, inherited: string[], found: Scan): { edits: Edit[]; added: string[] } {
  const { own, all } = includesOf(text, inherited);
  const lean = /^[ \t]*#[ \t]*define[ \t]+WIN32_LEAN_AND_MEAN\b/m.test(text);
  const reached = new Set(all);
  for (const name of all) for (const more of index.includes[name === 'windows.h' && !lean ? 'windows.h+' : name] ?? []) reached.add(more);
  const defined = new Set(found.items.filter((x) => x.kind === 'function' || x.kind === 'type').map((x) => x.name));
  const wanted: string[] = [];
  for (const name of functions) {
    const api = findApi(index, name);
    if (!api || defined.has(name) || defined.has(api.name) || reached.has(api.api.h) || wanted.includes(api.api.h)) continue;
    wanted.push(api.api.h);
  }
  if (!wanted.length) return { edits: [], added: [] };
  // Everything else is built on windows.h.
  if (!reached.has('windows.h') && !wanted.includes('windows.h')) wanted.push('windows.h');
  if (wanted.includes('ws2tcpip.h') && !reached.has('winsock2.h') && !wanted.includes('winsock2.h')) wanted.push('winsock2.h');
  const rank = (h: string) => (h === 'winsock2.h' ? 0 : BEFORE_WINDOWS.has(h) ? 1 : h === 'windows.h' ? 2 : 3);
  wanted.sort((a, b) => rank(a) - rank(b));

  const windows = own.find((x) => x.name === 'windows.h');
  const sockets = own.filter((x) => BEFORE_WINDOWS.has(x.name)).at(-1);
  // Not inside `#if … #endif`: the end of the header lines that come before any code.
  const codeAt = found.items.find((x) => x.kind !== 'header')?.from ?? Infinity;
  const last = own.filter((x) => x.from < codeAt).at(-1);
  const early = wanted.filter((h) => rank(h) < 2);
  const late = wanted.filter((h) => rank(h) >= 2);
  const lines = (names: string[]) => names.map((h) => `#include <${h}>`).join('\n');
  const edits: Edit[] = [];
  const after = (at: { to: number }, names: string[]) => edits.push({ from: at.to, to: at.to, insert: `\n${lines(names)}` });
  const top = () => {
    const first = found.items.find((x) => /^#/.test(text.slice(x.from).trimStart()) && x.kind === 'header');
    // Below `#pragma once`, an include guard and `#define UNICODE`.
    const settings = found.items.filter((x) => x.kind === 'header' && x.to < Math.min(codeAt, own[0]?.from ?? Infinity) && /^\s*#\s*(?:define|pragma\s+once|ifndef)/.test(text.slice(x.from, x.to).replace(/^(?:\s*\/\/[^\n]*\n|\s*\/\*[\s\S]*?\*\/)*/, '')));
    return first && settings.length ? settings.at(-1)! : undefined;
  };
  const atTop = (names: string[]) => {
    const anchor = top();
    if (anchor) after(anchor, names);
    else edits.push({ from: 0, to: 0, insert: `${lines(names)}\n${text && !/^\s*\n|^\s*#/.test(text) ? '\n' : ''}` });
  };
  if (!last) {
    atTop([...early, ...late]);
    return { edits, added: wanted };
  }
  if (early.length) {
    if (sockets) after(sockets, early);
    else if (windows) edits.push({ from: windows.from, to: windows.from, insert: `${lines(early)}\n` });
    else late.unshift(...early);
  }
  if (late.length) after(last, late);
  return { edits: edits.sort((a, b) => a.from - b.from), added: wanted };
}

/* ---- Checking for errors ---- */

/** HANDLE functions that answer INVALID_HANDLE_VALUE; the others answer NULL. */
const INVALID_HANDLE = /^(?:CreateFile|FindFirstFile|FindFirstStream|FindFirstChangeNotification|FindFirstVolume|FindFirstVolumeMountPoint|FindFirstFileName|CreateToolhelp32Snapshot|CreateNamedPipe|CreateConsoleScreenBuffer|GetStdHandle|SetupDiGetClassDevs|SetupDiCreateDeviceInfoList|IcmpCreateFile|OpenPrinter2|CreateMailslot|ReOpenFile|CreateFile2)/;
const DWORD_FAILURE: [RegExp, string][] = [
  [/^(?:WaitFor(?:Single|Multiple)Objects?|SignalObjectAndWait|MsgWaitForMultipleObjects)/, 'WAIT_FAILED'],
  [/^GetFileAttributes[AW]?$/, 'INVALID_FILE_ATTRIBUTES'],
  [/^SetFilePointer$/, 'INVALID_SET_FILE_POINTER'],
  [/^GetFileSize$/, 'INVALID_FILE_SIZE'],
  [/^(?:SuspendThread|ResumeThread)$/, '(DWORD)-1'],
  [/^Tls(?:Alloc)$/, 'TLS_OUT_OF_INDEXES'],
  [/^(?:GetModuleFileName|GetTempPath|GetCurrentDirectory|GetFullPathName|GetEnvironmentVariable|SearchPath|GetWindowsDirectory|GetSystemDirectory|FormatMessage|GetProcessId|ExpandEnvironmentStrings|GetFinalPathNameByHandle|GetLogicalDrives|QueryDosDevice|GetModuleFileNameEx|GetModuleBaseName|GetMappedFileName)/, '0'],
];
/** These return the error itself, or 0. */
const RETURNS_ERROR = /^(?:Reg[A-Z]|Net[A-Z]|SetEntriesInAcl|[GS]etNamedSecurityInfo|[GS]etSecurityInfo|Get(?:Adapters|Ip|Tcp|Udp|Extended|Best|If|Per|Network)\w*(?:Info|Addresses|Table2?|Entry2?|Params|Interface|Route)|Dns(?:Query|Record)|WNet|Pdh|Rpc|Uuid|Power|Cred?UI|Msi|StartTrace|ControlTrace|EnableTrace|IcmpParse|FwpmE)/;
/** Failing is normal, or there is nothing to do about it. */
const NOT_WORTH_IT = /^(?:ShowWindow|ShowWindowAsync|TranslateMessage|IsWindow|Is[A-Z]|PeekMessage|GetMessage|BeginPaint|EndPaint|InvalidateRect|UpdateWindow|DestroyWindow|CloseHandle|FindClose|GetLastError|GetTickCount|Sleep|GetCurrent|DefWindowProc|HeapDestroy|EqualSid|Process32Next|Thread32Next|Module32Next|FindNextFile|ReleaseMutex|SwitchToThread|PathIs|PathFile|PathMatch|QueryPerformance|TextOut|KillTimer|HasOverlappedIoCompleted|InSendMessage|GetAsyncKeyState|MessageBeep|EnableWindow|SetForegroundWindow|TranslateAccelerator|Wow64)/;

interface Failure {
  test: (value: string) => string;
  /** An expression for the error number, given the value. */
  error: (value: string) => string;
}

export function failureOf(name: string, returns: string): Failure | undefined {
  if (NOT_WORTH_IT.test(name)) return undefined;
  const last = () => 'GetLastError()';
  const type = returns.replace(/\bconst\b/g, '').trim();
  if (/^(?:HRESULT)$/.test(type)) return { test: (v) => `FAILED(${v})`, error: (v) => v };
  if (/^NTSTATUS$/.test(type)) return { test: (v) => `${v} < 0`, error: (v) => v };
  if (name === 'socket' || /^WSASocket|^accept$|^WSAAccept$/.test(name)) return { test: (v) => `${v} == INVALID_SOCKET`, error: () => 'WSAGetLastError()' };
  if (/^(?:getaddrinfo|GetAddrInfoW|WSAStartup)$/.test(name)) return { test: (v) => `${v} != 0`, error: (v) => v };
  if (type === 'int' && /^(?:bind|listen|connect|send|recv|sendto|recvfrom|select|setsockopt|getsockopt|ioctlsocket|shutdown|closesocket|getsockname|getpeername|WSA(?!GetLastError)\w+)$/.test(name)) {
    return { test: (v) => `${v} == SOCKET_ERROR`, error: () => 'WSAGetLastError()' };
  }
  if (/^(?:BOOL|WINBOOL|BOOLEAN)$/.test(type)) return { test: (v) => `!${v}`, error: last };
  if (type === 'HANDLE' && INVALID_HANDLE.test(name)) return { test: (v) => `${v} == INVALID_HANDLE_VALUE`, error: last };
  if (/^HDEVINFO$/.test(type)) return { test: (v) => `${v} == INVALID_HANDLE_VALUE`, error: last };
  if (RETURNS_ERROR.test(name) && /^(?:LSTATUS|LONG|DWORD|ULONG|NET_API_STATUS|RPC_STATUS|NETIOAPI_API|ERROR_CODE|PDH_STATUS|DNS_STATUS|UINT|int)$/.test(type)) return { test: (v) => `${v} != ERROR_SUCCESS`, error: (v) => v };
  if (type === 'LSTATUS') return { test: (v) => `${v} != ERROR_SUCCESS`, error: (v) => v };
  if (/^(?:DWORD|UINT|ULONG)$/.test(type)) {
    const value = DWORD_FAILURE.find(([names]) => names.test(name))?.[1];
    return value === undefined ? undefined : { test: (v) => `${v} == ${value}`, error: last };
  }
  if (/^(?:ATOM)$/.test(type)) return { test: (v) => `${v} == 0`, error: last };
  if (/^H[A-Z]+$|^(?:SC|BCRYPT|NCRYPT)_\w*HANDLE$|^HINTERNET$|\*$|^(?:LP|P)[A-Z]\w*$|^FARPROC$/.test(type)) return { test: (v) => `${v} == NULL`, error: last };
  return undefined;
}

/** What the surrounding function should return when it gives up. */
function giveUp(item: Item | undefined, c: boolean): string {
  const type = item?.returns?.replace(/\bconst\b/g, '').trim() ?? '';
  if (!item || type === 'void' || (!type && !/main$/i.test(item.name))) return 'return;';
  if (/^(?:w?main|w?WinMain|_t\w+)$/.test(item.name)) return 'return 1;';
  if (type === 'bool') return 'return false;';
  if (/^(?:BOOL|BOOLEAN|WINBOOL)$/.test(type)) return 'return FALSE;';
  if (type === 'HRESULT') return 'return E_FAIL;';
  if (/\*$|^H[A-Z]+$|^LP|^P[A-Z]+$/.test(type)) return c ? 'return NULL;' : 'return nullptr;';
  if (/^(?:int|DWORD|UINT|LONG|ULONG|size_t|unsigned|long|LRESULT|INT_PTR|SIZE_T)$/.test(type)) return type === 'int' ? 'return -1;' : 'return 0;';
  return c ? 'return 0;' : 'return {};';
}

interface Statement {
  from: number;
  to: number;
  name: string;
  call: number;
  callEnd: number;
  /** The variable that receives the result, if any. */
  target: string | null;
}

/** The statement around `at`, if it is a plain call of a Windows function. */
function statementAt(code: string, at: number, body: Item, index: ApiIndex): Statement | undefined {
  // Back to where the statement starts, over closed brackets.
  let from = at;
  let depth = 0;
  for (; from > (body.body ?? body.from) + 1; from--) {
    const c = code[from - 1];
    if (c === ')' || c === ']') depth++;
    else if (c === '(' || c === '[') depth = Math.max(0, depth - 1);
    else if ((c === ';' || c === '{' || c === '}') && depth === 0) break;
  }
  while (/\s/.test(code[from] ?? '')) from++;
  // A label or `case X:` in front is not part of it.
  const label = /^(?:case\b[^:;(]*|default\s*|\w+\s*):(?!:)\s*/.exec(code.slice(from, from + 300));
  if (label) from += label[0].length;
  const match = /^(?:([\w:<>,\s*&]*?[\s*&])??(\w+(?:(?:\.|->)\w+)*)\s*=\s*)?(?:(?:\([\w\s*]+\)|(?:static|reinterpret)_cast<[\w\s*]+>\s*\()\s*)?(?:::)?(\w+)\s*\(/.exec(code.slice(from, body.to));
  if (!match || !findApi(index, match[3]) || /\breturn\b/.test(match[1] ?? '')) return undefined;
  const open = from + match[0].length - 1;
  const callEnd = closing(code, open);
  if (callEnd < 0) return undefined;
  const tail = /^[\s)]*;/.exec(code.slice(callEnd + 1));
  if (!tail) return undefined;
  const call = open - /(\w+)\s*\($/.exec(match[0])![0].length + 1;
  return { from, to: callEnd + 1 + tail[0].length, name: match[3], call, callEnd: callEnd + 1, target: match[2] ?? null };
}

export interface Check {
  name: string;
  edits: Edit[];
  /** Where the cursor goes. */
  cursor: number;
}

/** Writes the error check for the Windows call at `at`, or nothing if there is one or none is needed. */
export function errorCheck(text: string, at: number, found: Scan, index: ApiIndex, path: string): Check | undefined {
  const body = found.items.find((x) => x.kind === 'function' && x.body !== undefined && at > x.body && at <= x.to);
  if (!body) return undefined;
  const { code } = mask(text);
  // The cursor may rest behind the semicolon or in front of the line.
  const line = { from: text.lastIndexOf('\n', at - 1) + 1, to: (text.indexOf('\n', at) + 1 || text.length + 1) - 1 };
  const before = code.slice(line.from, at);
  let place = at;
  if (/;\s*$/.test(before)) place = line.from + before.lastIndexOf(';');
  else if (!before.trim()) place = line.from + code.slice(line.from, line.to).search(/\S|$/);
  const s = statementAt(code, place, body, index);
  if (!s || s.from < body.body!) return undefined;
  const { name, api } = findApi(index, s.name)!;
  const failure = failureOf(name, api.r);
  if (!failure) return undefined;

  const indent = /^[ \t]*/.exec(text.slice(text.lastIndexOf('\n', s.from - 1) + 1))![0];
  const step = /^\t/m.test(text.slice(body.from, body.to)) ? '\t' : '    ';
  const c = isC(path);
  const handle = (value: string) => {
    const error = failure.error(value);
    const hex = /^(?:HRESULT|NTSTATUS)$/.test(api.r);
    const line = `fwprintf(stderr, L"${s.name}: ${hex ? '0x%08lx' : '%lu'}\\n", (unsigned long)${error});`;
    return `{\n${indent}${step}${line}\n${indent}${step}${giveUp(body, c)}\n${indent}}`;
  };
  if (s.target) {
    // Already checked: the next statement looks at the variable.
    const next = code.slice(s.to, body.to).trimStart();
    const word = new RegExp(`(?<![\\w.])${s.target.replace(/[.>]/g, '\\$&')}(?!\\w)`);
    const condition = /^if\s*\(/.test(next) ? next.slice(0, closing(next, next.indexOf('(')) + 1) : '';
    if (word.test(condition) || /^if\s*\([^{;]*GetLastError/.test(next)) return undefined;
    const insert = `\n${indent}if (${failure.test(s.target).replace(/\bNULL\b/, c ? 'NULL' : 'nullptr')}) ${handle(s.target)}`;
    return { name: s.name, edits: [{ from: s.to, to: s.to, insert }], cursor: s.to + insert.length };
  }
  const call = text.slice(s.call, s.callEnd);
  const usesValue = failure.error('?') === '?';
  // A handle nobody keeps is a mistake that a check would only hide.
  if (/ == (?:NULL|INVALID_HANDLE_VALUE|INVALID_SOCKET)$/.test(failure.test('?'))) return undefined;
  let insert: string;
  if (usesValue) {
    const taken = new Set(code.slice(body.from, body.to).match(/\w+/g));
    const base = api.r === 'HRESULT' ? 'hr' : 'status';
    let variable = base;
    for (let k = 2; taken.has(variable); k++) variable = `${base}${k}`;
    insert = `${api.r} ${variable} = ${call};\n${indent}if (${failure.test(variable)}) ${handle(variable)}`;
  } else insert = `if (${failure.test(call)}) ${handle(call)}`;
  return { name: s.name, edits: [{ from: s.from, to: s.to, insert }], cursor: s.from + insert.length };
}

/** `fwprintf` needs its own header. */
export function addStdio(text: string, inherited: string[], path: string): Edit[] {
  const { own, all } = includesOf(text, inherited);
  if (['stdio.h', 'cstdio', 'iostream'].some((h) => all.has(h))) return [];
  const line = isC(path) ? '#include <stdio.h>' : '#include <cstdio>';
  const last = own.at(-1);
  return [last ? { from: last.to, to: last.to, insert: `\n${line}` } : { from: 0, to: 0, insert: `${line}\n` }];
}

/* ---- New functions ---- */

const TYPE = /^(?:(?:const|unsigned|signed|struct|enum)\s+)*[A-Za-z_][\w:]*(?:<[\w:<>,\s*&]*>)?(?:\s*const)?[\s*&]*$/;

/** What may be typed as a new function: `Name`, or everything such as `bool Read(const wchar_t* path)`. */
export function newFunction(typed: string, path: string, extra?: { role?: string; returns?: string; params?: { name: string; type: string }[] }): { name: string; text: string } | undefined {
  const written = /^\s*(?:(.*?[\s*&]))??(~?[A-Za-z_]\w*(?:::~?\w+)*)\s*(?:\((.*)\)\s*)?;?\s*$/.exec(typed);
  if (!written) return undefined;
  const given = written[1]?.trim();
  const returns = given || (extra?.returns && TYPE.test(extra.returns.trim()) ? extra.returns.trim() : /^w?main$/.test(written[2]) ? 'int' : 'void');
  const params =
    written[3]?.trim() ||
    (extra?.params ?? [])
      .filter((p) => TYPE.test(p.type.trim()) && /^[A-Za-z_]\w*$/.test(p.name.trim()))
      .map((p) => `${p.type.trim()}${/[*&]$/.test(p.type.trim()) ? '' : ' '}${p.name.trim()}`)
      .join(', ');
  const role = extra?.role?.trim() ? `${extra.role.trim().split('\n').map((l) => `// ${l}`.trimEnd()).join('\n')}\n` : '';
  const value = returns === 'void' || /\bvoid\s*$/.test(returns) ? '    \n' : isC(path) || /^(?:int|BOOL|DWORD)$/.test(returns) ? '    \n    return 0;\n' : '    \n    return {};\n';
  return { name: written[2], text: `${role}${returns}${/[*&]$/.test(returns) ? '' : ' '}${written[2]}(${params || (isC(path) ? 'void' : '')})\n{\n${value}}` };
}

/** New functions go in front of the one that will call them, so that no prototype is needed. */
export function placeForFunction(text: string, found: Scan, current: string | null): Edit & { at: number } {
  const functions = found.items.filter((x) => x.kind === 'function');
  const before = functions.find((x) => x.name === current) ?? functions.find((x) => /main$/i.test(x.name));
  if (before) return { from: before.from, to: before.from, insert: '$\n\n', at: before.from };
  const end = text.trimEnd().length;
  return { from: end, to: text.length, insert: `${end ? '\n\n' : ''}$\n`, at: end + (end ? 2 : 0) };
}
