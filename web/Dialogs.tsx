import { CornerLeftUp, Folder as FolderIcon } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import type { Settings } from '../shared/types.ts';
import { call, explain } from './api.ts';
import { changeSettings, docs, load, makeLists, newFolder, openFolder, openPart, refreshDesign, usesCMake, useStore } from './store.ts';
import { Button, DialogBox, Field, ICON } from './ui.tsx';
import { kindName, tr } from './i18n.ts';

const close = () => useStore.setState({ dialog: null });

export function Dialogs() {
  const dialog = useStore((s) => s.dialog);
  if (dialog?.kind === 'folder') return <FolderDialog create={!!dialog.create} />;
  if (dialog?.kind === 'settings') return <SettingsDialog />;
  if (dialog?.kind === 'crescode') return <CrescodeDialog />;
  if (dialog?.kind === 'goto') return <GoTo />;
  if (dialog?.kind === 'rename') return <Rename {...dialog} />;
  return null;
}

const TEMPLATES = ['console', 'window', 'dll'] as const;

function FolderDialog({ create }: { create: boolean }) {
  const { home, folder } = useStore.getState();
  const [here, setHere] = useState<{ path: string; parent: string | null; folders: string[]; sources: number } | null>(null);
  const [typed, setTyped] = useState('');
  const [name, setName] = useState('');
  const [template, setTemplate] = useState<string>('console');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const browse = (path: string) =>
    call('browse', { path }).then((next) => {
      setHere(next);
      setTyped(next.path);
      setError('');
    }, (e) => setError(explain(e)));
  useEffect(() => void browse(folder ? folder.root.slice(0, folder.root.lastIndexOf('/')) || home : home), []);
  const go = async (work: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await work();
    } catch (e) {
      setError(explain(e));
      setBusy(false);
    }
  };
  return (
    <DialogBox title={create ? tr('newProject') : tr('openFolder')} onClose={close} width={560}>
      <div className="flex min-h-0 flex-col gap-3 p-4">
        {create && (
          <>
            <label className="flex items-center gap-3"><span className="w-20 shrink-0">{tr('name')}</span><Field autoFocus className="flex-1 font-mono" value={name} placeholder={tr('projectHint')} onChange={(e) => setName(e.target.value)} /></label>
            <div className="flex items-center gap-3">
              <span className="w-20 shrink-0">{tr('template')}</span>
              <div role="radiogroup" className="flex">
                {TEMPLATES.map((key) => <button key={key} type="button" role="radio" aria-checked={template === key} onClick={() => setTemplate(key)} className={`h-7 border border-field-border px-3 -ml-px first:ml-0 ${template === key ? 'bg-hover font-semibold text-accent' : 'hover:bg-hover'}`}>{tr(`template.${key}`)}</button>)}
              </div>
            </div>
          </>
        )}
        <form className="flex items-center gap-3" onSubmit={(e) => (e.preventDefault(), void browse(typed))}>
          {create && <span className="w-20 shrink-0">{tr('createIn')}</span>}
          <Field aria-label={tr('place')} className="flex-1 font-mono text-[12px]" value={typed} onChange={(e) => setTyped(e.target.value)} />
          <Button type="submit">{tr('go')}</Button>
        </form>
        <div className="h-64 overflow-y-auto border border-border">
          {here?.parent && <button type="button" className="flex h-7 w-full items-center gap-2 px-2 text-left hover:bg-hover" onClick={() => void browse(here.parent!)}><CornerLeftUp {...ICON} className="text-sub" />{tr('parentFolder')}</button>}
          {here?.folders.map((f) => <button key={f} type="button" className="flex h-7 w-full items-center gap-2 px-2 text-left hover:bg-hover" onClick={() => void browse(`${here.path}/${f}`)}><FolderIcon {...ICON} className="shrink-0 text-sub" /><span className="truncate">{f}</span></button>)}
        </div>
        <p role="alert" className="min-h-5 text-on-hold">{error}</p>
        <div className="flex items-center justify-end gap-2">
          {!create && here && <span className="mr-auto text-sub">{tr('sourcesHere')}<span className="font-mono">{here.sources}</span></span>}
          <Button onClick={close}>{tr('cancel')}</Button>
          {create
            ? <Button primary disabled={busy || !name.trim() || !here} onClick={() => void go(() => newFolder(here!.path, name.trim(), template))}>{tr('create')}</Button>
            : <Button primary disabled={busy || !here} onClick={() => void go(() => openFolder(here!.path))}>{tr('openThis')}</Button>}
        </div>
      </div>
    </DialogBox>
  );
}

