/**
 * A pane holds the whole file and hides the lines that belong to other parts.
 * So positions are the same everywhere, and nothing has to be put back together when saving.
 */
import { Annotation, type ChangeSpec, EditorSelection, EditorState, type Extension, Facet, RangeSet, type SelectionRange, StateEffect, StateField, type Text, Transaction } from '@codemirror/state';
import { Decoration, type DecorationSet, EditorView, WidgetType } from '@codemirror/view';
import type { Range } from '../shared/scan.ts';
import { tr } from './i18n.ts';

/** Marks changes that come from the file itself rather than from typing in this pane. */
export const synced = Annotation.define<boolean>();
/** null shows the whole file. */
export const setShown = StateEffect.define<Range[] | null>();

/** Called while the upper or lower edge of a pane is dragged, with the number of lines since the drag began. */
export const edgeMoved = Facet.define<(top: boolean, lines: number, begin: boolean) => void>();

const LINE = 20;
class Edge extends WidgetType {
  private readonly top: boolean;
  private readonly lines: number;
  constructor(top: boolean, lines: number) {
    super();
    this.top = top;
    this.lines = lines;
  }
  eq(other: Edge) {
    return other.top === this.top && other.lines === this.lines;
  }
  toDOM(view: EditorView) {
    const edge = document.createElement('div');
    edge.className = `cm-edge ${this.top ? 'cm-edge-top' : 'cm-edge-bottom'}`;
    edge.title = tr('dragEdge');
    edge.textContent = tr(this.top ? 'above' : 'below', { n: this.lines });
    edge.onpointerdown = (down) => {
      if (down.button !== 0) return;
      down.preventDefault();
      const tell = (lines: number, begin: boolean) => view.state.facet(edgeMoved).forEach((f) => f(this.top, lines, begin));
      let last = 0;
      tell(0, true);
      document.body.classList.add('dragging-edge');
      // The edge itself is drawn anew while it moves, so the window listens.
      const move = (e: PointerEvent) => {
        const lines = Math.round((e.clientY - down.clientY) / LINE);
        if (lines !== last) tell((last = lines), false);
      };
      const up = () => {
        window.removeEventListener('pointermove', move);
        document.body.classList.remove('dragging-edge');
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up, { once: true });
      window.addEventListener('pointercancel', up, { once: true });
    };
    return edge;
  }
  get estimatedHeight() {
    return LINE;
  }
  ignoreEvent() {
    return true;
  }
}

class Gap extends WidgetType {
  eq() {
    return true;
  }
  toDOM() {
    const line = document.createElement('div');
    line.className = 'cm-hidden-part';
    return line;
  }
  get estimatedHeight() {
    return 17;
  }
}
const between = Decoration.replace({ block: true, widget: new Gap() });
const below = Decoration.replace({});

function hide(ranges: Range[] | null, doc: Text): DecorationSet {
  if (!ranges?.length) return Decoration.none;
  const { length } = doc;
  const hidden = [];
  if (ranges[0].from > 1) hidden.push(Decoration.replace({ block: true, widget: new Edge(true, doc.lineAt(ranges[0].from).number - 1) }).range(0, ranges[0].from - 1));
  for (let k = 1; k < ranges.length; k++) {
    const [from, to] = [ranges[k - 1].to + 1, ranges[k].from - 1];
    if (from < to) hidden.push(between.range(from, to));
  }
  const end = ranges.at(-1)!.to;
  if (end + 1 < length) hidden.push(Decoration.replace({ block: true, widget: new Edge(false, doc.lines - doc.lineAt(end).number) }).range(end + 1, length));
  else if (end < length) hidden.push(below.range(end, length)); // only the last line end
  return RangeSet.of(hidden);
}

export const joinRanges = (ranges: Range[]): Range[] => {
  const result: Range[] = [];
  for (const r of [...ranges].sort((a, b) => a.from - b.from)) {
    const last = result.at(-1);
    if (last && r.from <= last.to + 1) last.to = Math.max(last.to, r.to);
    else result.push({ ...r });
  }
  return result;
};

