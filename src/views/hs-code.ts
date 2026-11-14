/**
 * hs-code.ts — HS Code master (CRUD).
 * The controlled list of HS (Harmonized System) codes for this tenant.
 * Items pick a code from this list (item-master.ts); bills copy it onto
 * each line as plain text at billing time, so old bills reprint unchanged.
 *
 * Rules (enforced in the database, mirrored here only for a friendlier UI):
 *   - Code is digits only, 4 to 8 long. Dots and spaces are removed on save.
 *   - Deactivate, never delete. A deactivated code stays on the items that
 *     already use it; it only disappears from the Item Master dropdown.
 *   - Correcting a code updates the items that use it, never past bills.
 *
 * Cloned from item-group.ts's pattern.
 * RPCs: hs_code_list, hs_code_save, hs_code_set_active
 */

import { rpc } from '../lib/rpc';
import { ctx, roleLevel, getSession } from '../lib/session';
import { escHtml, escAttr } from '../lib/ui-helpers';

interface HsCode {
  code:         string;
  description:  string;
  active:       boolean;
  item_count:   number;
}

let _rows:   HsCode[] = [];
let _canEdit = false;
let _filter: 'active' | 'inactive' | 'all' = 'active';
let _search  = '';
let _origCode: string | null = null;

/** Same clean-up the database does: "8517.13.00" -> "85171300". */
function cleanCode(raw: string): string {
  return raw.replace(/[.\s]/g, '');
}

export async function init(el: HTMLElement): Promise<void> {
  const s = getSession();
  _canEdit = !!s && roleLevel(s) >= 3; // manager+, matches hs_code_save's server-side check
  _filter  = 'active';
  _search  = '';

  el.innerHTML = `
    <div class="page-header">
      <span class="page-title">HS Code</span>
      ${_canEdit ? `<button id="hs-add" class="btn btn-primary">+ Add HS Code</button>` : ''}
    </div>

    <div class="toolbar" style="gap:8px;margin-bottom:12px">
      <select id="hs-filter" class="at-select">
        <option value="active" selected>Active</option>
        <option value="all">All</option>
        <option value="inactive">Inactive</option>
      </select>
      <input id="hs-search" type="text" placeholder="Search code or description…"
        style="flex:1;max-width:260px;border:1px solid var(--border);border-radius:5px;
               padding:5px 10px;font-size:.875rem;background:var(--surface);color:var(--text)" />
    </div>

    <div id="hs-msg" hidden style="padding:8px 12px;border-radius:6px;margin-bottom:10px;font-size:.875rem"></div>

    <div style="display:flex;gap:16px;align-items:flex-start">

      <div style="flex:1;overflow-x:auto">
        <table class="data-table" style="font-size:.9rem">
          <thead>
            <tr>
              <th style="min-width:110px">HS Code</th>
              <th>Description</th>
              <th style="text-align:right">Items</th>
              <th style="text-align:center">Status</th>
              ${_canEdit ? `<th style="text-align:right;padding-right:12px">Actions</th>` : ''}
            </tr>
          </thead>
          <tbody id="hs-body">
            <tr><td colspan="5" class="loading-msg">Loading…</td></tr>
          </tbody>
        </table>
      </div>

      <div id="hs-panel" hidden style="
        width:300px;flex-shrink:0;background:var(--surface);
        border:1px solid var(--border);border-radius:8px;padding:20px;
        position:sticky;top:0;
      ">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:16px">
          <strong id="hs-panel-title" style="font-size:1rem">Add HS Code</strong>
          <button id="hs-panel-close" style="background:none;border:none;cursor:pointer;font-size:1.3rem;color:var(--muted);line-height:1">&times;</button>
        </div>
        <form id="hs-form">
          <div class="field" style="margin-bottom:12px">
            <label>HS Code <span style="color:red">*</span></label>
            <input id="hs-code" type="text" required maxlength="12" inputmode="numeric"
              placeholder="e.g. 85171300" style="font-family:monospace" />
            <div id="hs-code-note" style="font-size:.72rem;color:var(--muted);margin-top:3px">4 to 8 digits. Dots and spaces are removed.</div>
          </div>
          <div class="field" style="margin-bottom:14px">
            <label>Description <span style="color:red">*</span></label>
            <input id="hs-desc" type="text" required maxlength="160" placeholder="e.g. Smartphones" />
          </div>
          <div style="margin-bottom:16px">
            <label style="display:flex;align-items:center;gap:8px;cursor:pointer">
              <input id="hs-active" type="checkbox" checked />
              <span style="font-size:.875rem">Active</span>
            </label>
          </div>
          <div id="hs-form-err" hidden style="color:#DC2626;font-size:.8rem;margin-bottom:10px;padding:6px 8px;background:#FEF2F2;border-radius:5px"></div>
          <div style="display:flex;gap:8px">
            <button type="button" id="hs-cancel" class="btn btn-secondary" style="flex:1">Cancel</button>
            <button type="submit" id="hs-save"   class="btn btn-primary"   style="flex:1">Save</button>
          </div>
        </form>
      </div>

    </div>
  `;

  el.querySelector('#hs-filter')?.addEventListener('change', e => {
    _filter = (e.target as HTMLSelectElement).value as typeof _filter;
    renderTable(el);
  });
  el.querySelector<HTMLInputElement>('#hs-search')?.addEventListener('input', e => {
    _search = (e.target as HTMLInputElement).value.trim().toLowerCase();
    renderTable(el);
  });

  el.querySelector('#hs-add')?.addEventListener('click',         () => openPanel(el, null));
  el.querySelector('#hs-panel-close')?.addEventListener('click', () => closePanel(el));
  el.querySelector('#hs-cancel')?.addEventListener('click',      () => closePanel(el));
  el.querySelector('#hs-form')?.addEventListener('submit',       (e) => handleSave(e, el));

  await loadList(el);
}

