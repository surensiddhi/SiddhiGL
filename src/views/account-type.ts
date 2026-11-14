/**
 * account-type.ts — Account Type master (CRUD).
 * Functions: list_account_types, save_account_type, delete_account_type, next_type_code
 */

import { rpc } from '../lib/rpc';
import { ctx, roleLevel, getSession } from '../lib/session';
import { exportAoaToXlsx } from '../lib/excel-export';
import { lookupData } from '../services/lookup';

interface AccType {
  acc_type:       string;
  acc_type_desc:  string;
  acc_class:      string;
  bal_type:       string;
  parent_code:    string | null;
  tran_level:     boolean;
  acc_group:      string | null;
  active:         boolean;
  depth:          number;
  has_children:   boolean;
  requires_party: boolean;
  party_type:     string | null;
}

const CLASS_LABEL: Record<string, string> = {
  A: 'Asset', L: 'Liability', E: 'Equity', I: 'Income', O: 'Expense',
};
const CLASS_COLOR: Record<string, string> = {
  A: '#0284C7', L: '#DC2626', E: '#059669', I: '#7C3AED', O: '#D97706',
};

let _rows: AccType[] = [];
let _editCode: string | null = null;   // null = new
let _canEdit    = false;
let _filter: 'all' | 'active' | 'inactive' = 'all';
let _collapsed  = new Set<string>();   // collapsed parent codes

// ---------- public entry point ----------

