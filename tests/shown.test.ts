import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EditorSelection, EditorState } from '@codemirror/state';
import { setShown, shown, showParts } from '../web/shown.ts';

const TEXT = 'aaa\nbbb\nccc\nddd\neee';
const make = (ranges: { from: number; to: number }[], cursor: number) => {
  let state = EditorState.create({ doc: TEXT, extensions: [showParts, EditorState.allowMultipleSelections.of(true)] });
  state = state.update({ effects: setShown.of(ranges) }).state;
  return state.update({ selection: { anchor: cursor } }).state;
};

test('typing at both ends stays inside', () => {
  let s = make([{ from: 4, to: 7 }], 4);
  s = s.update({ changes: { from: 4, insert: 'X' } }).state;
  s = s.update({ changes: { from: 8, insert: 'Y\nZ' } }).state;
  assert.equal(s.doc.toString(), 'aaa\nXbbbY\nZ\nccc\nddd\neee');
  assert.deepEqual(s.field(shown).ranges, [{ from: 4, to: 11 }]);
});
test('nothing hidden can be deleted', () => {
  const s = make([{ from: 4, to: 7 }], 4);
  assert.equal(s.update({ changes: { from: 3, to: 4 } }).state.doc.toString(), TEXT);
  assert.equal(s.update({ changes: { from: 7, to: 8 } }).state.doc.toString(), TEXT);
  assert.equal(s.update({ changes: { from: 0, to: TEXT.length, insert: 'new' } }).state.doc.toString(), 'aaa\nnew\nccc\nddd\neee');
});
test('selecting everything selects only what is shown', () => {
  const s = make([{ from: 0, to: 3 }, { from: 12, to: 15 }], 0);
  const all = s.update({ selection: { anchor: 0, head: TEXT.length } }).state.selection;
  assert.deepEqual(all.ranges.map((r) => [r.from, r.to]), [[0, 3], [12, 15]]);
});
test('the cursor jumps over what is hidden, in the direction it goes', () => {
  const s = make([{ from: 0, to: 3 }, { from: 12, to: 15 }], 3);
  assert.equal(s.update({ selection: { anchor: 5 } }).state.selection.main.head, 12);
  const t = make([{ from: 0, to: 3 }, { from: 12, to: 15 }], 12);
  assert.equal(t.update({ selection: { anchor: 10 } }).state.selection.main.head, 3);
  assert.equal(t.update({ selection: EditorSelection.cursor(18) }).state.selection.main.head, 15);
});
