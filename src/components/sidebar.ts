/**
 * sidebar.ts — App navigation sidebar.
 * Menu structure now comes live from the `menus` table (node_type B=group,
 * F=leaf) via services/menu.ts → menu_list() RPC, which already filters by
 * role and by the tenant's active modules. Nothing here decides visibility
 * any more — this file only builds the tree and renders it.
 *
 * form_name (DB) → SPA hash route key: see FORM_ROUTE below. That mapping
 * is a frontend concern (route keys are an implementation detail of this
 * SPA), so it stays here rather than in the DB.
 *
 * Fetched once per login (main.ts only calls initSidebar once per session),
 * so this costs exactly one extra RPC at login — same cost profile as the
 * old hardcoded-array approach aimed for.
 *
 * Icons: one per TOP-LEVEL group only, keyed by `menus.icon` (a short text
 * key like "sales", "tax" — see ICON_PATHS below). Deliberately NOT one icon
 * per leaf item: that would mean dozens of rows for support staff to keep in
 * sync every time a menu item is added. An unrecognized or blank icon key
 * falls back to a neutral dot, so a typo in the DB never breaks rendering.
 */

import { getSession, logout } from '../lib/session';
import { menuList, type MenuRow } from '../services/menu';

// DB form_name → SPA hash route key (keys in main.ts's VIEW_INIT)
const FORM_ROUTE: Record<string, string> = {
  vAccountTypes: 'account-type',
  vAccounts:     'account-master',
  vCostCentre:   'cost-centre',
  vDepartments:  'department',
  vAccountPurposes: 'account-purpose',
  vParties:      'party-master',
  vList:         'voucher-list',
  vForm:         'voucher-form',
  vPosted:       'posted-list',
  vPVForm:       'payment-voucher',
  vRVForm:       'receipt-voucher',
  vUsers:        'users',
  frmConfig:     'company-config',
  vSetupWizard:  'setup-wizard',
  rptAudit:      'audit-log',
  rptTrialBal:   'trial-balance',
  rptLedger:     'ledger',
  rptDayBook:    'day-book',
  rptPL:         'profit-loss',
  rptBalSheet:   'balance-sheet',
  rptAging:      'aging',
  vItems:        'item-master',
  vSaleForm:     'sale-bill-form',
  vSaleList:     'sale-bill-list',
  vPriceApproval: 'price-approval',
  vPurForm:      'purchase-bill-form',
  vPurList:      'purchase-bill-list',
  vItemGroup:    'item-group',
  vHsCode:       'hs-code',
  vPriceList:    'price-list',
  vOpenStock:    'opening-stock',
  vStockAdj:     'stock-adjustment',
  vLocations:    'locations',
  vStockTrf:     'stock-transfer',
  vOutletCount:  'outlet-count',
  rptStockBal:   'stock-balance',
  rptItemLedger: 'item-ledger',
  rptExpiry:     'expiry-report',
  vImportForm:   'import-shipment-form',
  vImportList:   'import-shipment-list',
  vUdfReportList: 'udf-report-list',
  vSalesReturnForm:      'sales-return-form',
  vSalesReturnList:      'sales-return-list',
  vPurchaseReturnForm:   'purchase-return-form',
  vPurchaseReturnList:   'purchase-return-list',
  rptBikriKhata:         'bikri-khata',
  rptKharidKhata:        'kharid-khata',
  rptSalesReturnReg:     'sales-return-register',
  rptPurchaseReturnReg:  'purchase-return-register',
  vHelp:                 'help',
};

