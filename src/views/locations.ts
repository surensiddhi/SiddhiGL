/**
 * locations.ts — Locations (Godown / Outlet) and Location Types.
 *
 * A location is anywhere stock is kept: a godown, a shop / outlet, a van.
 * What a location may do comes from its TYPE, and types are rows in the
 * database, so a new kind of location is a new row, not new code:
 *   Can purchase   — purchases may be received here
 *   Can sell       — sales may be made from here
 *   Count to bill  — sales are worked out from a stock count (Outlet Count to Bill)
 *   Allow negative — stock here may go below zero
 *
 * One location is the default: purchases, imports, opening stock and normal
 * bills use it. All stock before 10 Dec 2026 was put there (MAIN).
 *
 * Everyone can view. Locations: manager and above. Types: admin only.
 * (Checked again in location_save / location_type_save.)
 *
 * RPCs: location_list, location_save, location_type_list, location_type_save,
 *       lk_accounts (cash account), lk_parties (count party)
 */

import { getSession, roleLevel } from '../lib/session';
import { lookupData } from '../services/lookup';
import { escHtml, escAttr, q } from '../lib/ui-helpers';
import { attachTypeahead, type Typeahead } from '../components/typeahead';
import {
  locationList, locationSave, locationTypeList, locationTypeSave,
  type LocationRow, type LocationType,
} from '../services/location';

let _locs: LocationRow[] = [];
let _types: LocationType[] = [];
let _canLoc = false;
let _canType = false;
let _editing: string | null = null;     // location code being edited; '' = new
let _editingType: string | null = null; // type code being edited; '' = new
let _cashTa: Typeahead | null = null;
let _party: { type: string; code: string } | null = null;

const yes = (b: boolean) => b ? '<span style="color:#059669;font-weight:700">Yes</span>' : '<span style="color:var(--muted)">No</span>';

export async function init(el: HTMLElement): Promise<void> {
  const s = getSession();
  _canLoc  = !!s && roleLevel(s) >= 3;
  _canType = !!s && roleLevel(s) >= 4;
  _editing = null; _editingType = null;

  el.innerHTML = `
    <div class="page-header">
      <span class="page-title">Locations (Godown / Outlet)</span>
      ${_canLoc ? `<button id="lc-new" class="btn btn-primary">+ New Location</button>` : ''}
    </div>

    <div class="card" style="padding:14px 18px;margin-bottom:16px;font-size:.875rem;line-height:1.55">
      A <strong>location</strong> is anywhere you keep stock: a godown, a shop / outlet, a van.
      Move stock between them with <strong>Stock Transfer</strong>.
      An outlet whose type has <em>Count to bill</em> is billed from a stock count
      (<strong>Outlet Count to Bill</strong>).<br/>
      <span style="color:var(--muted)">Purchases and normal bills use the <strong>default</strong> location.</span>
    </div>

    <div id="lc-alert" hidden style="padding:10px 16px;border-radius:6px;margin-bottom:14px;font-size:.85rem;border:1px solid transparent"></div>

    <div id="lc-form-card" class="card" hidden style="padding:20px 24px;margin-bottom:20px"></div>

    <div class="card" style="padding:20px 24px;margin-bottom:20px">
      <h3 style="margin:0 0 14px">Locations</h3>
      <div style="overflow-x:auto">
        <table class="data-table" style="min-width:820px">
          <thead><tr>
            <th>Code</th><th>Name</th><th>Type</th><th>Branch</th>
            <th style="text-align:center">Default</th><th>Count bill goes to</th>
            <th style="text-align:center">Active</th><th></th>
          </tr></thead>
          <tbody id="lc-body"><tr><td colspan="8" class="loading-msg">Loading…</td></tr></tbody>
        </table>
      </div>
    </div>

    <div id="lt-form-card" class="card" hidden style="padding:20px 24px;margin-bottom:20px"></div>

    <div class="card" style="padding:20px 24px">
      <div style="display:flex;align-items:center;margin-bottom:14px">
        <h3 style="margin:0">Location Types</h3>
        ${_canType ? `<button id="lt-new" class="btn btn-secondary" style="margin-left:auto">+ New Type</button>` : ''}
      </div>
      <div style="font-size:.8rem;color:var(--muted);margin-bottom:10px">
        The type decides what a location may do. ${_canType ? '' : 'Only an admin can change types.'}
      </div>
      <div style="overflow-x:auto">
        <table class="data-table" style="min-width:760px">
          <thead><tr>
            <th>Code</th><th>Name</th>
            <th style="text-align:center">Can purchase</th><th style="text-align:center">Can sell</th>
            <th style="text-align:center">Count to bill</th><th style="text-align:center">Allow negative</th>
            <th style="text-align:center">Active</th><th style="text-align:right">Locations</th><th></th>
          </tr></thead>
          <tbody id="lt-body"><tr><td colspan="9" class="loading-msg">Loading…</td></tr></tbody>
        </table>
      </div>
    </div>
  `;

  el.querySelector('#lc-new')?.addEventListener('click', () => openLocForm(el, null));
  el.querySelector('#lt-new')?.addEventListener('click', () => openTypeForm(el, null));
  await reload(el);
}

