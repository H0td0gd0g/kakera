/** Kakera's server: one for each open window, only for this computer, and it ends with the window. */
import { spawn } from 'node:child_process';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, realpath, stat } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { homedir } from 'node:os';
import { basename, extname, join, relative, resolve } from 'node:path';
import { DEFAULTS, type Folder, type ServerEvent, type Settings } from '../shared/types.ts';
import { build, findWine, includeFolders, Runner } from './build.ts';
import { Clangd, writeCommands } from './clangd.ts';
import { buildWithCMake, usesCMake, writeLists } from './cmake.ts';
import * as crescode from './crescode.ts';
import * as files from './files.ts';
import { TEMPLATES } from './templates.ts';
import { Terminal } from './terminal.ts';
import { apiIndex, libraryOf } from './toolchain.ts';
import { AppError, CONFIG, DATA, readJson, writeSafely } from './util.ts';

const HOME = resolve(import.meta.dirname, '..');
const STATE = join(CONFIG, 'state.json');
const MAX_BODY = 20 * 1024 * 1024;
const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };

/** For the terminal it was started from; the window has its own language. */
const say = (ja: string, en: string) => (/^ja/.test(process.env.LC_ALL || process.env.LC_MESSAGES || process.env.LANG || '') ? ja : en);

let root: string | null = null;
let settings: Settings = DEFAULTS;
let stopWatching = () => {};
let watched = '';
const pages = new Set<ServerResponse>();
const clangd = new Clangd();
let building: AbortController | undefined;
/** What was built here, as only that may be run. */
const programs = new Set<string>();
const runner = new Runner(
  (text) => send({ type: 'output', text }),
  (code, stopped) => send({ type: 'exit', code, stopped }),
);
const terminal = new Terminal(
  (text, at) => send({ type: 'terminal', text, at }),
  () => send({ type: 'terminalExit' }),
);

function send(event: ServerEvent) {
  const line = `data: ${JSON.stringify(event)}\n\n`;
  for (const page of pages) page.write(line);
}

const folder = () => {
  if (!root) throw new AppError('NO_FOLDER');
  return root;
};

/** What the window remembers between uses. Several windows may write, so it is read again each time. */
let stateTurn: Promise<unknown> = Promise.resolve();
const updateState = (change: (state: Record<string, any>) => void) =>
  (stateTurn = stateTurn.catch(() => {}).then(async () => {
    const state = await readJson<Record<string, any>>(STATE, {});
    change(state);
    await writeSafely(STATE, JSON.stringify(state));
  }));

function readSettings(raw: unknown): Settings {
  const s = { ...DEFAULTS, ...(raw && typeof raw === 'object' ? (raw as Partial<Settings>) : {}) };
  const text = (value: unknown, fallback: string, shape: RegExp) => (typeof value === 'string' && shape.test(value) ? value : fallback);
  return {
    arch: s.arch === 'x86' ? 'x86' : 'x64',
    cpp: text(s.cpp, DEFAULTS.cpp, /^(?:c|gnu)\+\+\w\w$/),
    c: text(s.c, DEFAULTS.c, /^(?:c|gnu)\w\w$/),
    libs: Array.isArray(s.libs) ? s.libs.filter((x) => typeof x === 'string' && /^[\w.+-]+$/.test(x)) : [],
    includes: Array.isArray(s.includes) ? s.includes.filter((x) => typeof x === 'string' && /^[^\0\r\n]+$/.test(x)) : [],
    args: typeof s.args === 'string' ? s.args.slice(0, 4000) : '',
    crescode: typeof s.crescode === 'string' ? s.crescode : null,
  };
}

async function describe(): Promise<Folder> {
  const top = folder();
  const { files: found, folders, truncated } = await files.list(top);
  const now = folders.join('\n');
  if (watched !== now) {
    watched = now;
    stopWatching();
    stopWatching = files.watchFolders(folders, async () => {
      if (root !== top) return;
      const next = await describe();
      send({ type: 'files', files: next.files, folders: next.folders, truncated: next.truncated });
    });
  }
  return { root: top, name: basename(top), files: found, folders: folders.slice(1).map((path) => relative(top, path)), truncated, settings };
}

async function openFolder(path: string): Promise<Folder> {
  const full = await realpath(path).catch(() => {
    throw new AppError('NOT_FOUND', path);
  });
  if (!(await stat(full)).isDirectory()) throw new AppError('NOT_FOUND', path);
  if (full === '/' || full === homedir()) throw new AppError('TOO_WIDE');
  if (root !== full) {
    building?.abort();
    runner.stop();
    terminal.stop();
    clangd.stop();
  }
  root = full;
  settings = readSettings(await readJson(join(full, 'kakera.json'), {}));
  await updateState((state) => {
    state.recent = [full, ...(state.recent ?? []).filter((x: string) => x !== full)].slice(0, 10);
  });
  return describe();
}

type Handler = (body: any) => unknown;
const text = (value: unknown): string => {
  if (typeof value !== 'string') throw new AppError('BAD_REQUEST');
  return value;
};

