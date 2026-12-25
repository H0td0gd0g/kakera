/** Open files. Each has one text and one history, shared by all panes that show a part of it. */
import { history, redo, redoDepth, undo, undoDepth } from '@codemirror/commands';
import { Annotation, ChangeSet, EditorState, type StateCommand, Transaction } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { isCode, type Part, partsOf, type Range, type Scan, scan } from '../shared/scan.ts';
import type { OpenedFile } from '../shared/types.ts';
import type { Edit } from '../shared/win32.ts';
import { ApiError, call } from './api.ts';
import { joinRanges, setShown, shown, synced } from './shown.ts';

const SAVE_AFTER = 700;
/** Undone together with the change before it. */
const together = Annotation.define<boolean>();

export interface Pane {
  view: EditorView;
  key: string;
  /** The function in this pane got another name. */
  renamed(key: string): void;
}

/** Lines the user chose to edit on their own. */
export interface Mine {
  id: number;
  name: string;
  ranges: Range[];
}
/** The same between uses, when only the text of the file is there to find them again. */
export interface SavedMine {
  id: number;
  name: string;
  lines: { from: number; to: number; first: string }[];
}

export type SaveState = 'saved' | 'waiting' | 'saving' | 'changedElsewhere' | 'deleted' | 'failed';

export class Doc {
  path: string;
  readonly encoding: string;
  readonly eol: string;
  readonly readOnly: boolean;
  inherited: string[];
  mtime: number;
  state: EditorState;
  scan: Scan;
  parts: Part[];
  mine: Mine[] = [];
  save: SaveState = 'saved';
  version = 1;
  readonly panes = new Set<Pane>();
  /** Functions whose header was already seen to, so that removing an include by hand is respected. */
  readonly handled = new Set<string>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private saving: Promise<void> | undefined;
  private readonly changed: (doc: Doc, text: boolean) => void;

  constructor(file: OpenedFile, changed: (doc: Doc, text: boolean) => void) {
    this.path = file.path;
    this.encoding = file.encoding;
    this.eol = file.eol;
    this.readOnly = file.readOnly;
    this.inherited = file.inherited;
    this.mtime = file.mtime;
    this.changed = changed;
    this.state = this.fresh(file.text);
    this.scan = this.read();
    this.parts = this.partsNow();
  }

  /** A file with mixed line ends keeps them inside its text, so that none is ever changed. */
  get separator() {
    return this.eol === 'mixed' ? '\n' : undefined;
  }
  private fresh(text: string) {
    return EditorState.create({
      doc: text,
      extensions: [
        ...(this.separator ? [EditorState.lineSeparator.of(this.separator)] : []),
        history({ joinToEvent: (tr, adjacent) => adjacent || tr.annotation(together) === true }),
      ],
    });
  }
  get text() {
    return this.state.doc.toString();
  }
  get dirty() {
    return this.save !== 'saved';
  }
  private read(): Scan {
    return isCode(this.path) ? scan(this.text) : { items: [], broken: false };
  }
  private partsNow() {
    return [...(isCode(this.path) ? partsOf(this.text, this.scan) : []), ...this.mineParts()];
  }
  private mineParts(): Part[] {
    return this.mine.map((m) => ({ key: `my:${m.id}`, kind: 'mine', name: m.name, count: 1, ranges: m.ranges }));
  }

