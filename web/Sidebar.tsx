import { ChevronDown, ChevronRight, Columns2, Ellipsis, Plus } from 'lucide-react';
import { type DragEvent, memo, type MouseEvent, useState } from 'react';
import { isCode, type Part } from '../shared/scan.ts';
import type { DesignFunction, Status } from '../shared/types.ts';
import type { Doc } from './docs.ts';
import { fileMenu, partMenu, showMenu } from './menus.ts';
import { activePane, addFunction, createFile, designOf, docs, fileFor, matching, openPart, plainName, renameFile, setStatus, toggle, useStore } from './store.ts';
import { ICON, IconButton, InlineField, STATUS, StatusMark } from './ui.tsx';

export const PART_NAMES: Record<string, string> = { all: 'ファイル全体', header: 'ヘッダー', type: '型・定数', variable: '変数', other: 'その他' };
export const DRAG = 'application/x-kakera-part';
const small = { ...ICON, size: 14 };

export function Sidebar() {
  const folder = useStore((s) => s.folder)!;
  const design = useStore((s) => s.design);
  const adding = useStore((s) => s.adding === 'file');
  const setAdding = (on: boolean) => useStore.setState({ adding: on ? 'file' : null });
  const missing = design?.files.filter((f) => !fileFor(f.name, folder.files)) ?? [];
  return (
    <nav aria-label="ファイル" className="flex h-full min-w-0 flex-col bg-frame">
      <div className="flex h-9 shrink-0 items-center justify-between pl-3 pr-1">
        <span className="font-semibold">ファイル</span>
        <IconButton label="ファイルを追加" onClick={() => setAdding(true)}><Plus {...ICON} /></IconButton>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto pb-4" onContextMenu={(e) => e.target === e.currentTarget && (e.preventDefault(), showMenu(e.clientX, e.clientY, [{ label: 'ファイルを追加', run: () => setAdding(true) }]))}>
        {adding && (
          <div className="px-2 pb-1">
            <InlineField placeholder="名前（例: util.cpp、util.h）" done={async (text) => (text === null || (await createFile(text))) && (setAdding(false), true)} />
          </div>
        )}
        {folder.files.map((f) => <FileRow key={f.path} path={f.path} />)}
        {!folder.files.length && !adding && <p className="px-3 py-2 text-sub">まだファイルがありません。右上の＋で追加できます。</p>}
        {folder.truncated && <p className="px-3 py-2 text-sub">ファイルが多いため、一部だけを表示しています。</p>}
        {missing.map((f) => (
          <div key={f.id} className="flex h-7 items-center gap-2 pl-7 pr-2 text-sub">
            <span className="min-w-0 flex-1 truncate font-mono">{f.name}</span>
            <button type="button" className="shrink-0 rounded-sm px-1 text-accent hover:bg-hover" onClick={() => void createFile(f.name)}>設計から作る</button>
          </div>
        ))}
      </div>
    </nav>
  );
}

const Errors = ({ count }: { count: number }) =>
  count > 0 ? <span className="shrink-0 font-mono text-[12px] text-on-hold" aria-label={`エラー ${count}`}>{count}</span> : null;

function FileRow({ path }: { path: string }) {
  useStore((s) => s.tick);
  const expanded = useStore((s) => s.expanded.includes(path));
  const errors = useStore((s) => s.marks[path]?.filter((m) => m.severity === 'error').length ?? 0);
  const [renaming, setRenaming] = useState(false);
  const doc = docs.get(path);
  const code = isCode(path);
  const active = activePane();
  const chosen = active?.path === path && !expanded;
  const actions = (e: MouseEvent) => {
    e.preventDefault();
    fileMenu(path, code, () => setRenaming(true), e.clientX, e.clientY);
  };
  if (renaming) return <div className="px-2 py-0.5"><InlineField placeholder="新しい名前" initial={path} done={async (text) => (text === null || (await renameFile(path, text))) && (setRenaming(false), true)} /></div>;
  return (
    <div>
      <div className={`group flex h-7 items-center pr-1 hover:bg-hover ${chosen ? 'bg-hover' : ''}`} onContextMenu={actions}>
        <button
          type="button"
          aria-expanded={code ? expanded : undefined}
          className="flex h-full min-w-0 flex-1 items-center gap-1 pl-2 text-left"
          onClick={() => (code ? toggle(path) : openPart(path, 'all'))}
        >
          <span className="w-4 shrink-0 text-sub">{code && (expanded ? <ChevronDown {...small} /> : <ChevronRight {...small} />)}</span>
          <span className="truncate font-mono" title={path}>{path}</span>
        </button>
        <Errors count={errors} />
        <button type="button" aria-label={`${path} の操作`} className="ml-1 inline-flex size-6 shrink-0 items-center justify-center rounded-sm text-sub opacity-0 focus-visible:opacity-100 group-hover:opacity-100" onClick={actions}><Ellipsis {...small} /></button>
      </div>
      {expanded && doc && <Parts doc={doc} />}
    </div>
  );
}

