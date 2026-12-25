/** The code editor inside a pane. */
import { acceptCompletion, autocompletion, closeBrackets, closeBracketsKeymap, type Completion, type CompletionContext, completionKeymap, type CompletionResult } from '@codemirror/autocomplete';
import { copyLineDown, defaultKeymap, indentLess, indentMore, moveLineDown, moveLineUp, selectParentSyntax } from '@codemirror/commands';
import { cpp } from '@codemirror/lang-cpp';
import { bracketMatching, HighlightStyle, indentOnInput, indentUnit, syntaxHighlighting } from '@codemirror/language';
import { type Diagnostic, setDiagnostics } from '@codemirror/lint';
import { highlightSelectionMatches, search, searchKeymap, selectNextOccurrence } from '@codemirror/search';
import { EditorSelection, EditorState, type Extension, Prec, StateEffect, StateField } from '@codemirror/state';
import { Decoration, type DecorationSet, drawSelection, EditorView, highlightActiveLine, highlightActiveLineGutter, highlightSpecialChars, hoverTooltip, keymap, lineNumbers, showTooltip, type Tooltip, ViewPlugin, type ViewUpdate, WidgetType } from '@codemirror/view';
import { tags as t } from '@lezer/highlight';
import { isCode, mask, type Range, scan } from '../shared/scan.ts';
import { addIncludes, addStdio, callsBetween, errorCheck } from '../shared/win32.ts';
import type { Doc, Pane } from './docs.ts';
import type { Mark } from './lsp.ts';
import { edgeMoved, shown, showParts, synced } from './shown.ts';
import { api, findUses, goBack, goTo, lsp, redraw, renameAt, splitMine, step, tell } from './store.ts';
import { isJapanese, kindName, tr } from './i18n.ts';

const colors = HighlightStyle.define([
  { tag: [t.keyword, t.modifier, t.controlKeyword, t.operatorKeyword, t.definitionKeyword, t.bool, t.null, t.self], color: 'var(--code-keyword)' },
  { tag: [t.typeName, t.standard(t.typeName), t.namespace], color: 'var(--code-type)' },
  { tag: [t.string, t.character, t.special(t.string)], color: 'var(--code-string)' },
  { tag: [t.number, t.literal], color: 'var(--code-number)' },
  { tag: [t.comment, t.lineComment, t.blockComment], color: 'var(--code-comment)' },
  { tag: [t.processingInstruction, t.macroName, t.meta], color: 'var(--code-macro)' },
  { tag: [t.function(t.variableName), t.function(t.definition(t.variableName))], color: 'var(--accent)' },
]);

/* ---- Windows headers are added while typing ---- */

function headersFor(doc: Doc, update: ViewUpdate) {
  if (!api || !isCode(doc.path)) return;
  let wrote = false;
  const spans: { from: number; to: number }[] = [];
  update.changes.iterChanges((_a, _b, from, to, text) => {
    if (text.length) wrote = true;
    spans.push({ from: update.state.doc.lineAt(from).from, to: update.state.doc.lineAt(to).to });
  });
  if (!wrote || !spans.some((s) => update.state.sliceDoc(s.from, s.to).includes('('))) return;
  const { text } = doc;
  const { code } = mask(text);
  const names = new Set(spans.flatMap((s) => callsBetween(code, s.from, s.to, api!)));
  const fresh = [...names].filter((name) => !doc.handled.has(name));
  if (!fresh.length) return;
  for (const name of fresh) doc.handled.add(name);
  const { edits, added } = addIncludes(text, fresh, api, doc.inherited, scan(text));
  if (!added.length) return;
  doc.edit(edits, true);
  tell(tr('headersAdded', { names: added.map((h) => `<${h}>`).join(' ') }));
}

/* ---- Checks for errors ---- */

/** The scan of the text as it is now. A pane that is still being updated may be a step behind. */
const checkAt = (doc: Doc, position: number) => (api && isCode(doc.path) && !doc.readOnly ? errorCheck(doc.text, position, scan(doc.text), api, doc.path) : undefined);

export const hasCheck = (doc: Doc, position: number) => checkAt(doc, position) !== undefined;

export function insertCheck(doc: Doc, view: EditorView): boolean {
  const check = checkAt(doc, view.state.selection.main.head);
  if (!check) {
    tell(tr('noCheck'));
    return true;
  }
  const more = addStdio(doc.text, doc.inherited, doc.path);
  doc.edit([...check.edits, ...more]);
  const moved = more.reduce((sum, e) => sum + (e.from <= check.cursor ? e.insert.length : 0), 0);
  view.dispatch({ selection: { anchor: check.cursor + moved }, scrollIntoView: true });
  view.focus();
  return true;
}

