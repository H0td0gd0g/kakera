import { FolderOpen, Hammer, Moon, PanelLeft, Play, Search, Settings2, Square, Sun } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { Arch } from '../shared/types.ts';
import { explain } from './api.ts';
import { Bottom } from './Bottom.tsx';
import { Dialogs } from './Dialogs.tsx';
import { Panes } from './Panes.tsx';
import { Sidebar } from './Sidebar.tsx';
import { hasFocus as inTerminal } from './terminal.ts';
import { activePane, addFunctionTo, build, changeSettings, closePane, docs, goBack, lsp, nextProblem, openFolder, rememberSizes, saveAll, search, setLanguage, setTheme, stop, tell, toggleSidebar, toggleTerminal, useStore } from './store.ts';
import { Button, Divider, ICON, IconButton, Menu } from './ui.tsx';
import { has, tr, type Language, type Text } from './i18n.ts';

function searchEverywhere() {
  const chosen = getSelection()?.toString() ?? '';
  useStore.setState({ tab: 'search', panel: true });
  if (chosen && !chosen.includes('\n')) void search(chosen);
  requestAnimationFrame(() => {
    const field = document.getElementById('search') as HTMLInputElement | null;
    field?.focus();
    field?.select();
  });
}

function keys(event: KeyboardEvent) {
  const { folder, dialog, active } = useStore.getState();
  const ctrl = event.ctrlKey && !event.altKey;
  const key = event.key.toLowerCase();
  const take = (work: () => void) => {
    event.preventDefault();
    if (folder && !dialog) work();
  };
  if (event.altKey && !event.ctrlKey && key === 'f12') return event.stopPropagation(), take(toggleTerminal);
  // The shell and its programs get every key, except the few that lead out or build.
  if (inTerminal() && !dialog) {
    const ours = (event.altKey && !event.ctrlKey && event.code === 'Digit1') || (ctrl && (key === 'f9' || key === 'f2')) || (event.shiftKey && key === 'f10');
    if (!ours) return;
    event.stopPropagation();
  }
  if (ctrl && key === 's') take(() => void saveAll().then(() => [...docs.values()].every((d) => !d.dirty || d.readOnly) && tell(tr('savedByHand'))));
  // The keys of CLion, and the shorter ones from before.
  else if ((ctrl && key === 'f9') || (key === 'f7' && !event.altKey)) take(() => void build());
  else if (event.shiftKey && key === 'f10') take(() => void build(true));
  else if (ctrl && key === 'f2') take(() => void stop());
  else if (key === 'f5') take(() => (event.shiftKey ? void stop() : void build(true)));
  else if (key === 'f2') take(() => nextProblem(event.shiftKey));
  else if (ctrl && (key === 'n' || key === 'e') && !(key === 'e' && event.shiftKey)) take(goto);
  else if (ctrl && key === 'f4') take(() => active !== null && closePane(active));
  else if (event.altKey && !event.ctrlKey && !event.shiftKey && event.code === 'Digit1') take(toggleSidebar);
  else if (event.altKey && key === 'insert') take(() => {
    const path = activePane()?.path;
    if (path) addFunctionTo(path);
  });
  else if (event.ctrlKey && event.altKey && (key === 'arrowleft' || key === 'arrowright')) {
    event.stopPropagation();
    take(() => goBack(key === 'arrowleft'));
  } else if (ctrl && key === 'f' && (event.shiftKey || activePane()?.key !== 'all')) take(searchEverywhere);
  else if (ctrl && ['r', 't', 'w', 'p'].includes(key)) event.preventDefault(); // not what the browser would do
}

const goto = () => useStore.setState({ dialog: { kind: 'goto' } });
let shiftAt = 0;
/** Shift twice opens anything by its name. */
function shiftTwice(event: KeyboardEvent) {
  if (inTerminal()) return void (shiftAt = 0);
  if (event.type === 'keydown') {
    if (event.key !== 'Shift') shiftAt = 0;
    return;
  }
  if (event.key !== 'Shift') return;
  const { folder, dialog, menu } = useStore.getState();
  if (Date.now() - shiftAt < 350 && folder && !dialog && !menu) {
    shiftAt = 0;
    goto();
  } else shiftAt = Date.now();
}

