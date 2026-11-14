/**
 * account-purpose.ts — Account Purpose master.
 * Cloned from views/department.ts (same RPC shape: list/save/set_active,
 * no delete — deactivate only). Lets accounts be tagged with what they're
 * for (see views/account-master.ts's dynamically-rendered Purpose
 * checkboxes), so other screens can filter their account dropdowns down
 * to just the accounts meant for that purpose (see services/lookup.ts's
 * `accounts_by_purpose` entry).
 */

import { rpc } from '../lib/rpc';
import { ctx, roleLevel, getSession } from '../lib/session';
import { invalidateLookupCache } from '../services/lookup';

interface AccountPurpose {
  code:   string;
  name:   string;
  active: boolean;
}

let _rows:    AccountPurpose[] = [];
let _canEdit  = false;
let _filter: 'active' | 'inactive' | 'all' = 'active';
let _search   = '';

// ── entry point ──────────────────────────────────────────────────────────────

export async function init(el: HTMLElement): Promise<void> {
  const s = getSession();
  _canEdit  = !!s && roleLevel(s) >= 2;
  _filter   = 'active';
  _search   = '';

  el.innerHTML = `
    <div class="page-header">
      <span class="page-title">Account Purposes</span>
      ${_canEdit ? `<button id="ap-add" class="btn btn-primary">+ Add</button>` : ''}
    </div>

    <div class="toolbar" style="gap:8px;margin-bottom:12px">
      <select id="ap-filter" class="at-select">
        <option value="active" selected>Active</option>
        <option value="all">All</option>
        <option value="inactive">Inactive</option>
      </select>
      <input id="ap-search" type="text" placeholder="Search code or name…"
        style="flex:1;max-width:260px;border:1px solid var(--border);border-radius:5px;
               padding:5px 10px;font-size:.875rem;background:var(--surface);color:var(--text)" />
    </div>

    <div id="ap-msg" hidden style="padding:8px 12px;border-radius:6px;margin-bottom:10px;font-size:.875rem"></div>

    <p style="font-size:.85rem;color:var(--muted);margin:-4px 0 14px">
      Purposes narrow which accounts show up in a specific dropdown elsewhere in the app
      (e.g. the Freight Line account picker on Import Shipments). Add one here, then tag
      the relevant accounts with it in Account Master.
    </p>

    <div style="display:flex;gap:16px;align-items:flex-start">

      <!-- Table -->
      <div style="flex:1;overflow-x:auto">
        <table class="data-table" style="font-size:.9rem">
          <thead>
            <tr>
              <th style="min-width:100px">Code</th>
              <th>Name</th>
              <th style="text-align:center">Status</th>
              ${_canEdit ? `<th style="text-align:right;padding-right:12px">Actions</th>` : ''}
            </tr>
          </thead>
          <tbody id="ap-body">
            <tr><td colspan="4" class="loading-msg">Loading…</td></tr>
          </tbody>
        </table>
      </div>

      <!-- Edit Panel -->
      <div id="ap-panel" hidden style="
        width:280px;flex-shrink:0;background:var(--surface);
        border:1px solid var(--border);border-radius:8px;padding:20px;
        position:sticky;top:0;
      ">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:16px">
          <strong id="ap-panel-title" style="font-size:1rem">Add Purpose</strong>
          <button id="ap-panel-close" style="background:none;border:none;cursor:pointer;font-size:1.3rem;color:var(--muted);line-height:1">&times;</button>
        </div>
        <form id="ap-form">
          <div class="field" style="margin-bottom:12px">
            <label>Code <span style="color:red">*</span></label>
            <input id="ap-code" type="text" required maxlength="30"
              placeholder="e.g. FREIGHT_EXPENSE"
              style="text-transform:uppercase" />
            <div id="ap-code-note" hidden style="font-size:.72rem;color:var(--muted);margin-top:3px">Code is fixed once created</div>
          </div>
          <div class="field" style="margin-bottom:14px">
            <label>Name <span style="color:red">*</span></label>
            <input id="ap-name" type="text" required maxlength="80" placeholder="e.g. Freight Line accounts" />
          </div>
          <div style="margin-bottom:16px">
            <label style="display:flex;align-items:center;gap:8px;cursor:pointer">
              <input id="ap-active" type="checkbox" checked />
              <span style="font-size:.875rem">Active</span>
            </label>
          </div>
          <div id="ap-form-err" hidden style="color:#DC2626;font-size:.8rem;margin-bottom:10px;padding:6px 8px;background:#FEF2F2;border-radius:5px"></div>
          <div style="display:flex;gap:8px">
            <button type="button" id="ap-cancel" class="btn btn-secondary" style="flex:1">Cancel</button>
            <button type="submit" id="ap-save"   class="btn btn-primary"   style="flex:1">Save</button>
          </div>
        </form>
      </div>

    </div>
  `;

  // Toolbar
  el.querySelector('#ap-filter')?.addEventListener('change', e => {
    _filter = (e.target as HTMLSelectElement).value as typeof _filter;
    renderTable(el);
  });
  el.querySelector<HTMLInputElement>('#ap-search')?.addEventListener('input', e => {
    _search = (e.target as HTMLInputElement).value.trim().toLowerCase();
    renderTable(el);
  });

  // Panel
  el.querySelector('#ap-add')?.addEventListener('click',        () => openPanel(el, null));
  el.querySelector('#ap-panel-close')?.addEventListener('click', () => closePanel(el));
  el.querySelector('#ap-cancel')?.addEventListener('click',      () => closePanel(el));
  el.querySelector('#ap-form')?.addEventListener('submit',       (e) => handleSave(e, el));

  // Auto-uppercase code
  el.querySelector<HTMLInputElement>('#ap-code')?.addEventListener('input', e => {
    const inp = e.target as HTMLInputElement;
    const pos = inp.selectionStart ?? inp.value.length;
    inp.value = inp.value.toUpperCase();
    inp.setSelectionRange(pos, pos);
  });

  await loadList(el);
}

