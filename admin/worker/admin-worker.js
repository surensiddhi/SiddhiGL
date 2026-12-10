/**
 * admin-worker.js — backend for the SiddhiGL Admin console (Cloudflare Worker)
 * ----------------------------------------------------------------------------
 * Separate from siddhigl-proxy (the customer app's Worker) and from the mGL
 * workers. Never share secrets between them.
 *
 * What it does:
 *   1. /login checks a STAFF login (a user of the staff tenant, normally NDS)
 *      with their password, checks they hold the onboarding permission
 *      (users.can_onboard) or are a super admin, and returns a signed token.
 *   2. Every other endpoint needs that token. The staff tenant and the staff
 *      username are taken from the Worker's settings and the token — never
 *      from what the browser sends.
 *   3. Only the endpoints listed in ROUTES exist. To add a console feature,
 *      add a database function, then one line in ROUTES.
 *
 * SECRETS (wrangler secret put <NAME>):
 *   SUPABASE_URL          https://<project>.supabase.co
 *   SUPABASE_SERVICE_KEY  the service_role key (keep secret; only ever here)
 *   ADMIN_TOKEN_SECRET    long random text that signs the session tokens
 *
 * VARS (wrangler.toml):
 *   STAFF_TENANT   tenant whose users are support staff            (NDS)
 *   ALLOW_ORIGIN   address of the console page                     (https://siddhigl-admin.pages.dev)
 *   APP_URL        address customers sign in at, for handoff text  (https://siddhigl-web.pages.dev)
 */

const TOKEN_HOURS = 8;

// endpoint -> [database function, (request body) => extra parameters]
// p_tenant and p_caller are added by the Worker for every one of them.
const ROUTES = {
  '/customers':          ['onboard_list_customers',       ()  => ({})],
  '/precheck':           ['onboard_precheck',             (b) => ({ p_code: str(b.code), p_profile: str(b.profile) })],
  '/create':             ['onboard_new_customer',         (b) => ({ p_payload: {
                            company_name: str(b.company_name), code: str(b.code), profile: str(b.profile),
                            admin_name: str(b.admin_name), admin_email: str(b.admin_email),
                            pan_no: str(b.pan_no), caller_password: str(b.my_password) } })],
  '/resetFirstPassword': ['onboard_reset_admin_password', (b) => ({ p_target: str(b.tenant_id), p_caller_password: str(b.my_password) })],
  // Staff screen: the database allows these for super admins only.
  '/staff':              ['onboard_staff_list',           ()  => ({})],
  '/staffSet':           ['onboard_staff_set',            (b) => ({ p_username: str(b.username), p_can_onboard: b.can_onboard === true, p_caller_password: str(b.my_password) })],
};

export default {
  async fetch(request, env) {
    const cors = corsHeaders(request, env);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (request.method !== 'POST') return json({ error: 'Method not allowed' }, 405, cors);

    if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_KEY || !env.ADMIN_TOKEN_SECRET) {
      return json({ error: 'Server not configured' }, 500, cors);
    }
    const staffTenant = env.STAFF_TENANT || 'NDS';
    const path = new URL(request.url).pathname.replace(/\/+$/, '');

    let body;
    try { body = await request.json(); } catch { body = {}; }
    if (!body || typeof body !== 'object' || Array.isArray(body)) body = {};

    try {
      // ── public: staff login ───────────────────────────────────────────────
      if (path === '/login') {
        const username = str(body.username).trim();
        const rows = await rpc(env, 'login_verify', {
          p_tenant_id: staffTenant, p_username: username, p_password: str(body.password),
        });
        const me = Array.isArray(rows) ? rows[0] : rows;
        if (!me || !me.username) return json({ error: 'Wrong username or password' }, 401, cors);
        if (me.must_change_password) {
          return json({ error: 'Set your own password first: sign in to SiddhiGL once, then come back here.' }, 403, cors);
        }
        // Raises "Not authorized" unless this login may onboard customers.
        const who = await rpc(env, 'onboard_whoami', { p_tenant: staffTenant, p_caller: me.username });
        const token = await signToken(
          { u: me.username, exp: Math.floor(Date.now() / 1000) + TOKEN_HOURS * 3600 },
          env.ADMIN_TOKEN_SECRET);
        return json({
          token, username: me.username, full_name: me.full_name || me.username,
          is_super_admin: !!(who && who.is_super_admin),
          app_url: env.APP_URL || '',
        }, 200, cors);
      }

      // ── everything else needs a valid token ───────────────────────────────
      const auth  = request.headers.get('Authorization') || '';
      const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
      const who   = token ? await verifyToken(token, env.ADMIN_TOKEN_SECRET) : null;
      if (!who) return json({ error: 'Session expired. Please sign in again.' }, 401, cors);

      const route = Object.prototype.hasOwnProperty.call(ROUTES, path) ? ROUTES[path] : null;
      if (!route) return json({ error: 'Unknown endpoint' }, 404, cors);

      const data = await rpc(env, route[0], { ...route[1](body), p_tenant: staffTenant, p_caller: who.u });
      return json({ data }, 200, cors);
    } catch (e) {
      return json({ error: (e && e.message) || 'Server error' }, 400, cors);
    }
  },
};

