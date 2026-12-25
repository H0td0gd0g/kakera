import { create } from 'zustand';
import { ENTRY, isCode, isSource, type Part } from '../shared/scan.ts';
import type { ApiIndex, BuildResult, CrescodeState, Design, DesignFunction, FileInfo, Folder, OpenedFile, ServerEvent, Settings, Status } from '../shared/types.ts';
import { DEFAULTS } from '../shared/types.ts';
import { newFunction, placeForFunction } from '../shared/win32.ts';
import { ApiError, call, explain } from './api.ts';
import { Doc, type SavedMine } from './docs.ts';
import type { Range } from '../shared/scan.ts';
import type { MenuState } from './ui.tsx';
import { Lsp, type Mark } from './lsp.ts';
import * as terminal from './terminal.ts';
import { kindName, type Language, preferred, speak, tr } from './i18n.ts';

export interface PaneInfo {
  id: number;
  path: string;
  key: string;
  size: number;
}
export interface Column {
  id: number;
  size: number;
  panes: PaneInfo[];
}
export type Tab = 'problems' | 'build' | 'run' | 'terminal' | 'search';
export interface Hit {
  path: string;
  line: number;
  column: number;
  text: string;
}
export type Dialog = { kind: 'folder'; create?: boolean } | { kind: 'settings' } | { kind: 'crescode' } | { kind: 'goto' } | { kind: 'rename'; title: string; name: string; done(name: string): void } | null;

interface State {
  ready: boolean;
  alive: boolean;
  folder: Folder | null;
  recent: string[];
  home: string;
  theme: 'light' | 'dark';
  language: Language;
  wine: boolean;
  columns: Column[];
  active: number | null;
  expanded: string[];
  /** The folders that are open in the list. */
  unfolded: string[];
  /** Goes up whenever something inside an open file changed. */
  tick: number;
  marks: Record<string, Mark[]>;
  building: boolean;
  running: boolean;
  result: BuildResult | null;
  buildError: string | null;
  output: string;
  tab: Tab;
  panel: boolean;
  /** Whether the list of files is shown. */
  sidebar: boolean;
  sidebarSize: number;
  panelSize: number;
  notice: { text: string; bad: boolean } | null;
  design: Design | null;
  designState: CrescodeState;
  designName: string;
  dialog: Dialog;
  menu: MenuState | null;
  /** What is being added in the list: a file or a folder inside `folder` ('' is the top), or a function to the file `path`. */
  adding: { kind: 'file' | 'folder'; folder: string } | { kind: 'function'; path: string } | null;
  search: string;
  /** The name whose uses are listed, rather than a search. */
  uses: string | null;
  hits: Hit[] | null;
}

export const useStore = create<State>(() => ({
  ready: false, alive: true, folder: null, recent: [], home: '', theme: 'light', language: 'ja', wine: true, columns: [], active: null, expanded: [], unfolded: [], tick: 0, marks: {},
  building: false, running: false, result: null, buildError: null, output: '', tab: 'problems', panel: true, sidebar: true, sidebarSize: 264, panelSize: 190,
  notice: null, design: null, designState: 'off', designName: '', dialog: null, menu: null, adding: null, search: '', uses: null, hits: null,
}));
const set = useStore.setState;
const get = useStore.getState;

export const docs = new Map<string, Doc>();
export let api: ApiIndex | null = null;
let nextId = 1;

export const lsp = new Lsp(
  (path, marks) => set((s) => ({ marks: { ...s.marks, [path]: marks } })),
  () => set((s) => ({ tick: s.tick + 1 })),
);

/* ---- Short messages at the bottom ---- */

let noticeTimer: ReturnType<typeof setTimeout>;
export function tell(text: string, bad = false) {
  clearTimeout(noticeTimer);
  set({ notice: { text, bad } });
  noticeTimer = setTimeout(() => set({ notice: null }), bad ? 10_000 : 5000);
}
export const fail = (error: unknown) => tell(explain(error), true);
const attempt = async (work: () => Promise<unknown>) => {
  try {
    await work();
    return true;
  } catch (error) {
    fail(error);
    return false;
  }
};

/* ---- Files ---- */

