/**
 * Learns from the installed MinGW which header declares each Windows function, what it returns and
 * which library it is in. Nothing is downloaded, and it always matches what the compiler will see.
 */
import { readdir, stat } from 'node:fs/promises';
import { cpus } from 'node:os';
import { join } from 'node:path';
import type { ApiIndex, Arch } from '../shared/types.ts';
import { AppError, CACHE, pool, readJson, run, writeSafely } from './util.ts';

export const PREFIX: Record<Arch, string> = { x64: 'x86_64-w64-mingw32', x86: 'i686-w64-mingw32' };
export const JOBS = Math.max(2, Math.floor(cpus().length / 2));
const VERSION = 3;

/** In the order they are asked: the first one that declares a function is the one to include. */
const HEADERS = `windows winsock2 ws2tcpip mswsock shellapi mmsystem commdlg commctrl bcrypt ncrypt wincrypt winsvc winspool imm
objbase ole2 oleauto shlobj shlwapi knownfolders rpc winscard winefs lzexpand ddeml nb30 winperf stralign
tlhelp32 psapi dbghelp imagehlp winternl ntstatus ntsecapi sddl aclapi accctrl authz wintrust softpub mscat cryptuiapi dpapi
wininet winhttp urlmon iphlpapi icmpapi netioapi windns winldap lm dsgetdc ntdsapi fwpmu http mstcpip ws2spi
wtsapi32 userenv setupapi cfgmgr32 newdev powrprof powerbase evntrace evntprov evntcons tdh winevt pdh perflib
uxtheme dwmapi windowsx richedit gdiplus wincodec d2d1 dwrite d3d11 d3d9 dxgi dinput xinput dsound mmdeviceapi audioclient mfapi mfidl vfw
winuser winver processthreadsapi memoryapi fileapi handleapi heapapi synchapi libloaderapi securitybaseapi processenv
rasapi32 ras tapi winbio hidsdi winusb bluetoothapis wlanapi wincred credssp sspi secext schannel activeds iads taskschd wbemidl
restartmanager msi msiquery fci fdi compressapi delayimp intrin tchar strsafe pathcch virtdisk ktmw32 clfsw32 fltuser mscoree
highlevelmonitorconfigurationapi physicalmonitorenumerationapi lowlevelmonitorconfigurationapi shellscalingapi winnetwk winreg wincon winnls wingdi winbase avrt magnification`
  .split(/\s+/)
  .map((name) => `${name}.h`);

/** Libraries whose functions are preferred when several have the same one. */
const LIBS = `kernel32 user32 gdi32 advapi32 shell32 ole32 oleaut32 ws2_32 mswsock comctl32 comdlg32 shlwapi winmm crypt32 bcrypt ncrypt wintrust
psapi dbghelp imagehlp version iphlpapi wininet winhttp urlmon dnsapi wldap32 netapi32 secur32 wtsapi32 userenv setupapi cfgmgr32 powrprof
rpcrt4 imm32 msimg32 uxtheme dwmapi gdiplus winspool mpr winscard credui wevtapi tdh pdh uuid ntdll`.split(/\s+/);
/** The compiler links these by itself. */
const ALWAYS = new Set(['kernel32', 'user32', 'advapi32', 'shell32', 'mingw32', 'mingwex', 'msvcrt', 'ucrt', 'moldname', 'gcc', 'gcc_eh', 'stdc++']);
const SKIP = /^lib(?:api-ms|ext-ms|msvc|ucrt|crtdll|vcruntime|windowsapp|mincore|onecore|mingw|moldname|gmon|pthread|winpthread|m\.a|kernel32\.|d3dcompiler_\d|d3dx|xinput\d|xaudio|x3daudio|xapofx)/;

let index: Promise<ApiIndex> | undefined;
let symbols: Promise<Map<string, string>> | undefined;

async function stamp(): Promise<string> {
  let version;
  try {
    version = await run(`${PREFIX.x64}-g++`, ['-dumpfullversion', '-dumpversion']);
  } catch {
    throw new AppError('NO_MINGW');
  }
  const include = await stat(`/usr/${PREFIX.x64}/include/windows.h`).catch(() => undefined);
  return `${VERSION}-${version.out.trim()}-${include?.mtimeMs ?? 0}`;
}

async function cached<T>(name: string, make: () => Promise<T>): Promise<T> {
  const path = join(CACHE, name);
  const now = await stamp();
  const old = await readJson<{ stamp: string; data: T } | null>(path, null);
  if (old?.stamp === now) return old.data;
  const data = await make();
  await writeSafely(path, JSON.stringify({ stamp: now, data }));
  return data;
}

export const apiIndex = () => (index ??= cached('api.json', readHeaders).catch((e) => ((index = undefined), Promise.reject(e))));
export const libraryOf = () =>
  (symbols ??= cached('libraries.json', readLibraries).then(
    (data) => new Map(Object.entries(data)),
    (e) => ((symbols = undefined), Promise.reject(e)),
  ));

