import { X } from 'lucide-react';
import { type DragEvent, Fragment, useEffect, useRef, useState } from 'react';
import { makeView, showMarks } from './editor.ts';
import { editorMenu, paneMenu } from './menus.ts';
import { setShown, synced } from './shown.ts';
import { DRAG } from './Sidebar.tsx';
import { closeFile, closePane, docs, fail, goals, openPart, type PaneInfo, type Place, renamePane, rememberSizes, resize, startPart, toggleSidebar, useStore, views } from './store.ts';
import { Button, Divider, ICON, IconButton } from './ui.tsx';
import { kindName, tr } from './i18n.ts';

const LEAST = 90;

export function Panes() {
  const columns = useStore((s) => s.columns);
  const box = useRef<HTMLDivElement>(null);
  const sidebar = useStore((s) => s.sidebar);
  if (!columns.length) return <div className="flex flex-1 items-center justify-center text-sub">{sidebar ? tr('chooseLeft') : <Button onClick={toggleSidebar}>{tr('openList')}</Button>}</div>;
  return (
    <div ref={box} className="flex min-h-0 min-w-0 flex-1">
      {columns.map((c, k) => (
        <Fragment key={c.id}>
          {k > 0 && <Between items={[columns[k - 1], c]} across all={columns} />}
          <div className="flex min-w-0 flex-col border-l border-border first:border-l-0" style={{ flex: `${c.size} 1 0` }}>
            {c.panes.map((p, m) => (
              <Fragment key={p.id}>
                {m > 0 && <Between items={[c.panes[m - 1], p]} across={false} all={c.panes} />}
                <PaneBox pane={p} />
              </Fragment>
            ))}
          </div>
        </Fragment>
      ))}
    </div>
  );
}

function Between({ items: [a, b], across, all }: { items: { id: number; size: number }[]; across: boolean; all: { id: number; size: number }[] }) {
  const begin = useRef({ a: 0, b: 0, whole: 1 });
  const line = useRef<HTMLDivElement>(null);
  return (
    <div ref={line} className="contents">
      <Divider
        across={across}
        begin={() => {
          const area = line.current!.parentElement!.getBoundingClientRect();
          begin.current = { a: a.size, b: b.size, whole: (across ? area.width : area.height) / all.reduce((sum, x) => sum + x.size, 0) };
        }}
        move={(by) => {
          const { a: first, b: second, whole } = begin.current;
          const least = Math.min(LEAST / whole, first, second);
          const change = Math.max(least - first, Math.min(second - least, by / whole));
          resize(new Map([[a.id, first + change], [b.id, second - change]]));
        }}
        end={rememberSizes}
      />
    </div>
  );
}