export function App() {
  const { ready, folder, alive, menu, language } = useStore();
  useEffect(() => {
    const all: [string, (e: KeyboardEvent) => void][] = [['keydown', keys], ['keydown', shiftTwice], ['keyup', shiftTwice]];
    for (const [type, work] of all) window.addEventListener(type, work as EventListener, true);
    return () => {
      for (const [type, work] of all) window.removeEventListener(type, work as EventListener, true);
    };
  }, []);
  if (!ready) return null;
  return (
    <div key={language} className="flex h-full flex-col">
      {folder ? <Work /> : <Welcome />}
      {!alive && <div role="alert" className="fixed inset-x-0 top-0 z-50 border-b border-border bg-panel px-4 py-2 text-center text-on-hold">{tr('disconnected')}</div>}
      <Dialogs />
      {menu && <Menu {...menu} onClose={() => useStore.setState({ menu: null })} />}
    </div>
  );
}

function LanguageSwitch() {
  const language = useStore((s) => s.language);
  return (
    <div role="group" aria-label={tr('language')} className="flex shrink-0 text-[12px]">
      {([['ja', '日本語'], ['en', 'EN']] as [Language, string][]).map(([key, text]) => <button key={key} type="button" lang={key} aria-pressed={language === key} className={`h-7 border border-field-border px-2 -ml-px ${language === key ? 'bg-hover font-semibold text-accent' : 'text-sub hover:bg-hover'}`} onClick={() => language !== key && setLanguage(key)}>{text}</button>)}
    </div>
  );
}

function Welcome() {
  const recent = useStore((s) => s.recent);
  const home = useStore((s) => s.home);
  const [error, setError] = useState('');
  return (
    <main className="mx-auto flex w-full max-w-xl flex-col gap-6 p-8 pt-[14vh]">
      <div className="flex items-center justify-between"><h1 className="text-[20px] font-semibold">Kakera</h1><LanguageSwitch /></div>
      <div className="flex gap-2">
        <Button primary onClick={() => useStore.setState({ dialog: { kind: 'folder' } })}>{tr('openFolder')}</Button>
        <Button onClick={() => useStore.setState({ dialog: { kind: 'folder', create: true } })}>{tr('newProject')}</Button>
      </div>
      {recent.length > 0 && (
        <section>
          <h2 className="mb-1 font-semibold">{tr('recent')}</h2>
          {recent.map((path) => (
            <button key={path} type="button" className="flex h-8 w-full items-center gap-3 rounded-sm px-2 text-left hover:bg-hover" onClick={() => openFolder(path).catch((e) => setError(explain(e)))}>
              <span className="shrink-0">{path.slice(path.lastIndexOf('/') + 1)}</span>
              <span className="truncate font-mono text-[12px] text-sub">{path.replace(home, '~')}</span>
            </button>
          ))}
        </section>
      )}
      <p role="alert" className="text-on-hold">{error}</p>
    </main>
  );
}