  /** Whole lines, chosen by the user. Returns the key of the new part. */
  addMine(ranges: Range[], name: string): string {
    const id = Math.max(0, ...this.mine.map((m) => m.id)) + 1;
    this.mine = [...this.mine, { id, name, ranges: this.wholeLines(ranges) }];
    this.parts = this.partsNow();
    return `my:${id}`;
  }
  changeMine(key: string, change: { name?: string; ranges?: Range[] }) {
    const ranges = change.ranges && this.wholeLines(change.ranges);
    this.mine = this.mine.map((m) => (`my:${m.id}` === key ? { ...m, name: change.name ?? m.name, ranges: ranges ?? m.ranges } : m));
    this.parts = this.partsNow();
    if (!ranges) return;
    // Exactly these lines, also in the pane that is being used.
    for (const pane of this.panes) if (pane.key === key) pane.view.dispatch({ effects: setShown.of(ranges), annotations: synced.of(true) });
  }
  removeMine(key: string) {
    this.mine = this.mine.filter((m) => `my:${m.id}` !== key);
    this.parts = this.partsNow();
  }
  private wholeLines(ranges: Range[]): Range[] {
    const { doc } = this.state;
    return joinRanges(ranges.map((r) => ({ from: doc.lineAt(r.from).from, to: doc.lineAt(r.to).to })));
  }
  saveMine(): SavedMine[] {
    const { doc } = this.state;
    return this.mine.map(({ id, name, ranges }) => ({ id, name, lines: ranges.map((r) => ({ from: doc.lineAt(r.from).number, to: doc.lineAt(r.to).number, first: doc.lineAt(r.from).text })) }));
  }
  restoreMine(saved: SavedMine[]) {
    const { doc } = this.state;
    this.mine = saved.map(({ id, name, lines }) => ({
      id, name,
      ranges: this.wholeLines(lines.map(({ from, to, first }) => {
        // Changed by another program meanwhile: the nearest line that reads the same.
        let start = Math.min(from, doc.lines);
        for (let k = 0; k < doc.lines; k++) {
          const near = [from - k, from + k].find((n) => n >= 1 && n <= doc.lines && doc.line(n).text === first);
          if (near) { start = near; break; }
        }
        return { from: doc.line(start).from, to: doc.line(Math.min(doc.lines, start + to - from)).to };
      })),
    }));
    this.parts = this.partsNow();
  }
  part(key: string): Part | undefined {
    return this.parts.find((p) => p.key === key);
  }
  partAt(position: number): Part | undefined {
    return this.parts.find((p) => p.ranges.some((r) => position >= r.from && position <= r.to));
  }

  /** What was typed in one pane goes to the file and to the other panes. */
  fromPane(pane: Pane, tr: Transaction) {
    const event = tr.annotation(Transaction.userEvent);
    this.state = this.state.update({ changes: tr.changes, annotations: event ? Transaction.userEvent.of(event) : [] }).state;
    this.broadcast(tr.changes, pane);
    this.after();
  }

  /** Changes made by the editor itself. */
  edit(edits: Edit[], withPrevious = false) {
    if (!edits.length || this.readOnly) return;
    const changes = this.state.changes(edits);
    this.state = this.state.update({ changes, annotations: withPrevious ? [together.of(true)] : [], userEvent: 'input.complete' }).state;
    this.broadcast(changes);
    this.after();
  }

  /** Returns where something changed, so that the pane can go there. */
  step(back: boolean): number | null {
    if (this.readOnly || (back ? undoDepth(this.state) : redoDepth(this.state)) === 0) return null;
    let place: number | null = null;
    const command: StateCommand = back ? undo : redo;
    command({
      state: this.state,
      dispatch: (tr) => {
        this.state = tr.state;
        // Back to the change nearest to the cursor's part: the last one.
        tr.changes.iterChanges((_a, _b, _from, to) => (place = to));
        this.broadcast(tr.changes);
      },
    });
    this.after();
    return place;
  }

  private broadcast(changes: ChangeSet, except?: Pane) {
    this.parts = this.parts.map((p) => ({ ...p, ranges: p.ranges.map((r) => ({ from: changes.mapPos(r.from, -1), to: changes.mapPos(r.to, 1) })) }));
    this.mine = this.mine.map((m) => ({ ...m, ranges: joinRanges(m.ranges.map((r) => ({ from: changes.mapPos(r.from, -1), to: changes.mapPos(r.to, 1) }))) }));
    for (const pane of this.panes) if (pane !== except) pane.view.dispatch({ changes, annotations: [synced.of(true), Transaction.addToHistory.of(false)] });
  }

  private after() {
    this.version++;
    this.rescan();
    if (!this.readOnly) {
      if (this.save === 'saved' || this.save === 'failed') this.save = 'waiting';
      this.saveSoon();
    }
    this.changed(this, true);
  }

  rescan() {
    const next = this.read();
    const parts = [...partsOf(this.text, next), ...this.mineParts()];
    // While a brace is missing, parts that would vanish stay as they were.
    const keeps = !next.broken || this.parts.filter((p) => p.kind === 'function').every((p) => parts.some((q) => q.key === p.key));
    this.scan = next;
    if (keeps && isCode(this.path)) this.parts = parts;
    for (const pane of this.panes) this.fit(pane);
  }