async function reload(el: HTMLElement): Promise<void> {
  try {
    [_types, _locs] = await Promise.all([locationTypeList(true), locationList(true)]);
    renderTypes(el);
    renderLocs(el);
  } catch (err) {
    q<HTMLElement>(el, '#lc-body').innerHTML =
      `<tr><td colspan="8" class="loading-msg">Load failed: ${escHtml(err instanceof Error ? err.message : String(err))}</td></tr>`;
  }
}

// ── Locations list ──────────────────────────────────────────────────────────
function renderLocs(el: HTMLElement): void {
  const body = q<HTMLElement>(el, '#lc-body');
  if (!_locs.length) { body.innerHTML = `<tr><td colspan="8" class="loading-msg">No locations</td></tr>`; return; }
  body.innerHTML = _locs.map(l => `
    <tr style="${l.active ? '' : 'opacity:.55'}">
      <td style="font-family:monospace;font-weight:600">${escHtml(l.code)}</td>
      <td>${escHtml(l.name)}${l.address ? `<div style="font-size:.72rem;color:var(--muted)">${escHtml(l.address)}</div>` : ''}</td>
      <td>${escHtml(l.type_name)}</td>
      <td>${escHtml(l.branch_code ?? '')}</td>
      <td style="text-align:center">${l.is_default ? '<span class="badge badge-approved">default</span>' : ''}</td>
      <td style="font-size:.8rem">${l.count_to_bill
        ? (l.count_payment_mode === 'Credit'
            ? `Credit: ${escHtml(l.count_party_name ?? l.count_party_code ?? '-')}`
            : `Cash: ${escHtml(l.count_cash_account_name ?? l.count_cash_account_no ?? '-')}`)
        : '<span style="color:var(--muted)">—</span>'}</td>
      <td style="text-align:center">${yes(l.active)}</td>
      <td>${_canLoc ? `<button class="btn btn-secondary lc-edit" data-code="${escAttr(l.code)}" style="padding:2px 10px;font-size:.78rem">Edit</button>` : ''}</td>
    </tr>`).join('');
  body.querySelectorAll<HTMLElement>('.lc-edit').forEach(b =>
    b.addEventListener('click', () => openLocForm(el, _locs.find(l => l.code === b.dataset['code']) ?? null)));
}

