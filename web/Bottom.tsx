import { ChevronDown, ChevronUp } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { call } from './api.ts';
import { PART_NAMES } from './Sidebar.tsx';
import { showMenu } from './menus.ts';
import * as terminal from './terminal.ts';
import { docs, fail, goTo, rememberSizes, search, type Tab, tell, useStore } from './store.ts';
import { Field, ICON, IconButton } from './ui.tsx';

const TABS: [Tab, string][] = [['problems', '問題'], ['build', 'ビルド'], ['run', '実行'], ['terminal', 'ターミナル'], ['search', '検索']];

export function Bottom() {
  const { tab, panel, panelSize, marks, building, running, result } = useStore();
  const count = Object.values(marks).reduce((sum, m) => sum + m.length, 0);
  const show = (next: Tab) => {
    useStore.setState({ tab: next, panel: !(panel && tab === next) });
    rememberSizes();
  };
  return (
    <section aria-label="結果" className="flex shrink-0 flex-col border-t border-border bg-panel" style={{ height: panel ? panelSize : 32 }}>
      <div role="tablist" className="flex h-8 shrink-0 items-center gap-1 border-b border-border bg-frame px-2">
        {TABS.map(([key, text]) => (
          <button key={key} type="button" role="tab" aria-selected={panel && tab === key} onClick={() => show(key)} className={`flex h-full items-center gap-1.5 border-b-2 px-2 ${panel && tab === key ? 'border-accent font-semibold' : 'border-transparent text-sub hover:text-text'}`}>
            {text}
            {key === 'problems' && count > 0 && <span className="font-mono text-[12px]">{count}</span>}
            {key === 'build' && (building ? <span className="text-[12px]">作成中</span> : result && <span className="text-[12px]" style={{ color: result.ok ? 'var(--done)' : 'var(--on-hold)' }}>{result.ok ? '成功' : '失敗'}</span>)}
            {key === 'run' && running && <span className="text-[12px]">実行中</span>}
          </button>
        ))}
        <span className="flex-1" />
        <IconButton label={panel ? '下の欄をたたむ' : '下の欄を開く'} tip={false} onClick={() => (useStore.setState({ panel: !panel }), rememberSizes())}>{panel ? <ChevronDown {...ICON} /> : <ChevronUp {...ICON} />}</IconButton>
      </div>
      {panel && (
        <div className="min-h-0 flex-1">
          {tab === 'problems' && <Problems />}
          {tab === 'build' && <Build />}
          {tab === 'run' && <Run />}
          {tab === 'terminal' && <Shell />}
          {tab === 'search' && <Search />}
        </div>
      )}
    </section>
  );
}

/** `ReadConfig` rather than only a line number. */
function partName(path: string, line: number): string {
  const doc = docs.get(path);
  if (!doc || line < 1 || line > doc.state.doc.lines) return '';
  const part = doc.partAt(doc.state.doc.line(line).from);
  return part ? part.name || PART_NAMES[part.key] : '';
}

const Line = ({ path, line, column, bad, children, mono }: { path: string; line: number; column: number; bad?: boolean; children: React.ReactNode; mono?: boolean }) => (
  <button type="button" disabled={!path} onClick={() => void goTo(path, line, column)} className="flex w-full items-baseline gap-3 px-3 py-0.5 text-left enabled:hover:bg-hover">
    {bad !== undefined && <span className={`w-10 shrink-0 whitespace-nowrap text-[12px] ${bad ? 'text-on-hold' : 'text-in-progress'}`}>{bad ? 'エラー' : '警告'}</span>}
    <span className={`min-w-0 flex-1 ${mono ? 'truncate font-mono text-[12px]' : 'break-words'}`}>{children}</span>
    {path && <span className="max-w-[45%] shrink-0 truncate font-mono text-[12px] text-sub"><span className="text-text">{partName(path, line)}</span> {path}:{line}</span>}
  </button>
);

function Problems() {
  const marks = useStore((s) => s.marks);
  useStore((s) => s.tick);
  const all = Object.entries(marks).flatMap(([path, list]) => list.map((m) => ({ path, ...m }))).sort((a, b) => (a.severity === b.severity ? 0 : a.severity === 'error' ? -1 : 1));
  return (
    <div className="h-full overflow-y-auto py-1">
      {all.length === 0 && <p className="px-3 py-1 text-sub">問題は見つかっていません。</p>}
      {all.map((m, k) => <Line key={k} path={m.path} line={m.line + 1} column={m.column + 1} bad={m.severity === 'error'}>{m.message}</Line>)}
    </div>
  );
}

const meaning = (message: string) => {
  const symbol = /^undefined reference to '(.*)'$/.exec(message)?.[1];
  return symbol ? `${symbol} の中身が見つかりません（関数を書いていないか、ライブラリが足りません）。` : message;
};

