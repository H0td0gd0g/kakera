/**
 * Finds the parts of a C or C++ file: header lines, types, variables and functions.
 * It only reads; the text of the file is never rearranged.
 * Every line that is not blank belongs to exactly one item.
 */

export type Kind = 'header' | 'type' | 'variable' | 'function' | 'other';

export interface Item {
  kind: Kind;
  name: string;
  /** From the start of the first line to the end of the last one, comments above included. */
  from: number;
  to: number;
  /** Only for functions: the return type, the parameters and where the body opens. */
  returns?: string;
  params?: string;
  body?: number;
}

export interface Scan {
  items: Item[];
  /** Brackets do not match, usually because something is being typed. */
  broken: boolean;
}

interface Directive {
  name: string;
  from: number;
  to: number;
}

const blank = (text: string) => text.replace(/[^\n]/g, ' ');

/** The same text, equally long, with comments and what is inside quotes blanked. Directives are cut out. */
export function mask(text: string): { code: string; directives: Directive[]; open: boolean } {
  const out: string[] = [];
  const directives: Directive[] = [];
  const n = text.length;
  let i = 0;
  let lineStart = true; // only blanks so far on this line
  let directive = -1;
  let open = false;
  const copyBlank = (to: number) => {
    out.push(blank(text.slice(i, to)));
    i = to;
  };
  const endDirective = () => {
    if (directive < 0) return;
    const name = /^#\s*(\w*)/.exec(text.slice(directive, i))?.[1] ?? '';
    directives.push({ name, from: directive, to: i });
    directive = -1;
  };
  while (i < n) {
    const c = text[i];
    const next = text[i + 1];
    if (c === '/' && next === '/') {
      let end = i;
      while (end < n && !(text[end] === '\n' && !/\\\r?$/.test(text.slice(Math.max(0, end - 2), end)))) end++;
      copyBlank(end);
    } else if (c === '/' && next === '*') {
      const end = text.indexOf('*/', i + 2);
      if (end < 0) open = true;
      copyBlank(end < 0 ? n : end + 2);
    } else if (c === '\n') {
      if (directive >= 0 && !/\\\r?$/.test(text.slice(Math.max(0, i - 2), i))) endDirective();
      out.push('\n');
      i++;
      lineStart = true;
    } else if (c === '#' && lineStart && directive < 0) {
      directive = i;
      lineStart = false;
      out.push(' ');
      i++;
    } else if (c === '"') {
      const raw = /(?:^|[^\w])(?:u8|[uUL])?R$/.test(text.slice(Math.max(0, i - 4), i)) && /^"([^\s()\\]{0,16})\(/.exec(text.slice(i, i + 19));
      let end: number;
      if (raw) {
        const close = text.indexOf(`)${raw[1]}"`, i);
        if (close < 0) open = true;
        end = close < 0 ? n : close + raw[1].length + 2;
      } else end = quoteEnd(text, i);
      out.push(directive >= 0 ? blank(text.slice(i, end)) : `"${blank(text.slice(i + 1, end - 1))}"`.slice(0, end - i));
      i = end;
      lineStart = false;
    } else if (c === "'" && !/(?:^|[^\w])\d[\w']*$/.test(text.slice(Math.max(0, i - 40), i))) {
      const end = quoteEnd(text, i);
      copyBlank(end);
      lineStart = false;
    } else {
      out.push(directive >= 0 ? ' ' : c);
      if (!/\s/.test(c)) lineStart = false;
      i++;
    }
  }
  endDirective();
  return { code: out.join(''), directives, open };
}

function quoteEnd(text: string, start: number): number {
  let i = start + 1;
  while (i < text.length && text[i] !== text[start] && text[i] !== '\n') i += text[i] === '\\' ? (text[i + 1] === '\r' ? 3 : 2) : 1;
  return Math.min(text.length, text[i] === text[start] ? i + 1 : i);
}

/** Where `#if … #else … #endif` opens a different number of braces in each branch, only one branch may count. */
function dropUnevenBranches(code: string, directives: Directive[]): string {
  const stack: { starts: Directive[] }[] = [];
  let result = code;
  const balance = (from: number, to: number) => {
    let sum = 0;
    for (const c of result.slice(from, to)) sum += '({['.includes(c) ? 1 : ')}]'.includes(c) ? -1 : 0;
    return sum;
  };
  for (const d of directives) {
    if (/^if/.test(d.name)) stack.push({ starts: [d] });
    else if (/^el/.test(d.name)) stack.at(-1)?.starts.push(d);
    else if (d.name === 'endif') {
      const group = stack.pop();
      if (!group || group.starts.length < 2) continue;
      const edges = [...group.starts, d];
      const branches = group.starts.map((s, k) => ({ from: s.to, to: edges[k + 1].from }));
      if (branches.every((b) => balance(b.from, b.to) === 0)) continue;
      for (const b of branches.slice(1)) {
        result = result.slice(0, b.from) + result.slice(b.from, b.to).replace(/[(){}[\];]/g, ' ') + result.slice(b.to);
      }
    }
  }
  return result;
}

const ATTRIBUTE = /\b(?:__declspec|__attribute__|__attribute|alignas|DECLSPEC_ALIGN|_Alignas)\s*\(|\[\[/g;

/** Blanks attributes, whose parentheses say nothing about functions. */
function withoutAttributes(head: string): string {
  let result = head;
  for (const match of head.matchAll(ATTRIBUTE)) {
    const open = match.index + match[0].length - 1;
    const end = closing(head, open - (match[0] === '[[' ? 1 : 0));
    if (end >= 0) result = result.slice(0, match.index) + blank(result.slice(match.index, end + 1)) + result.slice(end + 1);
  }
  return result;
}

const CLOSE: Record<string, string> = { '(': ')', '[': ']', '{': '}' };

/** The bracket that closes the one at `open`, or -1. */
export function closing(code: string, open: number, recover = false): number {
  let depth = 0;
  for (let i = open; i < code.length; i++) {
    const c = code[i];
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') {
      if (--depth === 0) return CLOSE[code[open]] === c ? i : -1;
      // A function almost always ends with a brace at the very start of a line.
      if (recover && c === '}' && (i === 0 || code[i - 1] === '\n')) return i;
    }
  }
  return -1;
}

function withoutTemplate(head: string): string {
  const start = /^\s*template\s*</.exec(head);
  if (!start) return head;
  let depth = 0;
  for (let i = start[0].length - 1; i < head.length; i++) {
    if (head[i] === '<') depth++;
    if (head[i] === '>' && --depth === 0) return withoutTemplate(blank(head.slice(0, i + 1)) + head.slice(i + 1));
  }
  return head;
}

const NAME = /((?:\w+(?:<[^<>]*>)?\s*::\s*)*(?:operator\s*(?:\(\s*\)|[^\w\s(]+|[\w:]+(?:\s*[*&]+)?)|~?\w+))$/;
const NOT_A_FUNCTION = /^(?:if|for|while|switch|return|sizeof|decltype|noexcept|requires|throw|catch)$/;
const AFTER_PARAMS = /^(?:(?:const|volatile|noexcept|override|final|throw|try|PURE)\b|&{1,2}|= ?(?:0|default|delete)\b|\( ?\w* ?\))/;
/** These run on to the end of the head: a return type, conditions, or a list of initial values. */
const TO_THE_END = /^(?:->|requires\b|:(?!:))/;

function endsLikeFunction(after: string): boolean {
  let rest = tidy(after);
  while (rest && !TO_THE_END.test(rest)) {
    const word = AFTER_PARAMS.exec(rest);
    if (!word) return false;
    rest = rest.slice(word[0].length).trimStart();
  }
  return true;
}

/** Long runs of blanks, left by comments, would slow the patterns down. */
const tidy = (code: string) => code.replace(/\s+/g, ' ').trim();

interface Callable {
  name: string;
  returns: string;
  params: string;
}

/** Reads `LRESULT CALLBACK WndProc(HWND h)` and the like. */
function callable(rawHead: string, original: string): Callable | undefined {
  const head = withoutTemplate(withoutAttributes(rawHead));
  let open = head.indexOf('(');
  if (/operator$/.test(tidy(head.slice(0, open)))) open = head.indexOf('(', open + 1);
  const equals = head.search(/(?<!operator\s*[=!<>+\-*/%&|^]*)=/);
  if (open < 0 || (equals >= 0 && equals < open)) return undefined;
  const before = tidy(head.slice(0, open));
  const name = NAME.exec(before);
  const end = closing(head, open);
  if (!name || end < 0 || NOT_A_FUNCTION.test(name[1])) return undefined;
  if (!endsLikeFunction(head.slice(end + 1))) return undefined;
  const returns = before
    .slice(0, name.index)
    .replace(/\b(?:static|inline|extern|constexpr|consteval|virtual|explicit|friend|__forceinline|FORCEINLINE|__inline|WINAPI|CALLBACK|APIENTRY|WINAPIV|NTAPI|STDMETHODCALLTYPE|PASCAL|__stdcall|__cdecl|__fastcall|APIPRIVATE|EXTERN_C)\b|"\s*"/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return {
    name: name[1].replace(/\s*::\s*/g, '::').replace(/\s+/g, ' '),
    returns,
    params: original.slice(open + 1, end).replace(/\s+/g, ' ').trim(),
  };
}

function variableName(whole: string): string {
  const head = whole.replace(/^((?:\w+ )*)decltype\s?\([^()]*\)/, '$1auto');
  const pointer = /\(\s*(?:\w+ )?\w*\s*\*+\s*(\w+)/.exec(head);
  if (pointer) return pointer[1];
  return /(\w+)\s*(?:\[[^\]]*\]\s*)*$/.exec(head.split(/[={(;]/)[0])?.[1] ?? '';
}

function classify(code: string, original: string): Pick<Item, 'kind' | 'name'> {
  const head = tidy(withoutTemplate(withoutAttributes(code)));
  if (/^using\s+namespace\b/.test(head) || /^using\s+[^=]*$/.test(head)) return { kind: 'header', name: '' };
  const named = /^(?:typedef\s+)?(?:struct|class|union|enum(?:\s+(?:class|struct))?)\b\s*([\w:]*)/.exec(head);
  if (/^typedef\b/.test(head)) {
    return { kind: 'type', name: /\(\s*(?:\w+ )?\w*\s*\*\s*(\w+)\s*\)/.exec(head)?.[1] ?? /(\w+)\s*(?:\[[^\]]*\]\s*)?$/.exec(head.slice(head.lastIndexOf('}') + 1).split(',')[0])?.[1] ?? '' };
  }
  if (/^using\b|^static_assert\b|^concept\b/.test(head)) return { kind: 'type', name: /^\w+\s+(\w+)/.exec(head)?.[1] ?? '' };
  if (named && (/^[^=(]*\{/.test(head) || /^(?:struct|class|union|enum(?:\s+(?:class|struct))?)\s+[\w:]+\s*(?::[^{]*)?$/.test(head))) {
    return { kind: 'type', name: named[1] };
  }
  const f = callable(code, original);
  // `std::string s("x")` makes a variable; a prototype has no values between its parentheses.
  if (f && (!f.returns || !/["']|^\s*[\d-]|(?:^|,)\s*\d/.test(f.params))) return { kind: 'type', name: f.name };
  const constant = /^(?:(?:static|inline|extern)\s+)*(?:constexpr|constinit|const)\b/.test(head) && !/^[^={(]*\*(?!\s*const\b)/.test(head);
  return { kind: constant ? 'type' : 'variable', name: variableName(head) };
}

export function scan(text: string): Scan {
  const first = scanOnce(text, false);
  return first.broken ? { ...scanOnce(text, true), broken: true } : first;
}

function scanOnce(text: string, recover: boolean): Scan {
  const masked = mask(text);
  const { directives } = masked;
  const code = dropUnevenBranches(masked.code, directives);
  const n = code.length;
  const items: (Item & { directive?: string })[] = [];
  let broken = masked.open;
  let scopes = 0;
  let nextDirective = 0;
  let i = 0;

  const add = (item: Item & { directive?: string }) => items.push(item);
  const directivesBefore = (end: number) => {
    for (; nextDirective < directives.length && directives[nextDirective].from < end; nextDirective++) {
      const d = directives[nextDirective];
      const name = /^#\s*\w+\s*(\S*)/.exec(text.slice(d.from, d.to))?.[1] ?? '';
      add({ kind: d.name === 'define' ? 'type' : 'header', name, from: d.from, to: d.to, directive: d.name });
    }
  };
  const swallowDirectives = (end: number) => {
    while (nextDirective < directives.length && directives[nextDirective].from < end) nextDirective++;
  };

  while (i < n) {
    if (/\s/.test(code[i]) || code[i] === ';') {
      i++;
      continue;
    }
    directivesBefore(i);
    const start = i;
    if (code[i] === '}' || code[i] === ')' || code[i] === ']') {
      if (code[i] === '}' && scopes > 0) scopes--;
      else broken = true;
      add({ kind: 'other', name: '}', from: i, to: ++i });
      continue;
    }
    let done = false;
    while (!done) {
      const c = code[i];
      if (i >= n) {
        // Text without an end: something is still being typed, or a macro stands alone.
        const alone = /^\w+ ?(?:\([^{}]*\))?$/.test(tidy(code.slice(start, i)));
        if (!alone) broken = true;
        add({ kind: 'other', name: '', from: start, to: start + code.slice(start, i).trimEnd().length });
        done = true;
      } else if (c === ';') {
        add({ ...classify(code.slice(start, i), text.slice(start, i)), from: start, to: ++i });
        done = true;
      } else if (c === '{') {
        const head = code.slice(start, i);
        const bare = tidy(withoutAttributes(head));
        if (/^\s*(?:inline\s+)?namespace\b[^=;(]*$/.test(bare) || /^\s*extern\s*"\s*"\s*$/.test(bare)) {
          scopes++;
          add({ kind: 'other', name: text.slice(start, i).trim(), from: start, to: ++i });
          done = true;
          break;
        }
        const end = closing(code, i, recover);
        if (end < 0) broken = true;
        const to = end < 0 ? n : end + 1;
        const f = callable(head, text.slice(start, i));
        const inList = /\)[^:]*:(?!:)/.test(bare) && /[\w>]$/.test(bare) && !/\b(?:const|noexcept|override|final|try)$/.test(bare);
        if (f && !inList) {
          let last = to;
          for (let more; (more = /^\s*catch\s*\([^)]*\)\s*(?=\{)/.exec(code.slice(last))); ) {
            const close = closing(code, last + more[0].length, recover);
            last = close < 0 ? n : close + 1;
          }
          add({ kind: 'function', ...f, from: start, to: last, body: i });
          i = last;
          done = true;
        } else i = to;
      } else if (c === '(' || c === '[') {
        const end = closing(code, i);
        if (end < 0 && !recover) {
          broken = true;
          i = n;
        } else i = end < 0 ? i + 1 : end + 1;
      } else if (c === '}' || c === ')' || c === ']') {
        broken = true;
        add({ kind: 'other', name: '', from: start, to: i });
        done = true;
      } else i++;
    }
    swallowDirectives(i);
  }
  directivesBefore(n);
  if (scopes > 0) broken = true;

  placeDirectives(items);
  return { items: toLines(items, text), broken };
}

/** Decides where `#define` and `#if … #endif` belong: with the things around them. */
function placeDirectives(items: (Item & { directive?: string })[]) {
  let lastInclude = -1;
  items.forEach((item, k) => {
    if (item.directive === 'include') lastInclude = k;
  });
  const firstCode = items.findIndex((item) => !item.directive);
  items.forEach((item, k) => {
    if (item.directive !== 'define') return;
    if (k < lastInclude && (firstCode < 0 || k < firstCode)) item.kind = 'header';
  });

  const stack: number[][] = [];
  const isGuard = (group: number[]) => {
    const start = items[group[0]];
    const before = items.slice(0, group[0]).every((x) => x.directive === 'pragma');
    return start.directive === 'ifndef' && before && group.at(-1) === items.length - 1 && items[group[0] + 1]?.directive === 'define' && items[group[0] + 1].name === start.name;
  };
  items.forEach((item, k) => {
    if (!item.directive) return;
    if (/^if/.test(item.directive)) stack.push([k]);
    else if (/^el/.test(item.directive)) stack.at(-1)?.push(k);
    else if (item.directive === 'endif') {
      const group = stack.pop();
      if (!group) return void (item.kind = 'other');
      group.push(k);
      let kind: Kind;
      if (isGuard(group)) {
        kind = 'header';
        items[group[0] + 1].kind = 'header';
      } else {
        const inside = new Set(items.slice(group[0] + 1, k).filter((_, m) => !group.includes(group[0] + 1 + m)).map((x) => x.kind));
        kind = inside.size === 1 && !inside.has('function') ? [...inside][0] : inside.size === 0 ? 'header' : 'other';
      }
      for (const g of group) items[g].kind = kind;
    }
  });
  for (const group of stack) for (const g of group) items[g].kind = 'other';
}

/** Widens items to whole lines, gives them the comments above, and joins what shares a line. */
function toLines(items: (Item & { directive?: string })[], text: string): Item[] {
  const result: Item[] = [];
  items.sort((a, b) => a.from - b.from);
  for (const { directive: _, ...item } of items) {
    const previous = result.at(-1);
    const floor = previous ? previous.to : 0;
    if (previous && item.from < previous.to) {
      // On the line where the previous item ends.
      previous.to = lineEnd(text, Math.max(previous.to, item.to));
      if (item.kind === 'function' && previous.kind !== 'function') Object.assign(previous, { ...item, from: previous.from, to: previous.to });
      continue;
    }
    const gap = text.slice(floor, item.from).search(/[^\s;]/);
    const from = gap < 0 ? item.from : floor + gap;
    result.push({ ...item, from: lineStart(text, from), to: lineEnd(text, item.to) });
  }
  const last = result.at(-1);
  const rest = text.slice(last?.to ?? 0).trimEnd();
  if (rest.trim()) {
    if (last) last.to = lineEnd(text, last.to + rest.length);
    else result.push({ kind: 'header', name: '', from: lineStart(text, text.search(/\S/)), to: lineEnd(text, rest.length) });
  }
  return result;
}

const lineStart = (text: string, at: number) => text.lastIndexOf('\n', at - 1) + 1;
const lineEnd = (text: string, at: number) => {
  if (at > 0 && text[at - 1] === '\n') return at - 1;
  const end = text.indexOf('\n', at);
  return end < 0 ? text.length : end;
};

/* ---- What the sidebar and the panes show ---- */

export interface Range {
  from: number;
  to: number;
}

export interface Part {
  /** `header`, `type`, `variable`, `other`, `all`, `fn:Name` (`fn:Name#2` for the next one of that name), or `my:1` for lines the user chose. */
  key: string;
  kind: Kind | 'all' | 'mine';
  name: string;
  count: number;
  ranges: Range[];
  item?: Item;
}

export const GROUPS = ['header', 'type', 'variable', 'other'] as const;

/** Items of one kind with only blank lines between them are shown as one piece. */
function join(items: Item[], text: string): Range[] {
  const ranges: Range[] = [];
  for (const { from, to } of items) {
    const last = ranges.at(-1);
    if (last && !text.slice(last.to, from).trim()) last.to = to;
    else ranges.push({ from, to });
  }
  return ranges;
}

export function partsOf(text: string, found: Scan): Part[] {
  const groups = GROUPS.map((kind): Part => {
    const items = found.items.filter((x) => x.kind === kind);
    return { key: kind, kind, name: '', count: items.length, ranges: join(items, text) };
  });
  const seen = new Map<string, number>();
  const functions = found.items
    .filter((x) => x.kind === 'function')
    .map((item): Part => {
      const nth = (seen.get(item.name) ?? 0) + 1;
      seen.set(item.name, nth);
      return { key: `fn:${item.name}${nth > 1 ? `#${nth}` : ''}`, kind: 'function', name: item.name, count: 1, ranges: [{ from: item.from, to: item.to }], item };
    });
  return [...groups, ...functions];
}

export const isC = (path: string) => /\.c$/i.test(path);
export const isCode = (path: string) => /\.(?:c|cc|cpp|cxx|h|hh|hpp|hxx|inl)$/i.test(path);
export const isSource = (path: string) => /\.(?:c|cc|cpp|cxx)$/i.test(path);
export const ENTRY = /^(?:w?main|_tmain|w?WinMain|_tWinMain|DllMain)$/;
