import { execFile } from 'node:child_process';
import { type FSWatcher, watch } from 'node:fs';
import { mkdir, readdir, readFile, realpath, rename, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { isCode } from '../shared/scan.ts';
import type { FileInfo, OpenedFile } from '../shared/types.ts';
import { AppError, run, writeSafely } from './util.ts';

const MAX_FILES = 1500;
const MAX_FOLDERS = 400;
const MAX_SIZE = 4 * 1024 * 1024;
const SKIP = /^(?:\..*|build|node_modules|cmake-build-.*|__pycache__)$/;
const SHOWN = /\.(?:c|cc|cpp|cxx|h|hh|hpp|hxx|inl|rc|def|manifest|txt|md|json|asm|s)$/i;
/** Headers of the compiler may be read, never written. */
const LIBRARY_HEADERS = ['/usr/share/mingw-w64/', '/usr/x86_64-w64-mingw32/', '/usr/i686-w64-mingw32/', '/usr/lib/gcc/'];

export async function list(root: string): Promise<{ files: FileInfo[]; folders: string[]; truncated: boolean }> {
  const files: FileInfo[] = [];
  const folders = [root];
  let truncated = false;
  for (let k = 0; k < folders.length; k++) {
    const entries = await readdir(folders[k], { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (SKIP.test(entry.name)) continue;
      const path = join(folders[k], entry.name);
      if (entry.isDirectory()) {
        if (folders.length < MAX_FOLDERS) folders.push(path);
        else truncated = true;
      } else if (SHOWN.test(entry.name) && !(k === 0 && entry.name === 'kakera.json')) {
        if (files.length >= MAX_FILES) truncated = true;
        else {
          const info = await stat(path).catch(() => undefined);
          if (info?.isFile()) files.push({ path: relative(root, path), mtime: info.mtimeMs });
        }
      }
    }
  }
  files.sort((a, b) => depth(a.path) - depth(b.path) || a.path.localeCompare(b.path));
  return { files, folders, truncated };
}
const depth = (path: string) => path.split(sep).length;

/** Calls `changed` soon after something in these folders changed. */
export function watchFolders(folders: string[], changed: () => void): () => void {
  let timer: NodeJS.Timeout | undefined;
  const watchers: FSWatcher[] = [];
  for (const folder of folders) {
    try {
      const watcher = watch(folder, (_, name) => {
        if (name?.startsWith('.kakera-')) return;
        clearTimeout(timer);
        timer = setTimeout(changed, 150);
      });
      watcher.on('error', () => watcher.close());
      watchers.push(watcher);
    } catch {
      // Gone already, or out of watches: the list is still read again on the next change elsewhere.
    }
  }
  return () => {
    clearTimeout(timer);
    for (const watcher of watchers) watcher.close();
  };
}

/** The absolute path of something inside the folder. Links that lead out of it are refused. */
export async function inside(root: string, path: string): Promise<string> {
  const full = resolve(root, path);
  const top = await realpath(root);
  let existing = full;
  let rest = '';
  for (;;) {
    try {
      existing = await realpath(existing);
      break;
    } catch {
      if (dirname(existing) === existing) throw new AppError('OUTSIDE');
      rest = join(basename(existing), rest);
      existing = dirname(existing);
    }
  }
  const real = join(existing, rest);
  if (!path || isAbsolute(path) || !(real + sep).startsWith(top + sep) || real === top) throw new AppError('OUTSIDE');
  return real.endsWith(sep) ? real.slice(0, -1) : real;
}

const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

async function decode(data: Buffer): Promise<{ text: string; encoding: string }> {
  if (data[0] === 0xff && data[1] === 0xfe) return { text: data.subarray(2).toString('utf16le'), encoding: 'utf-16le' };
  try {
    const text = utf8.decode(data);
    if (text.includes('\0')) throw new AppError('BINARY');
    return text.startsWith('\ufeff') ? { text: text.slice(1), encoding: 'utf-8-bom' } : { text, encoding: 'utf-8' };
  } catch (error) {
    if (error instanceof AppError) throw error;
  }
  if (data.includes(0)) throw new AppError('BINARY');
  const { code, out } = await run('iconv', ['-f', 'CP932', '-t', 'UTF-8'], { input: data });
  if (code === 0 && (await encode(out, 'cp932').catch(() => undefined))?.equals(data)) return { text: out, encoding: 'cp932' };
  return { text: data.toString('latin1'), encoding: 'unknown' };
}

async function encode(text: string, encoding: string): Promise<Buffer> {
  if (encoding === 'utf-8') return Buffer.from(text);
  if (encoding === 'utf-8-bom') return Buffer.from(`\ufeff${text}`);
  if (encoding === 'utf-16le') return Buffer.from(`\ufeff${text}`, 'utf16le');
  if (encoding !== 'cp932') throw new AppError('READ_ONLY');
  return new Promise((done, fail) => {
    const child = execFile('iconv', ['-f', 'UTF-8', '-t', 'CP932'], { encoding: 'buffer', maxBuffer: MAX_SIZE * 4 }, (error, out) =>
      error ? fail(new AppError('CANNOT_ENCODE')) : done(out),
    );
    child.stdin?.on('error', () => {});
    child.stdin?.end(text);
  });
}

/** Line ends are kept as they are: `mixed` ones stay inside the text. */
function endOfLine(text: string): string {
  const crlf = text.match(/\r\n/g)?.length ?? 0;
  const lf = (text.match(/\n/g)?.length ?? 0) - crlf;
  const cr = (text.match(/\r/g)?.length ?? 0) - crlf;
  if (cr || (crlf && lf)) return 'mixed';
  return crlf ? 'crlf' : 'lf';
}

/** `includes`: the user's own folders for headers, which may be outside and are then only read. */
export async function open(root: string, path: string, includes: string[] = []): Promise<OpenedFile> {
  const library = isAbsolute(path) && [...LIBRARY_HEADERS, ...includes.map((dir) => join(dir, sep))].some((dir) => resolve(path).startsWith(dir));
  const full = library ? resolve(path) : await inside(root, path);
  const info = await stat(full).catch(() => undefined);
  if (!info?.isFile()) throw new AppError('NOT_FOUND', path);
  if (info.size > MAX_SIZE) throw new AppError('TOO_LARGE', path);
  const { text, encoding } = await decode(await readFile(full));
  const eol = endOfLine(text);
  return {
    path,
    text: eol === 'crlf' ? text.replaceAll('\r\n', '\n') : text,
    mtime: info.mtimeMs,
    encoding,
    eol,
    readOnly: library || encoding === 'unknown',
    inherited: library || !isCode(path) ? [] : await inherited(root, full, text, includes),
  };
}

/** System headers that reach this file through the project's own headers. */
export async function inherited(root: string, full: string, text: string, includes: string[] = []): Promise<string[]> {
  const system = new Set<string>();
  const seen = new Set([full]);
  const visit = async (path: string, content: string, own: boolean) => {
    for (const [, quote, name] of content.matchAll(/^[ \t]*#[ \t]*include[ \t]*([<"])([^>"\n]+)[>"]/gm)) {
      const local = quote === '"' ? [resolve(dirname(path), name), resolve(root, name)] : [];
      const found = await firstText([...local, ...includes.map((dir) => resolve(dir, name))]);
      if (found && !seen.has(found.path)) {
        seen.add(found.path);
        await visit(found.path, found.text, false);
      } else if (!found && !own) system.add(name.toLowerCase());
    }
  };
  await visit(full, text, true);
  return [...system];
}
async function firstText(paths: string[]) {
  for (const path of paths) {
    const text = await readFile(path, 'latin1').catch(() => undefined);
    if (text !== undefined) return { path, text };
  }
  return undefined;
}

export async function save(root: string, path: string, text: string, mtime: number | null, encoding: string, eol: string): Promise<number> {
  const full = await inside(root, path);
  const now = await stat(full).catch(() => undefined);
  if (mtime !== null ? now?.mtimeMs !== mtime : now) throw new AppError(now ? 'CHANGED_ELSEWHERE' : 'NOT_FOUND', path);
  const data = await encode(eol === 'crlf' ? text.replaceAll('\n', '\r\n') : text, encoding);
  await writeSafely(full, data, now ? now.mode & 0o777 : 0o644);
  return (await stat(full)).mtimeMs;
}

const FILE_NAME = /^[^\\\0<>:"|?*]+$/;
export async function create(root: string, path: string, text: string) {
  if (!FILE_NAME.test(path) || path.split('/').some((x) => !x || x.startsWith('.'))) throw new AppError('BAD_NAME', path);
  await save(root, path, text, null, 'utf-8', 'lf');
}

export async function createFolder(root: string, path: string) {
  // One that the list leaves out, such as `build`, would seem not to have been made.
  if (!FILE_NAME.test(path) || path.split('/').some((x) => !x || SKIP.test(x))) throw new AppError('BAD_NAME', path);
  const full = await inside(root, path);
  if (await stat(full).catch(() => undefined)) throw new AppError('EXISTS', path);
  await mkdir(full, { recursive: true });
}

export async function renameFile(root: string, from: string, to: string) {
  if (!FILE_NAME.test(to) || to.split('/').some((x) => !x || x.startsWith('.'))) throw new AppError('BAD_NAME', to);
  const [a, b] = [await inside(root, from), await inside(root, to)];
  if (await stat(b).catch(() => undefined)) throw new AppError('EXISTS', to);
  await mkdir(dirname(b), { recursive: true });
  await rename(a, b);
}

/** Deleted files go to the desktop's trash, so that a slip can be undone. */
export async function trash(root: string, path: string) {
  const full = await inside(root, path);
  const { code } = await run('gio', ['trash', full]).catch(() => ({ code: 1 }));
  if (code !== 0) throw new AppError('NO_TRASH', path);
}

export async function folders(path: string | null): Promise<{ path: string; parent: string | null; folders: string[]; sources: number }> {
  const full = resolve(path || homedir());
  let entries;
  try {
    entries = await readdir(full, { withFileTypes: true });
  } catch {
    throw new AppError('NOT_FOUND', full);
  }
  return {
    path: full,
    parent: dirname(full) === full ? null : dirname(full),
    folders: entries.filter((e) => e.isDirectory() && !e.name.startsWith('.')).map((e) => e.name).sort((a, b) => a.localeCompare(b)),
    sources: entries.filter((e) => e.isFile() && isCode(e.name)).length,
  };
}

