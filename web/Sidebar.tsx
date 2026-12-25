import { ChevronDown, ChevronRight, Columns2, Ellipsis, FilePlus, Folder as FolderIcon, FolderOpen, FolderPlus, Plus } from 'lucide-react';
import { type DragEvent, memo, type MouseEvent, useMemo, useState } from 'react';
import { isCode, type Part } from '../shared/scan.ts';
import type { DesignFunction, Status } from '../shared/types.ts';
import type { Doc } from './docs.ts';
import { fileMenu, folderMenu, partMenu, showMenu } from './menus.ts';
import { activePane, addFunction, createFile, createFolder, designOf, docs, fileFor, matching, openPart, plainName, renameFile, setStatus, startAdding, toggle, toggleFolder, useStore } from './store.ts';
import { ICON, IconButton, InlineField, STATUS, StatusMark } from './ui.tsx';
import { kindName, tr } from './i18n.ts';

export const DRAG = 'application/x-kakera-part';
const small = { ...ICON, size: 14 };

export function Sidebar() {
  const folder = useStore((s) => s.folder)!;
  const design = useStore((s) => s.design);
  const adding = useStore((s) => s.adding !== null && s.adding.kind !== 'function');
  const tree = useMemo(() => treeOf(folder.folders, folder.files.map((f) => f.path)), [folder.folders, folder.files]);
  const missing = design?.files.filter((f) => !fileFor(f.name, folder.files)) ?? [];
  return (
    <nav aria-label={tr('files')} className="flex h-full min-w-0 flex-col bg-frame">
      <div className="flex h-9 shrink-0 items-center justify-between pl-3 pr-1">
        <span className="font-semibold">{tr('files')}</span>
        <span className="flex">
          <IconButton label={tr('addFile')} onClick={() => startAdding('file')}><FilePlus {...ICON} /></IconButton>
          <IconButton label={tr('addFolder')} onClick={() => startAdding('folder')}><FolderPlus {...ICON} /></IconButton>
        </span>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto pb-4" onContextMenu={(e) => e.target === e.currentTarget && (e.preventDefault(), folderMenu('', e.clientX, e.clientY))}>
        <Inside node={tree} />
        {!folder.files.length && !folder.folders.length && !adding && <p className="px-3 py-2 text-sub">{tr('noFiles')}</p>}
        {folder.truncated && <p className="px-3 py-2 text-sub">{tr('someFiles')}</p>}
        {missing.map((f) => (
          <div key={f.id} className="flex h-7 items-center gap-2 pl-7 pr-2 text-sub">
            <span className="min-w-0 flex-1 truncate font-mono">{f.name}</span>
            <button type="button" className="shrink-0 rounded-sm px-1 text-accent hover:bg-hover" onClick={() => void createFile(f.name)}>{tr('fromDesign')}</button>
          </div>
        ))}
      </div>
    </nav>
  );
}

interface Node {
  path: string;
  name: string;
  folders: Node[];
  files: string[];
}
/** Folders come before files, as in other editors. */
function treeOf(folders: string[], files: string[]): Node {
  const top: Node = { path: '', name: '', folders: [], files: [] };
  const all = new Map([['', top]]);
  const at = (path: string): Node => {
    let node = all.get(path);
    if (!node) {
      const cut = path.lastIndexOf('/');
      node = { path, name: path.slice(cut + 1), folders: [], files: [] };
      all.set(path, node);
      at(path.slice(0, Math.max(0, cut))).folders.push(node);
    }
    return node;
  };
  for (const path of folders) at(path);
  for (const path of files) at(path.slice(0, Math.max(0, path.lastIndexOf('/')))).files.push(path);
  for (const node of all.values()) node.folders.sort((a, b) => a.name.localeCompare(b.name));
  return top;
}

function Inside({ node }: { node: Node }) {
  const kind = useStore((s) => (s.adding && s.adding.kind !== 'function' && s.adding.folder === node.path ? s.adding.kind : null));
  const add = async (text: string | null) => {
    if (text !== null && !(await (kind === 'folder' ? createFolder : createFile)(node.path ? `${node.path}/${text.trim()}` : text))) return false;
    useStore.setState({ adding: null });
    return true;
  };
  return (
    <>
      {kind && <div className="px-2 py-0.5"><InlineField key={kind} placeholder={tr(kind === 'folder' ? 'folderHint' : 'fileHint')} done={add} /></div>}
      {node.folders.map((f) => <FolderRow key={f.path} node={f} />)}
      {node.files.map((path) => <FileRow key={path} path={path} />)}
    </>
  );
}

