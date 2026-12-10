/**
 * main.ts — App entry point.
 * Hash-based SPA router. Mirrors the GAS showView() / VIEW_INIT map in Index.html.
 */

import './style.css';
import { getSession, logout } from './lib/session';
import { clearLookupCache } from './services/lookup';
import { initSidebar } from './components/sidebar';
import { startBsDateAutoEnhance } from './components/bs-picker';

// ── View registry ─────────────────────────────────────────────────────────────
const VIEW_INIT: Record<string, () => Promise<{ init: (el: HTMLElement) => void }>> = {
  'login':            () => import('./views/login'),
  'change-password':  () => import('./views/login').then(m => ({ init: m.initChangePassword })),
  'dashboard':        () => import('./views/dashboard'),
  'voucher-list':     () => import('./views/voucher-list'),
  'voucher-form':     () => import('./views/voucher-form'),
  'posted-list':      () => import('./views/posted-list'),
  'payment-voucher':  () => import('./views/pv-rv').then(m => ({ init: m.initPV })),
  'receipt-voucher':  () => import('./views/pv-rv').then(m => ({ init: m.initRV })),
  'account-master':   () => import('./views/account-master'),
  'account-type':     () => import('./views/account-type'),
  'party-master':     () => import('./views/party-master'),
  'cost-centre':      () => import('./views/cost-centre'),
  'department':       () => import('./views/department'),
  'account-purpose':  () => import('./views/account-purpose'),
  'users':            () => import('./views/users'),
  'company-config':   () => import('./views/company-config'),
  'setup-wizard':     () => import('./views/setup-wizard'),
  'audit-log':        () => import('./views/audit-log'),
  'trial-balance':    () => import('./views/reports/trial-balance'),
  'ledger':           () => import('./views/reports/ledger'),
  'day-book':         () => import('./views/reports/day-book'),
  'profit-loss':      () => import('./views/reports/profit-loss'),
  'balance-sheet':    () => import('./views/reports/balance-sheet'),
  'aging':            () => import('./views/reports/aging'),
  'item-master':      () => import('./views/item-master'),
  'sale-bill-form':      () => import('./views/bill-form').then(m => ({ init: m.initSaleBill })),
  'sale-bill-list':      () => import('./views/bill-list').then(m => ({ init: m.initSaleBillList })),
  'price-approval':      () => import('./views/price-approval'),
  'purchase-bill-form':  () => import('./views/bill-form').then(m => ({ init: m.initPurchaseBill })),
  'purchase-bill-list':  () => import('./views/bill-list').then(m => ({ init: m.initPurchaseBillList })),
  'sales-return-form':      () => import('./views/bill-form').then(m => ({ init: m.initSalesReturn })),
  'sales-return-list':      () => import('./views/bill-list').then(m => ({ init: m.initSalesReturnList })),
  'purchase-return-form':   () => import('./views/bill-form').then(m => ({ init: m.initPurchaseReturn })),
  'purchase-return-list':   () => import('./views/bill-list').then(m => ({ init: m.initPurchaseReturnList })),
  'item-group':          () => import('./views/item-group'),
  'hs-code':             () => import('./views/hs-code'),
  'price-list':          () => import('./views/price-list'),
  'opening-stock':       () => import('./views/opening-stock'),
  'stock-adjustment':    () => import('./views/stock-adjustment'),
  'locations':           () => import('./views/locations'),
  'stock-transfer':      () => import('./views/stock-transfer'),
  'outlet-count':        () => import('./views/outlet-count'),
  'stock-balance':       () => import('./views/reports/stock-balance'),
  'item-ledger':         () => import('./views/reports/item-ledger'),
  'expiry-report':       () => import('./views/reports/expiry-report'),
  'import-shipment-form': () => import('./views/import-shipment-form'),
  'import-shipment-list': () => import('./views/import-shipment-list'),
  'udf-report-list':      () => import('./views/udf-report-list'),
  'udf-report-view':      () => import('./views/udf-report-view'),
  'bikri-khata':               () => import('./views/reports/bikri-khata'),
  'kharid-khata':              () => import('./views/reports/kharid-khata'),
  'sales-return-register':     () => import('./views/reports/return-register').then(m => ({ init: m.initSalesReturnRegister })),
  'purchase-return-register':  () => import('./views/reports/return-register').then(m => ({ init: m.initPurchaseReturnRegister })),
  'cost-calculation-sheet':    () => import('./views/reports/cost-calculation-sheet'),
  'itemwise-landing-cost':     () => import('./views/reports/itemwise-landing-cost'),
  'help':                      () => import('./views/help'),
};

// ── DOM refs ──────────────────────────────────────────────────────────────────
const appShell  = document.getElementById('app-shell')!;
const viewLogin = document.getElementById('view-login')!;
const contentEl = document.getElementById('content')!;
const sidebarEl = document.getElementById('sidebar')!;

let _sidebarReady = false;