function PaneBox({ pane }: { pane: PaneInfo }) {
  const { id, path, key } = pane;
  useStore((s) => s.tick);
  const active = useStore((s) => s.active === id);
  const alone = useStore((s) => s.columns.length === 1 && s.columns[0].panes.length === 1);
  const [over, setOver] = useState<Place | null>(null);
  const [begun, setBegun] = useState<number | null>(null);
  const doc = docs.get(path);
  const part = key === 'all' ? undefined : doc?.part(key);
  const empty = !!doc && key !== 'all' && !part?.ranges.length && begun === null;
  const name = key.startsWith('my:') ? (part?.name ?? tr('range')) : key.startsWith('fn:') ? key.slice(3).replace(/#\d+$/, '') : kindName(key);

  const place = (e: DragEvent): Place => {
    const box = e.currentTarget.getBoundingClientRect();
    const [x, y] = [(e.clientX - box.left) / box.width, (e.clientY - box.top) / box.height];
    const edges: [Place, number][] = [['left', x], ['right', 1 - x], ['above', y], ['below', 1 - y]];
    const [nearest, distance] = edges.reduce((a, b) => (b[1] < a[1] ? b : a));
    return distance < 0.25 ? nearest : 'here';
  };
  const drawn: Record<Place, string> = { here: 'inset-0', left: 'inset-y-0 left-0 w-1/2', right: 'inset-y-0 right-0 w-1/2', above: 'inset-x-0 top-0 h-1/2', below: 'inset-x-0 bottom-0 h-1/2' };
  return (
    <section
      aria-label={`${path} ${name}`}
      className="relative flex min-h-0 min-w-0 flex-col border-t border-border bg-panel first:border-t-0"
      style={{ flex: `${pane.size} 1 0` }}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes(DRAG)) return;
        e.preventDefault();
        setOver(place(e));
      }}
      onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setOver(null)}
      onDrop={(e) => {
        const data = e.dataTransfer.getData(DRAG);
        setOver(null);
        if (!data) return;
        e.preventDefault();
        const part = JSON.parse(data);
        const where = place(e);
        if (where === 'here' && part.path === path && part.key === key) return;
        openPart(part.path, part.key, where, id);
      }}
    >
      <header className={`flex h-8 shrink-0 items-center gap-2 border-b border-border pl-3 pr-1 ${active && !alone ? 'bg-hover' : 'bg-frame'}`} onMouseDown={() => useStore.setState({ active: id })} onContextMenu={(e) => (e.preventDefault(), paneMenu(pane, e.clientX, e.clientY))}>
        <span className={`truncate font-semibold ${key.startsWith('fn:') ? 'font-mono' : ''}`}>{name}</span>
        <span className="min-w-0 shrink truncate font-mono text-[12px] text-sub" title={path}>{path}</span>
        {doc?.readOnly && <span className="shrink-0 text-[12px] text-sub">{tr('readOnly')}</span>}
        {doc?.scan.broken && key !== 'all' && <span className="shrink-0 truncate text-[12px] text-in-progress">{tr('braces')}</span>}
        <span className="flex-1" />
        <IconButton label={tr('closeTip')} className="!size-6" onClick={() => closePane(id)}><X {...ICON} size={14} /></IconButton>
      </header>
      {doc && (doc.save === 'changedElsewhere' || doc.save === 'deleted') && (
        <div role="alert" className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-1.5">
          <span>{doc.save === 'deleted' ? tr('deletedElsewhere') : tr('changedElsewhere')}</span>
          {doc.save === 'changedElsewhere' && <Button onClick={() => void doc.reload().catch(fail)}>{tr('takeTheirs')}</Button>}
          {doc.save === 'deleted' && <Button onClick={() => closeFile(path)}>{tr('close')}</Button>}
          <Button onClick={() => void doc.overwrite().catch(fail)}>{tr('keepMine')}</Button>
        </div>
      )}
      <div className="relative min-h-0 flex-1">
        {!doc ? null : empty ? (
          <div className="p-3 text-sub">
            {/^(?:fn|my):/.test(key) ? tr('partGone') : (
              <>
                <p className="mb-2">{tr('noneYet', { name })}</p>
                {!doc.readOnly && key !== 'other' && <Button onClick={() => setBegun(startPart(doc, key))}>{tr('startWriting')}</Button>}
              </>
            )}
          </div>
        ) : (
          <Code key={`${id} ${path}`} pane={pane} begun={begun} />
        )}
      </div>
      {over && <div className={`pointer-events-none absolute z-10 border-2 border-accent bg-accent/10 ${drawn[over]}`} />}
    </section>
  );
}

function Code({ pane: { id, path, key }, begun }: { pane: PaneInfo; begun: number | null }) {
  const place = useRef<HTMLDivElement>(null);
  const marks = useStore((s) => s.marks[path]);
  const view = useRef<ReturnType<typeof makeView>>(null);
  useEffect(() => {
    const doc = docs.get(path)!;
    const pane = makeView(place.current!, doc, key, { focused: () => useStore.setState({ active: id }), renamed: (next) => renamePane(id, next), menu: (event, view) => editorMenu(doc, view, event, { id, key: pane.key }) });
    view.current = pane;
    const go = (position: number) => {
      // Focused first: a pane that is being typed in does not shrink.
      pane.view.focus();
      pane.view.dispatch({ selection: { anchor: Math.min(position, pane.view.state.doc.length) }, scrollIntoView: true });
    };
    views.set(id, { go, focus: () => pane.view.focus(), at: () => pane.view.state.selection.main.head });
    const goal = goals.get(id);
    goals.delete(id);
    if (begun !== null) {
      pane.view.dispatch({ effects: setShown.of([{ from: begun, to: begun }]), annotations: synced.of(true) });
      go(begun);
    } else if (useStore.getState().active === id && !useStore.getState().dialog) {
      const first = pane.key === 'all' ? 0 : (doc.part(pane.key)?.ranges[0]?.from ?? 0);
      go(goal ?? first);
    }
    return () => {
      views.delete(id);
      doc.panes.delete(pane);
      pane.view.destroy();
    };
    // The key changes when the function is renamed, which the view already knows.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, path]);
  useEffect(() => {
    if (view.current) showMarks(view.current.view, marks ?? []);
  }, [marks]);
  return <div ref={place} className="absolute inset-0 overflow-hidden" />;
}