let tickTimer: ReturnType<typeof setTimeout> | undefined;
function tick() {
  clearTimeout(tickTimer);
  tickTimer = undefined;
  set((s) => ({ tick: s.tick + 1 }));
}
export const redraw = () => {
  tick();
  remember();
};
/** Chosen lines of files that are not open yet. */
let savedMine: Record<string, SavedMine[]> = {};
const loading = new Map<string, Promise<Doc>>();
export function load(path: string): Promise<Doc> {
  const open = docs.get(path);
  if (open) return Promise.resolve(open);
  let work = loading.get(path);
  if (!work) {
    work = call<OpenedFile>('read', { path }).then((file) => {
      const doc = new Doc(file, (doc, text) => {
        if (doc.save === 'failed') fail(doc.failure);
        if (text) lsp.changedText();
        else if (doc.save === 'saved') lsp.saved(doc);
        // The list follows typing a moment later, so that typing itself stays quick in long files.
        if (text) tickTimer ??= setTimeout(tick, 120);
        else tick();
        if (doc.mine.length) remember(); // their line numbers moved
      });
      if (savedMine[path]) doc.restoreMine(savedMine[path]);
      docs.set(path, doc);
      lsp.open(doc);
      set((s) => ({ tick: s.tick + 1 }));
      return doc;
    });
    loading.set(path, work);
    work.catch(() => {}).finally(() => loading.delete(path));
  }
  return work;
}
function forget(path: string) {
  const doc = docs.get(path);
  if (doc) savedMine[path] = doc.saveMine();
  docs.delete(path);
  lsp.close(path);
  set((s) => ({ marks: Object.fromEntries(Object.entries(s.marks).filter(([p]) => p !== path)) }));
}
export const saveAll = async () => {
  await Promise.all([...docs.values()].map((d) => d.write()));
};

function filesChanged({ files, folders, truncated }: Pick<Folder, 'files' | 'folders' | 'truncated'>) {
  const folder = get().folder;
  if (!folder) return;
  const before = folder.files.map((f) => f.path).join('\n');
  set({ folder: { ...folder, files, folders, truncated } });
  const times = new Map(files.map((f) => [f.path, f.mtime]));
  for (const doc of docs.values()) if (!doc.path.startsWith('/')) void doc.noticed(times.get(doc.path)).catch(fail);
  if (before !== files.map((f) => f.path).join('\n')) void call('lspCommands').catch(() => {});
}

/** `a/b/c.cpp` → `a`, `a/b` */
const foldersOf = (path: string) => path.split('/').slice(0, -1).map((_, k, all) => all.slice(0, k + 1).join('/'));
const unfold = (unfolded: string[], folders: string[]) => [...new Set([...unfolded, ...folders])];
export function toggleFolder(path: string) {
  set((s) => ({ unfolded: s.unfolded.includes(path) ? s.unfolded.filter((p) => p !== path) : [...s.unfolded, path] }));
  remember();
}
export const startAdding = (kind: 'file' | 'folder', folder = '') =>
  set((s) => ({ adding: { kind, folder }, unfolded: folder ? unfold(s.unfolded, [...foldersOf(folder), folder]) : s.unfolded }));
export async function createFolder(typed: string): Promise<boolean> {
  const path = typed.trim().replace(/\/+$/, '');
  return attempt(async () => {
    filesChanged(await call<Folder>('createFolder', { path }));
    set((s) => ({ unfolded: unfold(s.unfolded, [...foldersOf(path), path]) }));
    remember();
  });
}

export async function createFile(typed: string): Promise<boolean> {
  const name = typed.trim();
  if (!name) return false;
  const path = /\.\w+$/.test(name) ? name : `${name}.cpp`;
  const isHeader = /\.(?:h|hh|hpp|hxx)$/i.test(path);
  return attempt(async () => {
    const folder = await call<Folder>('create', { path, text: isHeader ? '#pragma once\n' : '' });
    filesChanged(folder);
    await load(path);
    set((s) => ({ expanded: [...new Set([...s.expanded, path])] }));
    openPart(path, 'all');
    if (isSource(path) && usesCMake()) tell(tr('addToLists', { path }));
  });
}
export const usesCMake = () => !!get().folder?.files.some((f) => f.path === 'CMakeLists.txt');
/** Lists for CMake that build the same as Kakera does without them. */
export async function makeLists(): Promise<boolean> {
  return attempt(async () => {
    await saveAll();
    const folder = await call<Folder>('makeLists');
    filesChanged(folder);
    openPart('CMakeLists.txt', 'all');
  });
}
export async function renameFile(from: string, typed: string): Promise<boolean> {
  const to = typed.trim();
  if (!to || to === from) return true;
  return attempt(async () => {
    await docs.get(from)?.write();
    const folder = await call<Folder>('rename', { from, to });
    const panes = get().columns.flatMap((c) => c.panes).filter((p) => p.path === from);
    const mine = docs.get(from)?.saveMine() ?? savedMine[from];
    delete savedMine[from];
    if (mine) savedMine[to] = mine;
    forget(from);
    if (panes.length || get().expanded.includes(from)) await load(to);
    set((s) => ({
      columns: s.columns.map((c) => ({ ...c, panes: c.panes.map((p) => (p.path === from ? { ...p, id: nextId++, path: to } : p)) })),
      expanded: s.expanded.map((p) => (p === from ? to : p)),
      unfolded: unfold(s.unfolded, foldersOf(to)),
    }));
    filesChanged(folder);
    remember();
  });
}
export const trashFile = (path: string) =>
  attempt(async () => {
    await docs.get(path)?.write();
    const folder = await call<Folder>('trash', { path });
    closeFile(path);
    delete savedMine[path];
    filesChanged(folder);
    tell(tr('trashed', { path }));
  });
