import { execFile } from 'node:child_process';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

const env = (name: string, fallback: string) => join(process.env[name] || join(homedir(), fallback), 'kakera');
export const CONFIG = env('XDG_CONFIG_HOME', '.config');
export const CACHE = env('XDG_CACHE_HOME', '.cache');
export const DATA = env('XDG_DATA_HOME', '.local/share');

/** An error the page knows how to explain. */
export class AppError extends Error {
  readonly code: string;
  readonly detail: string;
  constructor(code: string, detail = '') {
    super(code);
    this.code = code;
    this.detail = detail;
  }
}

export interface Ran {
  code: number;
  out: string;
  err: string;
}

/** Runs a program without a shell and never throws because of its exit code. */
export const run = (file: string, args: string[], options: { cwd?: string; input?: Buffer | string; signal?: AbortSignal } = {}): Promise<Ran> =>
  new Promise((resolve, reject) => {
    const child = execFile(
      file,
      args,
      { cwd: options.cwd, signal: options.signal, maxBuffer: 256 * 1024 * 1024, env: { ...process.env, LC_ALL: 'C' } },
      (error, out, err) => {
        if (error && typeof error.code !== 'number') return reject(error);
        resolve({ code: error ? Number(error.code) : 0, out, err });
      },
    );
    child.stdin?.on('error', () => {});
    child.stdin?.end(options.input ?? '');
  });

/** Runs `work` on every item, a few at a time. */
export async function pool<T, R>(items: T[], size: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(size, items.length) }, async () => {
      while (next < items.length) {
        const k = next++;
        results[k] = await work(items[k]);
      }
    }),
  );
  return results;
}

let counter = 0;
/** Writes next to the file and then swaps it in, so that a crash never leaves half a file. */
export async function writeSafely(path: string, data: string | Uint8Array, mode = 0o600) {
  await mkdir(dirname(path), { recursive: true });
  const temporary = join(dirname(path), `.kakera-${process.pid}-${counter++}.tmp`);
  await writeFile(temporary, data, { mode });
  await rename(temporary, path);
}

export async function readJson<T>(path: string, fallback: T): Promise<T> {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch {
    return fallback;
  }
}