// Menu icon key (menus.icon, top-level groups only) → inline SVG body.
// Add a new key here whenever a new top-level group wants its own icon;
// anything not listed (including null/blank) renders the "default" dot.
const ICON_PATHS: Record<string, string> = {
  settings:      '<path d="M9 3.5 8.6 5.1a5 5 0 0 0-1.5.87L5.5 5.4 4 8l1.4 1.1a5 5 0 0 0 0 1.7L4 12l1.5 2.6 1.6-.6a5 5 0 0 0 1.5.87L9 16.5h2l.4-1.6a5 5 0 0 0 1.5-.87l1.6.6L16 12l-1.4-1.2a5 5 0 0 0 0-1.7L16 8l-1.5-2.6-1.6.6a5 5 0 0 0-1.5-.87L11 3.5H9Z"/><circle cx="10" cy="10" r="2.2"/>',
  voucher:       '<rect x="4" y="3" width="12" height="14" rx="1.5"/><path d="M7 7h6M7 10h6M7 13h4"/>',
  report:        '<path d="M4 16V9M9 16V4M14 16v-7"/><path d="M3 16h14"/>',
  admin:         '<path d="M10 3 4 5.5V9c0 4 2.5 6.7 6 8 3.5-1.3 6-4 6-8V5.5L10 3Z"/>',
  sales:         '<path d="M3 13.5 8 8l3 3 6-6"/><path d="M13 5h4v4"/>',
  purchase:      '<path d="M5 7h10l-1 9.5a1 1 0 0 1-1 .9H7a1 1 0 0 1-1-.9L5 7Z"/><path d="M7.5 7V5.5a2.5 2.5 0 0 1 5 0V7"/>',
  inventory:     '<path d="M3 6.5 10 3l7 3.5-7 3.5-7-3.5Z"/><path d="M3 6.5V13l7 3.5 7-3.5V6.5"/><path d="M10 10v6.5"/>',
  parties:       '<circle cx="7" cy="7" r="2.3"/><circle cx="14" cy="8" r="2"/><path d="M3 16.5c0-2.5 1.8-4.3 4-4.3s4 1.8 4 4.3M12.5 12.7c1.9.1 3.5 1.8 3.5 3.8"/>',
  import:        '<path d="M10 3v9M6.5 9 10 12.5 13.5 9"/><path d="M4 15.5h12"/>',
  'custom-report': '<path d="M4 5h12M4 10h8M4 15h5"/><circle cx="15" cy="10" r="1.4"/><circle cx="12" cy="15" r="1.4"/>',
  tax:           '<circle cx="6.5" cy="6.5" r="2"/><circle cx="13.5" cy="13.5" r="2"/><path d="M14.5 5.5 5.5 14.5"/>',
  help:          '<circle cx="10" cy="10" r="7"/><path d="M8 8a2 2 0 1 1 2.8 1.8c-.5.3-.8.7-.8 1.2v.5"/><circle cx="10" cy="14" r=".6"/>',
  home:          '<path d="M3.5 9.5 10 4l6.5 5.5"/><path d="M5.5 8.5V16h9V8.5"/><path d="M8.3 16v-4h3.4v4"/>',
  default:       '<circle cx="10" cy="10" r="2"/>',
};