class CheckHint extends WidgetType {
  private readonly doc: Doc;
  constructor(doc: Doc) {
    super();
    this.doc = doc;
  }
  eq() {
    return true;
  }
  toDOM(view: EditorView) {
    const button = document.createElement('button');
    button.className = 'cm-check-hint';
    button.textContent = tr('addCheck');
    button.title = 'Alt+Enter';
    button.tabIndex = -1;
    button.onmousedown = (event) => {
      event.preventDefault();
      insertCheck(this.doc, view);
    };
    return button;
  }
  ignoreEvent() {
    return true;
  }
}
/** Offers the check at the end of the line, once the cursor has rested there. */
const checkHint = (doc: Doc) =>
  ViewPlugin.fromClass(
    class {
      decorations: DecorationSet = Decoration.none;
      private timer: ReturnType<typeof setTimeout> | undefined;
      constructor(view: EditorView) {
        this.later(view);
      }
      update(update: ViewUpdate) {
        if (update.docChanged || update.selectionSet || update.focusChanged) {
          this.decorations = Decoration.none;
          this.later(update.view);
        }
      }
      later(view: EditorView) {
        clearTimeout(this.timer);
        this.timer = setTimeout(() => {
          const { main } = view.state.selection;
          if (!view.hasFocus || !main.empty || view.state.doc.length !== doc.state.doc.length || !checkAt(doc, main.head)) return;
          this.decorations = Decoration.set(Decoration.widget({ widget: new CheckHint(doc), side: 1 }).range(view.state.doc.lineAt(main.head).to));
          view.dispatch({});
        }, 250);
      }
      destroy() {
        clearTimeout(this.timer);
      }
    },
    { decorations: (plugin) => plugin.decorations },
  );

/* ---- clangd ---- */

const KINDS: Record<number, string> = { 2: 'method', 3: 'function', 4: 'class', 5: 'property', 6: 'variable', 7: 'class', 8: 'class', 9: 'namespace', 10: 'property', 13: 'enum', 14: 'keyword', 20: 'constant', 21: 'constant', 22: 'class' };

/** Puts the parentheses of a call, with the cursor between them. */
function applyCall(name: string, params: boolean) {
  return (view: EditorView, _: Completion, from: number, to: number) => {
    const follows = view.state.sliceDoc(to, to + 1) === '(';
    view.dispatch({
      changes: { from, to, insert: follows ? name : `${name}()` },
      selection: EditorSelection.cursor(from + name.length + (follows ? 0 : params ? 1 : 2)),
      userEvent: 'input.complete',
    });
    if (params) askSignature(view);
  };
}

