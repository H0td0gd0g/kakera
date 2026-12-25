import { X } from 'lucide-react';
import { type ButtonHTMLAttributes, type ComponentProps, type PointerEvent, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Status } from '../shared/types.ts';

export const ICON = { size: 16, strokeWidth: 1.5 } as const;

export const Button = ({ primary, className = '', ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { primary?: boolean }) => (
  <button
    type="button"
    className={`inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-sm px-3 disabled:opacity-50 ${
      primary ? 'bg-button font-semibold text-on-button enabled:hover:bg-button-hover' : 'border border-field-border bg-panel enabled:hover:bg-hover'
    } ${className}`}
    {...rest}
  />
);
export const IconButton = ({ label, className = '', tip = true, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { label: string; tip?: boolean }) => (
  <button type="button" aria-label={label} data-tip={tip ? label : undefined} className={`inline-flex size-7 shrink-0 items-center justify-center rounded-sm text-sub hover:bg-hover hover:text-text disabled:opacity-50 ${className}`} {...rest} />
);
export const Field = ({ className = '', ...rest }: ComponentProps<'input'>) => (
  <input spellCheck={false} autoComplete="off" className={`h-7 min-w-0 rounded-sm border border-field-border bg-field px-2 ${className}`} {...rest} />
);

export const STATUS: Record<Status, { text: string; color: string }> = {
  todo: { text: '未着手', color: 'var(--todo)' },
  in_progress: { text: '進行中', color: 'var(--in-progress)' },
  done: { text: '完了', color: 'var(--done)' },
  on_hold: { text: '保留', color: 'var(--on-hold)' },
};
/** Told apart by shape as well as by color. */
export function StatusMark({ status }: { status: Status }) {
  const { color } = STATUS[status];
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke={color} strokeWidth="1.5" aria-hidden>
      <circle cx="6" cy="6" r="4.75" fill={status === 'done' ? color : 'none'} />
      {status === 'in_progress' && <path d="M6 1.5a4.5 4.5 0 0 1 0 9z" fill={color} stroke="none" />}
      {status === 'done' && <path d="M3.8 6.2l1.5 1.5 2.9-3.2" stroke="var(--panel)" />}
      {status === 'on_hold' && <path d="M4.7 4.2v3.6M7.3 4.2v3.6" />}
    </svg>
  );
}

export function DialogBox({ title, onClose, width = 520, children }: { title: string; onClose(): void; width?: number; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    if (!box.current?.contains(document.activeElement)) (box.current?.querySelector<HTMLElement>('input,select,button:not([aria-label="閉じる"])') ?? box.current)?.focus();
    return () => before?.focus?.();
  }, []);
  return (
    <div
      className="fixed inset-0 z-30 flex items-start justify-center bg-scrim p-4 pt-[10vh]"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
      onKeyDown={(e) => {
        if (e.key === 'Escape') onClose();
        if (e.key !== 'Tab' || !box.current) return;
        const items = [...box.current.querySelectorAll<HTMLElement>('button:not(:disabled),input,select')];
        const edge = e.shiftKey ? items[0] : items.at(-1);
        if (document.activeElement === edge) {
          e.preventDefault();
          (e.shiftKey ? items.at(-1) : items[0])?.focus();
        }
      }}
    >
      <div ref={box} role="dialog" aria-modal aria-label={title} tabIndex={-1} style={{ width }} className="flex max-h-[76vh] max-w-full flex-col rounded-md border border-field-border bg-panel">
        <div className="flex h-10 shrink-0 items-center justify-between border-b border-border pl-4 pr-2">
          <h2 className="font-semibold">{title}</h2>
          <IconButton label="閉じる" tip={false} onClick={onClose}><X {...ICON} /></IconButton>
        </div>
        {children}
      </div>
    </div>
  );
}