async function loadList(el: HTMLElement): Promise<void> {
  try {
    const rows = await rpc<HsCode[]>('hs_code_list', { ...ctx(), p_include_inactive: true });
    _rows = Array.isArray(rows) ? rows : [];
    renderTable(el);
  } catch (err) {
    showMsg(el, `Load failed: ${err instanceof Error ? err.message : err}`, 'error');
  }
}

function filtered(): HsCode[] {
  const digits = cleanCode(_search);
  return _rows.filter(r => {
    const statusOk = _filter === 'all' ? true : _filter === 'active' ? r.active : !r.active;
    const searchOk = !_search ||
      r.code.includes(_search) || (!!digits && r.code.includes(digits)) ||
      r.description.toLowerCase().includes(_search);
    return statusOk && searchOk;
  });
}

function renderTable(el: HTMLElement): void {
  const body = el.querySelector<HTMLElement>('#hs-body')!;
  const rows = filtered();

  if (!_rows.length) { body.innerHTML = `<tr><td colspan="5" class="loading-msg">No HS codes yet</td></tr>`; return; }
  if (!rows.length)  { body.innerHTML = `<tr><td colspan="5" class="loading-msg">No records match the filter</td></tr>`; return; }

  body.innerHTML = rows.map(r => `
    <tr style="${!r.active ? 'opacity:.55' : ''}">
      <td style="font-family:monospace;font-weight:600;font-size:.88rem">${escHtml(r.code)}</td>
      <td>${escHtml(r.description)}</td>
      <td style="text-align:right;font-family:monospace;font-size:.82rem;color:var(--muted)">${Number(r.item_count) || 0}</td>
      <td style="text-align:center">
        ${r.active ? `<span class="badge badge-approved">active</span>` : `<span class="badge badge-pending">inactive</span>`}
      </td>
      ${_canEdit ? `
      <td style="text-align:right;white-space:nowrap;padding-right:8px">
        <button class="hs-edit btn btn-secondary" data-code="${escAttr(r.code)}" style="font-size:.75rem;padding:3px 8px;margin-right:4px">Edit</button>
        <button class="hs-toggle btn ${r.active ? 'btn-secondary' : 'btn-primary'}" data-code="${escAttr(r.code)}" data-active="${r.active}"
          style="font-size:.75rem;padding:3px 8px">${r.active ? 'Deactivate' : 'Activate'}</button>
      </td>` : ''}
    </tr>
  `).join('');

  body.querySelectorAll<HTMLElement>('.hs-edit').forEach(btn =>
    btn.addEventListener('click', () => openPanel(el, btn.dataset['code']!)));
  body.querySelectorAll<HTMLElement>('.hs-toggle').forEach(btn =>
    btn.addEventListener('click', () => handleToggle(el, btn.dataset['code']!, btn.dataset['active'] === 'true')));
}

// ── panel ─────────────────────────────────────────────────────────────────────