async function oneAtATime<T>(work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  if (building) throw new AppError('ALREADY_BUILDING');
  building = new AbortController();
  try {
    return await work(building.signal);
  } finally {
    building = undefined;
  }
}

const HANDLERS: Record<string, Handler> = {
  start: async () => ({
    folder: root ? await describe() : null,
    state: await readJson(STATE, {}),
    wine: (await findWine()) !== null,
    home: homedir(),
  }),
  state: ({ key, value }) => updateState((state) => void (['theme', 'language', 'layouts', 'sizes'].includes(key) && (key === 'layouts' ? (state.layouts = { ...state.layouts, ...value }) : (state[key] = value)))),
  forget: ({ path }) => updateState((state) => void (state.recent = (state.recent ?? []).filter((x: string) => x !== path))),
  browse: ({ path }) => files.folders(path ? text(path) : null),
  openFolder: ({ path }) => openFolder(text(path)),
  newFolder: async ({ parent, name, template }) => {
    if (!/^[^/\\\0]+$/.test(text(name)) || name.startsWith('.')) throw new AppError('BAD_NAME', name);
    const path = join(resolve(text(parent)), name);
    await mkdir(path).catch((e) => {
      throw new AppError(e.code === 'EEXIST' ? 'EXISTS' : 'CANNOT_WRITE', name);
    });
    await files.create(path, 'main.cpp', TEMPLATES[template] ?? TEMPLATES.console);
    return openFolder(path);
  },
  settings: async ({ settings: next }) => {
    settings = readSettings(next);
    await writeSafely(join(folder(), 'kakera.json'), `${JSON.stringify(settings, null, 2)}\n`, 0o644);
    const found = await Promise.all(includeFolders(folder(), settings).map((dir) => stat(dir).then((s) => s.isDirectory(), () => false)));
    return { settings, missing: settings.includes.filter((_, k) => !found[k]) };
  },
  read: ({ path }) => files.open(folder(), text(path), includeFolders(folder(), settings)),
  save: async ({ path, text: content, mtime, encoding, eol }) => ({ mtime: await files.save(folder(), text(path), text(content), Number(mtime), text(encoding), text(eol)) }),
  create: async ({ path, text: content }) => {
    await files.create(folder(), text(path), text(content));
    return describe();
  },
  createFolder: async ({ path }) => {
    await files.createFolder(folder(), text(path));
    return describe();
  },
  rename: async ({ from, to }) => {
    await files.renameFile(folder(), text(from), text(to));
    return describe();
  },
  trash: async ({ path }) => {
    await files.trash(folder(), text(path));
    return describe();
  },
  search: async ({ query, caseSensitive }) => {
    const wanted = caseSensitive ? text(query) : text(query).toLowerCase();
    const hits: { path: string; line: number; column: number; text: string }[] = [];
    if (!wanted) return hits;
    const top = folder();
    for (const { path } of (await files.list(top)).files) {
      const content = await files.open(top, path).then((f) => f.text, () => '');
      content.split('\n').forEach((line, k) => {
        const at = (caseSensitive ? line : line.toLowerCase()).indexOf(wanted);
        if (at >= 0 && hits.length < 500) hits.push({ path, line: k + 1, column: at + 1, text: line.slice(0, 300) });
      });
    }
    return hits;
  },
  api: () => apiIndex(),
  build: ({ active }) => oneAtATime(async (signal) => {
    const top = folder();
    const withCMake = await usesCMake(top);
    const result = await (withCMake ? buildWithCMake : build)(top, settings, active ? text(active) : null, signal);
    if (result.output) programs.add(join(top, result.output));
    if (withCMake) void writeCommands(top, settings).catch(() => {});
    return result;
  }),
  makeLists: () => oneAtATime(async (signal) => {
    await writeLists(folder(), settings, signal);
    return describe();
  }),
  run: ({ exe }) => {
    if (!programs.has(join(folder(), text(exe)))) throw new AppError('BAD_REQUEST');
    return runner.start(folder(), exe, settings.args);
  },
  input: ({ text: typed }) => runner.write(text(typed)),
  stop: () => {
    building?.abort();
    runner.stop();
  },
  terminalStart: ({ columns, rows }) => terminal.start(HOME, folder(), columns, rows),
  terminalInput: ({ text: typed }) => terminal.write(text(typed)),
  terminalSize: ({ columns, rows }) => terminal.resize(columns, rows),
  terminalShown: ({ at }) => terminal.shown(at),
  lspStart: () => clangd.start(HOME, folder(), settings, (message) => send({ type: 'lsp', message }), () => send({ type: 'lspExit' })),
  lspCommands: () => writeCommands(folder(), settings),
  lsp: ({ messages }) => {
    if (Array.isArray(messages)) for (const message of messages) clangd.send(message);
  },
  design: () => crescode.design(settings.crescode),
  projects: () => crescode.projects(),
  login: ({ password }) => crescode.login(text(password)),
  setStatus: ({ id, status }) => {
    if (!settings.crescode) throw new AppError('CRESCODE_GONE');
    return crescode.setStatus(settings.crescode, text(id), status);
  },
};