export async function init(el: HTMLElement): Promise<void> {
  const s = getSession();
  _canEdit   = !!s && roleLevel(s) >= 2;
  _filter    = 'all';
  _collapsed = new Set();

  el.innerHTML = `
    <div class="page-header">
      <span class="page-title">Account Type</span>
      ${_canEdit ? `<button id="at-add" class="btn btn-primary">+ Add Root</button>` : ''}
    </div>

    <!-- Toolbar: filter + expand/collapse -->
    <div class="toolbar" style="gap:8px;margin-bottom:12px">
      <select id="at-filter" class="at-select">
        <option value="all">All</option>
        <option value="active">Active</option>
        <option value="inactive">Inactive</option>
      </select>
      <button id="at-expand-all"   class="btn btn-secondary" style="font-size:.8rem;padding:5px 10px">Expand All</button>
      <button id="at-collapse-all" class="btn btn-secondary" style="font-size:.8rem;padding:5px 10px">Collapse All</button>
      <button id="at-export" class="btn btn-secondary" style="font-size:.8rem;padding:5px 10px;margin-left:auto">Export</button>
    </div>

    <div id="at-msg" hidden style="padding:8px 12px;border-radius:6px;margin-bottom:10px;font-size:.875rem"></div>

    <div style="display:flex;gap:16px;align-items:flex-start">

      <!-- Table -->
      <div style="flex:1;overflow-x:auto">
        <table class="data-table" id="at-table" style="font-size:.9rem">
          <thead>
            <tr>
              <th style="min-width:160px">Code / Description</th>
              <th>Class</th>
              <th style="text-align:center">Bal</th>
              <th style="text-align:center">Posting</th>
              <th>Group</th>
              <th style="text-align:center">Active</th>
              ${_canEdit ? `<th style="text-align:right;padding-right:12px">Actions</th>` : ''}
            </tr>
          </thead>
          <tbody id="at-body">
            <tr><td colspan="7" class="loading-msg">Loading…</td></tr>
          </tbody>
        </table>
      </div>

      <!-- Edit Panel (hidden by default) -->
      <div id="at-panel" hidden style="
        width:300px;flex-shrink:0;background:var(--surface);
        border:1px solid var(--border);border-radius:8px;padding:20px;
        position:sticky;top:0;
      ">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:16px">
          <strong id="at-panel-title" style="font-size:1rem">Add Account Type</strong>
          <button id="at-panel-close" style="background:none;border:none;cursor:pointer;font-size:1.3rem;color:var(--muted);line-height:1">&times;</button>
        </div>
        <form id="at-form">
          <div class="field" style="margin-bottom:12px">
            <label>Type Code <span style="color:red">*</span></label>
            <input id="at-code" type="text" required maxlength="20" placeholder="auto-suggested" />
            <div id="at-code-note" hidden style="font-size:.72rem;color:var(--muted);margin-top:3px">Code is fixed once created</div>
          </div>
          <div class="field" style="margin-bottom:12px">
            <label>Description <span style="color:red">*</span></label>
            <input id="at-desc" type="text" required maxlength="80" placeholder="e.g. Cash and Bank" />
          </div>
          <div class="field" style="margin-bottom:12px">
            <label>Parent Type</label>
            <select id="at-parent"></select>
          </div>
          <div class="field" style="margin-bottom:12px">
            <label>Class</label>
            <div id="at-class-display" style="
              padding:7px 10px;border:1px solid var(--border);border-radius:5px;
              font-size:.875rem;color:var(--muted);background:var(--bg);
            ">Inherited from parent</div>
          </div>
          <div class="field" style="margin-bottom:12px">
            <label>Account Group</label>
            <input id="at-group" type="text" maxlength="20" placeholder="e.g. CASH, BANK" />
          </div>
          <div style="margin-bottom:16px">
            <label style="display:flex;align-items:flex-start;gap:8px;cursor:pointer">
              <input id="at-tran" type="checkbox" checked style="margin-top:3px" />
              <span style="font-size:.875rem;line-height:1.4">
                Posting level<br>
                <span style="font-size:.75rem;color:var(--muted)">Accounts can be created under it</span>
              </span>
            </label>
          </div>
          <div id="at-party-block" style="margin-bottom:16px">
            <label style="display:flex;align-items:flex-start;gap:8px;cursor:pointer">
              <input id="at-party" type="checkbox" style="margin-top:3px" />
              <span style="font-size:.875rem;line-height:1.4">
                Party account<br>
                <span style="font-size:.75rem;color:var(--muted)">Accounts under this type will require a customer/supplier</span>
              </span>
            </label>
            <select id="at-party-type" hidden style="margin-top:8px;width:100%">
              <option value="">Select Debtor / Creditor…</option>
            </select>
            <div id="at-party-note" hidden style="font-size:.72rem;color:var(--muted);margin-top:4px">Only a posting-level type can be a party account</div>
          </div>
          <div style="margin-bottom:16px">
            <label style="display:flex;align-items:center;gap:8px;cursor:pointer">
              <input id="at-active" type="checkbox" checked />
              <span style="font-size:.875rem">Active</span>
            </label>
          </div>
          <div id="at-form-err" hidden style="color:#DC2626;font-size:.8rem;margin-bottom:10px;padding:6px 8px;background:#FEF2F2;border-radius:5px"></div>
          <div style="display:flex;gap:8px">
            <button type="button" id="at-cancel" class="btn btn-secondary" style="flex:1">Cancel</button>
            <button type="submit" id="at-save"   class="btn btn-primary"   style="flex:1">Save Type</button>
          </div>
        </form>
      </div>

    </div>
  `;

  // Wire toolbar
  el.querySelector('#at-filter')?.addEventListener('change', e => {
    _filter = (e.target as HTMLSelectElement).value as typeof _filter;
    renderTable(el);
  });
  el.querySelector('#at-expand-all')?.addEventListener('click',  () => { _collapsed.clear();              renderTable(el); });
  el.querySelector('#at-collapse-all')?.addEventListener('click', () => { _rows.filter(r => r.has_children).forEach(r => _collapsed.add(r.acc_type)); renderTable(el); });
  el.querySelector('#at-export')?.addEventListener('click', () => exportAccountTypes());

  // Wire panel
  el.querySelector('#at-add')?.addEventListener('click',        () => openPanel(el, null, null));
  el.querySelector('#at-panel-close')?.addEventListener('click', () => closePanel(el));
  el.querySelector('#at-cancel')?.addEventListener('click',      () => closePanel(el));
  el.querySelector('#at-form')?.addEventListener('submit',       (e) => handleSave(e, el));

  // Party-account checkbox toggles the Debtor/Creditor picker; unchecking
  // "Posting level" disables the whole block (mirrors save_account_type's
  // own validation, so the error only ever shows up as a nudge, not a surprise).
  el.querySelector('#at-party')?.addEventListener('change', () => updatePartyUI(el));
  el.querySelector('#at-tran')?.addEventListener('change',  () => updatePartyUI(el));

  void loadPartyTypeOptions(el);

  // Auto-suggest code when parent changes
  el.querySelector<HTMLSelectElement>('#at-parent')?.addEventListener('change', async () => {
    if (_editCode !== null) return;
    const parent = el.querySelector<HTMLSelectElement>('#at-parent')!.value || null;
    updateClassDisplay(el, parent);
    try {
      const code = await rpc<string>('next_type_code', { ...ctx(), p_parent: parent });
      el.querySelector<HTMLInputElement>('#at-code')!.value = Array.isArray(code) ? code[0] : code;
    } catch { /* ignore */ }
  });

  await loadList(el);
}