function Build() {
  const { result, buildError, building } = useStore();
  const [log, setLog] = useState(false);
  if (building) return <p className="px-3 py-2 text-sub">ビルドしています…</p>;
  if (buildError) return <p className="px-3 py-2">{buildError}</p>;
  if (!result) return <p className="px-3 py-2 text-sub">Ctrl+F9でビルド、Shift+F10でビルドして実行します。</p>;
  return (
    <div className="h-full overflow-y-auto py-1">
      <div className="flex flex-wrap items-baseline gap-x-4 px-3 py-1">
        <span className="font-semibold">{result.ok ? 'ビルドできました' : 'ビルドできませんでした'}</span>
        {result.output && <span className="font-mono text-[12px]">{result.output}</span>}
        <span className="font-mono text-[12px] text-sub">{(result.ms / 1000).toFixed(1)}秒</span>
        {result.libs.length > 0 && <span className="text-[12px] text-sub">使ったライブラリ: <span className="font-mono">{result.libs.join(' ')}</span></span>}
        <button type="button" className="text-[12px] text-accent hover:underline" onClick={() => setLog(!log)}>{log ? 'コンパイラの出力を隠す' : 'コンパイラの出力を見る'}</button>
      </div>
      {log ? <pre className="select-text whitespace-pre-wrap break-all px-3 font-mono text-[12px]">{result.log}</pre> : result.problems.map((p, k) => <Line key={k} path={p.path} line={p.line} column={p.column} bad={p.severity === 'error'}>{meaning(p.message)}</Line>)}
      {!log && !result.ok && !result.problems.length && <pre className="whitespace-pre-wrap break-all px-3 font-mono text-[12px]">{result.log}</pre>}
    </div>
  );
}

function Run() {
  const { output, running } = useStore();
  const [typed, setTyped] = useState('');
  const box = useRef<HTMLPreElement>(null);
  const stick = useRef(true);
  useEffect(() => {
    if (stick.current && box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [output]);
  return (
    <div className="flex h-full flex-col">
      <pre ref={box} onScroll={(e) => (stick.current = e.currentTarget.scrollHeight - e.currentTarget.scrollTop - e.currentTarget.clientHeight < 30)} className="min-h-0 flex-1 select-text overflow-y-auto whitespace-pre-wrap break-all px-3 py-1 font-mono text-[12px]">
        {output || (running ? '' : 'Shift+F10で実行すると、ここに出力が出ます。')}
      </pre>
      {running && (
        <div className="border-t border-border p-1">
          <Field aria-label="プログラムへの入力" placeholder="プログラムへの入力（Enterで送る）" className="w-full font-mono text-[12px]" value={typed} onChange={(e) => setTyped(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
              useStore.setState((s) => ({ output: `${s.output}${typed}\n` }));
              call('input', { text: `${typed}\r\n` }).catch(fail);
              setTyped('');
            }} />
        </div>
      )}
    </div>
  );
}

function Shell() {
  const place = useRef<HTMLDivElement>(null);
  useEffect(() => terminal.show(place.current!), []);
  return (
    <div
      ref={place}
      className="h-full overflow-hidden py-1 pl-3"
      onContextMenu={(e) => {
        e.preventDefault();
        showMenu(e.clientX, e.clientY, [
          { label: 'コピー', keys: 'Ctrl+Shift+C', disabled: !terminal.chosen(), run: terminal.copy },
          { label: '貼り付け', keys: 'Ctrl+Shift+V', run: () => void navigator.clipboard.readText().then(terminal.paste, () => tell('貼り付けが許可されていません。Ctrl+Shift+Vを使ってください。', true)) },
          { label: '画面を消す', line: true, run: terminal.clear },
        ]);
      }}
    />
  );
}

function Search() {
  const { search: query, hits, uses } = useStore();
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [text, setText] = useState(query);
  useEffect(() => setText(query), [query]);
  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-3 p-1">
        <Field id="search" aria-label="すべてのファイルから検索" placeholder="すべてのファイルから検索" className="w-80 font-mono text-[12px]" value={text}
          onChange={(e) => {
            setText(e.target.value);
            clearTimeout(timer.current);
            const { value } = e.target;
            timer.current = setTimeout(() => void search(value), 200);
          }} />
        {uses && <span><span className="font-mono">{uses}</span> を使っている場所</span>}
        {hits && <span className="text-sub">{hits.length >= 500 ? '500件以上' : `${hits.length}件`}</span>}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {hits?.map((h, k) => <Line key={k} path={h.path} line={h.line} column={h.column} mono>{h.text.trim()}</Line>)}
      </div>
    </div>
  );
}