function Parts({ doc }: { doc: Doc }) {
  const { path } = doc;
  const design = useStore((s) => s.design);
  const files = useStore((s) => s.folder!.files);
  const marks = useStore((s) => s.marks[path]);
  const adding = useStore((s) => typeof s.adding === 'object' && s.adding?.path === path);
  const setAdding = (on: boolean) => useStore.setState({ adding: on ? { path } : null });
  const designed = designOf(design, path, files);
  const functions = doc.parts.filter((p) => p.kind === 'function');
  const pairs = functions.map((part) => ({ part, plan: matching(designed, part) }));
  const missing = designed.filter((d) => !pairs.some((p) => p.plan === d));
  const errorsIn = (part: Part) =>
    marks?.filter((m) => {
      if (m.severity !== 'error' || m.line >= doc.state.doc.lines) return false;
      const at = doc.state.doc.line(m.line + 1).from;
      return part.ranges.some((r) => at >= r.from && at <= r.to);
    }).length ?? 0;
  const names = new Map<string, number>();
  for (const p of functions) names.set(p.name, (names.get(p.name) ?? 0) + 1);
  return (
    <div className="pb-2">
      <Row path={path} partKey="all" label={PART_NAMES.all} />
      {doc.parts.filter((p) => p.kind !== 'function' && p.kind !== 'mine' && (p.kind !== 'other' || p.count > 0)).map((p) => (
        <Row key={p.key} path={path} partKey={p.key} label={PART_NAMES[p.key]} faint={!p.count} errors={errorsIn(p)} count={p.count} />
      ))}
      {pairs.map(({ part, plan }) => (
        <Row
          key={part.key}
          path={path}
          partKey={part.key}
          label={names.get(part.name)! > 1 ? `${part.name}(${part.item?.params ?? ''})` : part.name}
          mono
          plan={plan}
          errors={errorsIn(part)}
        />
      ))}
      {doc.parts.filter((p) => p.kind === 'mine').map((p) => (
        <Row key={p.key} path={path} partKey={p.key} label={p.name} errors={errorsIn(p)} lines={`${doc.state.doc.lineAt(p.ranges[0].from).number}–${doc.state.doc.lineAt(p.ranges.at(-1)!.to).number}行`} />
      ))}
      {missing.map((d) => (
        <button
          key={d.id}
          type="button"
          title={d.role || undefined}
          className="group flex h-6 w-full items-center gap-1 pr-2 text-left text-sub hover:bg-hover"
          onClick={() => void addFunction(path, plainName(d.name), d)}
        >
          <span className="flex w-7 shrink-0 justify-end pr-1"><StatusMark status={d.status} /></span>
          <span className="min-w-0 flex-1 truncate font-mono">{plainName(d.name)}</span>
          <span className="shrink-0 text-accent">作る</span>
        </button>
      ))}
      {!doc.readOnly && (adding ? (
        <div className="px-2 pl-6 pt-1"><InlineField placeholder="名前か bool Read(int n)" done={async (text) => (text === null || (await addFunction(path, text))) && (setAdding(false), true)} /></div>
      ) : (
        <button type="button" className="flex h-6 w-full items-center gap-2 pl-7 pr-2 text-left text-sub hover:bg-hover hover:text-text" onClick={() => setAdding(true)}>
          <Plus size={12} strokeWidth={1.5} />関数を追加
        </button>
      ))}
    </div>
  );
}

const Row = memo(function Row({ path, partKey, label, mono, faint, errors = 0, count, lines, plan }: { path: string; partKey: string; label: string; mono?: boolean; faint?: boolean; errors?: number; count?: number; lines?: string; plan?: DesignFunction }) {
  const chosen = useStore(() => {
    const p = activePane();
    return p?.path === path && p.key === partKey;
  });
  const open = useStore((s) => s.columns.some((c) => c.panes.some((p) => p.path === path && p.key === partKey)));
  const drag = (e: DragEvent) => {
    e.dataTransfer.setData(DRAG, JSON.stringify({ path, key: partKey }));
    e.dataTransfer.effectAllowed = 'copy';
  };
  return (
    <div draggable onDragStart={drag} onContextMenu={(e) => (e.preventDefault(), partMenu(path, partKey, e.clientX, e.clientY))} className={`group flex h-6 items-center gap-1 pr-1 hover:bg-hover ${chosen ? 'bg-hover shadow-[inset_2px_0_var(--accent)]' : ''}`}>
      <span className="flex w-7 shrink-0 justify-end">
        {plan && (
          <button
            type="button"
            aria-label={`${label} の状態: ${STATUS[plan.status].text}`}
            title={STATUS[plan.status].text}
            className="inline-flex size-5 items-center justify-center rounded-sm hover:bg-panel"
            onClick={(e) => {
              const box = e.currentTarget.getBoundingClientRect();
              showMenu(box.left, box.bottom + 2, (Object.keys(STATUS) as Status[]).map((s) => ({ label: STATUS[s].text, mark: <StatusMark status={s} />, run: () => void setStatus(plan.id, s) })));
            }}
          >
            <StatusMark status={plan.status} />
          </button>
        )}
      </span>
      <button
        type="button"
        title={plan?.role || undefined}
        className={`h-full min-w-0 flex-1 truncate text-left ${mono ? 'font-mono' : ''} ${faint ? 'text-sub' : ''} ${open ? 'font-semibold' : ''}`}
        onClick={(e) => openPart(path, partKey, e.ctrlKey ? 'right' : 'here')}
      >
        {label}
      </button>
      <Errors count={errors} />
      {lines && <span className="shrink-0 text-[12px] text-sub">{lines}</span>}
      {count !== undefined && <span className="font-mono text-[12px] text-sub">{count}</span>}
      <button type="button" aria-label={`${label} を横に並べて開く`} title="横に並べて開く" className="inline-flex size-5 shrink-0 items-center justify-center rounded-sm text-sub opacity-0 hover:bg-panel hover:text-text focus-visible:opacity-100 group-hover:opacity-100" onClick={() => openPart(path, partKey, 'right')}>
        <Columns2 {...small} />
      </button>
    </div>
  );
});