const complete = (doc: Doc) => async (context: CompletionContext): Promise<CompletionResult | null> => {
  const word = context.matchBefore(/\w*/)!;
  const member = context.matchBefore(/(?:\.|->|::)\w*/);
  const include = context.matchBefore(/^\s*#\s*include\s*[<"][\w./]*/);
  if (!context.explicit && !member && !include && word.to - word.from < 2) return null;
  if (/^\d/.test(word.text)) return null;
  const answer = await lsp.ask('completion', doc, context.pos, { context: { triggerKind: 1 } }, 3000);
  if (context.aborted) return null;
  const seen = new Set<string>();
  const options: Completion[] = (answer?.items ?? []).flatMap((item: any, k: number): Completion[] => {
    const insert: string = item.textEdit?.newText ?? item.insertText ?? item.label.trim();
    const label: string = item.filterText ?? insert;
    if (seen.has(insert) && item.kind !== 3) return [];
    seen.add(insert);
    const callable = [2, 3].includes(item.kind) && /\(/.test(item.label) && !include;
    const params = callable && !/\(\s*\)/.test(item.label);
    const signature = callable ? item.label.trim().slice(item.label.trim().indexOf('(')) : '';
    return [{
      label, type: KINDS[item.kind] ?? 'text', boost: -k,
      detail: [signature, item.detail].filter(Boolean).join(' '),
      apply: callable ? applyCall(insert.replace(/\(.*$/s, ''), params) : insert,
    }];
  });
  // Functions whose header is not there yet. It is added once the call is written.
  if (api && word.text.length >= 3 && !member && !include && isCode(doc.path)) {
    const start = word.text.toLowerCase();
    let found = 0;
    for (const name in api.functions) {
      if (found >= 40) break;
      if (!name.toLowerCase().startsWith(start) || seen.has(name)) continue;
      found++;
      options.push({ label: name, type: 'function', boost: -99, detail: `<${api.functions[name].h}>`, apply: applyCall(name, true) });
    }
  }
  if (!options.length) return null;
  const from = include ? context.pos - /[\w.]*$/.exec(include.text)![0].length : word.from;
  return { from, options, validFor: include ? undefined : /^\w*$/ };
};

function note(markdown: string): HTMLElement {
  const box = document.createElement('div');
  box.className = 'doc-tip';
  for (const [k, piece] of markdown.split(/```\w*\n?/).entries()) {
    const text = piece.trim().replace(k % 2 ? /$^/ : /^#+ |^---$|\\(?=[^\w\s])/gm, '').trim();
    if (!text) continue;
    const element = document.createElement(k % 2 ? 'pre' : 'div');
    element.textContent = text;
    box.append(element);
  }
  return box;
}

const hover = (doc: Doc) =>
  hoverTooltip(async (view, position) => {
    if (!/\w/.test(view.state.sliceDoc(position, position + 1))) return null;
    const answer = await lsp.ask('hover', doc, position);
    const value = answer?.contents?.value;
    if (!value) return null;
    const word = view.state.wordAt(position);
    return { pos: word?.from ?? position, end: word?.to, above: true, create: () => ({ dom: note(value) }) };
  }, { hideOnChange: true });

const setSignature = StateEffect.define<Tooltip | null>();
const signature = StateField.define<Tooltip | null>({
  create: () => null,
  update(value, tr) {
    for (const effect of tr.effects) if (effect.is(setSignature)) return effect.value;
    return value && tr.docChanged ? { ...value, pos: tr.changes.mapPos(value.pos) } : value;
  },
  provide: (field) => showTooltip.from(field),
});
const askers = new WeakMap<EditorView, (view: EditorView) => void>();
const askSignature = (view: EditorView) => askers.get(view)?.(view);
/** Shows the parameters while the cursor is between the parentheses of a call. */
const signatureHelp = (doc: Doc) => {
  let turn = 0;
  const ask = async (view: EditorView) => {
    const mine = ++turn;
    const position = view.state.selection.main.head;
    const answer = await lsp.ask('signatureHelp', doc, position);
    if (mine !== turn || view.state.selection.main.head !== position || !view.dom.isConnected) return;
    const active = answer?.signatures?.[answer.activeSignature ?? 0];
    if (!active) return void (view.state.field(signature) && view.dispatch({ effects: setSignature.of(null) }));
    const parameter = active.parameters?.[active.activeParameter ?? answer.activeParameter ?? 0]?.label;
    const create = () => {
      const dom = document.createElement('div');
      dom.className = 'doc-tip';
      const line = document.createElement('pre');
      const [from, to] = Array.isArray(parameter) ? parameter : [0, 0];
      const strong = document.createElement('b');
      strong.textContent = active.label.slice(from, to);
      line.append(active.label.slice(0, from), strong, active.label.slice(to));
      dom.append(line);
      return { dom };
    };
    view.dispatch({ effects: setSignature.of({ pos: position, above: true, create }) });
  };
  return [
    signature,
    ViewPlugin.define((view) => (askers.set(view, (view) => setTimeout(() => void ask(view))), {})),
    EditorView.updateListener.of((update) => {
      const isOpen = update.state.field(signature) !== null;
      let typed = false;
      if (update.docChanged && update.transactions.some((tr) => tr.isUserEvent('input'))) update.changes.iterChanges((_a, _b, _c, _d, text) => (typed ||= /[(,]/.test(text.toString())));
      if (typed || (isOpen && (update.docChanged || update.selectionSet))) setTimeout(() => void ask(update.view));
    }),
    Prec.highest(keymap.of([{ key: 'Escape', run: (view) => view.state.field(signature) !== null && (turn++, view.dispatch({ effects: setSignature.of(null) }), true) }])),
    EditorView.domEventHandlers({ blur: (_, view) => void (view.state.field(signature) && setTimeout(() => view.dispatch({ effects: setSignature.of(null) }))) }),
  ];
};

export async function toDefinition(doc: Doc, position: number) {
  const answer = await lsp.ask('definition', doc, position);
  const place = Array.isArray(answer) ? answer[0] : answer;
  if (!place) return tell(tr('noDefinition'));
  await goTo(lsp.path(place.uri), place.range.start.line + 1, place.range.start.character + 1);
}

export function diagnosticsFor(state: EditorState, marks: Mark[]): Diagnostic[] {
  const at = (line: number, column: number) => {
    const row = state.doc.line(Math.min(line + 1, state.doc.lines));
    return Math.min(row.to, row.from + column);
  };
  return marks.map((m) => {
    const from = at(m.line, m.column);
    return { from, to: Math.max(from, at(m.endLine, m.endColumn)), severity: m.severity, message: m.message };
  });
}
export const showMarks = (view: EditorView, marks: Mark[]) => view.dispatch(setDiagnostics(view.state, diagnosticsFor(view.state, marks)));

/** The search field of CodeMirror; its own words are English. */
const JAPANESE = {
  Find: '検索', Replace: '置き換える文字', next: '次へ', previous: '前へ', all: 'すべて選ぶ', 'match case': '大文字と小文字を区別', regexp: '正規表現', 'by word': '単語ごと',
  replace: '置き換え', 'replace all': 'すべて置き換え', close: '閉じる', 'current match': '今の一致', 'on line': '行', 'replaced match on line $': '$行目を置き換えました', 'replaced $ matches': '$か所を置き換えました', 'Go to line': '行へ移動', go: '移動',
};

/* ---- Everything together ---- */

export function makeView(parent: HTMLElement, doc: Doc, key: string, events: { focused(): void; renamed(key: string): void; menu(event: MouseEvent, view: EditorView): void }): Pane {
  const whole = key === 'all';
  const code = isCode(doc.path);
  const unit = /^\t/m.test(doc.text) ? '\t' : /^( {2}|\t)\S/m.test(doc.text) && !/^ {4}\S/m.test(doc.text) ? '  ' : '    ';
  const extensions: Extension[] = [
    ...(doc.separator ? [EditorState.lineSeparator.of(doc.separator)] : []),
    showParts,
    EditorState.allowMultipleSelections.of(true),
    EditorState.readOnly.of(doc.readOnly),
    EditorState.tabSize.of(4),
    indentUnit.of(unit),
    lineNumbers({ domEventHandlers: { mousedown: selectLines } }),
    edgeMoved.of((top, lines, begin) => moveEdge(doc, pane, top, lines, begin)),
    highlightActiveLineGutter(),
    highlightSpecialChars(),
    drawSelection(),
    highlightActiveLine(),
    highlightSelectionMatches(),
    indentOnInput(),
    bracketMatching(),
    syntaxHighlighting(colors),
    // Read from the event itself: with Caps Lock on, a keymap mixes up Ctrl+Z and Ctrl+Shift+Z.
    Prec.highest(
      EditorView.domEventHandlers({
        keydown: (event) => {
          const key = event.key.toLowerCase();
          if (!event.ctrlKey || event.altKey || (key !== 'z' && key !== 'y')) return false;
          event.preventDefault();
          step(doc, key === 'z' && !event.shiftKey);
          return true;
        },
      }),
    ),
    Prec.highest(
      keymap.of([
        { key: 'Alt-Enter', run: (view) => insertCheck(doc, view) },
        ...['F12', 'Ctrl-b'].map((key) => ({ key, run: (view: EditorView) => (void toDefinition(doc, view.state.selection.main.head), true) })),
        { key: 'Alt-F7', run: (view) => withName(view, (name, at) => void findUses(doc, at, name)) },
        { key: 'Shift-F6', run: (view) => withName(view, (name, at) => !doc.readOnly && renameAt(doc, at, name)) },
        { key: 'Ctrl-Shift-e', run: (view) => (view.state.selection.ranges.some((r) => !r.empty) ? splitMine(doc, view.state.selection.ranges.filter((r) => !r.empty)) : tell(tr('selectRange')), true) },
        { key: 'Ctrl-Alt-ArrowLeft', run: () => (goBack(true), true) },
        { key: 'Ctrl-Alt-ArrowRight', run: () => (goBack(false), true) },
        { key: 'Ctrl-w', run: selectParentSyntax, preventDefault: true },
        { key: 'Ctrl-d', run: copyLineDown, preventDefault: true },
        { key: 'Alt-j', run: selectNextOccurrence, preventDefault: true },
        { key: 'Ctrl-p', run: (view) => (askSignature(view), true), preventDefault: true },
        ...['Shift-Alt-', 'Ctrl-Shift-'].flatMap((keys) => [{ key: `${keys}ArrowUp`, run: moveLineUp }, { key: `${keys}ArrowDown`, run: moveLineDown }]),
      ]),
    ),
    // In a part, Ctrl+F searches the whole folder in the panel below: most of the file is hidden here.
    ...(whole ? [search({ top: true }), keymap.of(searchKeymap), EditorState.phrases.of(isJapanese() ? JAPANESE : {})] : []),
    EditorView.domEventHandlers({
      focus: () => events.focused(),
      contextmenu: (event, view) => (events.menu(event, view), true),
      blur: () => void setTimeout(() => doc.panes.has(pane) && doc.fit(pane)),
      mousedown: (event, view) => {
        if (!event.ctrlKey || event.button !== 0) return false;
        const position = view.posAtCoords({ x: event.clientX, y: event.clientY });
        if (position === null || !/\w/.test(view.state.sliceDoc(position, position + 1))) return false;
        event.preventDefault();
        void toDefinition(doc, position);
        return true;
      },
    }),
    ...(code
      ? [cpp(), closeBrackets(), autocompletion({ override: [complete(doc)], icons: false, activateOnTyping: true, maxRenderedOptions: 60 }), hover(doc), signatureHelp(doc), checkHint(doc)]
      : []),
    keymap.of([
      ...closeBracketsKeymap,
      ...completionKeymap,
      { key: 'Tab', run: (view) => acceptCompletion(view) || insertTab(view, unit), shift: indentLess },
      ...defaultKeymap.filter((k) => k.key !== 'Alt-Enter'),
    ]),
    EditorView.updateListener.of((update) => {
      for (const tr of update.transactions) if (tr.docChanged && !tr.annotation(synced)) doc.fromPane(pane, tr);
      if (update.docChanged && update.transactions.some((tr) => tr.isUserEvent('input') && !tr.annotation(synced))) {
        queueMicrotask(() => update.view.state.doc.eq(update.state.doc) && headersFor(doc, update));
      }
    }),
  ];
  const view = new EditorView({ parent, state: EditorState.create({ doc: doc.state.doc, extensions }) });
  const pane: Pane = { view, key, renamed: events.renamed };
  doc.panes.add(pane);
  doc.fit(pane);
  return pane;
}

function withName(view: EditorView, work: (name: string, at: number) => void): boolean {
  const { head } = view.state.selection.main;
  const word = view.state.wordAt(head);
  if (word) work(view.state.sliceDoc(word.from, word.to), head);
  return true;
}

/** Whole lines are chosen by dragging over their numbers. */
function selectLines(view: EditorView, line: { from: number; to: number }, event: Event): boolean {
  if ((event as MouseEvent).button !== 0) return false;
  event.preventDefault();
  view.focus();
  const first = view.state.doc.lineAt(line.from);
  const select = (at: number) => {
    const last = view.state.doc.lineAt(at);
    view.dispatch({ selection: last.from >= first.from ? { anchor: first.from, head: last.to } : { anchor: first.to, head: last.from }, userEvent: 'select' });
  };
  select(first.from);
  const move = (e: MouseEvent) => {
    const box = view.contentDOM.getBoundingClientRect();
    select(view.posAtCoords({ x: box.left + 1, y: e.clientY }, false));
  };
  window.addEventListener('mousemove', move);
  window.addEventListener('mouseup', () => window.removeEventListener('mousemove', move), { once: true });
  return true;
}

let edgeStart: Range[] = [];
/** Dragging the edge of any part makes it lines of one's own; the part itself stays in the list. */
function moveEdge(doc: Doc, pane: Pane, top: boolean, lines: number, begin: boolean) {
  if (begin) {
    edgeStart = pane.view.state.field(shown).ranges ?? [];
    return;
  }
  if (!edgeStart.length) return;
  const text = doc.state.doc;
  const ranges = edgeStart.map((r) => ({ ...r }));
  const edge = top ? ranges[0] : ranges.at(-1)!;
  const [first, last] = [text.lineAt(edge.from).number, text.lineAt(edge.to).number];
  if (top) edge.from = text.line(Math.max(1, Math.min(last, first + lines))).from;
  else edge.to = text.line(Math.min(text.lines, Math.max(first, last + lines))).to;
  if (!pane.key.startsWith('my:')) {
    const name = pane.key.startsWith('fn:') ? pane.key.slice(3) : kindName(pane.key);
    pane.key = doc.addMine(ranges, tr('around', { name }));
    pane.renamed(pane.key);
  }
  doc.changeMine(pane.key, { ranges });
  redraw();
}

function insertTab(view: EditorView, unit: string): boolean {
  if (view.state.selection.ranges.some((r) => !r.empty)) return indentMore(view);
  view.dispatch(view.state.replaceSelection(unit), { userEvent: 'input', scrollIntoView: true });
  return true;
}