export function closeFile(path: string) {
  set((s) => {
    const columns = s.columns.map((c) => ({ ...c, panes: c.panes.filter((p) => p.path !== path) })).filter((c) => c.panes.length);
    return { columns, active: columns[0]?.panes[0]?.id ?? null, expanded: s.expanded.filter((p) => p !== path) };
  });
  forget(path);
  remember();
}

export function toggle(path: string) {
  const isOpen = get().expanded.includes(path);
  set((s) => ({ expanded: isOpen ? s.expanded.filter((p) => p !== path) : [...s.expanded, path] }));
  if (!isOpen) load(path).catch(fail);
  remember();
}

/* ---- Panes ---- */

export type Place = 'here' | 'left' | 'right' | 'above' | 'below';
/** Where the cursor should go once the pane is there. */
export const goals = new Map<number, number>();
export const views = new Map<number, { go(position: number): void; focus(): void; at(): number }>();

const allPanes = () => get().columns.flatMap((c) => c.panes);
export const activePane = () => allPanes().find((p) => p.id === get().active);

export function openPart(path: string, key: string, place: Place = 'here', at: number | null = get().active, goal?: number) {
  const same = place === 'here' && allPanes().find((p) => p.path === path && p.key === key);
  if (same) {
    set({ active: same.id });
    const view = views.get(same.id);
    if (goal === undefined) view?.focus();
    else view?.go(goal);
    return;
  }
  if (place === 'here') passed();
  const pane: PaneInfo = { id: nextId++, path, key, size: 1 };
  if (goal !== undefined) goals.set(pane.id, goal);
  set((s) => {
    const columns = s.columns.map((c) => ({ ...c, panes: [...c.panes] }));
    const c = Math.max(0, columns.findIndex((x) => x.panes.some((p) => p.id === at)));
    if (!columns.length) columns.push({ id: nextId++, size: 1, panes: [pane] });
    else if (place === 'left' || place === 'right') columns.splice(c + (place === 'right' ? 1 : 0), 0, { id: nextId++, size: average(columns), panes: [pane] });
    else {
      const { panes } = columns[c];
      const k = Math.max(0, panes.findIndex((p) => p.id === at));
      if (place === 'here') panes.splice(k, 1, { ...pane, size: panes[k].size });
      else panes.splice(k + (place === 'below' ? 1 : 0), 0, { ...pane, size: average(panes) });
    }
    return { columns, active: pane.id, unfolded: path.startsWith('/') ? s.unfolded : unfold(s.unfolded, foldersOf(path)) };
  });
  load(path).catch((error) => {
    fail(error);
    closePane(pane.id);
  });
  remember();
}
const average = (items: { size: number }[]) => items.reduce((sum, x) => sum + x.size, 0) / items.length;

/* Where the cursor was before each jump, for going back and forward. */
interface Spot {
  path: string;
  key: string;
  position: number;
}
let behind: Spot[] = [];
let ahead: Spot[] = [];
const spot = (): Spot | null => {
  const pane = activePane();
  const position = pane && views.get(pane.id)?.at();
  return pane && position !== undefined ? { path: pane.path, key: pane.key, position: position as number } : null;
};
function passed() {
  const now = spot();
  if (!now) return;
  behind = [...behind.slice(-49), now];
  ahead = [];
}
export function goBack(back: boolean) {
  const from = back ? behind : ahead;
  const target = from.pop();
  const now = spot();
  if (!target) return tell(back ? tr('noBack') : tr('noForward'));
  if (!docs.has(target.path)) return goBack(back);
  const [keptBehind, keptAhead] = [behind, ahead];
  const key = target.key === 'all' || docs.get(target.path)!.part(target.key) ? target.key : 'all';
  openPart(target.path, key, 'here', get().active, target.position);
  behind = keptBehind;
  ahead = keptAhead;
  if (now) (back ? ahead : behind).push(now);
}