function iconSvg(key: string | null | undefined): string {
  const body = (key && ICON_PATHS[key]) || ICON_PATHS['default'];
  return `<svg class="sidebar-group-icon" width="15" height="15" viewBox="0 0 20 20" fill="none"
    stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;
}

interface TreeGroup {
  code:  string;
  label: string;
  icon:  string | null;
  items: { label: string; key: string }[];
}

function buildTree(rows: MenuRow[]): TreeGroup[] {
  const groups: TreeGroup[] = rows
    .filter(r => r.node_type === 'B' && !r.parent_code)
    .sort((a, b) => a.sort_order - b.sort_order)
    .map(g => {
      const items = rows
        .filter(r => r.node_type === 'F' && r.parent_code === g.code)
        .sort((a, b) => a.sort_order - b.sort_order)
        .map(r => {
          const key = r.form_name ? FORM_ROUTE[r.form_name] : undefined;
          if (!key) {
            console.warn(`sidebar: no route mapped for form_name "${r.form_name}" (menu code ${r.code})`);
            return null;
          }
          return { label: r.menu_item, key };
        })
        .filter((i): i is { label: string; key: string } => i !== null);

      return { code: g.code, label: g.menu_item, icon: g.icon, items };
    })
    .filter(g => g.items.length > 0); // hide empty groups (e.g. every child role/module-filtered out)

  return groups;
}

let _initialized = false;

export async function initSidebar(el: HTMLElement): Promise<void> {
  const s = getSession();
  if (!s) return;

  let groups: TreeGroup[] = [];
  try {
    const rows = await menuList();
    groups = buildTree(rows);
  } catch (err) {
    console.error('Failed to load menu:', err);
  }

  // A thin divider between groups (not the first) — cheap visual separation
  // as the sidebar grows, with zero DB/config to maintain.
  const groupsHtml = groups
    .map((g, i) => {
      const linksHtml = g.items
        .map(i => `
          <a class="sidebar-link" href="#${i.key}" data-key="${i.key}">${i.label}</a>
        `).join('');
      return `
        <div class="sidebar-group${i > 0 ? ' sidebar-group-divided' : ''}">
          <div class="sidebar-group-toggle" data-group="${g.code}">
            <span class="sidebar-group-label">${iconSvg(g.icon)}<span>${g.label}</span></span>
            <span class="sidebar-chevron">▾</span>
          </div>
          <div class="sidebar-group-items">${linksHtml}</div>
        </div>
      `;
    }).join('');

  el.innerHTML = `
    <div class="sidebar-header">
      <div class="sidebar-app-name" data-action="about" title="About SiddhiGL" role="button" tabindex="0">Siddhi<span class="brand-accent">GL</span> <span class="sidebar-version">${APP_VERSION}</span></div>
      <div class="sidebar-company">${s.tenant_name ?? s.tenant_id}</div>
    </div>
    <div class="sidebar-search-row">
      <div class="sidebar-search">
        <svg width="14" height="14" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><circle cx="8.5" cy="8.5" r="5.5"/><path d="m16.5 16.5-4-4"/></svg>
        <input type="text" id="sidebar-search-input" placeholder="Search menu" autocomplete="off" />
      </div>
      <div class="sidebar-tree-controls">
        <button type="button" class="sidebar-tree-btn" data-action="expand-all" title="Expand all">
          <svg width="13" height="13" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M5 8.5 10 13l5-4.5"/><path d="M5 3.5 10 8l5-4.5"/></svg>
        </button>
        <button type="button" class="sidebar-tree-btn" data-action="collapse-all" title="Collapse all">
          <svg width="13" height="13" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M5 11.5 10 7l5 4.5"/><path d="M5 16.5 10 12l5 4.5"/></svg>
        </button>
      </div>
    </div>
    <nav class="sidebar-nav">
      <a class="sidebar-home-link" href="#dashboard" data-key="dashboard">${iconSvg('home')}<span>Dashboard</span></a>
      ${groupsHtml}
      <div class="sidebar-no-results" id="sidebar-no-results" style="display:none">No menu items match your search.</div>
    </nav>
    <div class="sidebar-footer">
      <div class="sidebar-username">&#128100; ${s.full_name ?? s.username}</div>
      <a class="sidebar-footer-link" href="#change-password">&#128274; Change Password</a>
      <a class="sidebar-footer-link" href="#" data-action="about">&#8505;&#65039; About</a>
      <button class="sidebar-logout" data-action="logout">&#x2192; Sign out</button>
    </div>
  `;

  markActive(el);

  // About popup
  el.querySelectorAll<HTMLElement>('[data-action="about"]').forEach(trigger => {
    trigger.addEventListener('click', (e) => {
      e.preventDefault();
      openAboutModal();
    });
    trigger.addEventListener('keydown', (e) => {
      if ((e as KeyboardEvent).key === 'Enter' || (e as KeyboardEvent).key === ' ') {
        e.preventDefault();
        openAboutModal();
      }
    });
  });

  // Collapsible groups — setGroupOpen is the single place that flips a
  // group's expanded state, so manual toggling, Expand/Collapse all, and
  // search (which force-opens matches) all stay in sync.
  const groupEls = Array.from(el.querySelectorAll<HTMLElement>('.sidebar-group'));

  function isGroupOpen(g: HTMLElement): boolean {
    const items = g.querySelector<HTMLElement>('.sidebar-group-items');
    return !items || items.style.display !== 'none';
  }

  function setGroupOpen(g: HTMLElement, open: boolean): void {
    const items   = g.querySelector<HTMLElement>('.sidebar-group-items');
    const chevron = g.querySelector<HTMLElement>('.sidebar-chevron');
    if (items)   items.style.display = open ? '' : 'none';
    if (chevron) chevron.textContent = open ? '▾' : '▸';
  }

  el.querySelectorAll<HTMLElement>('.sidebar-group-toggle').forEach(toggle => {
    toggle.addEventListener('click', () => {
      const groupEl = toggle.closest<HTMLElement>('.sidebar-group')!;
      setGroupOpen(groupEl, !isGroupOpen(groupEl));
    });
  });

  // Expand all / Collapse all — small icon buttons above the tree, useful
  // once a tenant has enough modules enabled that scanning gets tedious.
  el.querySelector('[data-action="expand-all"]')?.addEventListener('click', () => {
    groupEls.forEach(g => setGroupOpen(g, true));
  });
  el.querySelector('[data-action="collapse-all"]')?.addEventListener('click', () => {
    groupEls.forEach(g => setGroupOpen(g, false));
  });

  // Menu search — filters leaf items (and group labels) by substring match.
  // Matching groups are force-expanded while searching; each group's own
  // open/closed state (manual or via Expand/Collapse all) is remembered and
  // restored the moment the search box is cleared, so searching never
  // clobbers what the user had open.
  const searchInput = el.querySelector<HTMLInputElement>('#sidebar-search-input');
  const noResultsEl = el.querySelector<HTMLElement>('#sidebar-no-results');
  let preSearchState: Map<HTMLElement, boolean> | null = null;

  searchInput?.addEventListener('input', () => {
    const q = searchInput.value.trim().toLowerCase();

    if (!q) {
      groupEls.forEach(g => {
        g.style.display = '';
        g.querySelectorAll<HTMLAnchorElement>('.sidebar-link').forEach(a => { a.style.display = ''; });
        if (preSearchState) setGroupOpen(g, preSearchState.get(g) ?? true);
      });
      preSearchState = null;
      if (noResultsEl) noResultsEl.style.display = 'none';
      return;
    }

    if (!preSearchState) {
      preSearchState = new Map(groupEls.map(g => [g, isGroupOpen(g)]));
    }

    let anyGroupVisible = false;
    groupEls.forEach(g => {
      const label = g.querySelector('.sidebar-group-label')?.textContent?.toLowerCase() ?? '';
      const links = Array.from(g.querySelectorAll<HTMLAnchorElement>('.sidebar-link'));
      let anyItemMatch = false;
      links.forEach(a => {
        const match = (a.textContent ?? '').toLowerCase().includes(q);
        a.style.display = match ? '' : 'none';
        if (match) anyItemMatch = true;
      });
      const groupVisible = anyItemMatch || label.includes(q);
      g.style.display = groupVisible ? '' : 'none';
      if (groupVisible) {
        anyGroupVisible = true;
        setGroupOpen(g, true);
      }
    });
    if (noResultsEl) noResultsEl.style.display = anyGroupVisible ? 'none' : '';
  });

  // Logout
  el.querySelector('[data-action="logout"]')?.addEventListener('click', () => logout());

  if (!_initialized) {
    _initialized = true;
    window.addEventListener('hashchange', () => markActive(el));
  }
}

function markActive(el: HTMLElement): void {
  const current = window.location.hash.slice(1).split('?')[0] || 'dashboard';
  el.querySelectorAll<HTMLAnchorElement>('.sidebar-link, .sidebar-home-link').forEach(a => {
    a.classList.toggle('active', a.dataset['key'] === current);
  });
}

// ── About popup ──────────────────────────────────────────────────────────
const APP_VERSION = 'v 1.0.0';
const DEVELOPER_NAME = 'Nepal Data Systems Pvt. Ltd., Kathmandu';
const DEVELOPER_EMAIL = 'info@nds.com.np';
const DEVELOPER_WEBSITE = 'www.nds.com.np';

function openAboutModal(): void {
  if (document.querySelector('.about-overlay')) return; // already open

  const overlay = document.createElement('div');
  overlay.className = 'about-overlay';
  overlay.innerHTML = `
    <div class="about-modal" role="dialog" aria-modal="true" aria-label="About SiddhiGL">
      <button class="about-close" data-action="about-close" aria-label="Close">&times;</button>
      <div class="about-title">Siddhi<span class="brand-accent">GL</span></div>
      <div class="about-tagline">Simple Accounting System for SMEs</div>
      <div class="about-row"><span>Version</span><span>${APP_VERSION}</span></div>
      <div class="about-row"><span>Developed by</span><span>${DEVELOPER_NAME}</span></div>
      <div class="about-row"><span>Email</span><span>${DEVELOPER_EMAIL}</span></div>
      <div class="about-row"><span>Website</span><span>${DEVELOPER_WEBSITE}</span></div>
      <div class="about-copyright">&copy; ${new Date().getFullYear()} ${DEVELOPER_NAME}. All rights reserved.</div>
      <div class="about-disclaimer">
        <strong>Disclaimer:</strong> This software is provided "as is", without warranty of any kind,
        express or implied, including but not limited to fitness for a particular purpose and
        non-infringement. ${DEVELOPER_NAME} shall not be liable for any direct, indirect, incidental,
        or consequential loss or damage arising from the use of this software. Users remain
        responsible for the accuracy of the data they enter and for complying with applicable
        tax, VAT and statutory reporting requirements in their jurisdiction.
      </div>
    </div>
  `;
  document.body.appendChild(overlay);

  const close = () => overlay.remove();
  overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
  overlay.querySelector('[data-action="about-close"]')?.addEventListener('click', close);
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') { close(); document.removeEventListener('keydown', onKey); }
  };
  document.addEventListener('keydown', onKey);
}
