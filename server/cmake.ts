/** Builds with the folder's own CMakeLists.txt, and writes one for a folder that has none. */
import { spawn } from 'node:child_process';
import { mkdir, readdir, readFile, stat } from 'node:fs/promises';
import { basename, isAbsolute, join, relative } from 'node:path';
import type { Arch, BuildResult, Problem, Settings } from '../shared/types.ts';
import { isC } from '../shared/scan.ts';
import { build, cacheOf, includeFolders, makeShims, readProblems, readTexts, readUnits } from './build.ts';
import { list } from './files.ts';
import { JOBS, PREFIX } from './toolchain.ts';
import { AppError, readJson, writeSafely } from './util.ts';

export const LISTS = 'CMakeLists.txt';
export const usesCMake = (root: string) => stat(join(root, LISTS)).then((s) => s.isFile(), () => false);
/** Named like CLion's own, so that lists of ignored files cover it. */
export const buildFolder = (arch: Arch) => `cmake-build-${arch}`;

const quote = (text: string) => `"${text.replace(/[\\"$]/g, '\\$&')}"`;

async function toolchain(root: string, settings: Settings, shims: string): Promise<string> {
  const { arch } = settings;
  const path = join(cacheOf(root), `${arch}.cmake`);
  const includes = includeFolders(root, settings).map(quote).join(' ');
  const prefix = PREFIX[arch];
  const text = `set(CMAKE_SYSTEM_NAME Windows)
set(CMAKE_SYSTEM_PROCESSOR ${arch === 'x64' ? 'AMD64' : 'X86'})
set(CMAKE_C_COMPILER ${prefix}-gcc)
set(CMAKE_CXX_COMPILER ${prefix}-g++)
set(CMAKE_RC_COMPILER ${prefix}-windres)
set(CMAKE_FIND_ROOT_PATH /usr/${prefix})
set(CMAKE_FIND_ROOT_PATH_MODE_PROGRAM NEVER)
set(CMAKE_FIND_ROOT_PATH_MODE_LIBRARY ONLY)
set(CMAKE_FIND_ROOT_PATH_MODE_INCLUDE ONLY)
# <Windows.h> works as it does on Windows.
set(CMAKE_C_FLAGS_INIT ${quote(`-idirafter ${JSON.stringify(shims)}`)})
set(CMAKE_CXX_FLAGS_INIT ${quote(`-idirafter ${JSON.stringify(shims)}`)})
# From the settings of the folder; those of the lists come first.
${['C', 'CXX', 'RC'].map((language) => `set(CMAKE_${language}_STANDARD_INCLUDE_DIRECTORIES ${includes})`).join('\n')}
# The program needs no DLLs of MinGW beside it.
set(CMAKE_EXE_LINKER_FLAGS_INIT -static)
set(CMAKE_SHARED_LINKER_FLAGS_INIT -static)
`;
  if ((await readFile(path, 'utf8').catch(() => '')) !== text) await writeSafely(path, text);
  return path;
}

/** Like `run`, but what it prints stays in order, and stopping also ends the compilers it started. */
function runAll(args: string[], cwd: string, signal: AbortSignal): Promise<{ code: number; out: string }> {
  return new Promise((done, fail) => {
    if (signal.aborted) return fail(new AppError('STOPPED'));
    const child = spawn('cmake', args, { cwd, detached: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, LC_ALL: 'C' } });
    const chunks: Buffer[] = [];
    child.stdout.on('data', (d) => chunks.push(d));
    child.stderr.on('data', (d) => chunks.push(d));
    const stop = () => {
      try {
        process.kill(-child.pid!, 'SIGTERM');
      } catch {
        // gone already
      }
    };
    signal.addEventListener('abort', stop);
    child.on('error', (error: NodeJS.ErrnoException) => fail(error.code === 'ENOENT' ? new AppError('NO_CMAKE') : error));
    child.on('close', (code) => {
      signal.removeEventListener('abort', stop);
      if (signal.aborted) fail(new AppError('STOPPED'));
      else done({ code: code ?? 1, out: Buffer.concat(chunks).toString() });
    });
  });
}

