import { type ChildProcess, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { ENTRY, isC, isCode, isSource, mask, scan } from '../shared/scan.ts';
import type { BuildResult, Problem, Settings } from '../shared/types.ts';
import { list } from './files.ts';
import { JOBS, neededLibraries, PREFIX } from './toolchain.ts';
import { AppError, CACHE, DATA, pool, readJson, run, writeSafely } from './util.ts';

const key = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 16);
export const cacheOf = (root: string) => join(CACHE, 'folders', key(root));

/** The folders for headers that the user added, as absolute paths. */
export const includeFolders = (root: string, s: Settings) => s.includes.map((path) => resolve(root, path.replace(/^~(?=\/|$)/, homedir())));

/** Options both the compiler and clangd need, so that they agree. */
export function compileFlags(path: string, s: Settings, root: string, shims: string): string[] {
  return [
    `-std=${isC(path) ? s.c : s.cpp}`,
    '-Wall',
    '-DUNICODE', '-D_UNICODE',
    '-O0', '-g',
    '-I', root,
    ...includeFolders(root, s).flatMap((dir) => ['-I', dir]),
    '-idirafter', shims,
  ];
}

/**
 * `#include <Windows.h>` works on Windows, where case does not matter. Rather than changing the
 * program, a small header with that very name is put where only this compiler looks.
 */
