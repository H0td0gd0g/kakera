import { type ChildProcess, spawn } from 'node:child_process';
import { access } from 'node:fs/promises';
import { join } from 'node:path';
import { isCode } from '../shared/scan.ts';
import type { Settings } from '../shared/types.ts';
import { cacheOf, compileFlags, includeFolders, makeShims, readTexts } from './build.ts';
import { commandsOf } from './cmake.ts';
import { list } from './files.ts';
import { PREFIX } from './toolchain.ts';
import { AppError, writeSafely } from './util.ts';

async function find(home: string): Promise<string> {
  const places = [join(home, '.tools/bin/clangd'), ...(process.env.PATH ?? '').split(':').filter(Boolean).map((dir) => join(dir, 'clangd'))];
  for (const place of places) if (await access(place).then(() => true, () => false)) return place;
  throw new AppError('NO_CLANGD');
}

/** Tells clangd how each file is compiled, outside the user's folder. */
export async function writeCommands(root: string, settings: Settings) {
  const { files } = await list(root);
  const code = files.filter((f) => isCode(f.path));
  const shims = await makeShims(root, await readTexts(root, code.map((f) => f.path)));
  // A header is read as C only when the folder holds no C++ at all.
  const onlyC = code.some((f) => /\.c$/i.test(f.path)) && !code.some((f) => /\.(?:cc|cpp|cxx|hh|hpp|hxx)$/i.test(f.path));
  // Folders for headers that were added after the last build count at once.
  const added = includeFolders(root, settings).map((dir) => ` -isystem ${JSON.stringify(dir)}`).join('');
  const known = (await commandsOf(root, settings.arch)).map((c) => (c.command ? { ...c, command: c.command + added } : c));
  const names = new Set(known.map((c) => c.file));
  // With CMake, clangd reads a header the way of the sources beside it.
  const rest = code.filter((f) => !names.has(join(root, f.path)) && !(known.length && /\.(?:h|hh|hpp|hxx|inl)$/i.test(f.path)));
  const commands = rest.map(({ path }) => {
    const c = /\.c$/i.test(path) || (onlyC && /\.h$/i.test(path));
    const flags = compileFlags(c ? 'x.c' : 'x.cpp', settings, root, shims);
    const file = join(root, path);
    return { directory: root, file, arguments: [`/usr/bin/${PREFIX[settings.arch]}-${c ? 'gcc' : 'g++'}`, ...flags, '-x', c ? 'c' : 'c++', '-c', file] };
  });
  await writeSafely(join(cacheOf(root), 'compile_commands.json'), JSON.stringify([...known, ...commands]));
}

export class Clangd {
  private child: ChildProcess | undefined;
  private rest = Buffer.alloc(0);

  async start(home: string, root: string, settings: Settings, receive: (message: unknown) => void, ended: () => void) {
    this.stop();
    const program = await find(home);
    await writeCommands(root, settings);
    const child = spawn(
      program,
      [
        `--compile-commands-dir=${cacheOf(root)}`,
        '--query-driver=/usr/bin/*-w64-mingw32-*',
        '--background-index',
        '--header-insertion=never',
        '--completion-style=detailed',
        '--function-arg-placeholders=0',
        '--limit-results=60',
        '--log=error',
        '-j=4',
      ],
      { cwd: root, stdio: ['pipe', 'pipe', 'ignore'] },
    );
    this.child = child;
    this.rest = Buffer.alloc(0);
    child.stdin!.on('error', () => {});
    child.stdout!.on('data', (data: Buffer) => {
      this.rest = Buffer.concat([this.rest, data]);
      for (;;) {
        const head = this.rest.indexOf('\r\n\r\n');
        if (head < 0) return;
        const length = Number(/Content-Length: (\d+)/i.exec(this.rest.subarray(0, head).toString())?.[1]);
        if (this.rest.length < head + 4 + length) return;
        const body = this.rest.subarray(head + 4, head + 4 + length).toString();
        this.rest = this.rest.subarray(head + 4 + length);
        receive(JSON.parse(body));
      }
    });
    const end = () => {
      if (this.child !== child) return; // replaced or stopped on purpose
      this.child = undefined;
      ended();
    };
    child.on('error', end);
    child.on('exit', end);
  }

  send(message: unknown) {
    const body = Buffer.from(JSON.stringify(message));
    this.child?.stdin?.write(`Content-Length: ${body.length}\r\n\r\n`);
    this.child?.stdin?.write(body);
  }

  stop() {
    const child = this.child;
    this.child = undefined;
    child?.kill();
  }
}