function Work() {
  const { folder, building, running, theme, sidebar, sidebarSize, panelSize, panel, designState, designName, notice } = useStore();
  const { settings } = folder!;
  const begin = useRef(0);
  const [, again] = useState(0);
  useEffect(() => {
    const redraw = () => again((n) => n + 1);
    window.addEventListener('resize', redraw);
    return () => window.removeEventListener('resize', redraw);
  }, []);
  const dialog = (kind: 'folder' | 'settings' | 'crescode' | 'goto') => () => useStore.setState({ dialog: { kind } });
  return (
    <>
      <header className="flex h-11 shrink-0 items-center gap-2 border-b border-border bg-panel px-2">
        <IconButton label={sidebar ? tr('closeList') : tr('openList')} tip={false} title={`${tr(sidebar ? 'closeList' : 'openList')} (Alt+1)`} aria-expanded={sidebar} onClick={toggleSidebar}><PanelLeft {...ICON} /></IconButton>
        <button type="button" title={folder!.root} className="flex h-7 min-w-0 items-center gap-2 rounded-sm px-2 font-semibold hover:bg-hover" onClick={dialog('folder')}><FolderOpen {...ICON} className="shrink-0 text-sub" /><span className="truncate">{folder!.name}</span></button>
        <Button onClick={() => useStore.setState({ dialog: { kind: 'folder', create: true } })}>{tr('new')}</Button>
        <span className="flex-1" />
        <div role="radiogroup" aria-label={tr('target')} className="flex font-mono text-[12px]">
          {([['x64', '64bit'], ['x86', '32bit']] as [Arch, string][]).map(([arch, text]) => <button key={arch} type="button" role="radio" aria-checked={settings.arch === arch} className={`h-7 border border-field-border px-2 -ml-px ${settings.arch === arch ? 'bg-hover font-semibold text-accent' : 'text-sub hover:bg-hover'}`} onClick={() => settings.arch !== arch && void changeSettings({ arch })}>{text}</button>)}
        </div>
        <Button disabled={building} title="Ctrl+F9" onClick={() => void build()}><Hammer {...ICON} />{tr('build')}</Button>
        {running || building ? <Button title="Ctrl+F2" className="min-w-20" onClick={() => void stop()}><Square {...ICON} />{tr('stop')}</Button> : <Button primary title="Shift+F10" className="min-w-20" onClick={() => void build(true)}><Play {...ICON} />{tr('run')}</Button>}
        <span className="flex-1" />
        <button type="button" className={`h-7 max-w-52 truncate rounded-sm px-2 hover:bg-hover ${designState === 'ready' ? '' : 'text-sub'}`} title={tr('design')} onClick={dialog('crescode')}>{designState === 'ready' ? designName : tr(`link.${designState}`)}</button>
        <IconButton label={tr('gotoTip')} onClick={dialog('goto')}><Search {...ICON} /></IconButton>
        <IconButton label={tr('settings')} onClick={dialog('settings')}><Settings2 {...ICON} /></IconButton>
        <LanguageSwitch />
        <IconButton label={theme === 'light' ? tr('dark') : tr('light')} onClick={() => setTheme(theme === 'light' ? 'dark' : 'light')}>{theme === 'light' ? <Moon {...ICON} /> : <Sun {...ICON} />}</IconButton>
      </header>
      <div className="flex min-h-0 flex-1">
        {sidebar && <div className="shrink-0 border-r border-border" style={{ width: sidebarSize }}><Sidebar /></div>}
        {sidebar && <Divider across begin={() => (begin.current = sidebarSize)} move={(by) => useStore.setState({ sidebarSize: Math.max(180, Math.min(innerWidth / 2, begin.current + by)) })} end={rememberSizes} />}
        <div className="flex min-w-0 flex-1 flex-col">
          <Panes />
          {panel && <Divider across={false} begin={() => (begin.current = panelSize)} move={(by) => useStore.setState({ panelSize: Math.max(80, Math.min(innerHeight - 200, begin.current - by)) })} end={rememberSizes} />}
          <Bottom />
        </div>
      </div>
      <Footer notice={notice} />
    </>
  );
}

function Footer({ notice }: { notice: { text: string; bad: boolean } | null }) {
  useStore((s) => s.tick);
  const unsaved = [...docs.values()].filter((d) => d.dirty && !d.readOnly);
  const pane = activePane();
  const doc = pane && docs.get(pane.path);
  const encoding: Record<string, string> = { cp932: 'Shift_JIS', 'utf-8-bom': 'UTF-8 (BOM)', 'utf-16le': 'UTF-16', unknown: tr('unknownEncoding') };
  return (
    <footer className="flex h-6 shrink-0 items-center gap-4 border-t border-border bg-frame px-3 text-[12px] text-sub">
      <span role="status" className={`min-w-0 flex-1 truncate ${notice ? (notice.bad ? 'text-on-hold' : 'text-text') : ''}`}>{notice?.text}</span>
      {has(`lsp.${lsp.state}`) && <span className="shrink-0">{tr(`lsp.${lsp.state}` as Text)}</span>}
      {doc && encoding[doc.encoding] && <span className="shrink-0">{encoding[doc.encoding]}</span>}
      {doc && doc.eol !== 'lf' && <span className="shrink-0">{doc.eol === 'crlf' ? 'CRLF' : tr('mixedLines')}</span>}
      <span className="shrink-0">{unsaved.some((d) => !['waiting', 'saving'].includes(d.save)) ? tr('notSaved') : unsaved.length ? tr('saving') : tr('saved')}</span>
    </footer>
  );
}