// ---------- data ----------

async function loadList(el: HTMLElement): Promise<void> {
  try {
    const rows = await rpc<AccType[]>('list_account_types', { ...ctx(), p_status: 'all' });
    _rows = Array.isArray(rows) ? rows : [];
    renderTable(el);
    populateParentSelect(el);
  } catch (err) {
    showMsg(el, `Load failed: ${err instanceof Error ? err.message : err}`, 'error');
  }
}

// ---------- render ----------

function visibleRows(): AccType[] {
  const statusOk = (r: AccType) =>
    _filter === 'all' ? true : _filter === 'active' ? r.active : !r.active;

  // Build set of hidden codes (ancestor collapsed)
  const hidden = new Set<string>();
  for (const r of _rows) {
    if (_collapsed.has(r.acc_type)) {
      // mark all descendants hidden
      markDescendantsHidden(r.acc_type, hidden);
    }
  }

  return _rows.filter(r => statusOk(r) && !hidden.has(r.acc_type));
}

function markDescendantsHidden(parentCode: string, hidden: Set<string>): void {
  for (const r of _rows) {
    if (r.parent_code === parentCode) {
      hidden.add(r.acc_type);
      markDescendantsHidden(r.acc_type, hidden);
    }
  }
}

function renderTable(el: HTMLElement): void {
  const body = el.querySelector<HTMLElement>('#at-body')!;
  const rows = visibleRows();

  if (!_rows.length) {
    body.innerHTML = `<tr><td colspan="7" class="loading-msg">No account types found</td></tr>`;
    return;
  }
  if (!rows.length) {
    body.innerHTML = `<tr><td colspan="7" class="loading-msg">No records match the filter</td></tr>`;
    return;
  }

  body.innerHTML = rows.map(r => {
    const indent    = r.depth * 18;
    const color     = CLASS_COLOR[r.acc_class] ?? '#78716C';
    const isCollapsed = _collapsed.has(r.acc_type);
    const toggleBtn = r.has_children
      ? `<button class="at-toggle btn-icon" data-code="${r.acc_type}" title="${isCollapsed ? 'Expand' : 'Collapse'}" style="margin-right:2px;font-size:.7rem">${isCollapsed ? '▸' : '▾'}</button>`
      : `<span style="display:inline-block;width:18px"></span>`;

    return `
      <tr data-code="${r.acc_type}" style="${!r.active ? 'opacity:.55' : ''}">
        <td style="padding-left:${8 + indent}px;white-space:nowrap">
          <div style="display:flex;align-items:center;gap:4px">
            ${toggleBtn}
            <span style="font-family:monospace;font-size:.85rem;color:var(--muted)">${r.acc_type}</span>
            <span style="font-size:.9rem">${r.acc_type_desc}</span>
            ${r.tran_level ? `<span class="badge badge-posted" style="font-size:.65rem;padding:1px 6px">posting</span>` : ''}
            ${r.requires_party ? `<span class="badge" style="font-size:.65rem;padding:1px 6px;background:#EFF6FF;color:#1D4ED8;border-radius:4px" title="Accounts under this type require a party">party: ${r.party_type === 'D' ? 'Debtor' : r.party_type === 'C' ? 'Creditor' : r.party_type}</span>` : ''}
          </div>
        </td>
        <td><span style="font-size:.78rem;font-weight:600;color:${color}">${CLASS_LABEL[r.acc_class] ?? r.acc_class}</span></td>
        <td style="text-align:center;font-size:.78rem;color:var(--muted)">${r.bal_type === 'D' ? 'Dr' : 'Cr'}</td>
        <td style="text-align:center">${r.tran_level ? '✓' : ''}</td>
        <td style="font-size:.78rem">${r.acc_group ?? ''}</td>
        <td style="text-align:center">${r.active ? '✓' : '<span style="color:var(--muted)">—</span>'}</td>
        ${_canEdit ? `
        <td style="text-align:right;white-space:nowrap;padding-right:8px">
          <button class="at-child btn btn-secondary" data-code="${r.acc_type}" style="font-size:.75rem;padding:3px 8px;margin-right:2px">+ Child</button>
          <button class="at-edit  btn btn-secondary" data-code="${r.acc_type}" style="font-size:.75rem;padding:3px 8px;margin-right:2px">Edit</button>
          ${!r.has_children ? `<button class="at-del btn btn-danger" data-code="${r.acc_type}" style="font-size:.75rem;padding:3px 8px">Delete</button>` : ''}
        </td>` : ''}
      </tr>
    `;
  }).join('');

  // Bind row actions
  body.querySelectorAll<HTMLElement>('.at-toggle').forEach(btn =>
    btn.addEventListener('click', () => {
      const code = btn.dataset['code']!;
      if (_collapsed.has(code)) _collapsed.delete(code); else _collapsed.add(code);
      renderTable(el);
    })
  );
  body.querySelectorAll<HTMLElement>('.at-child').forEach(btn =>
    btn.addEventListener('click', () => openPanel(el, null, btn.dataset['code']!))
  );
  body.querySelectorAll<HTMLElement>('.at-edit').forEach(btn =>
    btn.addEventListener('click', () => openPanel(el, btn.dataset['code']!, null))
  );
  body.querySelectorAll<HTMLElement>('.at-del').forEach(btn =>
    btn.addEventListener('click', () => handleDelete(el, btn.dataset['code']!))
  );
}