function str(v) { return v == null ? '' : String(v); }

// ── Supabase RPC ──────────────────────────────────────────────────────────────
async function rpc(env, fn, args) {
  const resp = await fetch(env.SUPABASE_URL.replace(/\/+$/, '') + '/rest/v1/rpc/' + fn, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      apikey: env.SUPABASE_SERVICE_KEY,
      Authorization: 'Bearer ' + env.SUPABASE_SERVICE_KEY,
    },
    body: JSON.stringify(args || {}),
  });
  const text = await resp.text();
  if (!resp.ok) {
    let msg = text;
    try { const j = JSON.parse(text); msg = j.message || j.hint || j.details || text; } catch { /* keep text */ }
    throw new Error(msg || ('Database call failed (' + resp.status + ')'));
  }
  return text ? JSON.parse(text) : null;
}

// ── Token helpers (HMAC-SHA256, "<payload>.<signature>", base64url) ──────────
const enc = new TextEncoder();

function b64url(bytes) {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function unb64url(text) {
  const s = atob(text.replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}
function hmacKey(secret, usage) {
  return crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, [usage]);
}
async function signToken(payload, secret) {
  const body = b64url(enc.encode(JSON.stringify(payload)));
  const sig  = await crypto.subtle.sign('HMAC', await hmacKey(secret, 'sign'), enc.encode(body));
  return body + '.' + b64url(new Uint8Array(sig));
}
/** Returns { u, exp } for a valid, unexpired token; otherwise null. */
async function verifyToken(token, secret) {
  try {
    const parts = token.split('.');
    if (parts.length !== 2) return null;
    const ok = await crypto.subtle.verify(
      'HMAC', await hmacKey(secret, 'verify'), unb64url(parts[1]), enc.encode(parts[0]));
    if (!ok) return null;
    const p = JSON.parse(new TextDecoder().decode(unb64url(parts[0])));
    if (!p || typeof p.u !== 'string' || !p.u) return null;
    if (typeof p.exp !== 'number' || p.exp < Math.floor(Date.now() / 1000)) return null;
    return p;
  } catch {
    return null;
  }
}

// ── CORS ──────────────────────────────────────────────────────────────────────
function corsHeaders(request, env) {
  const prod = (env.ALLOW_ORIGIN || '').replace(/\/+$/, '');
  const reqOrigin = request.headers.get('Origin') || '';
  let host = '';
  try { host = new URL(prod).host; } catch { /* no ALLOW_ORIGIN set */ }
  const ok = reqOrigin === prod
    || (host && reqOrigin.endsWith('.' + host))            // Cloudflare Pages preview addresses
    || /^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(reqOrigin);
  return {
    'Access-Control-Allow-Origin':  ok ? reqOrigin : prod,
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Vary': 'Origin',
  };
}

function json(obj, status, cors) {
  return new Response(JSON.stringify(obj), {
    status, headers: { 'Content-Type': 'application/json', ...cors },
  });
}