function FolderRow({ node }: { node: Node }) {
  const { path, name } = node;
  const open = useStore((s) => s.unfolded.includes(path));
  // A closed folder still tells that something in it is wrong.
  const errors = useStore((s) => (s.unfolded.includes(path) ? 0 : Object.entries(s.marks).reduce((sum, [file, marks]) => sum + (file.startsWith(`${path}/`) ? marks.filter((m) => m.severity === 'error').length : 0), 0)));
  const actions = (e: MouseEvent) => {
    e.preventDefault();
    folderMenu(path, e.clientX, e.clientY);
  };
  return (
    <div>
      <div className="group flex h-7 items-center pr-1 hover:bg-hover" onContextMenu={actions}>
        <button type="button" aria-expanded={open} title={path} className="flex h-full min-w-0 flex-1 items-center gap-1 pl-2 text-left" onClick={() => toggleFolder(path)}>
          <span className="w-4 shrink-0 text-sub">{open ? <ChevronDown {...small} /> : <ChevronRight {...small} />}</span>
          <span className="shrink-0 text-sub">{open ? <FolderOpen {...small} /> : <FolderIcon {...small} />}</span>
          <span className="truncate font-mono">{name}</span>
        </button>
        <Errors count={errors} />
        <button type="button" aria-label={tr('actionsFor', { name: path })} className="ml-1 inline-flex size-6 shrink-0 items-center justify-center rounded-sm text-sub opacity-0 focus-visible:opacity-100 group-hover:opacity-100" onClick={actions}><Ellipsis {...small} /></button>
      </div>
      {open && <div className="ml-[15px] border-l border-border"><Inside node={node} /></div>}
    </div>
  );
}

const Errors = ({ count }: { count: number }) =>
  count > 0 ? <span className="shrink-0 font-mono text-[12px] text-on-hold" aria-label={tr('errorCount', { n: count })}>{count}</span> : null;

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
  if (renaming) return <div className="px-2 py-0.5"><InlineField placeholder={tr('newName')} initial={path} done={async (text) => (text === null || (await renameFile(path, text))) && (setRenaming(false), true)} /></div>;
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
          <span className="truncate font-mono" title={path}>{path.slice(path.lastIndexOf('/') + 1)}</span>
        </button>
        <Errors count={errors} />
        <button type="button" aria-label={tr('actionsFor', { name: path })} className="ml-1 inline-flex size-6 shrink-0 items-center justify-center rounded-sm text-sub opacity-0 focus-visible:opacity-100 group-hover:opacity-100" onClick={actions}><Ellipsis {...small} /></button>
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
  const adding = useStore((s) => s.adding?.kind === 'function' && s.adding.path === path);
  const setAdding = (on: boolean) => useStore.setState({ adding: on ? { kind: 'function', path } : null });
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
      <Row path={path} partKey="all" label={kindName('all')} />
      {doc.parts.filter((p) => p.kind !== 'function' && p.kind !== 'mine' && (p.kind !== 'other' || p.count > 0)).map((p) => (
        <Row key={p.key} path={path} partKey={p.key} label={kindName(p.key)} faint={!p.count} errors={errorsIn(p)} count={p.count} />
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
        <Row key={p.key} path={path} partKey={p.key} label={p.name} errors={errorsIn(p)} lines={tr('lines', { from: doc.state.doc.lineAt(p.ranges[0].from).number, to: doc.state.doc.lineAt(p.ranges.at(-1)!.to).number })} />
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
          <span className="shrink-0 text-accent">{tr('create')}</span>
        </button>
      ))}
      {!doc.readOnly && (adding ? (
        <div className="px-2 pl-6 pt-1"><InlineField placeholder={tr('functionHint')} done={async (text) => (text === null || (await addFunction(path, text))) && (setAdding(false), true)} /></div>
      ) : (
        <button type="button" className="flex h-6 w-full items-center gap-2 pl-7 pr-2 text-left text-sub hover:bg-hover hover:text-text" onClick={() => setAdding(true)}>
          <Plus size={12} strokeWidth={1.5} />{tr('addFunction')}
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
            aria-label={tr('statusOf', { name: label, status: tr(`status.${plan.status}`) })}
            title={tr(`status.${plan.status}`)}
            className="inline-flex size-5 items-center justify-center rounded-sm hover:bg-panel"
            onClick={(e) => {
              const box = e.currentTarget.getBoundingClientRect();
              showMenu(box.left, box.bottom + 2, (Object.keys(STATUS) as Status[]).map((s) => ({ label: tr(`status.${s}`), mark: <StatusMark status={s} />, run: () => void setStatus(plan.id, s) })));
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
      <button type="button" aria-label={tr('openNameBeside', { name: label })} title={tr('openBeside')} className="inline-flex size-5 shrink-0 items-center justify-center rounded-sm text-sub opacity-0 hover:bg-panel hover:text-text focus-visible:opacity-100 group-hover:opacity-100" onClick={() => openPart(path, partKey, 'right')}>
        <Columns2 {...small} />
      </button>
    </div>
  );
});