function populateParentSelect(el: HTMLElement, exclude?: string): void {
  const sel = el.querySelector<HTMLSelectElement>('#at-parent')!;
  const cur = sel.value;
  sel.innerHTML = `<option value="">(none — root level)</option>` +
    _rows
      .filter(r => r.acc_type !== exclude)
      .map(r => {
        const pad = ' '.repeat(r.depth * 3);
        return `<option value="${r.acc_type}">${pad}${r.acc_type} — ${r.acc_type_desc}</option>`;
      }).join('');
  sel.value = cur;
}

// ---------- party-account picker ----------

async function loadPartyTypeOptions(el: HTMLElement): Promise<void> {
  try {
    const result = await lookupData('party_types');
    const sel = el.querySelector<HTMLSelectElement>('#at-party-type');
    if (sel) {
      const cur = sel.value;
      sel.innerHTML = `<option value="">Select Debtor / Creditor…</option>` +
        result.rows.map(o => `<option value="${o.value}">${o.label}</option>`).join('');
      sel.value = cur;
    }
  } catch { /* non-fatal — party lookup can't block the type list */ }
}

/** Keeps the party checkbox/select in sync with "Posting level", matching
 *  save_account_type's own rule: only a posting-level type can be a party account. */
function updatePartyUI(el: HTMLElement): void {
  const tranChk   = el.querySelector<HTMLInputElement>('#at-tran')!;
  const partyChk  = el.querySelector<HTMLInputElement>('#at-party')!;
  const typeSel   = el.querySelector<HTMLSelectElement>('#at-party-type')!;
  const note      = el.querySelector<HTMLElement>('#at-party-note')!;

  const isPosting = tranChk.checked;
  partyChk.disabled = !isPosting;
  note.hidden = isPosting;
  if (!isPosting) {
    partyChk.checked = false;
  }
  typeSel.hidden = !partyChk.checked;
  if (!partyChk.checked) {
    typeSel.value = '';
  }
}

// ---------- panel ----------

