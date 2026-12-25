/** What a right click offers, in the editor, on a pane and in the list. */
import type { EditorView } from '@codemirror/view';
import { toggleComment } from '@codemirror/commands';
import type { Doc } from './docs.ts';
import { hasCheck, insertCheck, toDefinition } from './editor.ts';
import { activePane, addFunctionTo, build, closeOthers, closePane, docs, findUses, forgetMine, goBack, openPart, openWhole, renameAt, renameMine, type PaneInfo, splitMine, startAdding, tell, toggleFolder, trashFile, useStore } from './store.ts';
import type { MenuItem } from './ui.tsx';
import { tr } from './i18n.ts';

export const showMenu = (x: number, y: number, items: MenuItem[]) => useStore.setState({ menu: { x, y, items } });

export function editorMenu(doc: Doc, view: EditorView, event: MouseEvent, pane: { id: number; key: string }) {
  event.preventDefault();
  const at = view.posAtCoords({ x: event.clientX, y: event.clientY }, false);
  // A right click inside the selection keeps it; elsewhere it moves the cursor, as in other editors.
  if (!view.state.selection.ranges.some((r) => at >= r.from && at <= r.to && !r.empty)) view.dispatch({ selection: { anchor: at } });
  view.focus();
  const { main, ranges } = view.state.selection;
  const chosen = ranges.some((r) => !r.empty);
  const word = view.state.wordAt(main.head);
  const name = word && view.state.sliceDoc(word.from, word.to);
  const edit = !doc.readOnly;
  const clipboard = (what: 'cut' | 'copy') => () => (view.focus(), document.execCommand(what));
  showMenu(event.clientX, event.clientY, [
    { label: tr('openSelection'), keys: chosen ? 'Ctrl+Shift+E' : tr('selectFirst'), disabled: !chosen, run: () => splitMine(doc, ranges.filter((r) => !r.empty)) },
    ...(pane.key === 'all' ? [] : [{ label: tr('seeInFile'), run: () => openWhole(doc.path, main.head) }]),
    { label: tr('toDefinition'), keys: 'Ctrl+B', line: true, disabled: !name, run: () => void toDefinition(doc, main.head) },
    { label: tr('findUses'), keys: 'Alt+F7', disabled: !name, run: () => void findUses(doc, main.head, name!) },
    { label: tr('rename'), keys: 'Shift+F6', disabled: !name || !edit, run: () => renameAt(doc, main.head, name!) },
    { label: tr('back'), keys: 'Ctrl+Alt+←', run: () => goBack(true) },
    { label: tr('addCheck'), keys: 'Alt+Enter', line: true, disabled: !hasCheck(doc, main.head), run: () => void insertCheck(doc, view) },
    { label: tr('toggleComment'), keys: 'Ctrl+/', disabled: !edit, run: () => (view.focus(), void toggleComment(view)) },
    { label: tr('cut'), keys: 'Ctrl+X', line: true, disabled: !chosen || !edit, run: clipboard('cut') },
    { label: tr('copy'), keys: 'Ctrl+C', disabled: !chosen, run: clipboard('copy') },
    {
      label: tr('paste'), keys: 'Ctrl+V', disabled: !edit,
      run: () => {
        view.focus();
        navigator.clipboard.readText().then(
          (text) => view.dispatch(view.state.replaceSelection(text), { userEvent: 'input.paste', scrollIntoView: true }),
          () => tell(tr('noPaste', { keys: 'Ctrl+V' }), true),
        );
      },
    },
    { label: tr('run'), keys: 'Shift+F10', line: true, run: () => void build(true) },
    { label: tr('build'), keys: 'Ctrl+F9', run: () => void build() },
  ]);
}

export function paneMenu(pane: PaneInfo, x: number, y: number) {
  const alone = useStore.getState().columns.flatMap((c) => c.panes).length === 1;
  showMenu(x, y, [
    { label: tr('close'), keys: 'Ctrl+F4', run: () => closePane(pane.id) },
    { label: tr('closeOthers'), disabled: alone, run: () => closeOthers(pane.id) },
    { label: tr('sameRight'), line: true, run: () => openPart(pane.path, pane.key, 'right', pane.id) },
    { label: tr('sameBelow'), run: () => openPart(pane.path, pane.key, 'below', pane.id) },
    ...(pane.key === 'all' ? [] : [{ label: tr('seeInFile'), line: true, run: () => openWhole(pane.path, docs.get(pane.path)?.part(pane.key)?.ranges[0]?.from ?? 0) }]),
    ...(pane.key.startsWith('my:') ? mineItems(pane.path, pane.key) : []),
  ]);
}

const mineItems = (path: string, key: string): MenuItem[] => [
  { label: tr('renameRange'), line: true, run: () => renameMine(path, key) },
  { label: tr('forgetRange'), run: () => forgetMine(path, key) },
];

export function partMenu(path: string, key: string, x: number, y: number) {
  const doc = docs.get(path);
  const item = doc?.part(key)?.item;
  const name = item?.name.slice(item.name.lastIndexOf(':') + 1);
  const at = () => item!.from + doc!.text.slice(item!.from, item!.body).search(new RegExp(`(?<!\\w)${name}\\s*\\((?![\\s\\S]*(?<!\\w)${name}\\s*\\()`));
  const isPlain = !!name && /^\w+$/.test(name);
  showMenu(x, y, [
    { label: tr('open'), run: () => openPart(path, key) },
    { label: tr('openRight'), keys: tr('ctrlClick'), run: () => openPart(path, key, 'right') },
    { label: tr('openBelow'), run: () => openPart(path, key, 'below') },
    ...(key !== 'all' && doc?.part(key)?.ranges.length ? [{ label: tr('seeInFile'), run: () => openWhole(path, doc.part(key)!.ranges[0].from) }] : []),
    ...(isPlain ? [
      { label: tr('findUses'), line: true, run: () => void findUses(doc!, at(), name) },
      { label: tr('rename'), run: () => renameAt(doc!, at(), name) },
    ] : []),
    ...(key.startsWith('my:') ? mineItems(path, key) : []),
  ]);
}

export function fileMenu(path: string, code: boolean, rename: () => void, x: number, y: number) {
  showMenu(x, y, [
    { label: tr('openWhole'), run: () => openPart(path, 'all') },
    { label: tr('openRight'), run: () => openPart(path, 'all', 'right') },
    ...(code ? [{ label: tr('addFunction'), keys: 'Alt+Insert', line: true, run: () => addFunctionTo(path) }] : []),
    { label: tr('addFile'), line: !code, run: () => startAdding('file', path.split('/').slice(0, -1).join('/')) },
    { label: tr('rename'), line: true, run: rename },
    { label: tr('toTrash'), run: () => void trashFile(path) },
  ]);
}

/** On a folder, or with '' on the empty space of the list. */
export function folderMenu(path: string, x: number, y: number) {
  const isOpen = useStore.getState().unfolded.includes(path);
  showMenu(x, y, [
    ...(path ? [{ label: tr(isOpen ? 'close' : 'open'), run: () => toggleFolder(path) }] : []),
    { label: tr(path ? 'addFileHere' : 'addFile'), line: !!path, run: () => startAdding('file', path) },
    { label: tr(path ? 'addFolderHere' : 'addFolder'), run: () => startAdding('folder', path) },
  ]);
}

export const activeDoc = () => docs.get(activePane()?.path ?? '');
