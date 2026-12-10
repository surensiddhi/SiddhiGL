# SiddhiGL Admin console

For NDS support staff only. Separate from the customer app (`src/`, `worker/`) and from mGL.

| Part | Folder | Deployed as |
|---|---|---|
| Console page (one HTML file, no build) | `admin/site/` | Cloudflare Pages project `siddhigl-admin` |
| Console backend | `admin/worker/` | Cloudflare Worker `siddhigl-admin` |

## First-time setup

```
cd D:\Projects\SiddhiGL\admin\worker
npx wrangler secret put SUPABASE_URL
npx wrangler secret put SUPABASE_SERVICE_KEY
npx wrangler secret put ADMIN_TOKEN_SECRET
npx wrangler deploy
cd D:\Projects\SiddhiGL\admin
npx wrangler pages deploy site --project-name=siddhigl-admin
```

- `SUPABASE_URL`: `https://gxejyhandboeqyeswcba.supabase.co`
- `SUPABASE_SERVICE_KEY`: the service_role key (Supabase → Project Settings → API). Never put it in a file.
- `ADMIN_TOKEN_SECRET`: 64 random characters. Make them with
  `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`

If Cloudflare gives the page a different address than `https://siddhigl-admin.pages.dev`,
put that address in `ALLOW_ORIGIN` in `worker/wrangler.toml` and deploy the Worker again.
If the Worker's address is not `https://siddhigl-admin.surensiddhi-nep.workers.dev`,
change `ADMIN_WORKER_URL` near the bottom of `site/index.html` and deploy the page again.

## Later updates

- Changed `admin-worker.js` or `wrangler.toml`: `npx wrangler deploy` in `admin\worker`.
- Changed `site\index.html`: `npx wrangler pages deploy site --project-name=siddhigl-admin` in `admin`.

## Who can sign in

A user of the NDS tenant who is a super admin, or who has console access.
A super admin gives and removes console access on the console's **Staff** screen;
no SQL is needed. Steps for the owner: `doc/9-support-staff-access.html`.

The login must have signed in to SiddhiGL once and set its own password.

## Adding a feature

1. Write the database function. Make it take `p_tenant` and `p_caller` and start with
   `perform _onb_require(p_tenant, p_caller);` (or `_onb_require_super` for owner-only
   actions). Revoke execute from `public, anon, authenticated` so only this Worker can call it.
2. Add one line to `ROUTES` in `worker/admin-worker.js`.
3. Add a nav button, a `<section class="screen">` and a render function in `site/index.html`.

The customer Worker (`worker/worker.js`) must never list console functions in its `RULES`.