/** `CMake Error at CMakeLists.txt:5 (add_executable):` and the indented lines below it. */
export function readCMakeProblems(log: string): Problem[] {
  const problems: Problem[] = [];
  const lines = log.split('\n');
  lines.forEach((line, k) => {
    const found = /^CMake (Error|Warning)(?: \(dev\))?(?: at (.+?):(\d+)(?: \(.*\))?)?:\s*(.*)$/.exec(line);
    if (!found) return;
    const [, kind, path, row, rest] = found;
    const message = [rest];
    for (let m = k + 1; m < lines.length && /^(?:\s|$)/.test(lines[m]) && !(lines[m] === '' && lines[m + 1] === ''); m++) message.push(lines[m].trim());
    problems.push({ path: path ?? '', line: Number(row ?? 0), column: path ? 1 : 0, severity: kind === 'Error' ? 'error' : 'warning', message: message.filter(Boolean).slice(0, 4).join(' ') });
  });
  return problems;
}

interface Target {
  type: string;
  artifacts?: { path: string }[];
  sources?: { path: string }[];
}

/** CMake itself tells what it makes, wherever the lists put it. */
async function targets(folder: string): Promise<Target[]> {
  const reply = join(folder, '.cmake/api/v1/reply');
  const client = await readJson<any>(join(reply, await lastIndex(reply)), null);
  const model = client && (await readJson<any>(join(reply, client.reply?.['codemodel-v2']?.jsonFile ?? ''), null));
  const all: { jsonFile: string }[] = model?.configurations?.[0]?.targets ?? [];
  return (await Promise.all(all.map((t) => readJson<Target | null>(join(reply, t.jsonFile), null)))).filter((t) => t !== null);
}
async function lastIndex(reply: string): Promise<string> {
  return (await readdir(reply).catch(() => [])).filter((f) => f.startsWith('index-')).sort().at(-1) ?? '';
}

const lastProgram = new Map<string, string>();

export async function buildWithCMake(root: string, settings: Settings, active: string | null, signal: AbortSignal): Promise<BuildResult> {
  const started = Date.now();
  const { arch } = settings;
  const folder = join(root, buildFolder(arch));
  const shims = await makeShims(root, await readTexts(root, (await list(root)).files.map((f) => f.path)));
  const query = join(folder, '.cmake/api/v1/query');
  await mkdir(query, { recursive: true });
  await writeSafely(join(query, 'codemodel-v2'), '', 0o644);
  // Made for another place, for example before the folder was moved: CMake would refuse it.
  const home = /^CMAKE_HOME_DIRECTORY:INTERNAL=(.*)$/m.exec(await readFile(join(folder, 'CMakeCache.txt'), 'utf8').catch(() => ''))?.[1];
  let log = '';
  const step = async (args: string[]) => {
    const { code, out } = await runAll(args, root, signal);
    log += `$ cmake ${args.map((a) => (/[\s"']/.test(a) ? JSON.stringify(a) : a)).join(' ')}\n${out}`;
    return code === 0;
  };
  const ok =
    (await step([
      ...(home && home !== root ? ['--fresh'] : []),
      '-S', root, '-B', folder,
      `-DCMAKE_TOOLCHAIN_FILE=${await toolchain(root, settings, shims)}`,
      '-DCMAKE_BUILD_TYPE=Debug',
      '-DCMAKE_EXPORT_COMPILE_COMMANDS=ON',
    ])) && (await step(['--build', folder, '--parallel', String(JOBS)]));

  let output: string | null = null;
  let kind: BuildResult['kind'] = 'none';
  if (ok) {
    const made = (await targets(folder)).flatMap((t) => {
      const file = t.artifacts?.find((a) => /\.(?:exe|dll)$/i.test(a.path))?.path;
      if (!file || !/^(?:EXECUTABLE|SHARED_LIBRARY|MODULE_LIBRARY)$/.test(t.type)) return [];
      return [{ path: relative(root, isAbsolute(file) ? file : join(folder, file)), exe: t.type === 'EXECUTABLE', sources: t.sources?.map((s) => s.path) ?? [] }];
    });
    // The program that is being edited, or else the one from before.
    const chosen = made.find((m) => m.exe && active && m.sources.includes(active)) ?? made.find((m) => m.exe && m.path === lastProgram.get(root)) ?? made.find((m) => m.exe) ?? made[0];
    if (chosen) {
      output = chosen.path;
      kind = chosen.exe ? 'exe' : 'dll';
      if (chosen.exe) lastProgram.set(root, chosen.path);
    }
  }
  return { ok, output, kind, problems: [...readCMakeProblems(log), ...readProblems(log, root)], libs: [], log, ms: Date.now() - started };
}