function updateClassDisplay(el: HTMLElement, parentCode: string | null): void {
  const display = el.querySelector<HTMLElement>('#at-class-display')!;
  if (!parentCode) {
    display.textContent = 'Inherited from parent';
    display.style.color = 'var(--muted)';
    return;
  }
  const parent = _rows.find(r => r.acc_type === parentCode);
  if (parent) {
    const label = CLASS_LABEL[parent.acc_class] ?? parent.acc_class;
    const color = CLASS_COLOR[parent.acc_class] ?? '#78716C';
    display.innerHTML = `<span style="font-weight:600;color:${color}">${label}</span> <span style="font-size:.75rem;color:var(--muted)">(inherited, not editable)</span>`;
  } else {
    display.textContent = 'Inherited from parent';
    display.style.color = 'var(--muted)';
  }
}

function openPanel(el: HTMLElement, code: string | null, forceParent: string | null): void {
  const panel      = el.querySelector<HTMLElement>('#at-panel')!;
  const titleEl    = el.querySelector<HTMLElement>('#at-panel-title')!;
  const codeInput  = el.querySelector<HTMLInputElement>('#at-code')!;
  const codeNote   = el.querySelector<HTMLElement>('#at-code-note')!;
  const descInput  = el.querySelector<HTMLInputElement>('#at-desc')!;
  const parentSel  = el.querySelector<HTMLSelectElement>('#at-parent')!;
  const groupInput = el.querySelector<HTMLInputElement>('#at-group')!;
  const tranChk    = el.querySelector<HTMLInputElement>('#at-tran')!;
  const activeChk  = el.querySelector<HTMLInputElement>('#at-active')!;
  const errEl      = el.querySelector<HTMLElement>('#at-form-err')!;

  errEl.hidden = true;
  _editCode = code;

  populateParentSelect(el, code ?? undefined);

  if (code) {
    // Edit mode
    const row = _rows.find(r => r.acc_type === code);
    if (!row) return;
    titleEl.textContent  = 'Edit Account Type';
    codeInput.value      = row.acc_type;
    codeInput.readOnly   = true;
    codeInput.style.background = 'var(--bg)';
    codeNote.hidden      = false;
    descInput.value      = row.acc_type_desc;
    parentSel.value      = row.parent_code ?? '';
    parentSel.disabled   = true;
    groupInput.value     = row.acc_group ?? '';
    tranChk.checked      = row.tran_level;
    activeChk.checked    = row.active;
    updateClassDisplay(el, row.parent_code);
    el.querySelector<HTMLInputElement>('#at-party')!.checked = row.requires_party;
    updatePartyUI(el);
    el.querySelector<HTMLSelectElement>('#at-party-type')!.value = row.party_type ?? '';
  } else {
    // Add mode (possibly with pre-selected parent for + Child)
    titleEl.textContent  = forceParent ? '+ Add Child Type' : 'Add Account Type';
    codeInput.value      = '';
    codeInput.readOnly   = false;
    codeInput.style.background = '';
    codeNote.hidden      = true;
    descInput.value      = '';
    parentSel.value      = forceParent ?? '';
    parentSel.disabled   = false;
    groupInput.value     = '';
    tranChk.checked      = true;
    activeChk.checked    = true;
    updateClassDisplay(el, forceParent);
    el.querySelector<HTMLInputElement>('#at-party')!.checked = false;
    updatePartyUI(el);

    // Auto-suggest code for the pre-selected parent
    if (forceParent) {
      rpc<string>('next_type_code', { ...ctx(), p_parent: forceParent })
        .then(code => {
          const v = Array.isArray(code) ? code[0] : code;
          (el.querySelector<HTMLInputElement>('#at-code')!).value = v;
        })
        .catch(() => {/* ignore */});
    }
  }

  panel.hidden = false;
  descInput.focus();
}

function closePanel(el: HTMLElement): void {
  el.querySelector<HTMLElement>('#at-panel')!.hidden = true;
  _editCode = null;
}

// ---------- save / delete ----------

