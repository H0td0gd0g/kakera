/** Talks to clangd through the server: completion, errors, explanations and jumping to definitions. */
import type { Doc } from './docs.ts';
import { isC, isCode } from '../shared/scan.ts';
import { call } from './api.ts';

export interface Mark {
  line: number;
  column: number;
  endLine: number;
  endColumn: number;
  severity: 'error' | 'warning';
  message: string;
}
type State = 'off' | 'starting' | 'ready' | 'missing' | 'stopped';

export class Lsp {
  state: State = 'off';
  private root = '';
  private id = 0;
  private waiting = new Map<number, { resolve: (value: any) => void; timer: ReturnType<typeof setTimeout> }>();
  private queue: unknown[] = [];
  private sending = false;
  private savedVersions = new Map<string, number>();
  private opened = new Map<string, { doc: Doc; version: number }>();
  private flushTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly marks: (path: string, marks: Mark[]) => void;
  private readonly changed: () => void;
  private crashes = 0;
  private turn = 0;

  constructor(marks: (path: string, marks: Mark[]) => void, changed: () => void) {
    this.marks = marks;
    this.changed = changed;
  }

  uri = (path: string) => `file://${(path.startsWith('/') ? path : `${this.root}/${path}`).split('/').map(encodeURIComponent).join('/')}`;
  path(uri: string) {
    const full = decodeURIComponent(uri.replace(/^file:\/\//, ''));
    return full.startsWith(`${this.root}/`) ? full.slice(this.root.length + 1) : full;
  }

  async start(root: string, docs: Iterable<Doc>) {
    const turn = ++this.turn; // started again meanwhile: the later one goes on alone
    this.root = root;
    this.reset('starting');
    try {
      await call('lspStart');
    } catch (error: any) {
      if (turn !== this.turn) return;
      return this.reset(error.code === 'NO_CLANGD' ? 'missing' : 'stopped');
    }
    if (turn !== this.turn) return;
    await this.request('initialize', {
      processId: null,
      rootUri: this.uri(''),
      capabilities: {
        general: { positionEncodings: ['utf-16'] },
        textDocument: {
          completion: { completionItem: { documentationFormat: ['plaintext'], labelDetailsSupport: false } },
          hover: { contentFormat: ['markdown'] },
          signatureHelp: { signatureInformation: { parameterInformation: { labelOffsetSupport: true } } },
        },
      },
    }, 15_000);
    if (turn !== this.turn || this.state !== 'starting') return;
    this.notify('initialized', {});
    this.state = 'ready';
    for (const doc of docs) this.open(doc);
    this.changed();
  }

  private reset(state: State) {
    for (const { resolve, timer } of this.waiting.values()) {
      clearTimeout(timer);
      resolve(null);
    }
    this.waiting.clear();
    this.queue = [];
    this.opened.clear();
    this.savedVersions.clear();
    this.state = state;
    this.changed();
  }

  /** Started again a few times; something that keeps failing is left alone. */
  exited(restart: () => void) {
    this.reset('stopped');
    if (this.crashes++ < 3) setTimeout(restart, 1000);
  }

  open(doc: Doc) {
    if (this.state !== 'ready' || !isCode(doc.path) || doc.path.startsWith('/') || this.opened.has(doc.path)) return;
    this.opened.set(doc.path, { doc, version: doc.version });
    this.notify('textDocument/didOpen', { textDocument: { uri: this.uri(doc.path), languageId: isC(doc.path) ? 'c' : 'cpp', version: doc.version, text: doc.text } });
  }
  close(path: string) {
    if (!this.opened.delete(path)) return;
    this.notify('textDocument/didClose', { textDocument: { uri: this.uri(path) } });
  }
  /** Lets clangd look again at the files that include this one. */
  saved(doc: Doc) {
    const entry = this.opened.get(doc.path);
    if (!entry || this.savedVersions.get(doc.path) === doc.version) return;
    this.savedVersions.set(doc.path, doc.version);
    this.flush();
    this.notify('textDocument/didSave', { textDocument: { uri: this.uri(doc.path) } });
  }
  changedText() {
    clearTimeout(this.flushTimer);
    this.flushTimer = setTimeout(() => this.flush(), 150);
  }
  private flush() {
    clearTimeout(this.flushTimer);
    for (const [path, entry] of this.opened) {
      if (entry.version === entry.doc.version) continue;
      entry.version = entry.doc.version;
      this.notify('textDocument/didChange', { textDocument: { uri: this.uri(path), version: entry.version }, contentChanges: [{ text: entry.doc.text }] });
    }
  }

  /** Asks about a place in a file. The answer is null when there is none in time. */
  ask(method: string, doc: Doc, position: number, more: object = {}, timeout = 5000): Promise<any> {
    if (!this.opened.has(doc.path)) return Promise.resolve(null);
    this.flush();
    const line = doc.state.doc.lineAt(position);
    return this.request(`textDocument/${method}`, { textDocument: { uri: this.uri(doc.path) }, position: { line: line.number - 1, character: position - line.from }, ...more }, timeout);
  }

  private request(method: string, params: unknown, timeout: number): Promise<any> {
    const id = ++this.id;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        this.notify('$/cancelRequest', { id });
        resolve(null);
      }, timeout);
      this.waiting.set(id, { resolve, timer });
      this.post({ jsonrpc: '2.0', id, method, params });
    });
  }
  private notify(method: string, params: unknown) {
    this.post({ jsonrpc: '2.0', method, params });
  }
  /** One request at a time, so that messages arrive in order. */
  private async post(message: unknown) {
    this.queue.push(message);
    if (this.sending) return;
    this.sending = true;
    while (this.queue.length) await call('lsp', { messages: this.queue.splice(0) }).catch(() => {});
    this.sending = false;
  }

  receive(message: any) {
    if (message.method === 'textDocument/publishDiagnostics') {
      const marks = message.params.diagnostics
        // windows.h stands for hundreds of headers, so advice about unused ones is of no use here.
        .filter((d: any) => d.severity <= 2 && d.code !== 'unused-includes')
        .map((d: any): Mark => ({
          line: d.range.start.line, column: d.range.start.character, endLine: d.range.end.line, endColumn: d.range.end.character,
          severity: d.severity === 1 ? 'error' : 'warning', message: d.message,
        }));
      this.marks(this.path(message.params.uri), marks);
    } else if (message.id !== undefined && message.method) {
      this.post({ jsonrpc: '2.0', id: message.id, result: null });
    } else if (message.id !== undefined) {
      const entry = this.waiting.get(message.id);
      if (!entry) return;
      clearTimeout(entry.timer);
      this.waiting.delete(message.id);
      entry.resolve(message.result ?? null);
    }
  }
}