function openPanel(el: HTMLElement, code: string | null): void {
  const panel     = el.querySelector<HTMLElement>('#hs-panel')!;
  const titleEl   = el.querySelector<HTMLElement>('#hs-panel-title')!;
  const codeIn    = el.querySelector<HTMLInputElement>('#hs-code')!;
  const codeNote  = el.querySelector<HTMLElement>('#hs-code-note')!;
  const descIn    = el.querySelector<HTMLInputElement>('#hs-desc')!;
  const activeChk = el.querySelector<HTMLInputElement>('#hs-active')!;
  const errEl     = el.querySelector<HTMLElement>('#hs-form-err')!;

  errEl.hidden = true;
  _origCode = code;

  if (code) {
    const row = _rows.find(r => r.code === code);
    if (!row) return;
    const used = Number(row.item_count) || 0;
    titleEl.textContent  = 'Edit HS Code';
    codeIn.value         = row.code;
    descIn.value         = row.description;
    activeChk.checked    = row.active;
    // Unlike item groups, the code stays editable: a wrongly typed HS code
    // must be correctable. Items follow the change; past bills do not.
    codeNote.textContent = used > 0
      ? `Changing the code also updates the ${used} item${used === 1 ? '' : 's'} using it. Past bills keep the old code.`
      : '4 to 8 digits. Dots and spaces are removed.';
  } else {
    titleEl.textContent  = 'Add HS Code';
    codeIn.value         = '';
    descIn.value         = '';
    activeChk.checked    = true;
    codeNote.textContent = '4 to 8 digits. Dots and spaces are removed.';
  }

  panel.hidden = false;
  (code ? descIn : codeIn).focus();
}

function closePanel(el: HTMLElement): void {
  el.querySelector<HTMLElement>('#hs-panel')!.hidden = true;
}

// ── save / toggle ─────────────────────────────────────────────────────────────

async function handleSave(e: Event, el: HTMLElement): Promise<void> {
  e.preventDefault();
  const codeIn    = el.querySelector<HTMLInputElement>('#hs-code')!;
  const descIn    = el.querySelector<HTMLInputElement>('#hs-desc')!;
  const activeChk = el.querySelector<HTMLInputElement>('#hs-active')!;
  const errEl     = el.querySelector<HTMLElement>('#hs-form-err')!;
  const saveBtn   = el.querySelector<HTMLButtonElement>('#hs-save')!;

  errEl.hidden = true;

  const code = cleanCode(codeIn.value);
  if (!/^[0-9]{4,8}$/.test(code)) {
    errEl.textContent = 'HS code must be 4 to 8 digits.';
    errEl.hidden = false;
    codeIn.focus();
    return;
  }

  saveBtn.disabled = true; saveBtn.textContent = 'Saving…';

  try {
    await rpc('hs_code_save', {
      ...ctx(),
      p_code:        code,
      p_description: descIn.value.trim(),
      p_active:      activeChk.checked,
      p_orig_code:   _origCode,
    });
    closePanel(el);
    showMsg(el, 'HS code saved', 'success');
    await loadList(el);
  } catch (err) {
    errEl.textContent = err instanceof Error ? err.message : 'Save failed';
    errEl.hidden = false;
  } finally {
    saveBtn.disabled = false; saveBtn.textContent = 'Save';
  }
}

async function handleToggle(el: HTMLElement, code: string, currentlyActive: boolean): Promise<void> {
  const action = currentlyActive ? 'Deactivate' : 'Activate';
  const row    = _rows.find(r => r.code === code);
  const used   = Number(row?.item_count) || 0;
  const note   = currentlyActive && used > 0
    ? `\n\n${used} item${used === 1 ? '' : 's'} already use it and will keep it. It will only stop appearing for new picks.`
    : '';
  if (!confirm(`${action} HS code "${code}"?${note}`)) return;
  try {
    await rpc('hs_code_set_active', { ...ctx(), p_code: code, p_active: !currentlyActive });
    showMsg(el, `${action}d ${code}`, 'success');
    await loadList(el);
  } catch (err) {
    showMsg(el, `Failed: ${err instanceof Error ? err.message : err}`, 'error');
  }
}

// ── helpers ───────────────────────────────────────────────────────────────────

function showMsg(el: HTMLElement, text: string, type: 'success' | 'error'): void {
  const msg = el.querySelector<HTMLElement>('#hs-msg');
  if (!msg) return;
  msg.textContent = text;
  msg.style.background = type === 'success' ? '#ECFDF5' : '#FEF2F2';
  msg.style.color      = type === 'success' ? '#059669' : '#DC2626';
  msg.style.border     = `1px solid ${type === 'success' ? '#A7F3D0' : '#FECACA'}`;
  msg.hidden = false;
  setTimeout(() => { msg.hidden = true; }, 3500);
}
