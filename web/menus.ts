/** What a right click offers, in the editor, on a pane and in the list. */
import type { EditorView } from '@codemirror/view';
import { toggleComment } from '@codemirror/commands';
import type { Doc } from './docs.ts';
import { hasCheck, insertCheck, toDefinition } from './editor.ts';
import { activePane, addFunctionTo, build, closeOthers, closePane, docs, findUses, forgetMine, goBack, openPart, openWhole, renameAt, renameMine, type PaneInfo, splitMine, tell, trashFile, useStore } from './store.ts';
import type { MenuItem } from './ui.tsx';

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
    { label: '選んだ範囲だけを開く', keys: chosen ? 'Ctrl+Shift+E' : '先に行を選択', disabled: !chosen, run: () => splitMine(doc, ranges.filter((r) => !r.empty)) },
    ...(pane.key === 'all' ? [] : [{ label: 'ファイル全体の中で見る', run: () => openWhole(doc.path, main.head) }]),
    { label: '定義へ移動', keys: 'Ctrl+B', line: true, disabled: !name, run: () => void toDefinition(doc, main.head) },
    { label: '使っている場所を探す', keys: 'Alt+F7', disabled: !name, run: () => void findUses(doc, main.head, name!) },
    { label: '名前を変える', keys: 'Shift+F6', disabled: !name || !edit, run: () => renameAt(doc, main.head, name!) },
    { label: '戻る', keys: 'Ctrl+Alt+←', run: () => goBack(true) },
    { label: 'エラー処理を付ける', keys: 'Alt+Enter', line: true, disabled: !hasCheck(doc, main.head), run: () => void insertCheck(doc, view) },
    { label: 'コメントにする / 戻す', keys: 'Ctrl+/', disabled: !edit, run: () => (view.focus(), void toggleComment(view)) },
    { label: '切り取り', keys: 'Ctrl+X', line: true, disabled: !chosen || !edit, run: clipboard('cut') },
    { label: 'コピー', keys: 'Ctrl+C', disabled: !chosen, run: clipboard('copy') },
    {
      label: '貼り付け', keys: 'Ctrl+V', disabled: !edit,
      run: () => {
        view.focus();
        navigator.clipboard.readText().then(
          (text) => view.dispatch(view.state.replaceSelection(text), { userEvent: 'input.paste', scrollIntoView: true }),
          () => tell('貼り付けが許可されていません。Ctrl+Vを使ってください。', true),
        );
      },
    },
    { label: '実行', keys: 'Shift+F10', line: true, run: () => void build(true) },
    { label: 'ビルド', keys: 'Ctrl+F9', run: () => void build() },
  ]);
}

export function paneMenu(pane: PaneInfo, x: number, y: number) {
  const alone = useStore.getState().columns.flatMap((c) => c.panes).length === 1;
  showMenu(x, y, [
    { label: '閉じる', keys: 'Ctrl+F4', run: () => closePane(pane.id) },
    { label: 'ほかを閉じる', disabled: alone, run: () => closeOthers(pane.id) },
    { label: '同じものを右に並べる', line: true, run: () => openPart(pane.path, pane.key, 'right', pane.id) },
    { label: '同じものを下に並べる', run: () => openPart(pane.path, pane.key, 'below', pane.id) },
    ...(pane.key === 'all' ? [] : [{ label: 'ファイル全体の中で見る', line: true, run: () => openWhole(pane.path, docs.get(pane.path)?.part(pane.key)?.ranges[0]?.from ?? 0) }]),
    ...(pane.key.startsWith('my:') ? mineItems(pane.path, pane.key) : []),
  ]);
}

const mineItems = (path: string, key: string): MenuItem[] => [
  { label: '範囲の名前を変える', line: true, run: () => renameMine(path, key) },
  { label: '範囲を一覧から外す', run: () => forgetMine(path, key) },
];

export function partMenu(path: string, key: string, x: number, y: number) {
  const doc = docs.get(path);
  const item = doc?.part(key)?.item;
  const name = item?.name.slice(item.name.lastIndexOf(':') + 1);
  const at = () => item!.from + doc!.text.slice(item!.from, item!.body).search(new RegExp(`(?<!\\w)${name}\\s*\\((?![\\s\\S]*(?<!\\w)${name}\\s*\\()`));
  const isPlain = !!name && /^\w+$/.test(name);
  showMenu(x, y, [
    { label: '開く', run: () => openPart(path, key) },
    { label: '右に並べて開く', keys: 'Ctrl+クリック', run: () => openPart(path, key, 'right') },
    { label: '下に並べて開く', run: () => openPart(path, key, 'below') },
    ...(key !== 'all' && doc?.part(key)?.ranges.length ? [{ label: 'ファイル全体の中で見る', run: () => openWhole(path, doc.part(key)!.ranges[0].from) }] : []),
    ...(isPlain ? [
      { label: '使っている場所を探す', line: true, run: () => void findUses(doc!, at(), name) },
      { label: '名前を変える', run: () => renameAt(doc!, at(), name) },
    ] : []),
    ...(key.startsWith('my:') ? mineItems(path, key) : []),
  ]);
}

export function fileMenu(path: string, code: boolean, rename: () => void, x: number, y: number) {
  showMenu(x, y, [
    { label: 'ファイル全体を開く', run: () => openPart(path, 'all') },
    { label: '右に並べて開く', run: () => openPart(path, 'all', 'right') },
    ...(code ? [{ label: '関数を追加', keys: 'Alt+Insert', line: true, run: () => addFunctionTo(path) }] : []),
    { label: 'ファイルを追加', line: !code, run: () => useStore.setState({ adding: 'file' }) },
    { label: '名前を変える', line: true, run: rename },
    { label: 'ゴミ箱に移す', run: () => void trashFile(path) },
  ]);
}

export const activeDoc = () => docs.get(activePane()?.path ?? '');