// ── data ─────────────────────────────────────────────────────────────────────

async function loadList(el: HTMLElement): Promise<void> {
  try {
    const rows = await rpc<AccountPurpose[]>('ap_list', { ...ctx(), p_include_inactive: true });
    _rows = Array.isArray(rows) ? rows : [];
    renderTable(el);
  } catch (err) {
    showMsg(el, `Load failed: ${err instanceof Error ? err.message : err}`, 'error');
  }
}

// ── render ────────────────────────────────────────────────────────────────────

function filtered(): AccountPurpose[] {
  return _rows.filter(r => {
    const statusOk =
      _filter === 'all'    ? true :
      _filter === 'active' ? r.active : !r.active;
    const searchOk = !_search ||
      r.code.toLowerCase().includes(_search) ||
      r.name.toLowerCase().includes(_search);
    return statusOk && searchOk;
  });
}

function renderTable(el: HTMLElement): void {
  const body = el.querySelector<HTMLElement>('#ap-body')!;
  const rows = filtered();

  if (!_rows.length) {
    body.innerHTML = `<tr><td colspan="4" class="loading-msg">No purposes found</td></tr>`;
    return;
  }
  if (!rows.length) {
    body.innerHTML = `<tr><td colspan="4" class="loading-msg">No records match the filter</td></tr>`;
    return;
  }

  body.innerHTML = rows.map(r => `
    <tr style="${!r.active ? 'opacity:.55' : ''}">
      <td style="font-family:monospace;font-weight:600;font-size:.88rem">${r.code}</td>
      <td>${r.name}</td>
      <td style="text-align:center">
        ${r.active
          ? `<span class="badge badge-approved">active</span>`
          : `<span class="badge badge-pending">inactive</span>`}
      </td>
      ${_canEdit ? `
      <td style="text-align:right;white-space:nowrap;padding-right:8px">
        <button class="ap-edit btn btn-secondary" data-code="${r.code}" style="font-size:.75rem;padding:3px 8px;margin-right:4px">Edit</button>
        <button class="ap-toggle btn ${r.active ? 'btn-secondary' : 'btn-primary'}" data-code="${r.code}" data-active="${r.active}"
          style="font-size:.75rem;padding:3px 8px">${r.active ? 'Deactivate' : 'Activate'}</button>
      </td>` : ''}
    </tr>
  `).join('');

  body.querySelectorAll<HTMLElement>('.ap-edit').forEach(btn =>
    btn.addEventListener('click', () => openPanel(el, btn.dataset['code']!))
  );
  body.querySelectorAll<HTMLElement>('.ap-toggle').forEach(btn =>
    btn.addEventListener('click', () => handleToggle(el, btn.dataset['code']!, btn.dataset['active'] === 'true'))
  );
}