// ── Location form ───────────────────────────────────────────────────────────
function openLocForm(el: HTMLElement, l: LocationRow | null): void {
  _editing = l ? l.code : '';
  _party = l?.count_party_code ? { type: l.count_party_type!, code: l.count_party_code } : null;
  const card = q<HTMLElement>(el, '#lc-form-card');
  const typeOpts = _types.filter(t => t.active || t.code === l?.type_code)
    .map(t => `<option value="${escAttr(t.code)}" ${t.code === l?.type_code ? 'selected' : ''}>${escHtml(t.name)} (${escHtml(t.code)})</option>`).join('');

  card.innerHTML = `
    <h3 style="margin:0 0 16px">${l ? `Edit location ${escHtml(l.code)}` : 'New location'}</h3>
    <form id="lc-form">
      <div class="form-grid" style="margin-bottom:14px">
        <div class="field">
          <label>Code <span style="color:red">*</span></label>
          <input id="lc-code" type="text" maxlength="20" value="${escAttr(l?.code ?? '')}" ${l ? 'readonly' : ''}
            placeholder="e.g. GD2 or OUTLET-NR" style="text-transform:uppercase;font-family:monospace" />
          <div style="font-size:.72rem;color:var(--muted);margin-top:3px">${l ? 'The code cannot be changed.' : 'Letters, digits, - or _. Cannot be changed later.'}</div>
        </div>
        <div class="field">
          <label>Name <span style="color:red">*</span></label>
          <input id="lc-name" type="text" maxlength="80" value="${escAttr(l?.name ?? '')}" placeholder="e.g. New Road Outlet" />
        </div>
      </div>
      <div class="form-grid" style="margin-bottom:14px">
        <div class="field">
          <label>Type <span style="color:red">*</span></label>
          <select id="lc-type" class="at-select">${typeOpts}</select>
          <div id="lc-type-help" style="font-size:.72rem;color:var(--muted);margin-top:3px"></div>
        </div>
        <div class="field">
          <label>Branch</label>
          <input id="lc-branch" type="text" maxlength="20" value="${escAttr(l?.branch_code ?? '')}" placeholder="optional" />
        </div>
      </div>
      <div class="field" style="margin-bottom:14px">
        <label>Address</label>
        <input id="lc-address" type="text" maxlength="200" value="${escAttr(l?.address ?? '')}" placeholder="optional" />
      </div>
      <div style="display:flex;gap:24px;margin-bottom:16px;font-size:.875rem">
        <label style="display:flex;gap:6px;align-items:center"><input id="lc-default" type="checkbox" ${l?.is_default ? 'checked' : ''} ${l?.is_default ? 'disabled' : ''} /> Default location</label>
        <label style="display:flex;gap:6px;align-items:center"><input id="lc-active" type="checkbox" ${!l || l.active ? 'checked' : ''} ${l?.is_default ? 'disabled' : ''} /> Active</label>
      </div>
      ${l?.is_default ? `<div style="font-size:.75rem;color:var(--muted);margin:-8px 0 14px">This is the default location. To change the default, open another location and tick "Default location".</div>` : ''}

      <div id="lc-count-box" style="border:1px solid var(--border);border-radius:6px;padding:14px 16px;margin-bottom:16px">
        <div style="font-weight:700;margin-bottom:4px">Outlet count billing</div>
        <div style="font-size:.78rem;color:var(--muted);margin-bottom:12px">
          When you count this outlet, a sales bill is made for what was sold. Choose where that bill goes.
        </div>
        <div class="form-grid">
          <div class="field">
            <label>Payment mode</label>
            <select id="lc-mode" class="at-select">
              <option value="Cash" ${l?.count_payment_mode !== 'Credit' ? 'selected' : ''}>Cash (money comes in)</option>
              <option value="Credit" ${l?.count_payment_mode === 'Credit' ? 'selected' : ''}>Credit (bill a party)</option>
            </select>
          </div>
          <div class="field" id="lc-cash-f">
            <label>Cash account <span style="color:red">*</span></label>
            <input id="lc-cash" type="text" placeholder="Type account, then select" value="${escAttr(l?.count_cash_account_no ?? '')}" />
            <div id="lc-cash-name" style="font-size:.72rem;color:var(--muted);margin-top:3px">${escHtml(l?.count_cash_account_name ?? '')}</div>
          </div>
        </div>
        <div class="field" id="lc-party-f" style="margin-top:12px">
          <label id="lc-party-lbl">Customer</label>
          <input id="lc-party" type="text" placeholder="Type party name or code, then select" value="${escAttr(l?.count_party_code ?? '')}" />
          <div id="lc-party-name" style="font-size:.72rem;color:var(--muted);margin-top:3px">${escHtml(l?.count_party_name ?? '')}</div>
        </div>
      </div>

      <div id="lc-err" hidden style="color:#DC2626;font-size:.8rem;margin-bottom:12px;padding:6px 8px;background:#FEF2F2;border-radius:5px"></div>
      <div style="display:flex;gap:8px">
        <button type="submit" id="lc-save" class="btn btn-primary">Save</button>
        <button type="button" id="lc-cancel" class="btn btn-secondary">Cancel</button>
      </div>
    </form>`;
  card.hidden = false;
  card.scrollIntoView({ behavior: 'smooth', block: 'start' });

  const typeSel = q<HTMLSelectElement>(card, '#lc-type');
  const modeSel = q<HTMLSelectElement>(card, '#lc-mode');
  const refresh = () => {
    const t = _types.find(x => x.code === typeSel.value);
    q<HTMLElement>(card, '#lc-type-help').textContent = t
      ? [t.can_purchase ? 'can purchase' : 'no purchases', t.can_sell ? 'can sell' : 'no sales',
         t.count_to_bill ? 'billed by count' : '', t.allow_negative ? 'may go below zero' : ''].filter(Boolean).join(' · ')
      : '';
    q<HTMLElement>(card, '#lc-count-box').hidden = !t?.count_to_bill;
    const credit = modeSel.value === 'Credit';
    q<HTMLElement>(card, '#lc-cash-f').hidden = credit;
    q<HTMLElement>(card, '#lc-party-lbl').innerHTML = credit
      ? 'Party billed <span style="color:red">*</span>'
      : 'Customer <span style="color:var(--muted);font-weight:400">(optional — blank uses "Cash Customer" when set up)</span>';
  };
  typeSel.addEventListener('change', refresh);
  modeSel.addEventListener('change', refresh);
  refresh();

  _cashTa = attachTypeahead(q<HTMLInputElement>(card, '#lc-cash'), {
    search: term => lookupData('accounts_by_purpose', term, 'purpose=eq.CASH,BANK,DIGITAL').then(r => r.rows),
    onPick: r => { q<HTMLElement>(card, '#lc-cash-name').textContent = r.label; },
    onClear: () => { q<HTMLElement>(card, '#lc-cash-name').textContent = ''; },
  });
  if (l?.count_cash_account_no) _cashTa.set({ value: l.count_cash_account_no, label: l.count_cash_account_name ?? '' });

  attachTypeahead(q<HTMLInputElement>(card, '#lc-party'), {
    search: term => lookupData('parties', term).then(r => r.rows),
    onPick: r => {
      _party = { type: String(r.row?.['party_type'] ?? ''), code: r.value };
      q<HTMLElement>(card, '#lc-party-name').textContent = r.label;
    },
    onClear: () => { _party = null; q<HTMLElement>(card, '#lc-party-name').textContent = ''; },
  });

  q(card, '#lc-cancel').addEventListener('click', () => { card.hidden = true; _editing = null; });
  q(card, '#lc-form').addEventListener('submit', (e) => { e.preventDefault(); void saveLoc(el, card); });
}

