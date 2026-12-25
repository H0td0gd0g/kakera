export type Arch = 'x64' | 'x86';

export interface Settings {
  arch: Arch;
  /** Only without CMake, as is `libs`; changed in kakera.json by hand. */
  cpp: string;
  c: string;
  /** Libraries to add by hand, without `-l`. Most are found by themselves. */
  libs: string[];
  /** Folders to look for headers in: from this folder, absolute, or from `~/`. */
  includes: string[];
  /** Arguments given to the program when it runs. */
  args: string;
  /** The Crescode project that belongs to this folder. */
  crescode: string | null;
}

export const DEFAULTS: Settings = { arch: 'x64', cpp: 'c++20', c: 'c17', libs: [], includes: [], args: '', crescode: null };

export interface FileInfo {
  path: string;
  mtime: number;
}

export interface OpenedFile {
  path: string;
  text: string;
  mtime: number;
  encoding: string;
  eol: string;
  readOnly: boolean;
  /** Headers already included through the project's own headers. */
  inherited: string[];
}

export interface Problem {
  /** Relative to the folder, absolute for files outside it, or '' when it has no place. */
  path: string;
  line: number;
  column: number;
  severity: 'error' | 'warning';
  message: string;
}

export interface BuildResult {
  ok: boolean;
  output: string | null;
  /** `none`: it was built, but there is no program, as with a static library. */
  kind: 'exe' | 'dll' | 'none';
  problems: Problem[];
  libs: string[];
  log: string;
  ms: number;
}

/** One Windows function: the header that declares it and what it returns. */
export interface Api {
  h: string;
  r: string;
}

export interface ApiIndex {
  functions: Record<string, Api>;
  /** Headers that each header brings along. */
  includes: Record<string, string[]>;
}

export type Status = 'todo' | 'in_progress' | 'done' | 'on_hold';
export interface DesignFunction {
  id: string;
  fileId: string;
  name: string;
  status: Status;
  role: string;
  returns: string;
  params: { name: string; type: string }[];
}
export interface Design {
  files: { id: string; name: string }[];
  functions: DesignFunction[];
}
export type CrescodeState = 'off' | 'offline' | 'signedOut' | 'gone' | 'ready';

export interface Folder {
  root: string;
  name: string;
  files: FileInfo[];
  /** Every folder inside, also the empty ones. */
  folders: string[];
  /** There were more files than are listed. */
  truncated: boolean;
  settings: Settings;
}

export type ServerEvent =
  | ({ type: 'files' } & Pick<Folder, 'files' | 'folders' | 'truncated'>)
  | { type: 'output'; text: string }
  | { type: 'exit'; code: number | null; stopped: boolean }
  | { type: 'lsp'; message: any }
  | { type: 'lspExit' }
  /** `at`: how much the shell had printed before this. */
  | { type: 'terminal'; text: string; at: number }
  | { type: 'terminalExit' }
  | { type: 'index' };
