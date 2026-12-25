import type { ServerEvent } from '../shared/types.ts';
import { has, tr } from './i18n.ts';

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

export function explain(error: unknown): string {
  if (!(error instanceof ApiError)) return String(error);
  const key = `fail.${error.code}`;
  const text = has(key) ? tr(key) : tr('failedWith', { code: error.code });
  return error.detail && !['CRESCODE_FAILED', 'NO_FOLDER'].includes(error.code) ? `${error.detail}: ${text}` : text;
}