const moved = (ranges: Range[] | null, tr: Transaction) =>
  ranges && tr.docChanged ? joinRanges(ranges.map((r) => ({ from: tr.changes.mapPos(r.from, -1), to: tr.changes.mapPos(r.to, 1) }))) : ranges;

export const shown = StateField.define<{ ranges: Range[] | null; hidden: DecorationSet }>({
  create: () => ({ ranges: null, hidden: Decoration.none }),
  update(value, tr) {
    let ranges = moved(value.ranges, tr);
    for (const effect of tr.effects) if (effect.is(setShown)) ranges = effect.value;
    return ranges === value.ranges ? value : { ranges, hidden: hide(ranges, tr.newDoc) };
  },
  provide: (field) => [EditorView.decorations.from(field, (v) => v.hidden), EditorView.atomicRanges.of((view) => view.state.field(field).hidden)],
});

/** Changes outside the shown lines are dropped, and ones that reach over the edge are cut off there. */
export function clip(ranges: Range[], changes: { from: number; to: number; insert: string }[]): { from: number; to: number; insert: string }[] | null {
  if (changes.every((c) => ranges.some((r) => c.from >= r.from && c.to <= r.to))) return null;
  return changes.flatMap((c) => {
    const pieces = ranges.map((r) => ({ from: Math.max(r.from, c.from), to: Math.min(r.to, c.to) })).filter((p) => p.from < p.to || (c.from >= p.from && c.to <= p.to && p.from === p.to));
    return pieces.map((p, k) => ({ ...p, insert: k === 0 ? c.insert : '' }));
  });
}

/** The parts of a selection that can be seen. */
export function clampSelection(ranges: Range[], range: SelectionRange, forward: boolean): SelectionRange[] {
  if (range.empty) {
    if (ranges.some((r) => range.head >= r.from && range.head <= r.to)) return [range];
    const next = ranges.find((r) => r.from > range.head);
    const previous = ranges.findLast((r) => r.to < range.head);
    const place = forward ? (next?.from ?? previous!.to) : (previous?.to ?? next!.from);
    return [EditorSelection.cursor(place, undefined, undefined, range.goalColumn)];
  }
  const pieces = ranges.map((r) => ({ from: Math.max(r.from, range.from), to: Math.min(r.to, range.to) })).filter((p) => p.from < p.to);
  if (!pieces.length) return clampSelection(ranges, EditorSelection.cursor(range.head), forward);
  return pieces.map((p) => (range.head < range.anchor ? EditorSelection.range(p.to, p.from) : EditorSelection.range(p.from, p.to)));
}

const stayInside = EditorState.transactionFilter.of((tr) => {
  const { ranges } = tr.startState.field(shown);
  if (!ranges?.length || tr.annotation(synced)) return tr;
  if (tr.docChanged) {
    const changes: { from: number; to: number; insert: string }[] = [];
    tr.changes.iterChanges((from, to, _a, _b, text) => changes.push({ from, to, insert: text.toString() }));
    const cut = clip(ranges, changes);
    // Half of a move would leave a line twice.
    if (cut && tr.isUserEvent('move')) return [];
    if (cut) return cut.length ? { changes: cut as ChangeSpec, userEvent: tr.annotation(Transaction.userEvent), scrollIntoView: true } : [];
  }
  const now = moved(ranges, tr)!;
  const selection = tr.newSelection;
  const forward = selection.main.head >= tr.changes.mapPos(tr.startState.selection.main.head);
  const inside = selection.ranges.map((r) => clampSelection(now, r, forward));
  if (inside.every((r, k) => r.length === 1 && r[0].eq(selection.ranges[k]))) return tr;
  return [tr, { selection: EditorSelection.create(inside.flat()), sequential: true }];
});

export const showParts: Extension = [shown, stayInside];