  /** Shows a pane exactly its part. While someone types in it, it only grows. */
  fit(pane: Pane) {
    if (pane.key === 'all') return;
    const now = pane.view.state.field(shown).ranges;
    let part = this.part(pane.key);
    if (pane.key.startsWith('fn:') && now?.length) {
      const over = (p: Part) => p.kind === 'function' && p.ranges[0].from <= now.at(-1)!.to && p.ranges[0].to >= now[0].from;
      const inPlace = part && over(part) ? part : this.parts.find(over);
      if (inPlace && inPlace.key !== pane.key) {
        pane.key = inPlace.key;
        pane.renamed(inPlace.key);
      }
      part = inPlace ?? part;
    }
    const wanted: Range[] = part?.ranges ?? [];
    const next = pane.view.hasFocus && now ? joinRanges([...now, ...wanted]) : wanted.length ? wanted : (now ?? []);
    if (JSON.stringify(next) !== JSON.stringify(now)) pane.view.dispatch({ effects: setShown.of(next), annotations: synced.of(true) });
  }

  /* ---- Saving ---- */

  private saveSoon() {
    clearTimeout(this.timer);
    if (this.save === 'waiting') this.timer = setTimeout(() => void this.write(), SAVE_AFTER);
  }

  /** Saves now, if there is anything to save. */
  async write(): Promise<void> {
    clearTimeout(this.timer);
    if (this.saving) {
      await this.saving;
      return this.write();
    }
    if (this.save !== 'waiting' && this.save !== 'failed') return;
    this.saving = (async () => {
      const { version } = this;
      this.save = 'saving';
      this.changed(this, false);
      try {
        const { mtime } = await call('save', { path: this.path, text: this.text, mtime: this.mtime, encoding: this.encoding, eol: this.eol });
        this.mtime = mtime;
        this.save = version === this.version ? 'saved' : 'waiting';
      } catch (error) {
        const code = error instanceof ApiError ? error.code : '';
        this.save = code === 'CHANGED_ELSEWHERE' ? 'changedElsewhere' : code === 'NOT_FOUND' ? 'deleted' : 'failed';
        if (this.save === 'failed') this.failure = error;
      }
    })();
    await this.saving;
    this.saving = undefined;
    this.changed(this, false);
    this.saveSoon();
  }
  failure: unknown;

  /** For the moment the window closes, when nothing can be waited for. */
  writeAtOnce(): boolean {
    if (this.save === 'saved') return true;
    if (this.save !== 'waiting' || this.text.length > 15_000) return false;
    void call('save', { path: this.path, text: this.text, mtime: this.mtime, encoding: this.encoding, eol: this.eol }, true).catch(() => {});
    return true;
  }

  /** The file on disk has another time than the one known here. */
  async noticed(mtime: number | undefined) {
    await this.saving;
    if (mtime === this.mtime || this.readOnly) return;
    if (mtime === undefined) {
      if (this.save !== 'deleted') {
        this.save = 'deleted';
        this.changed(this, false);
      }
      return;
    }
    if (this.save === 'saved' || this.save === 'deleted') await this.reload();
    else if (mtime !== this.mtime) {
      clearTimeout(this.timer);
      this.save = 'changedElsewhere';
      this.changed(this, false);
    }
  }

  async reload() {
    const file = await call<OpenedFile>('read', { path: this.path });
    const [old, next] = [this.text, file.text];
    this.mtime = file.mtime;
    this.inherited = file.inherited;
    if (old !== next) {
      let from = 0;
      while (from < old.length && old[from] === next[from]) from++;
      let end = 0;
      while (end < Math.min(old.length, next.length) - from && old.at(-1 - end) === next.at(-1 - end)) end++;
      this.edit([{ from, to: old.length - end, insert: next.slice(from, next.length - end) }]);
    }
    clearTimeout(this.timer);
    this.save = 'saved';
    this.changed(this, false);
  }

  /** Keeps what is on the screen, over what is on disk. */
  async overwrite() {
    if (this.save === 'deleted') await call('create', { path: this.path, text: '' });
    this.mtime = (await call<OpenedFile>('read', { path: this.path })).mtime;
    this.save = 'waiting';
    await this.write();
  }
}