export function openWhole(path: string, position: number) {
  openPart(path, 'all', 'here', get().active, position);
}
export function closeOthers(id: number) {
  set((s) => ({ columns: s.columns.map((c) => ({ ...c, panes: c.panes.filter((p) => p.id === id) })).filter((c) => c.panes.length), active: id }));
  remember();
}

/* ---- Lines the user chose ---- */

function nameFor(doc: Doc, ranges: Range[]): string {
  const name = (at: number) => {
    const part = doc.parts.find((p) => p.kind !== 'mine' && p.ranges.some((r) => at >= r.from && at <= r.to));
    return part && (part.name || kindName(part.key));
  };
  const [first, last] = [name(ranges[0].from), name(ranges.at(-1)!.to)];
  if (first && last && first !== last) return `${first}〜${last}`;
  return first || last ? tr('partOf', { name: first ?? last! }) : tr('range');
}
/** Opens the selected lines in a pane of their own, and keeps them in the list. */
export function splitMine(doc: Doc, ranges: readonly Range[]) {
  // A selection that ends at the start of a line does not mean that line.
  const lines = ranges.map(({ from, to }) => ({ from, to: to > from && doc.state.doc.lineAt(to).from === to ? to - 1 : to }));
  const key = doc.addMine(lines, nameFor(doc, lines));
  set((s) => ({ tick: s.tick + 1, expanded: [...new Set([...s.expanded, doc.path])] }));
  openPart(doc.path, key, 'right');
}
export function renameMine(path: string, key: string) {
  const doc = docs.get(path);
  if (!doc) return;
  const done = (name: string) => {
    doc.changeMine(key, { name });
    tick();
    remember();
  };
  set({ dialog: { kind: 'rename', title: tr('rangeName'), name: doc.part(key)?.name ?? '', done } });
}
/** Only the entry in the list goes; the text stays. */
export function forgetMine(path: string, key: string) {
  for (const p of allPanes()) if (p.path === path && p.key === key) closePane(p.id);
  docs.get(path)?.removeMine(key);
  tick();
  remember();
}

/* ---- Names ---- */

const cannotAsk = () => lsp.state !== 'ready' && (tell(lsp.state === 'missing' ? tr('needClangd') : tr('notReady'), true), true);

export async function findUses(doc: Doc, position: number, name: string) {
  if (cannotAsk()) return;
  const answer: any[] | null = await lsp.ask('references', doc, position, { context: { includeDeclaration: true } }, 15_000);
  const hits: Hit[] = [];
  for (const { uri, range } of answer ?? []) {
    const path = lsp.path(uri);
    const text = path.startsWith('/') ? null : await load(path).catch(() => null);
    if (text) hits.push({ path, line: range.start.line + 1, column: range.start.character + 1, text: text.state.doc.line(Math.min(range.start.line + 1, text.state.doc.lines)).text });
  }
  if (!hits.length) return tell(tr('noUses', { name }));
  searchTurn++;
  set({ hits, uses: name, search: '', tab: 'search', panel: true });
}

export function renameAt(doc: Doc, position: number, name: string) {
  if (cannotAsk()) return;
  const done = async (next: string) => {
    if (!/^[A-Za-z_]\w*$/.test(next)) return tell(tr('fail.BAD_NAME'), true);
    const answer = await lsp.ask('rename', doc, position, { newName: next }, 15_000);
    const changes: [string, any[]][] = answer?.changes ? Object.entries(answer.changes) : (answer?.documentChanges ?? []).map((c: any) => [c.textDocument.uri, c.edits]);
    if (!changes.length) return tell(tr('cannotRename', { name }), true);
    const files = changes.map(([uri, edits]) => ({ path: lsp.path(uri), edits }));
    if (files.some((f) => f.path.startsWith('/'))) return tell(tr('outsideName', { name }), true);
    const open = await Promise.all(files.map((f) => load(f.path))).catch(fail);
    if (!open) return;
    let count = 0;
    files.forEach(({ edits }, k) => {
      const text = open[k].state.doc;
      const at = (p: any) => text.line(p.line + 1).from + p.character;
      count += edits.length;
      open[k].edit(edits.map((e) => ({ from: at(e.range.start), to: at(e.range.end), insert: e.newText })));
    });
    tell(tr('renamed', { name, next, files: files.length, count }));
  };
  set({ dialog: { kind: 'rename', title: tr('renameName', { name }), name, done } });
}