function SettingsDialog() {
  const settings = useStore((s) => s.folder!.settings);
  const cmake = useStore(usesCMake);
  const [args, setArgs] = useState(settings.args);
  const [includes, setIncludes] = useState(settings.includes.join('\n'));
  const [busy, setBusy] = useState(false);
  const save = async () => {
    const change: Partial<Settings> = {};
    const paths = includes.split('\n').map((x) => x.trim()).filter(Boolean);
    if (args !== settings.args) change.args = args;
    if (paths.join('\n') !== settings.includes.join('\n')) change.includes = paths;
    if (Object.keys(change).length) await changeSettings(change);
  };
  const finish = () => {
    void save();
    close();
  };
  return (
    <DialogBox title={tr('folderSettings')} onClose={finish} width={520}>
      <div className="flex flex-col gap-4 overflow-y-auto p-4">
        <label className="flex items-center gap-3"><span className="w-28 shrink-0">{tr('arguments')}</span><Field className="flex-1 font-mono" value={args} onChange={(e) => setArgs(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && !e.nativeEvent.isComposing && finish()} /></label>
        <label className="flex items-start gap-3">
          <span className="w-28 shrink-0 leading-7">{tr('includePaths')}</span>
          <span className="flex flex-1 flex-col gap-1">
            <textarea aria-label={tr('includePaths')} rows={3} wrap="off" spellCheck={false} placeholder={tr('includeExample')} className="w-full resize-y rounded-sm border border-field-border bg-field px-2 py-1 font-mono" value={includes} onChange={(e) => setIncludes(e.target.value)} />
            <span className="text-sub">{tr('includeHint')}</span>
          </span>
        </label>
        <div className="flex items-start gap-3">
          <span className="w-28 shrink-0 leading-7">CMake</span>
          <div className="flex flex-1 flex-col items-start gap-1">
            {cmake
              ? <Button onClick={() => (finish(), openPart('CMakeLists.txt', 'all'))}>{tr('openLists')}</Button>
              : <Button disabled={busy} onClick={async () => (setBusy(true), await save(), await makeLists(), close())}>{busy ? tr('makingLists') : tr('makeLists')}</Button>}
            <p className="text-sub">{cmake ? tr('withLists') : tr('withoutLists')}</p>
          </div>
        </div>
      </div>
    </DialogBox>
  );
}

function CrescodeDialog() {
  const linked = useStore((s) => s.folder!.settings.crescode);
  const [projects, setProjects] = useState<{ id: string; name: string }[] | null>(null);
  const [state, setState] = useState<'loading' | 'login' | 'list' | 'error'>('loading');
  const [error, setError] = useState('');
  const [password, setPassword] = useState('');
  const read = () =>
    call('projects').then((list) => (setProjects(list), setState('list'), setError('')), (e) => {
      setState(e.code === 'CRESCODE_SIGNED_OUT' ? 'login' : 'error');
      if (e.code !== 'CRESCODE_SIGNED_OUT') setError(explain(e));
    });
  useEffect(() => void read(), []);
  const choose = async (id: string | null) => {
    await changeSettings({ crescode: id });
    close();
  };
  return (
    <DialogBox title={tr('link.off')} onClose={close} width={440}>
      <div className="flex min-h-0 flex-col gap-3 overflow-y-auto p-4">
        {state === 'list' && <p>{tr('chooseDesign')}</p>}
        {state === 'login' && (
          <form className="flex gap-2" onSubmit={async (e) => {
            e.preventDefault();
            await call('login', { password }).then(() => (setPassword(''), void refreshDesign(), read()), (e) => setError(explain(e)));
          }}>
            <Field autoFocus type="password" aria-label={tr('password')} placeholder={tr('password')} className="flex-1" value={password} onChange={(e) => setPassword(e.target.value)} />
            <Button primary type="submit" disabled={!password}>{tr('login')}</Button>
          </form>
        )}
        {error && <p role="alert" className="text-on-hold">{error}</p>}
        {state === 'error' && <div><Button onClick={() => void read()}>{tr('connectAgain')}</Button></div>}
        {state === 'list' && (
          <div className="border border-border">
            {projects?.map((p) => <button key={p.id} type="button" aria-pressed={p.id === linked} className={`flex h-8 w-full items-center px-3 text-left hover:bg-hover ${p.id === linked ? 'bg-hover font-semibold text-accent' : ''}`} onClick={() => void choose(p.id)}><span className="truncate">{p.name}</span></button>)}
            {!projects?.length && <p className="px-3 py-2 text-sub">{tr('noProjects')}</p>}
          </div>
        )}
        {linked && <div><Button onClick={() => void choose(null)}>{tr('disconnect')}</Button></div>}
      </div>
    </DialogBox>
  );
}

function Rename({ title, name, done }: { title: string; name: string; done(name: string): void }) {
  const [text, setText] = useState(name);
  return (
    <DialogBox title={title} onClose={close} width={400}>
      <form className="flex gap-2 p-4" onSubmit={(e) => {
        e.preventDefault();
        close();
        if (text.trim() && text.trim() !== name) done(text.trim());
      }}>
        <Field autoFocus aria-label={tr('newName')} className="flex-1 font-mono" value={text} onFocus={(e) => e.target.select()} onChange={(e) => setText(e.target.value)} />
        <Button primary type="submit" disabled={!text.trim()}>{tr('change')}</Button>
      </form>
    </DialogBox>
  );
}

function GoTo() {
  const files = useStore((s) => s.folder!.files);
  useStore((s) => s.tick);
  const [query, setQuery] = useState('');
  const [at, setAt] = useState(0);
  useEffect(() => void Promise.all(files.slice(0, 200).map((f) => load(f.path).catch(() => {}))), []);
  const choices = files.flatMap((f) => [
    { path: f.path, key: 'all', name: f.path, order: 1 },
    ...(docs.get(f.path)?.parts.filter((p) => p.count).map((p) => ({ path: f.path, key: p.key, name: p.name || kindName(p.key), order: p.kind === 'function' || p.kind === 'mine' ? 0 : 2 })) ?? []),
  ]);
  const found = useMemo(() => {
    const q = query.trim().toLowerCase();
    const rank = (c: (typeof choices)[number]) => (c.name.toLowerCase().startsWith(q) ? 0 : 1);
    return choices.filter((c) => c.name.toLowerCase().includes(q)).sort((a, b) => rank(a) - rank(b) || a.order - b.order).slice(0, 100);
  }, [query, choices.length]);
  const choose = (k: number, beside: boolean) => {
    const c = found[k];
    if (!c) return;
    close();
    openPart(c.path, c.key, beside ? 'right' : 'here');
  };
  return (
    <DialogBox title={tr('goto')} onClose={close} width={560}>
      <div className="p-2">
        <Field autoFocus aria-label={tr('name')} placeholder={tr('gotoHint')} className="w-full font-mono" value={query} onChange={(e) => (setQuery(e.target.value), setAt(0))}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault();
              const next = Math.max(0, Math.min(found.length - 1, at + (e.key === 'ArrowDown' ? 1 : -1)));
              setAt(next);
              document.getElementById(`go-${next}`)?.scrollIntoView({ block: 'nearest' });
            }
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
              e.preventDefault(); // or the editor, which has the focus by then, gets a new line
              choose(at, e.ctrlKey);
            }
          }} />
      </div>
      <div className="h-80 overflow-y-auto pb-2">
        {found.map((c, k) => (
          <button key={`${c.path} ${c.key}`} id={`go-${k}`} type="button" tabIndex={-1} className={`flex h-7 w-full items-center gap-3 px-4 text-left ${k === at ? 'bg-hover' : 'hover:bg-hover'}`} onClick={(e) => choose(k, e.ctrlKey)}>
            <span className="truncate font-mono">{c.name}</span>
            {c.name !== c.path && <span className="ml-auto truncate font-mono text-[12px] text-sub">{c.path}</span>}
          </button>
        ))}
        {!found.length && <p className="px-4 py-1 text-sub">{tr('notFound')}</p>}
      </div>
    </DialogBox>
  );
}