export async function makeShims(root: string, texts: string[]): Promise<string> {
  const dir = join(cacheOf(root), 'case');
  await mkdir(dir, { recursive: true });
  const include = `/usr/${PREFIX.x64}/include`;
  const names = new Set<string>();
  for (const text of texts) for (const [, name] of text.matchAll(/^[ \t]*#[ \t]*include[ \t]*[<"]([^>"\n]*[A-Z][^>"\n]*)[>"]/gm)) names.add(name);
  for (const name of names) {
    if (/(?:^|[\\/])\.\.(?:[\\/]|$)|^\/|\\/.test(name) || (await exists(join(include, name))) || (await exists(join(dir, name)))) continue;
    const lower = name.toLowerCase();
    if (await exists(join(include, lower))) await writeSafely(join(dir, name), `#include <${lower}>\n`);
  }
  return dir;
}
const exists = (path: string) => stat(path).then(() => true, () => false);

const DIAGNOSTIC = /^(.*?):(\d+):(?:(\d+):)? (fatal error|error|warning): (.*)$/;
export function readProblems(log: string, root: string): Problem[] {
  const problems: Problem[] = [];
  const seen = new Set<string>();
  const add = (p: Problem) => {
    const id = JSON.stringify(p);
    if (!seen.has(id)) problems.push(p);
    seen.add(id);
  };
  const local = (path: string) => {
    const full = resolve(root, path);
    return full.startsWith(`${root}/`) ? full.slice(root.length + 1) : full;
  };
  for (const line of log.split('\n')) {
    const found = DIAGNOSTIC.exec(line);
    if (found && !/-ld(?:\.exe)?$/.test(found[1])) {
      const [, path, row, column, kind, message] = found;
      add({ path: local(path), line: Number(row), column: Number(column ?? 1), severity: kind === 'warning' ? 'warning' : 'error', message });
      continue;
    }
    const missing = /^(?:\S*-ld(?:\.bfd)?: )?(?:(.*?):(\d+): |.*?: )?undefined reference to [`'](.*?)'/.exec(line.replace(/^\S*-ld(?:\.bfd)?: /, ''));
    if (missing) {
      const source = missing[1] && isSource(missing[1]) ? local(missing[1]) : '';
      add({ path: source, line: source ? Number(missing[2]) : 0, column: 1, severity: 'error', message: `undefined reference to '${missing[3].replace(/^__imp_/, '')}'` });
      continue;
    }
    const other = /(?:ld(?:\.bfd)?: |collect2: |windres: |cc1(?:plus)?: |g\+\+: |gcc: )(?:fatal )?(?:error: )?(.*(?:cannot|multiple definition|unrecognized|No such file|error).*)/.exec(line);
    if (other && !/ld returned 1/.test(line)) add({ path: '', line: 0, column: 0, severity: 'error', message: other[1] });
  }
  return problems;
}

interface Unit {
  path: string;
  entry: string | null;
  text: string;
  encoding: string;
}

/**
 * A folder may hold several small programs. Files without a `main` belong to all of them;
 * of the ones that have it, only the one being edited is built.
 */
export function chooseUnits(units: Unit[], active: string | null, last: string | null): { chosen: Unit[]; main: Unit | undefined; several: boolean } {
  const mains = units.filter((u) => u.entry);
  const main = mains.find((u) => u.path === active) ?? mains.find((u) => u.path === last) ?? mains[0];
  return { chosen: units.filter((u) => !u.entry || u === main), main, several: mains.length > 1 };
}

const lastMain = new Map<string, string>();

/** The files to compile, and which of them have a `main`. */
export async function readUnits(root: string) {
  const { files } = await list(root);
  const paths = files.map((f) => f.path);
  const units: Unit[] = [];
  for (const path of paths.filter(isSource)) {
    const data = await readFile(join(root, path));
    const text = data.toString('utf8');
    const entry = scan(text).items.find((x) => x.kind === 'function' && ENTRY.test(x.name))?.name ?? null;
    units.push({ path, text, entry, encoding: text.includes('\ufffd') ? 'CP932' : 'UTF-8' });
  }
  return { files, paths, units };
}
/** The text of the C and C++ files among these. */
export const readTexts = (root: string, paths: string[]) =>
  Promise.all(paths.filter(isCode).map((path) => readFile(join(root, path), 'utf8').catch(() => '')));

export async function build(root: string, settings: Settings, active: string | null, signal: AbortSignal): Promise<BuildResult> {
  const started = Date.now();
  const { files, paths, units } = await readUnits(root);
  if (!units.length) throw new AppError('NO_SOURCES');
  const { chosen, main, several } = chooseUnits(units, active, lastMain.get(root) ?? null);
  if (!main) throw new AppError('NO_MAIN');
  lastMain.set(root, main.path);

  const shims = await makeShims(root, await readTexts(root, paths));
  const prefix = PREFIX[settings.arch];
  const objects = join(cacheOf(root), 'objects', settings.arch);
  await mkdir(objects, { recursive: true });
  let log = '';
  let failed = false;
  const step = async (program: string, args: string[]) => {
    let result;
    try {
      result = await run(`${prefix}-${program}`, args, { cwd: root, signal });
    } catch (error) {
      if (signal.aborted) throw new AppError('STOPPED');
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new AppError('NO_MINGW');
      throw error;
    }
    log += `$ ${prefix}-${program} ${args.map((a) => (/[\s"']/.test(a) ? JSON.stringify(a) : a)).join(' ')}\n${result.out}${result.err}`;
    if (result.code !== 0) failed = true;
    return result;
  };

  const compile = async (path: string, program: string, args: string[]) => {
    const object = join(objects, `${key(path)}.o`);
    const depends = `${object}.json`;
    const id = JSON.stringify([program, args]);
    const old = await readJson<{ id: string; inputs: Record<string, number>; warnings: string } | null>(depends, null);
    if (old?.id === id && (await exists(object)) && (await unchanged(old.inputs))) {
      log += old.warnings; // still true
      return object;
    }
    const isResource = program === 'windres';
    const extra = isResource ? ['-O', 'coff', '-o', object] : ['-MD', '-MF', `${object}.d`, '-c', '-o', object];
    const { code, err } = await step(program, [...args, ...extra]);
    if (code === 0) {
      const inputs = isResource ? files.map((f) => join(root, f.path)) : readDepends(await readFile(`${object}.d`, 'utf8'));
      const times: Record<string, number> = {};
      for (const input of inputs) times[resolve(root, input)] = (await stat(resolve(root, input)).catch(() => undefined))?.mtimeMs ?? 0;
      await writeSafely(depends, JSON.stringify({ id, inputs: times, warnings: err }));
    }
    return object;
  };

  const objectsMade = await pool(chosen, JOBS, (u) =>
    compile(u.path, isC(u.path) ? 'gcc' : 'g++', [
      u.path,
      ...compileFlags(u.path, settings, root, shims),
      '-fdiagnostics-color=never',
      ...(u.encoding === 'UTF-8' ? [] : [`-finput-charset=${u.encoding}`]),
    ]),
  );
  const resources = paths.filter((p) => /\.rc$/i.test(p));
  // One program with one resource file is clear; with several, a resource goes with the source of the same name.
  const stem = (p: string) => p.slice(0, -extname(p).length);
  for (const path of several ? resources.filter((p) => stem(p) === stem(main.path)) : resources) {
    objectsMade.push(await compile(path, 'windres', [path, '-I', root, '-I', dirname(join(root, path)), ...includeFolders(root, settings).flatMap((dir) => ['-I', dir]), '-c', '65001']));
  }

  const isDll = main.entry === 'DllMain';
  const kind = isDll ? 'dll' : 'exe';
  const output = join('build', settings.arch, `${several ? basename(stem(main.path)) : basename(root)}.${kind}`);
  let libs: string[] = [];
  if (!failed) {
    const wanted = chosen.flatMap((u) => pragmaLibraries(u.text));
    libs = [...new Set([...settings.libs, ...wanted, ...(await neededLibraries(objectsMade, settings.arch))])];
    await mkdir(join(root, dirname(output)), { recursive: true });
    await step('g++', [
      '-static',
      ...(isDll ? ['-shared'] : []),
      ...(/WinMain$/.test(main.entry!) ? ['-mwindows'] : []),
      ...(/^w|^_t/.test(main.entry!) ? ['-municode'] : []),
      '-o', output,
      ...objectsMade,
      ...paths.filter((p) => isDll && /\.def$/i.test(p)),
      ...libs.map((lib) => `-l${lib}`),
    ]);
  }
  const ok = !failed;
  return { ok, output: ok ? output : null, kind, problems: readProblems(log, root), libs, log, ms: Date.now() - started };
}

/** GCC ignores `#pragma comment(lib, "ws2_32.lib")`, so it is read here. */
export function pragmaLibraries(text: string): string[] {
  return mask(text).directives.flatMap((d) => {
    const name = /^#\s*pragma\s+comment\s*\(\s*lib\s*,\s*"([^"]+)"/i.exec(text.slice(d.from, d.to))?.[1];
    return name && /^[\w.+-]+$/.test(name) ? [name.replace(/\.lib$/i, '').toLowerCase()] : [];
  });
}

const readDepends = (text: string) =>
  text.slice(text.indexOf(': ') + 2).replace(/\\\r?\n/g, ' ').match(/(?:\\ |\S)+/g)?.map((p) => p.replace(/\\ /g, ' ').replace(/\\#/g, '#').replace(/\$\$/g, '$')) ?? [];

async function unchanged(inputs: Record<string, number>): Promise<boolean> {
  const checks = await Promise.all(Object.entries(inputs).map(async ([path, mtime]) => (await stat(path).catch(() => undefined))?.mtimeMs === mtime));
  return checks.length > 0 && checks.every(Boolean);
}

/* ---- Running with Wine ---- */

/** `a "b c"` → `a`, `b c` */
export function splitArguments(text: string): string[] {
  return [...text.matchAll(/(?:[^\s"]|"[^"]*")+/g)].map((m) => m[0].replace(/"/g, ''));
}

export async function findWine(): Promise<string | null> {
  for (const dir of (process.env.PATH ?? '').split(':')) {
    for (const name of ['wine', 'wine64']) if (dir && (await exists(join(dir, name)))) return join(dir, name);
  }
  return null;
}

export class Runner {
  private child: ChildProcess | undefined;
  private stopped = false;
  private readonly send: (text: string) => void;
  private readonly ended: (code: number | null, stopped: boolean) => void;

  constructor(send: (text: string) => void, ended: (code: number | null, stopped: boolean) => void) {
    this.send = send;
    this.ended = ended;
  }

  get running() {
    return this.child !== undefined;
  }

  async start(root: string, exe: string, args: string) {
    if (this.child) throw new AppError('ALREADY_RUNNING');
    const wine = await findWine();
    if (!wine) throw new AppError('NO_WINE');
    // Kept apart from the Wine the user may already have.
    const prefix = join(DATA, 'wine');
    const isFirst = !(await exists(join(prefix, 'system.reg')));
    await mkdir(prefix, { recursive: true });
    const child = spawn(wine, [join(root, exe), ...splitArguments(args)], {
      cwd: root,
      detached: true, // a group of its own, so that everything it starts can be stopped
      env: { WINEDEBUG: '-all', WINEDLLOVERRIDES: 'mscoree=;mshtml=', ...process.env, WINEPREFIX: prefix },
    });
    this.child = child;
    this.stopped = false;
    const output = new Decoder(this.send);
    child.stdout.on('data', (data) => output.add(data));
    child.stderr.on('data', (data) => output.add(data));
    child.stdin.on('error', () => {});
    let over = false;
    const end = (code: number | null) => {
      if (over) return;
      over = true;
      output.flush();
      this.child = undefined;
      this.ended(code, this.stopped);
    };
    child.on('error', (error) => {
      this.send(`${error.message}\n`);
      end(null);
    });
    // Wine's own background programs can hold the pipes open after the program ended.
    child.on('exit', (code) => setTimeout(() => end(code), 200));
    child.on('close', (code) => end(code));
    return { first: isFirst };
  }

  write(text: string) {
    this.child?.stdin?.write(text);
  }

  stop() {
    const child = this.child;
    if (!child?.pid) return;
    this.stopped = true;
    const kill = (signal: NodeJS.Signals) => {
      try {
        process.kill(-child.pid!, signal);
      } catch {
        // gone already
      }
    };
    kill('SIGTERM');
    setTimeout(() => this.child === child && kill('SIGKILL'), 1500);
  }
}

/** Windows programs print UTF-8 or Shift_JIS; each piece is read as whichever it is. */
class Decoder {
  private rest = Buffer.alloc(0);
  private timer: NodeJS.Timeout | undefined;
  private readonly send: (text: string) => void;
  constructor(send: (text: string) => void) {
    this.send = send;
  }
  add(data: Buffer) {
    this.rest = Buffer.concat([this.rest, data]);
    // A character may be cut in two, so the unfinished line waits a moment for the rest.
    clearTimeout(this.timer);
    if (this.rest.length > 64 * 1024) this.flush();
    else this.timer = setTimeout(() => this.flush(), 40);
  }
  flush() {
    clearTimeout(this.timer);
    if (!this.rest.length) return;
    let text;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(this.rest);
    } catch {
      text = new TextDecoder('shift_jis').decode(this.rest);
    }
    this.rest = Buffer.alloc(0);
    this.send(text.replace(/\r\n/g, '\n'));
  }
}