export function addFunctionTo(path: string) {
  if (!isCode(path)) return;
  load(path).catch(fail);
  set((s) => ({ sidebar: true, adding: { kind: 'function', path }, expanded: [...new Set([...s.expanded, path])], unfolded: unfold(s.unfolded, foldersOf(path)) }));
}

/** The next mistake, from where the cursor is. */
export function nextProblem(back: boolean) {
  const here = activePane();
  const doc = here && docs.get(here.path);
  const line = doc ? doc.state.doc.lineAt(Math.min(views.get(here.id)?.at() ?? 0, doc.state.doc.length)).number : 0;
  const all = Object.entries(get().marks).flatMap(([path, marks]) => marks.map((m) => ({ path, line: m.line + 1, column: m.column + 1 })));
  if (!all.length) return tell(tr('noProblems'));
  const paths = [here?.path ?? '', ...Object.keys(get().marks).filter((p) => p !== here?.path)];
  all.sort((a, b) => paths.indexOf(a.path) - paths.indexOf(b.path) || a.line - b.line);
  const after = back ? all.findLast((m) => m.path === here?.path && m.line < line) : all.find((m) => m.path !== here?.path || m.line > line);
  const next = after ?? (back ? all.at(-1)! : all[0]);
  void goTo(next.path, next.line, next.column);
}

export function closePane(id: number) {
  set((s) => {
    const columns = s.columns.map((c) => ({ ...c, panes: c.panes.filter((p) => p.id !== id) })).filter((c) => c.panes.length);
    const k = s.columns.findIndex((c) => c.panes.some((p) => p.id === id));
    const near = columns[Math.min(Math.max(k, 0), columns.length - 1)]?.panes[0]?.id ?? null;
    return { columns, active: s.active === id ? near : s.active };
  });
  remember();
}
export function renamePane(id: number, key: string) {
  set((s) => ({ columns: s.columns.map((c) => ({ ...c, panes: c.panes.map((p) => (p.id === id ? { ...p, key } : p)) })) }));
  remember();
}
export function resize(sizes: Map<number, number>) {
  set((s) => ({ columns: s.columns.map((c) => ({ ...c, size: sizes.get(c.id) ?? c.size, panes: c.panes.map((p) => ({ ...p, size: sizes.get(p.id) ?? p.size })) })) }));
}

/** Goes to a place in a file, in a pane that already shows it if there is one. */
export async function goTo(path: string, line: number, column = 1) {
  try {
    const doc = await load(path);
    const at = doc.state.doc.line(Math.min(Math.max(1, line), doc.state.doc.lines));
    goToPosition(doc, Math.min(at.to, at.from + Math.max(0, column - 1)));
  } catch (error) {
    fail(error);
  }
}
export function goToPosition(doc: Doc, position: number) {
  const part = doc.path.startsWith('/') ? undefined : doc.partAt(position); // headers of Windows are read whole
  const panes = allPanes().filter((p) => p.path === doc.path);
  const shows = (p: PaneInfo) => p.key === 'all' || doc.part(p.key)?.ranges.some((r) => position >= r.from && position <= r.to);
  const pane = panes.find((p) => p.id === get().active && shows(p)) ?? panes.find((p) => p.key === part?.key) ?? panes.find(shows);
  openPart(doc.path, pane?.key ?? part?.key ?? 'all', 'here', get().active, position);
}

/** Undo and redo belong to the file; the pane goes to where something changed. */
export function step(doc: Doc, back: boolean) {
  const place = doc.step(back);
  if (place === null) return;
  const here = activePane();
  const ranges = here && (here.key === 'all' ? [{ from: 0, to: Infinity }] : doc.part(here.key)?.ranges);
  if (here?.path === doc.path && ranges?.some((r) => place >= r.from && place <= r.to)) views.get(here.id)?.go(place);
  else if (doc.partAt(place)) goToPosition(doc, place);
}

/* ---- Functions ---- */