async function saveLoc(el: HTMLElement, card: HTMLElement): Promise<void> {
  const err = q<HTMLElement>(card, '#lc-err');
  const btn = q<HTMLButtonElement>(card, '#lc-save');
  err.hidden = true;
  const isNew = _editing === '';
  const code = q<HTMLInputElement>(card, '#lc-code').value.trim().toUpperCase();
  const name = q<HTMLInputElement>(card, '#lc-name').value.trim();
  const t = _types.find(x => x.code === q<HTMLSelectElement>(card, '#lc-type').value);
  const mode = q<HTMLSelectElement>(card, '#lc-mode').value as 'Cash' | 'Credit';
  const cashText = q<HTMLInputElement>(card, '#lc-cash').value.trim();
  const partyText = q<HTMLInputElement>(card, '#lc-party').value.trim();

  if (!code) { showErr(err, 'Code is required.'); return; }
  if (!name) { showErr(err, 'Name is required.'); return; }
  if (!t)    { showErr(err, 'Choose a type.'); return; }
  if (partyText && !_party) { showErr(err, 'Select the party from the list (or clear the box).'); return; }

  const cash = t.count_to_bill && mode === 'Cash' ? (_cashTa?.picked()?.value ?? (cashText || null)) : null;
  const party = t.count_to_bill && _party ? _party : null;

  btn.disabled = true; btn.textContent = 'Saving…';
  try {
    await locationSave({
      code, name, type_code: t.code,
      branch_code: q<HTMLInputElement>(card, '#lc-branch').value.trim() || null,
      address: q<HTMLInputElement>(card, '#lc-address').value.trim() || null,
      is_default: q<HTMLInputElement>(card, '#lc-default').checked,
      active: q<HTMLInputElement>(card, '#lc-active').checked,
      count_payment_mode: t.count_to_bill ? mode : 'Cash',
      count_cash_account_no: cash,
      count_party_type: party?.type ?? null, count_party_code: party?.code ?? null,
    }, isNew);
    card.hidden = true; _editing = null;
    showAlert(el, `Location <strong>${escHtml(code)}</strong> saved.`, 'success');
    await reload(el);
  } catch (e) {
    showErr(err, e instanceof Error ? e.message : 'Save failed');
  } finally {
    btn.disabled = false; btn.textContent = 'Save';
  }
}