/* ---- Only the window that was opened with the key may talk to this server ---- */

let entryKey: string | null = randomBytes(24).toString('base64url');
const session = randomBytes(24).toString('base64url');
let port = 0;
const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

function allowed(request: IncomingMessage): boolean {
  const cookie = new RegExp(`(?:^|; )kakera_${port}=([\\w-]+)`).exec(request.headers.cookie ?? '')?.[1] ?? '';
  const { origin } = request.headers;
  return same(cookie, session) && (!origin || origin === `http://127.0.0.1:${port}`);
}

const server = createServer(async (request, response) => {
  const reply = (status: number, body: string | Buffer, type = 'application/json') => {
    response.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    response.end(body);
  };
  try {
    // A web page elsewhere could point its own name at this computer; the name gives it away.
    if (request.headers.host !== `127.0.0.1:${port}`) return reply(403, '{}');
    const url = new URL(request.url ?? '/', `http://127.0.0.1:${port}`);
    const key = url.searchParams.get('key');
    if (url.pathname === '/' && key && entryKey && same(key, entryKey)) {
      entryKey = null; // good for one use, as others can see it in the list of processes
      response.writeHead(302, { Location: '/', 'Set-Cookie': `kakera_${port}=${session}; HttpOnly; SameSite=Strict; Path=/` });
      return response.end();
    }
    if (!allowed(request)) return reply(403, say('アイコンか kakera コマンドから開いてください。', 'Open Kakera from its icon or with the kakera command.'), 'text/plain; charset=utf-8');

    if (url.pathname === '/api/events') {
      response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
      response.write(': hello\n\n');
      pages.add(response);
      clearTimeout(leaving);
      request.on('close', () => {
        pages.delete(response);
        if (!pages.size) leaving = setTimeout(quit, 4000); // a reload comes back sooner
      });
      return;
    }
    if (url.pathname.startsWith('/api/')) {
      const name = url.pathname.slice(5);
      if (request.method !== 'POST' || !Object.hasOwn(HANDLERS, name)) return reply(404, '{}');
      if (request.headers['content-type'] !== 'application/json') return reply(415, '{}');
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of request) {
        size += chunk.length;
        if (size > MAX_BODY) return reply(413, JSON.stringify({ error: 'TOO_LARGE' }));
        chunks.push(chunk);
      }
      const result = await HANDLERS[name](JSON.parse(Buffer.concat(chunks).toString() || '{}'));
      return reply(200, JSON.stringify(result ?? null));
    }
    const path = url.pathname === '/' ? '/index.html' : decodeURIComponent(url.pathname);
    const full = resolve(join(HOME, 'dist/web', path));
    if (!full.startsWith(join(HOME, 'dist/web/'))) return reply(404, '');
    const body = await readFile(full).catch(() => undefined);
    if (!body) return reply(404, '');
    response.setHeader('Content-Security-Policy', "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'");
    return reply(200, body, TYPES[extname(full)] ?? 'application/octet-stream');
  } catch (error) {
    const known = error instanceof AppError;
    if (!known) console.error(error);
    if (!response.headersSent) reply(known ? 400 : 500, JSON.stringify({ error: known ? error.code : 'UNEXPECTED', detail: known ? error.detail : String((error as Error)?.message ?? error) }));
  }
});

let leaving: NodeJS.Timeout;
function quit() {
  stopWatching();
  building?.abort();
  clangd.stop();
  terminal.stop();
  runner.stop();
  // Time for a program that ignores the first request to stop.
  setTimeout(() => process.exit(), runner.running ? 1800 : 0);
}
process.on('SIGTERM', quit);
process.on('SIGINT', quit);

const [argument] = process.argv.slice(2).filter((x) => !x.startsWith('--'));
if (argument) {
  await openFolder(argument).catch((error) => {
    console.error(error instanceof AppError ? say(`開けません: ${argument}`, `Cannot open: ${argument}`) : error);
    process.exit(1);
  });
}
server.listen(Number(process.env.KAKERA_PORT ?? 0), '127.0.0.1', () => {
  port = (server.address() as AddressInfo).port;
  const address = `http://127.0.0.1:${port}/?key=${entryKey}`;
  leaving = setTimeout(quit, 60_000); // nobody came
  if (process.argv.includes('--no-window')) return console.log(address);
  const browser = process.env.KAKERA_BROWSER ?? 'google-chrome';
  // A profile of its own keeps the window apart from normal browsing.
  spawn(browser, [
    `--app=${address}`, `--user-data-dir=${join(DATA, 'window')}`, '--class=Kakera', '--no-first-run', '--no-default-browser-check',
    '--disable-background-mode', '--disable-background-networking', '--disable-component-update', '--disable-sync',
  ], { stdio: 'ignore', detached: true }).on('error', () => {
    console.error(say(`${browser} を起動できません。`, `Cannot start ${browser}.`));
    process.exit(1);
  }).unref();
});
// Ready before they are first needed.
void apiIndex().then(() => send({ type: 'index' }), () => {});
void libraryOf().catch(() => {});
