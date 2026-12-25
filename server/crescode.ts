import type { CrescodeState, Design, Status } from '../shared/types.ts';
import { AppError, CONFIG, readJson, writeSafely } from './util.ts';

const FILE = `${CONFIG}/crescode.json`;
interface Saved {
  url: string;
  token?: string;
}
const saved = async (): Promise<Saved> => {
  const { url, token } = await readJson<Partial<Saved>>(FILE, {});
  // Designs stay on this computer, so any other host is refused.
  const parsed = URL.canParse(url ?? '') ? new URL(url!) : undefined;
  const local = parsed?.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(parsed.hostname);
  return local ? { url: parsed.origin, token } : { url: 'http://127.0.0.1:8888' };
};

async function request<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const { url, token } = await saved();
  let response: Response;
  let json: any;
  try {
    response = await fetch(`${url}/api${path}`, {
      method,
      headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(4000),
    });
    json = await response.json();
  } catch {
    throw new AppError('CRESCODE_OFFLINE');
  }
  if (!response.ok) {
    const code = json?.error?.code;
    throw new AppError(code === 'NOT_SIGNED_IN' ? 'CRESCODE_SIGNED_OUT' : code === 'WRONG_PASSWORD' ? 'WRONG_PASSWORD' : code === 'PROJECT_NOT_FOUND' ? 'CRESCODE_GONE' : 'CRESCODE_FAILED', code);
  }
  return json;
}

const id = (value: string) => encodeURIComponent(value);
let shown: { id: string; revision: number; name: string; design: Design } | undefined;

export async function design(project: string | null): Promise<{ state: CrescodeState; name?: string; design?: Design }> {
  if (!project) return { state: 'off' };
  try {
    const info = await request<{ revision: number; name: string }>(`/projects/${id(project)}/info`);
    if (shown?.id !== project || shown.revision !== info.revision || shown.name !== info.name) {
      const { project: p, design: d } = await request<{ project: { revision: number; name: string }; design: Design }>(`/projects/${id(project)}`);
      shown = {
        id: project,
        revision: p.revision,
        name: p.name,
        design: {
          files: d.files.map(({ id, name }) => ({ id, name })),
          functions: d.functions.map((f) => ({
            id: f.id, fileId: f.fileId, name: f.name, status: f.status, role: f.role, returns: f.returns,
            params: (f.params ?? []).map(({ name, type }) => ({ name, type })),
          })),
        },
      };
    }
    return { state: 'ready', name: shown.name, design: shown.design };
  } catch (error) {
    const code = error instanceof AppError ? error.code : '';
    return { state: code === 'CRESCODE_SIGNED_OUT' ? 'signedOut' : code === 'CRESCODE_GONE' ? 'gone' : 'offline' };
  }
}

export const projects = async () => (await request<{ id: string; name: string }[]>('/projects')).map(({ id, name }) => ({ id, name }));
export const setStatus = (project: string, fn: string, status: Status) => request(`/projects/${id(project)}/functions/${id(fn)}`, 'PATCH', { status });

/** The password is only sent, never kept; the token stands in for it afterwards. */
export async function login(password: string) {
  const { url } = await saved();
  const { token } = await request<{ token: string }>('/auth/login', 'POST', { password, token: true });
  await writeSafely(FILE, JSON.stringify({ url, token }));
}