// ── Types ───────────────────────────────────────────────────────────────────
function renderTypes(el: HTMLElement): void {
  const body = q<HTMLElement>(el, '#lt-body');
  body.innerHTML = _types.map(t => `
    <tr style="${t.active ? '' : 'opacity:.55'}">
      <td style="font-family:monospace;font-weight:600">${escHtml(t.code)}</td>
      <td>${escHtml(t.name)}</td>
      <td style="text-align:center">${yes(t.can_purchase)}</td>
      <td style="text-align:center">${yes(t.can_sell)}</td>
      <td style="text-align:center">${yes(t.count_to_bill)}</td>
      <td style="text-align:center">${yes(t.allow_negative)}</td>
      <td style="text-align:center">${yes(t.active)}</td>
      <td style="text-align:right;font-family:monospace">${t.location_count}</td>
      <td>${_canType ? `<button class="btn btn-secondary lt-edit" data-code="${escAttr(t.code)}" style="padding:2px 10px;font-size:.78rem">Edit</button>` : ''}</td>
    </tr>`).join('');
  body.querySelectorAll<HTMLElement>('.lt-edit').forEach(b =>
    b.addEventListener('click', () => openTypeForm(el, _types.find(t => t.code === b.dataset['code']) ?? null)));
}

function openTypeForm(el: HTMLElement, t: LocationType | null): void {
  _editingType = t ? t.code : '';
  const card = q<HTMLElement>(el, '#lt-form-card');
  const cb = (id: string, label: string, help: string, on: boolean) => `
    <label style="display:flex;gap:8px;align-items:flex-start;margin-bottom:10px;font-size:.875rem">
      <input id="${id}" type="checkbox" ${on ? 'checked' : ''} style="margin-top:3px" />
      <span><strong>${label}</strong><br/><span style="color:var(--muted);font-size:.78rem">${help}</span></span>
    </label>`;
  card.innerHTML = `
    <h3 style="margin:0 0 16px">${t ? `Edit type ${escHtml(t.code)}` : 'New location type'}</h3>
    <form id="lt-form">
      <div class="form-grid" style="margin-bottom:14px">
        <div class="field">
          <label>Code <span style="color:red">*</span></label>
          <input id="lt-code" type="text" maxlength="20" value="${escAttr(t?.code ?? '')}" ${t ? 'readonly' : ''}
            placeholder="e.g. VAN" style="text-transform:uppercase;font-family:monospace" />
        </div>
        <div class="field">
          <label>Name <span style="color:red">*</span></label>
          <input id="lt-name" type="text" maxlength="60" value="${escAttr(t?.name ?? '')}" placeholder="e.g. Delivery Van" />
        </div>
        <div class="field">
          <label>Order in lists</label>
          <input id="lt-sort" type="number" step="1" value="${t?.sort_order ?? 50}" style="text-align:right" />
        </div>
      </div>
      ${cb('lt-buy', 'Can purchase', 'Purchases may be received here.', t?.can_purchase ?? true)}
      ${cb('lt-sell', 'Can sell', 'Sales may be made from here.', t?.can_sell ?? true)}
      ${cb('lt-count', 'Count to bill', 'Sales are worked out from a stock count: what is missing since the last count is billed.', t?.count_to_bill ?? false)}
      ${cb('lt-neg', 'Allow negative stock', 'Transfers out may take stock below zero. Leave off unless you are sure.', t?.allow_negative ?? false)}
      ${cb('lt-active', 'Active', 'Inactive types cannot be given to new locations.', t?.active ?? true)}
      <div id="lt-err" hidden style="color:#DC2626;font-size:.8rem;margin-bottom:12px;padding:6px 8px;background:#FEF2F2;border-radius:5px"></div>
      <div style="display:flex;gap:8px">
        <button type="submit" id="lt-save" class="btn btn-primary">Save</button>
        <button type="button" id="lt-cancel" class="btn btn-secondary">Cancel</button>
      </div>
    </form>`;
  card.hidden = false;
  card.scrollIntoView({ behavior: 'smooth', block: 'start' });
  q(card, '#lt-cancel').addEventListener('click', () => { card.hidden = true; _editingType = null; });
  q(card, '#lt-form').addEventListener('submit', (e) => { e.preventDefault(); void saveType(el, card); });
}