export interface MenuItem {
  label: string;
  /** The keys that do the same. */
  keys?: string;
  disabled?: boolean;
  /** A line above, to keep groups apart. */
  line?: boolean;
  mark?: ReactNode;
  run(): void;
}
export interface MenuState {
  x: number;
  y: number;
  items: MenuItem[];
}
export function Menu({ x, y, items, onClose }: MenuState & { onClose(): void }) {
  const box = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState({ left: x, top: y });
  useLayoutEffect(() => {
    const { width, height } = box.current!.getBoundingClientRect();
    setPlace({ left: Math.min(x, innerWidth - width - 4), top: y + height > innerHeight - 4 ? Math.max(4, y - height - 24) : y });
    box.current!.focus();
  }, [x, y]);
  return (
    <div className="fixed inset-0 z-40" onMouseDown={onClose} onContextMenu={(e) => (e.preventDefault(), onClose())}>
      <div
        ref={box}
        role="menu"
        tabIndex={-1}
        style={place}
        className="absolute min-w-36 rounded-md outline-none border border-field-border bg-panel py-1"
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          const all = [...box.current!.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
          const k = all.indexOf(document.activeElement as HTMLButtonElement);
          if (e.key === 'Escape') onClose();
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            all.at(k < 0 ? (e.key === 'ArrowDown' ? 0 : -1) : (k + (e.key === 'ArrowDown' ? 1 : -1)) % all.length)?.focus();
          }
        }}
      >
        {items.map((item) => (
          <button key={item.label} type="button" role="menuitem" disabled={item.disabled} className={`flex h-7 w-full items-center gap-2 whitespace-nowrap px-3 text-left enabled:hover:bg-hover disabled:text-sub disabled:opacity-60 ${item.line ? 'mt-1 border-t border-border' : ''}`} onClick={() => (onClose(), item.run())}>
            {item.mark}
            {item.label}
            {item.keys && <span className="ml-auto pl-8 text-[12px] text-sub">{item.keys}</span>}
          </button>
        ))}
      </div>
    </div>
  );
}

/** A line that can be dragged. `move` receives how far it is from where the drag began. */
export function Divider({ across, begin, move, end }: { across: boolean; begin(): void; move(by: number): void; end(): void }) {
  const [start, setStart] = useState<number | null>(null);
  const at = (e: PointerEvent) => (across ? e.clientX : e.clientY);
  return (
    <div
      role="separator"
      aria-orientation={across ? 'vertical' : 'horizontal'}
      className={`${across ? 'divider-x' : 'divider-y'} ${start !== null ? 'dragging' : ''}`}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        begin();
        setStart(at(e));
      }}
      onPointerMove={(e) => start !== null && move(at(e) - start)}
      onPointerUp={() => (setStart(null), end())}
    />
  );
}

/** A line of the list that turns into a field. Clicking elsewhere closes it. */
export function InlineField({ placeholder, initial = '', done }: { placeholder: string; initial?: string; done(text: string | null): Promise<boolean> | void }) {
  const [text, setText] = useState(initial);
  const input = useRef<HTMLInputElement>(null);
  const busy = useRef(false);
  useEffect(() => {
    input.current?.focus();
    const dot = initial.lastIndexOf('.');
    input.current?.setSelectionRange(initial.lastIndexOf('/') + 1, dot > 0 ? dot : initial.length);
    input.current?.scrollIntoView({ block: 'nearest' });
  }, [initial]);
  return (
    <Field
      ref={input}
      value={text}
      placeholder={placeholder}
      aria-label={placeholder}
      className="w-full font-mono text-[12px]"
      onChange={(e) => setText(e.target.value)}
      onBlur={() => !busy.current && done(null)}
      onKeyDown={async (e) => {
        if (e.key === 'Escape') done(null);
        if (e.key !== 'Enter' || e.nativeEvent.isComposing || busy.current) return;
        e.preventDefault(); // the editor may have the focus before the key is let go
        if (!text.trim()) return void done(null);
        busy.current = true;
        await done(text);
        busy.current = false;
      }}
    />
  );
}