export async function addFunction(path: string, typed: string, designed?: DesignFunction): Promise<boolean> {
  const made = newFunction(typed, path, designed);
  if (!made) {
    tell(tr('badFunction'), true);
    return false;
  }
  const doc = await load(path).catch(fail);
  if (!doc) return false;
  if (doc.parts.some((p) => p.name === made.name && p.kind === 'function') && !typed.includes('(')) {
    openPart(path, `fn:${made.name}`);
    return true;
  }
  const here = activePane();
  const place = placeForFunction(doc.text, doc.scan, here?.path === path && here.key.startsWith('fn:') ? here.key.slice(3) : null);
  doc.edit([{ from: place.from, to: place.to, insert: place.insert.replace('$', () => made.text) }]);
  const body = place.at + made.text.indexOf('{') + 2;
  const line = doc.state.doc.lineAt(body);
  const part = doc.partAt(place.at + made.text.indexOf('{'));
  // The cursor waits on the first line of the body.
  openPart(path, part?.key ?? 'all', 'here', get().active, line.to);
  return true;
}

/** The first line of a kind of part that the file does not have yet. */
export function startPart(doc: Doc, key: string): number {
  const order = ['header', 'type', 'variable'];
  const earlier = doc.scan.items.filter((x) => order.slice(0, order.indexOf(key) + 1).includes(x.kind));
  const last = earlier.at(-1);
  if (last) {
    doc.edit([{ from: last.to, to: last.to, insert: '\n\n' }]);
    return last.to + 2;
  }
  doc.edit([{ from: 0, to: 0, insert: doc.text ? '\n\n' : '\n' }]);
  return 0;
}

/* ---- Building and running ---- */

export async function build(thenRun = false) {
  const { building, running, folder } = get();
  if (building || !folder) return;
  if (thenRun && running) return tell(tr('alreadyRunning'), true);
  set({ building: true, buildError: null, panel: true, tab: 'build' });
  try {
    await saveAll();
    const stuck = [...docs.values()].find((d) => d.dirty && !d.readOnly);
    if (stuck) throw new Error(tr('stuck', { path: stuck.path }));
    const here = activePane();
    const result = await call<BuildResult>('build', { active: here?.path ?? null });
    set({ result, building: false });
    if (!result.ok || !thenRun) return;
    if (result.kind === 'none') return tell(tr('nothingToRun'));
    if (result.kind === 'dll') return tell(tr('dllOnly'));
    set({ output: '', tab: 'run', running: true });
    try {
      const { first } = await call('run', { exe: result.output });
      set({ wine: true });
      if (first) tell(tr('firstRun'));
    } catch (error) {
      set({ running: false, output: `${explain(error)}\n` });
      if (error instanceof ApiError && error.code === 'NO_WINE') set({ wine: false });
    }
  } catch (error) {
    set({ building: false, result: null, buildError: error instanceof ApiError ? explain(error) : (error as Error).message });
  }
}
export const stop = () => call('stop').catch(fail);

export async function changeSettings(change: Partial<Settings>) {
  const { folder } = get();
  if (!folder) return;
  await attempt(async () => {
    const { settings, missing } = await call<{ settings: Settings; missing: string[] }>('settings', { settings: { ...folder.settings, ...change } });
    set((s) => ({ folder: s.folder && { ...s.folder, settings } }));
    if ('arch' in change || 'includes' in change) startLsp();
    // Headers may now reach the open files in another way.
    if ('includes' in change) {
      for (const doc of docs.values()) if (!doc.readOnly) void call<OpenedFile>('read', { path: doc.path }).then((file) => (doc.inherited = file.inherited), () => {});
    }
    if ('includes' in change && missing.length) tell(tr('noIncludeFolder', { paths: missing.join(', ') }), true);
    if ('crescode' in change) await refreshDesign();
  });
}

/* ---- Search ---- */

let searchTurn = 0;
export async function search(query: string) {
  const turn = ++searchTurn;
  set({ search: query, uses: null });
  if (!query) return set({ hits: null });
  await saveAll();
  const hits = await call<Hit[]>('search', { query, caseSensitive: /[A-Z]/.test(query) }).catch(() => []);
  if (turn === searchTurn) set({ hits });
}

/* ---- Crescode ---- */