// ── Router ────────────────────────────────────────────────────────────────────
async function navigate(): Promise<void> {
  const hash    = window.location.hash.slice(1) || 'dashboard';
  const session = getSession();

  // Auth guard
  if (!session) {
    showLogin();
    return;
  }

  // Force password change
  if (session.must_change_password && hash !== 'change-password') {
    window.location.hash = '#change-password';
    return;
  }

  // Show app shell, hide login
  viewLogin.hidden = true;
  appShell.hidden  = false;

  // Sidebar: init once per login
  if (!_sidebarReady) {
    _sidebarReady = true;
    await initSidebar(sidebarEl);
  }

  // Load the view
  const viewKey = hash.split('?')[0] ?? 'dashboard';
  const loader  = VIEW_INIT[viewKey];
  if (!loader) {
    contentEl.innerHTML = `<p style="padding:2rem">View not found: <code>${viewKey}</code></p>`;
    return;
  }

  contentEl.innerHTML = '';
  let mod: { init: (el: HTMLElement) => void };
  try {
    mod = await loader();
  } catch (err) {
    // The screen's code file could not be downloaded. Almost always this is a
    // browser still running the previous version after a new deploy: the old
    // file names no longer exist on the server. Reload once to get the new
    // version; the guard stops an endless reload loop if it is something else.
    console.error('View download error:', err);
    if (reloadOnceForNewVersion(viewKey)) return;
    showViewError(viewKey, 'This screen could not be downloaded. Check the internet connection, then refresh the page.', err);
    return;
  }
  try {
    await mod.init(contentEl);
    clearReloadGuard();
  } catch (err) {
    console.error('View init error:', err);
    showViewError(viewKey, 'This screen hit an error while opening.', err);
  }
}

// ── "Failed to load view" after a deploy ─────────────────────────────────────
const RELOAD_KEY = 'sgl.viewReload';

function reloadOnceForNewVersion(viewKey: string): boolean {
  try {
    const last = sessionStorage.getItem(RELOAD_KEY);
    if (last && Date.now() - Number(last.split('|')[1]) < 30_000) return false; // already tried
    sessionStorage.setItem(RELOAD_KEY, `${viewKey}|${Date.now()}`);
  } catch { return false; }
  contentEl.innerHTML = `<p style="padding:2rem;color:var(--muted)">A new version of SiddhiGL is available. Loading it…</p>`;
  window.location.reload();
  return true;
}

function clearReloadGuard(): void {
  try { sessionStorage.removeItem(RELOAD_KEY); } catch { /* ignore */ }
}

function showViewError(viewKey: string, message: string, err: unknown): void {
  const detail = err instanceof Error ? err.message : String(err);
  const esc = (t: string) => t.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
  contentEl.innerHTML = `
    <div style="padding:2rem;max-width:640px">
      <p style="color:var(--red);font-weight:600">Failed to load screen: ${esc(viewKey)}</p>
      <p style="margin-top:6px">${esc(message)}</p>
      <p style="margin-top:6px;font-size:.8rem;color:var(--muted)">Details: ${esc(detail)}</p>
      <button type="button" class="btn btn-secondary" id="view-error-refresh" style="margin-top:12px">Refresh</button>
    </div>`;
  contentEl.querySelector('#view-error-refresh')?.addEventListener('click', () => window.location.reload());
}

function showLogin(): void {
  appShell.hidden  = true;
  viewLogin.hidden = false;
  _sidebarReady    = false;
  import('./views/login').then(m => m.init(viewLogin));
}

// ── Global click handler (logout + sidebar actions) ───────────────────────────
document.addEventListener('click', (e) => {
  const target = e.target as HTMLElement;
  if (target.closest('[data-action="logout"]')) {
    clearLookupCache();
    logout();
  }
});

// ── Hide / show the main menu ─────────────────────────────────────────────────
// One button, fixed at the top-left. The choice is remembered on this browser.
const MENU_KEY = 'sgl.menuHidden';

function setMenuHidden(hidden: boolean): void {
  appShell.classList.toggle('menu-hidden', hidden);
  menuBtn.title = hidden ? 'Show menu (Alt+M)' : 'Hide menu (Alt+M)';
  menuBtn.setAttribute('aria-expanded', String(!hidden));
  try { localStorage.setItem(MENU_KEY, hidden ? '1' : '0'); } catch { /* storage blocked: ignore */ }
}

const menuBtn = document.createElement('button');
menuBtn.type = 'button';
menuBtn.className = 'menu-toggle';
menuBtn.setAttribute('aria-controls', 'sidebar');
menuBtn.innerHTML = `<svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor"
  stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M3 5h14M3 10h14M3 15h14"/></svg>`;
menuBtn.addEventListener('click', () => setMenuHidden(!appShell.classList.contains('menu-hidden')));
appShell.appendChild(menuBtn);

document.addEventListener('keydown', (e) => {
  if (e.altKey && !e.ctrlKey && !e.shiftKey && (e.key === 'm' || e.key === 'M')) {
    e.preventDefault();
    setMenuHidden(!appShell.classList.contains('menu-hidden'));
  }
});

let _menuHiddenSaved = false;
try { _menuHiddenSaved = localStorage.getItem(MENU_KEY) === '1'; } catch { /* ignore */ }
setMenuHidden(_menuHiddenSaved);

// ── Bootstrap ─────────────────────────────────────────────────────────────────
startBsDateAutoEnhance();     // every date field becomes a BS date field (components/bs-picker.ts)
window.addEventListener('hashchange', navigate);
navigate();