async function saveType(el: HTMLElement, card: HTMLElement): Promise<void> {
  const err = q<HTMLElement>(card, '#lt-err');
  const btn = q<HTMLButtonElement>(card, '#lt-save');
  err.hidden = true;
  const code = q<HTMLInputElement>(card, '#lt-code').value.trim().toUpperCase();
  const name = q<HTMLInputElement>(card, '#lt-name').value.trim();
  if (!code || !name) { showErr(err, 'Code and name are required.'); return; }
  const chk = (id: string) => q<HTMLInputElement>(card, id).checked;
  btn.disabled = true; btn.textContent = 'Saving…';
  try {
    await locationTypeSave({
      code, name, can_purchase: chk('#lt-buy'), can_sell: chk('#lt-sell'), count_to_bill: chk('#lt-count'),
      allow_negative: chk('#lt-neg'), active: chk('#lt-active'),
      sort_order: Number(q<HTMLInputElement>(card, '#lt-sort').value) || 0,
    }, _editingType === '');
    card.hidden = true; _editingType = null;
    showAlert(el, `Type <strong>${escHtml(code)}</strong> saved.`, 'success');
    await reload(el);
  } catch (e) {
    showErr(err, e instanceof Error ? e.message : 'Save failed');
  } finally {
    btn.disabled = false; btn.textContent = 'Save';
  }
}

// ── helpers ─────────────────────────────────────────────────────────────────
function showErr(err: HTMLElement, msg: string): void { err.textContent = msg; err.hidden = false; }

function showAlert(el: HTMLElement, html: string, type: 'error' | 'success'): void {
  const a = el.querySelector<HTMLElement>('#lc-alert');
  if (!a) return;
  const st = type === 'success'
    ? { bg: '#ECFDF5', color: '#065F46', border: '#A7F3D0' }
    : { bg: '#FEF2F2', color: '#991B1B', border: '#FECACA' };
  a.innerHTML = html;
  a.style.background = st.bg; a.style.color = st.color; a.style.borderColor = st.border;
  a.hidden = false;
  setTimeout(() => { a.hidden = true; }, 4000);
}