export async function refreshDesign() {
  if (!get().folder?.settings.crescode) return set({ design: null, designState: 'off', designName: '' });
  const answer = await call<{ state: CrescodeState; name?: string; design?: Design }>('design').catch(() => null);
  if (!answer) return;
  const s = get();
  if (answer.state === s.designState && JSON.stringify(answer.design ?? null) === JSON.stringify(answer.state === 'ready' ? s.design : null)) return;
  // While Crescode is closed, the last design stays visible.
  set({ designState: answer.state, ...(answer.design ? { design: answer.design, designName: answer.name ?? '' } : {}) });
}
export const setStatus = (id: string, status: Status) =>
  attempt(async () => {
    await call('setStatus', { id, status });
    set((s) => ({ design: s.design && { ...s.design, functions: s.design.functions.map((f) => (f.id === id ? { ...f, status } : f)) } }));
  });

export const plainName = (name: string) => /([\w~:]+)\s*(?:\(.*)?$/s.exec(name.trim())?.[1] ?? name.trim();
const lastName = (name: string) => name.slice(name.lastIndexOf(':') + 1);

/** The designed functions of a file, matched with the ones in the code by name. */
export function designOf(design: Design | null, path: string, files: FileInfo[]): DesignFunction[] {
  const file = design?.files.find((f) => fileFor(f.name, files) === path);
  return file ? design!.functions.filter((f) => f.fileId === file.id) : [];
}
export function fileFor(name: string, files: FileInfo[]): string | undefined {
  const wanted = name.trim().replace(/^\.\//, '');
  return files.find((f) => f.path === wanted)?.path ?? files.find((f) => f.path.split('/').at(-1) === wanted.split('/').at(-1))?.path;
}
export function matching(design: DesignFunction[], part: Part): DesignFunction | undefined {
  return design.find((d) => plainName(d.name) === part.name) ?? design.find((d) => lastName(plainName(d.name)) === lastName(part.name));
}

/* ---- Folders, and what is remembered ---- */

let rememberTimer: ReturnType<typeof setTimeout>;
export function remember() {
  clearTimeout(rememberTimer);
  rememberTimer = setTimeout(() => {
    const { folder, columns, active, expanded, unfolded } = get();
    if (!folder) return;
    const own = columns.map((c) => ({ ...c, panes: c.panes.filter((p) => !p.path.startsWith('/')) })).filter((c) => c.panes.length);
    for (const doc of docs.values()) savedMine[doc.path] = doc.saveMine();
    const mine = Object.fromEntries(Object.entries(savedMine).filter(([, list]) => list.length));
    void call('state', { key: 'layouts', value: { [folder.root]: { columns: own, active, expanded, unfolded, mine } } }).catch(() => {});
  }, 400);
}
/** Goes to the terminal, or back to the editor from there. */
export function toggleTerminal() {
  const { tab, panel, active } = get();
  if (panel && tab === 'terminal' && terminal.hasFocus()) {
    set({ panel: false });
    if (active !== null) views.get(active)?.focus();
  } else if (panel && tab === 'terminal') terminal.focus();
  else set({ panel: true, tab: 'terminal' });
  rememberSizes();
}
export function toggleSidebar() {
  set((s) => ({ sidebar: !s.sidebar, adding: null }));
  rememberSizes();
}
export function rememberSizes() {
  const { sidebar, sidebarSize, panelSize, panel } = get();
  void call('state', { key: 'sizes', value: { sidebar, sidebarSize, panelSize, panel } }).catch(() => {});
  remember();
}
export function setTheme(theme: 'light' | 'dark') {
  document.documentElement.dataset.theme = theme;
  set({ theme });
  void call('state', { key: 'theme', value: theme }).catch(() => {});
}

export function setLanguage(language: Language) {
  // The window is drawn anew in the other language, and the cursor stays where it is.
  const { active } = get();
  const at = active === null ? undefined : views.get(active)?.at();
  if (active !== null && at !== undefined) goals.set(active, at);
  speak(language);
  set({ language, notice: null });
  void call('state', { key: 'language', value: language }).catch(() => {});
}

const startLsp = () => {
  const { folder } = get();
  if (folder) void lsp.start(folder.root, docs.values());
};

let openRoot = '';
async function show(folder: Folder, layouts: Record<string, any>) {
  docs.clear();
  views.clear();
  behind = [];
  ahead = [];
  savedMine = { ...layouts?.[folder.root]?.mine };
  set({ folder, columns: [], active: null, expanded: [], unfolded: [], marks: {}, result: null, buildError: null, output: '', hits: null, uses: null, search: '', dialog: null, menu: null, adding: null, design: null, designState: 'off', tab: 'problems' });
  if (openRoot !== folder.root) terminal.leave();
  openRoot = folder.root;
  document.title = `${folder.name} - Kakera`;
  startLsp();
  void refreshDesign();
  const paths = new Set(folder.files.map((f) => f.path));
  const saved = layouts?.[folder.root];
  const columns: Column[] = (saved?.columns ?? [])
    .map((c: Column) => ({ id: nextId++, size: c.size, panes: c.panes.filter((p) => paths.has(p.path)) }))
    .filter((c: Column) => c.panes.length);
  if (columns.length) {
    let active: number | null = null;
    for (const c of columns)
      c.panes = c.panes.map((p) => {
        const id = nextId++;
        if (p.id === saved.active) active = id;
        return { ...p, id };
      });
    const known = new Set(folder.folders);
    const expanded: string[] = (saved.expanded ?? []).filter((p: string) => paths.has(p));
    await Promise.all([...new Set([...columns.flatMap((c) => c.panes.map((p) => p.path)), ...expanded])].map((p) => load(p).catch(() => {})));
    // A function that was deleted meanwhile has nothing to show.
    const kept = columns
      .map((c) => ({ ...c, panes: c.panes.filter((p) => docs.has(p.path) && (p.key === 'all' || docs.get(p.path)!.part(p.key))) }))
      .filter((c) => c.panes.length);
    return set({ columns: kept, active: kept.some((c) => c.panes.some((p) => p.id === active)) ? active : (kept[0]?.panes[0]?.id ?? null), expanded, unfolded: saved.unfolded?.filter((p: string) => known.has(p)) ?? unfold([], expanded.flatMap(foldersOf)) });
  }
  // The first time: the file with main, opened at main.
  const code = folder.files.filter((f) => isCode(f.path)).slice(0, 40);
  await Promise.all(code.map((f) => load(f.path).catch(() => {})));
  const first = code.map((f) => docs.get(f.path)).find((d) => d?.parts.some((p) => ENTRY.test(p.name))) ?? docs.get(code[0]?.path);
  if (!first) return;
  set({ expanded: [first.path] });
  openPart(first.path, first.parts.find((p) => ENTRY.test(p.name))?.key ?? first.parts.find((p) => p.kind === 'function')?.key ?? 'all');
}

export async function openFolder(path: string) {
  await saveAll();
  const folder = await call<Folder>('openFolder', { path });
  const { state } = await call('start');
  set({ recent: state.recent ?? [] });
  await show(folder, state.layouts);
}
export async function newFolder(parent: string, name: string, template: string) {
  await saveAll();
  const folder = await call<Folder>('newFolder', { parent, name, template });
  const { state } = await call('start');
  set({ recent: state.recent ?? [] });
  await show(folder, state.layouts);
}

export async function start() {
  const { folder, state, wine, home } = await call('start');
  const theme = state.theme === 'dark' ? 'dark' : 'light';
  document.documentElement.dataset.theme = theme;
  const language = state.language === 'ja' || state.language === 'en' ? state.language : preferred();
  speak(language);
  const { sidebar = true, sidebarSize = 264, panelSize = 190, panel = true } = state.sizes ?? {};
  set({ ready: true, wine, home, recent: state.recent ?? [], theme, language, sidebar, sidebarSize, panelSize, panel });
  call<ApiIndex>('api').then((index) => (api = index), fail);
  if (folder) await show(folder, state.layouts);
  setInterval(() => document.visibilityState === 'visible' && void refreshDesign(), 4000);
}

export function receive(event: ServerEvent) {
  if (event.type === 'files') filesChanged(event);
  // Programs that print without end must not fill the memory.
  else if (event.type === 'output') set((s) => ({ output: (s.output + event.text).slice(-200_000) }));
  else if (event.type === 'exit') {
    const code = event.stopped ? tr('stopped') : tr('ended', { code: event.code ?? tr('unknown') });
    set((s) => ({ running: false, output: `${s.output}${!s.output || s.output.endsWith('\n') ? '' : '\n'}--- ${code} ---\n` }));
  } else if (event.type === 'lsp') lsp.receive(event.message);
  else if (event.type === 'terminal') terminal.received(event.text, event.at);
  else if (event.type === 'terminalExit') terminal.ended();
  else if (event.type === 'lspExit') lsp.exited(startLsp);
}

export const DEFAULT_SETTINGS = DEFAULTS;