async function handleSave(e: Event, el: HTMLElement): Promise<void> {
  e.preventDefault();
  const codeInput  = el.querySelector<HTMLInputElement>('#at-code')!;
  const descInput  = el.querySelector<HTMLInputElement>('#at-desc')!;
  const parentSel  = el.querySelector<HTMLSelectElement>('#at-parent')!;
  const groupInput = el.querySelector<HTMLInputElement>('#at-group')!;
  const tranChk    = el.querySelector<HTMLInputElement>('#at-tran')!;
  const activeChk  = el.querySelector<HTMLInputElement>('#at-active')!;
  const partyChk   = el.querySelector<HTMLInputElement>('#at-party')!;
  const partyTypeSel = el.querySelector<HTMLSelectElement>('#at-party-type')!;
  const errEl      = el.querySelector<HTMLElement>('#at-form-err')!;
  const saveBtn    = el.querySelector<HTMLButtonElement>('#at-save')!;

  errEl.hidden     = true;

  if (partyChk.checked && !partyTypeSel.value) {
    errEl.textContent = 'Pick Debtor or Creditor for a party account';
    errEl.hidden = false;
    return;
  }

  saveBtn.disabled = true;
  saveBtn.textContent = 'Saving…';

  try {
    await rpc('save_account_type', {
      ...ctx(),
      p_acc_type:      codeInput.value.trim().toUpperCase(),
      p_acc_type_desc: descInput.value.trim(),
      p_parent:        parentSel.value || null,
      p_tran_level:    tranChk.checked,
      p_acc_group:     groupInput.value.trim().toUpperCase() || null,
      p_active:        activeChk.checked,
      // Tells the backend this is an edit of an existing type, not a new one — needed
      // because the code box is pre-filled with a suggested code for "+ Child" too, so
      // "is the code box blank" can no longer be used to tell add vs. edit apart.
      p_orig_type:     _editCode,
      p_requires_party: partyChk.checked,
      p_party_type:     partyChk.checked ? partyTypeSel.value : null,
    });
    closePanel(el);
    showMsg(el, 'Saved successfully', 'success');
    await loadList(el);
  } catch (err) {
    errEl.textContent = err instanceof Error ? err.message : 'Save failed';
    errEl.hidden = false;
  } finally {
    saveBtn.disabled = false;
    saveBtn.textContent = 'Save Type';
  }
}

async function handleDelete(el: HTMLElement, code: string): Promise<void> {
  const row = _rows.find(r => r.acc_type === code);
  if (!confirm(`Delete "${code} — ${row?.acc_type_desc}"?\nThis cannot be undone.`)) return;
  try {
    await rpc('delete_account_type', { ...ctx(), p_acc_type: code });
    showMsg(el, `Deleted ${code}`, 'success');
    await loadList(el);
  } catch (err) {
    showMsg(el, `Delete failed: ${err instanceof Error ? err.message : err}`, 'error');
  }
}

// ---------- export ----------

/**
 * Standalone Account Type reference export — independent of the CSV Import
 * Wizard's own "Download Account Types" button (which only lists posting-
 * level codes, for import validation). This one exports the full tree
 * exactly as loaded on screen (group headers and posting leaves alike,
 * indented by depth) so support/business users have a quick, printable
 * reference without opening an import flow.
 */
function exportAccountTypes(): void {
  const header = ['Code', 'Description', 'Class', 'Balance Type', 'Parent', 'Posting', 'Group', 'Active'];
  const aoa: (string | number | null)[][] = [
    header,
    ..._rows.map(r => [
      r.acc_type,
      `${'  '.repeat(r.depth)}${r.acc_type_desc}`,
      CLASS_LABEL[r.acc_class] ?? r.acc_class,
      r.bal_type === 'D' ? 'Dr' : 'Cr',
      r.parent_code ?? '',
      r.tran_level ? 'Yes' : 'No',
      r.acc_group ?? '',
      r.active ? 'Yes' : 'No',
    ]),
  ];
  exportAoaToXlsx('Account_Types.xlsx', 'Account Types', aoa, [], [10, 34, 10, 10, 10, 9, 12, 8]);
}

// ---------- helpers ----------

function showMsg(el: HTMLElement, text: string, type: 'success' | 'error'): void {
  const msg = el.querySelector<HTMLElement>('#at-msg');
  if (!msg) return;
  msg.textContent      = text;
  msg.style.background = type === 'success' ? '#ECFDF5' : '#FEF2F2';
  msg.style.color      = type === 'success' ? '#059669' : '#DC2626';
  msg.style.border     = `1px solid ${type === 'success' ? '#A7F3D0' : '#FECACA'}`;
  msg.hidden = false;
  setTimeout(() => { msg.hidden = true; }, 3500);
}