/** Lists that build what Kakera built without them. */
export async function writeLists(root: string, settings: Settings, signal: AbortSignal) {
  if (await usesCMake(root)) throw new AppError('EXISTS', LISTS);
  const { units, paths } = await readUnits(root);
  const mains = units.filter((u) => u.entry);
  if (!units.length) throw new AppError('NO_SOURCES');
  if (!mains.length) throw new AppError('NO_MAIN');
  const stem = (path: string) => path.replace(/\.[^./]+$/, '');
  const resources = paths.filter((p) => /\.rc$/i.test(p));
  const shared = units.filter((u) => !u.entry);
  const includes = includeFolders(root, settings).map((dir) => ` ${dir.startsWith(`${root}/`) ? `"\${CMAKE_SOURCE_DIR}/${quote(relative(root, dir)).slice(1)}` : quote(dir)}`).join('');
  const names = new Set<string>();
  const blocks: string[] = [];
  let hasResource = false;
  for (const main of mains) {
    // The libraries are found by building it once.
    const { libs } = await build(root, settings, main.path, signal);
    const wanted = (mains.length > 1 ? basename(stem(main.path)) : basename(root)).replace(/[^\w.+-]/g, '_');
    let name = wanted;
    for (let k = 2; names.has(name); k++) name = `${wanted}_${k}`;
    names.add(name);
    const dll = main.entry === 'DllMain';
    const own = mains.length > 1 ? resources.filter((p) => stem(p) === stem(main.path)) : resources;
    if (own.length) hasResource = true;
    const sources = [main.path, ...shared.map((u) => u.path), ...own, ...(dll ? paths.filter((p) => /\.def$/i.test(p)) : [])];
    blocks.push(
      [
        `${dll ? 'add_library' : 'add_executable'}(${name}${dll ? ' SHARED' : /WinMain$/.test(main.entry!) ? ' WIN32' : ''}\n${sources.map((p) => `    ${quote(p)}`).join('\n')}\n)`,
        `target_include_directories(${name} PRIVATE \${CMAKE_SOURCE_DIR}${includes})`,
        `target_compile_definitions(${name} PRIVATE UNICODE _UNICODE)`,
        `target_compile_options(${name} PRIVATE $<$<COMPILE_LANGUAGE:C,CXX>:-Wall>)`,
        `target_link_options(${name} PRIVATE -static${!dll && /^w|^_t/.test(main.entry!) ? ' -municode' : ''})`,
        ...(libs.length ? [`target_link_libraries(${name} PRIVATE ${libs.join(' ')})`] : []),
        ...(dll ? [`set_target_properties(${name} PROPERTIES PREFIX "")`] : []),
      ].join('\n'),
    );
  }
  const hasC = units.some((u) => isC(u.path));
  const hasCpp = units.some((u) => !isC(u.path));
  const standard = (language: string, text: string) => `set(CMAKE_${language}_STANDARD ${/\d\d$/.exec(text)?.[0] ?? (language === 'C' ? '17' : '20')})\nset(CMAKE_${language}_EXTENSIONS ${text.startsWith('gnu') ? 'ON' : 'OFF'})`;
  const old = units.filter((u) => u.encoding !== 'UTF-8');
  const project = basename(root).replace(/[^\w.+-]/g, '_');
  const text = [
    `cmake_minimum_required(VERSION 3.20)\nproject(${project} ${[hasC && 'C', hasCpp && 'CXX', hasResource && 'RC'].filter(Boolean).join(' ')})`,
    [hasC && standard('C', settings.c), hasCpp && standard('CXX', settings.cpp), hasResource && 'string(APPEND CMAKE_RC_FLAGS " -c 65001")'].filter(Boolean).join('\n'),
    ...blocks,
    ...(old.length ? [`set_source_files_properties(${old.map((u) => quote(u.path)).join(' ')}\n    PROPERTIES COMPILE_OPTIONS -finput-charset=${old[0].encoding})`] : []),
  ].join('\n\n');
  await writeSafely(join(root, LISTS), `${text}\n`, 0o644);
}

interface Command {
  directory: string;
  file: string;
  command?: string;
}

/** How CMake compiles each file, for clangd. Empty before the first build. */
export async function commandsOf(root: string, arch: Arch): Promise<Command[]> {
  if (!(await usesCMake(root))) return [];
  const all = await readJson<Command[]>(join(root, buildFolder(arch), 'compile_commands.json'), []);
  const seen = new Set<string>();
  return all.filter((c) => !seen.has(c.file) && seen.add(c.file));
}