const ATTRIBUTES = /__attribute__\s*\(\([^()]*(?:\([^()]*\)[^()]*)*\)\)|__declspec\s*\([^()]*\)|\b(?:extern|inline|__inline__|static)\b/g;
const DECLARATION = /^([\w\s*]*[\s*])(\w+) ?\([^{}]*$/;

async function readHeaders(): Promise<ApiIndex> {
  const functions: ApiIndex['functions'] = Object.create(null);
  const includes: ApiIndex['includes'] = {};
  const known = new Set(HEADERS);
  const results = await pool(HEADERS, JOBS, async (header) => {
    // Kept lean, because many programs define that; the fuller windows.h is noted below.
    const first = /^(?:winsock2|ws2tcpip|mswsock|ws2spi)/.test(header) ? '#include <winsock2.h>\n' : '';
    const input = `#define WIN32_LEAN_AND_MEAN\n#define UNICODE\n${first}#include <windows.h>\n#include <${header}>\n`;
    const { out, code } = await run(`${PREFIX.x64}-gcc`, ['-E', '-x', 'c', '-'], { input });
    return { header, out: code === 0 ? out : '' };
  });
  const full = await run(`${PREFIX.x64}-gcc`, ['-E', '-x', 'c', '-'], { input: '#include <windows.h>\n' });
  for (const { header, out } of [...results, { header: '', out: full.out }]) {
    if (!out) continue;
    const reached = new Set<string>();
    let statement = '';
    let system = false;
    for (const line of out.split('\n')) {
      if (line[0] === '#') {
        const file = /^# \d+ "([^"]*)"/.exec(line)?.[1] ?? '';
        const name = file.slice(file.lastIndexOf('/') + 1).toLowerCase();
        system = file.includes('mingw');
        if (known.has(name)) reached.add(name);
        continue;
      }
      if (!header || !system) continue;
      statement += `${line} `;
      if (!/[;{}]\s*$/.test(line)) {
        if (statement.length > 20000) statement = '';
        continue;
      }
      if (/__stdcall__|dllimport/.test(statement) && !/^\s*typedef\b/.test(statement)) {
        const plain = statement.replace(ATTRIBUTES, ' ').replace(/;\s*$/, '').replace(/\s+/g, ' ').trim();
        const found = DECLARATION.exec(plain.slice(0, plain.indexOf('(') + 1));
        // Names of the C library start in lower case; the ones of sockets do too, but they are __stdcall.
        if (found && !functions[found[2]] && (/^[A-Z]/.test(found[2]) || /__stdcall__/.test(statement))) {
          functions[found[2]] = { h: header, r: found[1].trim() };
          // psapi.h renames its functions to the ones of kernel32 with a macro.
          if (found[2].startsWith('K32')) functions[found[2].slice(3)] ??= { h: 'psapi.h', r: found[1].trim() };
        }
      }
      statement = '';
    }
    includes[header || 'windows.h+'] = [...reached].filter((name) => name !== header);
  }
  // The first include of every sample was windows.h, so that is not something the header brings along.
  for (const header of Object.keys(includes)) {
    if (header === 'windows.h' || header === 'windows.h+') continue;
    includes[header] = includes[header].filter((name) => name !== 'windows.h' && !includes['windows.h'].includes(name));
  }
  return { functions, includes };
}

async function readLibraries(): Promise<Record<string, string>> {
  const dir = `/usr/${PREFIX.x64}/lib`;
  const rank = new Map(LIBS.map((name, k) => [name, k]));
  const files = (await readdir(dir)).filter((f) => /^lib.*\.a$/.test(f) && !f.endsWith('.dll.a') && (f === 'libkernel32.a' || !SKIP.test(f)));
  const libs = files.map((f) => f.slice(3, -2)).sort((a, b) => (rank.get(a) ?? 999) - (rank.get(b) ?? 999) || a.length - b.length || (a < b ? -1 : 1));
  const result: Record<string, string> = Object.create(null);
  const lists = await pool(libs, JOBS, async (lib) => (await run(`${PREFIX.x64}-nm`, ['--defined-only', join(dir, `lib${lib}.a`)])).out);
  lists.forEach((out, k) => {
    for (const line of out.split('\n')) {
      const name = / [TIRD] (\w+)$/.exec(line)?.[1];
      if (name) result[name] ??= libs[k];
    }
  });
  return result;
}

/** The libraries that define what the object files still need. */
export async function neededLibraries(objects: string[], arch: Arch): Promise<string[]> {
  const { out } = await run(`${PREFIX[arch]}-nm`, ['-u', ...objects]);
  const table = await libraryOf();
  const libs = new Set<string>();
  for (const line of out.split('\n')) {
    const name = /^\s+U (\S+)$/.exec(line)?.[1];
    if (!name) continue;
    const plain = arch === 'x86' ? name.replace(/^__imp__/, '__imp_').replace(/^_(?!_imp)/, '').replace(/@\d+$/, '') : name;
    const lib = table.get(plain) ?? table.get(plain.replace(/^__imp_/, ''));
    if (lib && !ALWAYS.has(lib)) libs.add(lib);
  }
  return [...libs].sort();
}