// ── panel ─────────────────────────────────────────────────────────────────────

function openPanel(el: HTMLElement, code: string | null): void {
  const panel    = el.querySelector<HTMLElement>('#ap-panel')!;
  const titleEl  = el.querySelector<HTMLElement>('#ap-panel-title')!;
  const codeIn   = el.querySelector<HTMLInputElement>('#ap-code')!;
  const codeNote = el.querySelector<HTMLElement>('#ap-code-note')!;
  const nameIn   = el.querySelector<HTMLInputElement>('#ap-name')!;
  const activeChk= el.querySelector<HTMLInputElement>('#ap-active')!;
  const errEl    = el.querySelector<HTMLElement>('#ap-form-err')!;

  errEl.hidden = true;

  if (code) {
    const row = _rows.find(r => r.code === code);
    if (!row) return;
    titleEl.textContent      = 'Edit Purpose';
    codeIn.value             = row.code;
    codeIn.readOnly          = true;
    codeIn.style.background  = 'var(--bg)';
    codeNote.hidden          = false;
    nameIn.value             = row.name;
    activeChk.checked        = row.active;
  } else {
    titleEl.textContent      = 'Add Purpose';
    codeIn.value             = '';
    codeIn.readOnly          = false;
    codeIn.style.background  = '';
    codeNote.hidden          = true;
    nameIn.value             = '';
    activeChk.checked        = true;
  }

  panel.hidden = false;
  (code ? nameIn : codeIn).focus();
}

function closePanel(el: HTMLElement): void {
  el.querySelector<HTMLElement>('#ap-panel')!.hidden = true;
}

// ── save / toggle ─────────────────────────────────────────────────────────────

async function handleSave(e: Event, el: HTMLElement): Promise<void> {
  e.preventDefault();
  const codeIn   = el.querySelector<HTMLInputElement>('#ap-code')!;
  const nameIn   = el.querySelector<HTMLInputElement>('#ap-name')!;
  const activeChk= el.querySelector<HTMLInputElement>('#ap-active')!;
  const errEl    = el.querySelector<HTMLElement>('#ap-form-err')!;
  const saveBtn  = el.querySelector<HTMLButtonElement>('#ap-save')!;

  errEl.hidden     = true;
  saveBtn.disabled = true;
  saveBtn.textContent = 'Saving…';

  try {
    await rpc('ap_save', {
      ...ctx(),
      p_code:   codeIn.value.trim().toUpperCase(),
      p_name:   nameIn.value.trim(),
      p_active: activeChk.checked,
    });
    invalidateLookupCache('account_purposes');
    closePanel(el);
    showMsg(el, 'Purpose saved', 'success');
    await loadList(el);
  } catch (err) {
    errEl.textContent = err instanceof Error ? err.message : 'Save failed';
    errEl.hidden = false;
  } finally {
    saveBtn.disabled = false;
    saveBtn.textContent = 'Save';
  }
}

async function handleToggle(el: HTMLElement, code: string, currentlyActive: boolean): Promise<void> {
  const action = currentlyActive ? 'Deactivate' : 'Activate';
  if (!confirm(`${action} purpose "${code}"?`)) return;
  try {
    await rpc('ap_set_active', { ...ctx(), p_code: code, p_active: !currentlyActive });
    invalidateLookupCache('account_purposes');
    showMsg(el, `${action}d ${code}`, 'success');
    await loadList(el);
  } catch (err) {
    showMsg(el, `Failed: ${err instanceof Error ? err.message : err}`, 'error');
  }
}

// ── helpers ───────────────────────────────────────────────────────────────────

function showMsg(el: HTMLElement, text: string, type: 'success' | 'error'): void {
  const msg = el.querySelector<HTMLElement>('#ap-msg');
  if (!msg) return;
  msg.textContent      = text;
  msg.style.background = type === 'success' ? '#ECFDF5' : '#FEF2F2';
  msg.style.color      = type === 'success' ? '#059669' : '#DC2626';
  msg.style.border     = `1px solid ${type === 'success' ? '#A7F3D0' : '#FECACA'}`;
  msg.hidden = false;
  setTimeout(() => { msg.hidden = true; }, 3500);
}
