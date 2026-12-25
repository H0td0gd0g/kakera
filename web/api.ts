import type { ServerEvent } from '../shared/types.ts';

export class ApiError extends Error {
  readonly code: string;
  readonly detail: string;
  constructor(code: string, detail = '') {
    super(code);
    this.code = code;
    this.detail = detail;
  }
}

export async function call<T = any>(name: string, body: unknown = {}, keepalive = false): Promise<T> {
  let response: Response;
  let json: any;
  try {
    response = await fetch(`/api/${name}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), keepalive });
    json = await response.json();
  } catch {
    throw new ApiError('SERVER_GONE');
  }
  if (!response.ok) throw new ApiError(json?.error ?? 'UNEXPECTED', json?.detail);
  return json;
}

export function listen(receive: (event: ServerEvent) => void, connection: (alive: boolean) => void) {
  const events = new EventSource('/api/events');
  events.onmessage = (message) => receive(JSON.parse(message.data));
  events.onopen = () => connection(true);
  events.onerror = () => connection(false);
}

const TEXTS: Record<string, string> = {
  SERVER_GONE: 'Kakeraのサーバーが止まっています。ウィンドウを閉じて、もう一度開いてください。',
  NO_FOLDER: 'フォルダを開いてください。',
  NOT_FOUND: '見つかりません。',
  OUTSIDE: '開いているフォルダの外にあるため、扱えません。',
  BINARY: '文字のファイルではないため、開けません。',
  TOO_LARGE: 'ファイルが大きすぎます（4MBまで）。',
  TOO_WIDE: 'ホームフォルダ全体は開けません。中のフォルダを選んでください。',
  READ_ONLY: 'このファイルは読み取り専用です。',
  CANNOT_ENCODE: '元の文字コード（Shift_JIS）で書けない文字が含まれています。',
  CANNOT_WRITE: 'ここには作れません。',
  EXISTS: '同じ名前がすでにあります。',
  BAD_NAME: 'この名前は使えません。',
  NO_TRASH: 'ゴミ箱に移せませんでした。',
  NO_MINGW: 'MinGWが見つかりません。端末で sudo apt install mingw-w64 を実行してください。',
  NO_CMAKE: 'CMakeが見つかりません。端末で sudo apt install cmake を実行してください。',
  NO_PYTHON: 'ターミナルにはPythonが必要です。端末で sudo apt install python3 を実行してください。',
  NO_WINE: '実行にはWineが必要です。端末で sudo apt install wine を実行すると、そのまま使えます。',
  NO_CLANGD: '補完にはclangdが必要です。端末で sudo apt install clangd を実行し、開き直してください。',
  NO_SOURCES: 'このフォルダにCやC++のファイルがありません。',
  NO_MAIN: 'main、WinMain、DllMainのどれも見つかりません。',
  STOPPED: '止めました。',
  ALREADY_BUILDING: 'ビルド中です。',
  ALREADY_RUNNING: 'すでに実行中です。',
  CRESCODE_OFFLINE: 'Crescodeに接続できません。Crescodeを起動してください。',
  CRESCODE_SIGNED_OUT: 'Crescodeへのログインが必要です。',
  CRESCODE_GONE: 'Crescodeのプロジェクトが見つかりません。',
  CRESCODE_FAILED: 'Crescodeで変更できませんでした。',
  WRONG_PASSWORD: 'パスワードが違います。',
};
export function explain(error: unknown): string {
  if (!(error instanceof ApiError)) return String(error);
  const text = TEXTS[error.code] ?? `うまくいきませんでした（${error.code}）。`;
  return error.detail && !['CRESCODE_FAILED', 'NO_FOLDER'].includes(error.code) ? `${error.detail}: ${text}` : text;
}
