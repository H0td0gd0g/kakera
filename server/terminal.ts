/** The user's own shell, in the open folder. It stays while the window is reloaded. */
import { type ChildProcess, spawn } from 'node:child_process';
import { join } from 'node:path';
import type { Writable } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';
import { AppError } from './util.ts';

const KEPT = 200_000;
/** So much may be on its way to the window; a program that prints without end waits here. */
const AHEAD = 500_000;
const size = (value: unknown, fallback: number) => (Number.isInteger(value) && Number(value) > 0 ? Math.min(Number(value), 1000) : fallback);

export class Terminal {
  private child: ChildProcess | undefined;
  private kept = '';
  /** How much was printed since the shell began, and how much of it the window has shown. */
  private sent = 0;
  private seen = 0;
  private readonly send: (text: string, at: number) => void;
  private readonly ended: () => void;

  constructor(send: (text: string, at: number) => void, ended: () => void) {
    this.send = send;
    this.ended = ended;
  }

  /** Begins a shell unless there is one. Returns what is on the screen so far. */
  async start(home: string, root: string, columns: unknown, rows: unknown): Promise<{ text: string; at: number }> {
    if (this.child) {
      this.seen = this.sent; // a reloaded window begins from here
      this.child.stdout!.resume();
      this.resize(columns, rows);
      return { text: this.kept, at: this.sent };
    }
    const { KAKERA_BROWSER: _, KAKERA_PORT: __, ...env } = process.env;
    const child = spawn('python3', ['-I', join(home, 'server/pty.py'), String(size(columns, 80)), String(size(rows, 24)), process.env.SHELL || '/bin/bash'], {
      cwd: root,
      detached: true, // Ctrl+C where Kakera was started is not meant for it
      stdio: ['pipe', 'pipe', 'ignore', 'pipe'],
      env: { ...env, PWD: root, TERM: 'xterm-256color', COLORTERM: 'truecolor', TERM_PROGRAM: 'kakera' },
    });
    this.child = child;
    this.kept = '';
    this.sent = this.seen = 0;
    const decoder = new StringDecoder('utf8');
    child.stdout!.on('data', (data: Buffer) => {
      const text = decoder.write(data);
      if (this.child !== child || !text) return;
      const at = this.sent;
      this.sent += text.length;
      this.kept = (this.kept + text).slice(-KEPT);
      if (this.sent - this.seen > AHEAD) child.stdout!.pause();
      this.send(text, at);
    });
    for (const stream of [child.stdin!, child.stdio[3] as Writable]) stream.on('error', () => {});
    const failed = new Promise<never>((_, fail) => child.on('error', () => {
      if (this.child === child) this.child = undefined;
      fail(new AppError('NO_PYTHON'));
    }));
    child.on('close', () => {
      if (this.child !== child) return; // closed on purpose
      this.child = undefined;
      this.ended();
    });
    await Promise.race([failed, new Promise((done) => child.on('spawn', done))]);
    return { text: '', at: 0 };
  }

  write(text: string) {
    this.child?.stdin!.write(text);
  }

  resize(columns: unknown, rows: unknown) {
    (this.child?.stdio[3] as Writable | undefined)?.write(`${size(columns, 80)} ${size(rows, 24)}\n`);
  }

  /** The window has shown everything up to here. */
  shown(at: unknown) {
    this.seen = Math.max(this.seen, Math.min(Number(at) || 0, this.sent));
    if (this.sent - this.seen < AHEAD / 2) this.child?.stdout!.resume();
  }

  stop() {
    const child = this.child;
    this.child = undefined;
    child?.stdin!.end();
    child?.stdout!.resume();
  }
}
