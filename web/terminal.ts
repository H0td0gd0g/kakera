/** The one terminal of the window. It lives on while its tab is not shown. */
import { FitAddon } from '@xterm/addon-fit';
import { type ITheme, Terminal } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import { call, explain } from './api.ts';
import { tr } from './i18n.ts';

const box = document.createElement('div');
box.className = 'h-full';
const fit = new FitAddon();
let term: Terminal | undefined;
let state: 'none' | 'starting' | 'running' | 'ended' = 'none';
/** Goes up with every folder, so that answers for the one before are dropped. */
let turn = 0;
let early: { text: string; at: number }[] = [];

const color = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(`--${name}`).trim();
function theme(): ITheme {
  const [text, sub, red, green, yellow, blue, magenta, cyan] = ['text', 'sub', 'on-hold', 'done', 'in-progress', 'accent', 'code-macro', 'code-type'].map(color);
  return {
    background: color('panel'), foreground: text, cursor: text, cursorAccent: color('panel'), selectionBackground: color('selection'),
    black: color('border'), red, green, yellow, blue, magenta, cyan, white: sub,
    brightBlack: sub, brightRed: red, brightGreen: green, brightYellow: yellow, brightBlue: blue, brightMagenta: magenta, brightCyan: cyan, brightWhite: text,
  };
}

/** One request after another, or letters typed quickly could change places. */
let waiting = '';
let sending = false;
async function type(text: string) {
  waiting += text;
  if (sending) return;
  sending = true;
  while (waiting) {
    const now = waiting;
    waiting = '';
    await call('terminalInput', { text: now }).catch(() => {});
  }
  sending = false;
}

let told = 0;
function print(text: string, at: number) {
  const end = at + text.length;
  const mine = turn;
  term!.write(text, () => {
    if (mine !== turn || (end - told < 50_000 && end >= told)) return;
    told = end;
    void call('terminalShown', { at: end }).catch(() => {});
  });
}

async function begin() {
  if (state === 'starting' || state === 'running') return;
  state = 'starting';
  early = [];
  told = 0;
  const mine = turn;
  try {
    const { text, at } = await call<{ text: string; at: number }>('terminalStart', { columns: term!.cols, rows: term!.rows });
    if (mine !== turn) return;
    state = 'running';
    told = at;
    term!.write(text);
    for (const e of early) if (e.at >= at) print(e.text, e.at);
  } catch (error) {
    if (mine !== turn) return;
    state = 'ended';
    term!.write(`${explain(error)}\r\n`);
  }
}

export function received(text: string, at: number) {
  if (state === 'starting') early.push({ text, at });
  else if (state === 'running') print(text, at);
}
export function ended() {
  if (state === 'none') return;
  state = 'ended';
  term?.write(`\r\n\x1b[2m${tr('shellEnded')}\x1b[0m\r\n`);
}
/** Another folder was opened; its shell is another one. */
export function leave() {
  turn++;
  state = 'none';
  waiting = '';
  term?.reset();
  if (box.isConnected) void begin();
}

function make() {
  const made = new Terminal({
    fontFamily: color('font-mono'), fontSize: 13, lineHeight: 1.2, scrollback: 10_000, cursorBlink: true,
    minimumContrastRatio: 4.5, // many programs choose their colors for a black screen
    theme: theme(),
  });
  made.loadAddon(fit);
  made.open(box);
  made.onData((text) => {
    if (state === 'running') void type(text);
    else if (state === 'ended' && text === '\r') void begin();
  });
  made.onResize(({ cols, rows }) => state === 'running' && void call('terminalSize', { columns: cols, rows }).catch(() => {}));
  made.attachCustomKeyEventHandler((event) => {
    // Ctrl+C belongs to the program, so copying has the keys it has in other terminals.
    if (!(event.ctrlKey && event.shiftKey && event.code === 'KeyC')) return true;
    event.preventDefault();
    if (event.type === 'keydown') copy();
    return false;
  });
  new MutationObserver(() => (made.options.theme = theme())).observe(document.documentElement, { attributeFilter: ['data-theme'] });
  return made;
}

export const chosen = () => term?.getSelection() ?? '';
export function copy() {
  if (chosen()) void navigator.clipboard.writeText(chosen()).catch(() => {});
}
export const paste = (text: string) => (term?.paste(text), term?.focus());
export const clear = () => (term?.clear(), term?.focus());
export const focus = () => term?.focus();
export const hasFocus = () => box.contains(document.activeElement);

/** Puts it into the page, as large as there is room. Returns how to take it out again. */
export function show(place: HTMLElement): () => void {
  let gone = false;
  place.append(box);
  const measure = () => box.clientWidth > 40 && box.clientHeight > 20 && fit.fit();
  const watcher = new ResizeObserver(measure);
  // The width of a letter is measured once, so the font has to be there.
  void document.fonts.load(`13px ${color('font-mono')}`).catch(() => {}).then(() => {
    if (gone) return;
    term ??= make();
    measure();
    watcher.observe(place);
    if (state === 'none') void begin();
    term.focus();
  });
  return () => {
    gone = true;
    watcher.disconnect();
    box.remove();
  };
}
