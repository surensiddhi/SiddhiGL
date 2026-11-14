/**
 * rpc.ts — Worker-proxy RPC wrapper.
 * All Supabase calls go through the Cloudflare Worker (siddhigl-proxy),
 * so the Supabase URL and key never reach the browser.
 *
 * The Worker only forwards function names on its allow-list (worker/worker.js
 * → RULES). A new database function must be added there or it returns 403.
 *
 * After login the Worker returns a signed session token. It is sent with every
 * call; the Worker takes tenant and user from the token, not from the params.
 *
 * Frontend env required:
 *   VITE_WORKER_URL = https://siddhigl-proxy.your-account.workers.dev
 */

const WORKER = (import.meta.env.VITE_WORKER_URL as string ?? '').replace(/\/+$/, '');

/** Same key session.ts uses. Read here directly to avoid a circular import. */
const SESSION_KEY = 'siddhigl_session';

function sessionToken(): string | null {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    const tok = raw ? (JSON.parse(raw) as { token?: unknown }).token : null;
    return typeof tok === 'string' && tok ? tok : null;
  } catch {
    return null;
  }
}

export async function rpc<T = unknown>(
  fn: string,
  params: Record<string, unknown> = {}
): Promise<T> {
  if (!WORKER) throw new Error('VITE_WORKER_URL is not set');

  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const token = sessionToken();
  if (token) headers['Authorization'] = `Bearer ${token}`;

  const res = await fetch(`${WORKER}/rpc/${fn}`, {
    method:  'POST',
    headers,
    body:    JSON.stringify(params),
  });

  const text = await res.text();
  let data: unknown;
  try { data = JSON.parse(text); } catch { data = text; }

  // Session token missing or expired: back to the login screen.
  if (res.status === 401 && fn !== 'login_verify') {
    localStorage.removeItem(SESSION_KEY);
    window.location.hash = '#login';
    throw new Error('Session expired. Please sign in again.');
  }

  // Worker allow-list refusal (new Worker sends code FN_NOT_ALLOWED; old one only "Function not allowed").
  if (res.status === 403) {
    const e = data as Record<string, string> | null;
    if (e?.code === 'FN_NOT_ALLOWED' || /function not allowed/i.test(e?.error ?? '')) {
      throw new Error(
        `This action is not switched on at the server yet (${fn}). ` +
        'The program was updated but the server part (Worker) was not. ' +
        'Ask support to redeploy the Worker, then try again.'
      );
    }
  }

  if (!res.ok) {
    const e = data as Record<string, string> | null;
    const msg = e?.message ?? e?.error ?? e?.hint ?? `RPC ${fn} failed (${res.status})`;
    throw new Error(msg);
  }

  return data as T;
}
