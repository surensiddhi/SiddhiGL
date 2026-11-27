/**
 * setup-wizard.ts — First-time Setup Wizard (admin only).
 *
 * Steps: Company Setup -> Account Types -> Chart of Accounts ->
 *        Item Groups (trading only) -> Items -> Cost Centres -> Review & Finish
 *
 * Design (locked, see project doc claude/setup-wizard-plan.md):
 *  - business_type is fixed at tenant creation — shown read-only as a
 *    persistent badge across every step, never editable here.
 *  - track_stock is a persisted default (adjustable here) — items can
 *    still override tracking mode individually on the Items step / screen.
 *  - Progress is saved server-side (company_config.setup_progress /
 *    setup_completed_at) so leaving mid-wizard and resuming later works.
 *  - Item Groups / Items / Cost Centres are optional and skippable.
 *  - "Clear Sample Data" (relocated from Company Settings) and the new
 *    "Start Over" action both live on the final Review & Finish step.
 *  - Start Over is only available before Finish (server-enforced too).
 *
 * RPCs used directly (mirroring the dedicated master screens exactly —
 * see account-type.ts / account-master.ts / item-group.ts / item-master.ts /
 * cost-centre.ts for the same calls with full CRUD):
 *   list_account_types, save_account_type, next_type_code
 *   list_accounts, save_account, next_account_no
 *   item_group_list, item_group_save
 *   item_list, item_save
 *   cc_list, cc_save
 */

import { rpc } from '../lib/rpc';
import { ctx, roleLevel, getSession } from '../lib/session';
import { escHtml, escAttr } from '../lib/ui-helpers';
import { getCompanyConfig, saveCompanyConfig, clearSampleData } from '../services/config';
import { saveWizardProgress, finishWizard, resetWizard } from '../services/setup-wizard';
import { openImportWizard } from '../lib/import-wizard';
import { itemsImportConfig } from '../import-configs/items';
import type { CompanyConfig } from '../types';

// ── local row shapes (mirror the master screens' own local interfaces) ────────

interface AccType {
  acc_type: string; acc_type_desc: string; acc_class: string; bal_type: string;
  parent_code: string | null; tran_level: boolean; acc_group: string | null;
  active: boolean; depth: number; has_children: boolean;
}
interface Acct {
  account_no: string; name: string; acc_type: string; active: boolean;
  requires_party?: boolean; party_type?: string; open_balance?: number; open_date?: string;
}
interface ItemGroup { code: string; name: string; parent_code: string | null; parent_name: string | null; active: boolean; }
interface Item {
  item_code: string; item_name: string; unit: string | null; default_rate: number;
  taxable: boolean; active: boolean; tracking_mode: 'NONE' | 'QTY';
  item_group_code: string | null; item_group_name: string | null;
  sales_account_no: string | null; purchase_account_no: string | null;
}
interface CostCentre { code: string; name: string; active: boolean; }

const CLASS_LABEL: Record<string, string> = { A: 'Asset', L: 'Liability', E: 'Equity', I: 'Income', O: 'Expense' };
const CLASS_COLOR: Record<string, string> = { A: '#0284C7', L: '#DC2626', E: '#059669', I: '#7C3AED', O: '#D97706' };

// ── wizard state ────────────────────────────────────────────────────────────

let _config: CompanyConfig | null = null;
let _step = 0;
let _completed = new Set<number>();
let _canEdit = false;

const STEP_LABELS = ['Company Setup', 'Account Types', 'Chart of Accounts', 'Item Groups', 'Items', 'Cost Centres', 'Review & Finish'];

function isTrading(): boolean { return _config?.business_type === 'trading'; }

/** Item Groups step (index 3) only applies to trading businesses. */
function activeSteps(): number[] {
  return STEP_LABELS.map((_, i) => i).filter(i => i !== 3 || isTrading());
}

// ── entry point ──────────────────────────────────────────────────────────────

export async function init(el: HTMLElement): Promise<void> {
  const s = getSession();
  _canEdit = !!s && roleLevel(s) >= 4; // admin only

  if (!_canEdit) {
    el.innerHTML = `<div class="card" style="max-width:520px;margin:40px auto;text-align:center">
      <h3 style="margin:0 0 8px">Setup Wizard</h3>
      <p style="color:var(--muted);font-size:.9rem">Only an admin user can run the Setup Wizard.</p>
    </div>`;
    return;
  }

  try {
    _config = await getCompanyConfig();
  } catch (err) {
    el.innerHTML = `<p style="padding:2rem;color:red">Failed to load company config: ${err instanceof Error ? err.message : err}</p>`;
    return;
  }

  const progress = (_config.setup_progress ?? {}) as { currentStep?: number; completedSteps?: number[] };
  _step = _config.setup_completed_at ? 6 : (progress.currentStep ?? 0);
  _completed = new Set(progress.completedSteps ?? []);

  render(el);
}

// ── shell / navigation ───────────────────────────────────────────────────────

function render(el: HTMLElement): void {
  const steps = activeSteps();
  const businessLabel = isTrading() ? 'Trading (Sales – COGS – Gross Profit)' : 'Service (Income – Expenses)';
  const doneLabel = _config?.setup_completed_at ? `Completed ${_config.setup_completed_at.slice(0, 10)}` : 'In progress';

  el.innerHTML = `
    <div class="page-header">
      <span class="page-title">Setup Wizard</span>
    </div>

    <div class="card" style="display:flex;align-items:center;gap:16px;flex-wrap:wrap;margin-bottom:16px">
      <div style="font-size:.8rem">
        <span style="color:var(--muted)">Business Type:</span>
        <strong style="margin-left:6px">${escHtml(businessLabel)}</strong>
        <span style="font-size:.7rem;color:var(--muted);margin-left:6px">(set at tenant creation — not editable here)</span>
      </div>
      <div style="font-size:.8rem;margin-left:auto">
        <span style="color:var(--muted)">Status:</span>
        <strong style="margin-left:6px">${escHtml(doneLabel)}</strong>
      </div>
    </div>

    <div style="display:flex;gap:6px;margin-bottom:18px;flex-wrap:wrap">
      ${steps.map(i => `
        <button class="sw-dot" data-step="${i}" style="
          font-size:.72rem;padding:5px 10px;border-radius:14px;cursor:pointer;
          border:1px solid ${i === _step ? 'var(--accent,#2563EB)' : 'var(--border)'};
          background:${i === _step ? 'var(--accent,#2563EB)' : (_completed.has(i) ? '#ECFDF5' : 'var(--surface)')};
          color:${i === _step ? '#fff' : (_completed.has(i) ? '#059669' : 'var(--text)')};
        ">${_completed.has(i) ? '✓ ' : ''}${escHtml(STEP_LABELS[i])}</button>
      `).join('')}
    </div>

    <div id="sw-msg" hidden style="padding:8px 12px;border-radius:6px;margin-bottom:12px;font-size:.875rem"></div>

    <div id="sw-body" class="card"></div>

    <div style="display:flex;gap:8px;margin-top:16px">
      <button id="sw-back" class="btn btn-secondary" ${steps[0] === _step ? 'disabled' : ''}>Back</button>
      <div style="flex:1"></div>
      ${_step !== 6 ? `<button id="sw-skip" class="btn btn-secondary">Skip for now</button>` : ''}
      ${_step !== 6 ? `<button id="sw-next" class="btn btn-primary">Save &amp; Next</button>` : ''}
    </div>
  `;

  el.querySelectorAll<HTMLElement>('.sw-dot').forEach(btn =>
    btn.addEventListener('click', () => goToStep(el, Number(btn.dataset['step']))));
  el.querySelector('#sw-back')?.addEventListener('click', () => stepBy(el, -1));
  el.querySelector('#sw-skip')?.addEventListener('click', () => stepBy(el, +1, /*skip*/ true));
  el.querySelector('#sw-next')?.addEventListener('click', () => handleNext(el));

  renderStepBody(el);
}

async function persistProgress(): Promise<void> {
  try {
    await saveWizardProgress({ currentStep: _step, completedSteps: Array.from(_completed) });
  } catch { /* non-fatal — progress save failing shouldn't block the wizard */ }
}

function goToStep(el: HTMLElement, step: number): void {
  _step = step;
  persistProgress();
  render(el);
}

function stepBy(el: HTMLElement, delta: number, isSkip = false): void {
  const steps = activeSteps();
  const idx = steps.indexOf(_step);
  if (!isSkip) _completed.add(_step);
  const next = steps[idx + delta];
  if (next === undefined) { render(el); return; }
  _step = next;
  persistProgress();
  render(el);
}

async function handleNext(el: HTMLElement): Promise<void> {
  // Company Setup step must actually save before moving on.
  if (_step === 0) {
    const ok = await saveCompanyStep(el);
    if (!ok) return;
  }
  stepBy(el, +1);
}

function showMsg(el: HTMLElement, text: string, type: 'success' | 'error'): void {
  const msg = el.querySelector<HTMLElement>('#sw-msg');
  if (!msg) return;
  msg.textContent = text;
  msg.style.background = type === 'success' ? '#ECFDF5' : '#FEF2F2';
  msg.style.color      = type === 'success' ? '#059669' : '#DC2626';
  msg.style.border     = `1px solid ${type === 'success' ? '#A7F3D0' : '#FECACA'}`;
  msg.hidden = false;
  setTimeout(() => { msg.hidden = true; }, 3500);
}

function renderStepBody(el: HTMLElement): void {
  switch (_step) {
    case 0: return renderCompanyStep(el);
    case 1: return void renderAccountTypeStep(el);
    case 2: return void renderCoaStep(el);
    case 3: return void renderItemGroupStep(el);
    case 4: return void renderItemStep(el);
    case 5: return void renderCostCentreStep(el);
    case 6: return void renderReviewStep(el);
  }
}

// ── Step 0: Company Setup ───────────────────────────────────────────────────

function renderCompanyStep(el: HTMLElement): void {
  const c = _config!;
  const body = el.querySelector<HTMLElement>('#sw-body')!;
  body.innerHTML = `
    <h3 style="margin:0 0 16px">Company Setup</h3>
    <div class="form-grid" style="margin-bottom:14px">
      <div class="field">
        <label>Company name <span style="color:red">*</span></label>
        <input id="sw-cc-name" type="text" required maxlength="150" value="${escAttr(c.company_name ?? '')}" />
      </div>
      <div class="field">
        <label>Fiscal year start (Nep) <span style="color:red">*</span></label>
        <input id="sw-cc-fy" data-bs-for="" data-bs-sep="/" type="text" required placeholder="YYYY/MM/DD" value="${escAttr(c.fiscal_year_start ?? '')}" />
      </div>
    </div>
    <div class="form-grid" style="margin-bottom:14px">
      <div class="field">
        <label>PAN / VAT no</label>
        <input id="sw-cc-pan" type="text" maxlength="30" value="${escAttr(c.pan_no ?? '')}" />
      </div>
      <div class="field">
        <label>Phone</label>
        <input id="sw-cc-phone" type="text" maxlength="30" value="${escAttr(c.phone ?? '')}" />
      </div>
    </div>
    <div class="field" style="margin-bottom:14px">
      <label>Address</label>
      <textarea id="sw-cc-address" rows="2" maxlength="300">${escHtml(c.address ?? '')}</textarea>
    </div>
    ${isTrading() ? `
    <div class="field" style="margin-bottom:6px">
      <label style="display:flex;align-items:center;gap:8px;cursor:pointer">
        <input id="sw-cc-track-stock" type="checkbox" ${c.track_stock !== false ? 'checked' : ''} />
        <span style="font-size:.875rem">Track stock quantity by default for new items</span>
      </label>
      <div style="font-size:.72rem;color:var(--muted);margin-top:4px;margin-left:26px">
        Just a default — any individual item can still be switched to "Hash / bucket" (no quantity ledger) later.
      </div>
    </div>` : ''}
    <div id="sw-cc-err" hidden style="color:#DC2626;font-size:.8rem;margin-top:10px;padding:6px 8px;background:#FEF2F2;border-radius:5px"></div>
  `;
}

async function saveCompanyStep(el: HTMLElement): Promise<boolean> {
  const nameIn = el.querySelector<HTMLInputElement>('#sw-cc-name')!;
  const fyIn   = el.querySelector<HTMLInputElement>('#sw-cc-fy')!;
  const panIn  = el.querySelector<HTMLInputElement>('#sw-cc-pan')!;
  const phIn   = el.querySelector<HTMLInputElement>('#sw-cc-phone')!;
  const addrIn = el.querySelector<HTMLTextAreaElement>('#sw-cc-address')!;
  const trackChk = el.querySelector<HTMLInputElement>('#sw-cc-track-stock');
  const errEl  = el.querySelector<HTMLElement>('#sw-cc-err')!;

  if (!nameIn.value.trim() || !fyIn.value.trim()) {
    errEl.textContent = 'Company name and fiscal year start are required.';
    errEl.hidden = false;
    return false;
  }

  try {
    const payload: CompanyConfig = {
      ..._config!,
      company_name: nameIn.value.trim(),
      fiscal_year_start: fyIn.value.trim(),
      pan_no: panIn.value.trim() || undefined,
      phone: phIn.value.trim() || undefined,
      address: addrIn.value.trim() || undefined,
      track_stock: trackChk ? trackChk.checked : _config!.track_stock,
    };
    await saveCompanyConfig(payload);
    _config = await getCompanyConfig();
    return true;
  } catch (err) {
    errEl.textContent = err instanceof Error ? err.message : 'Save failed';
    errEl.hidden = false;
    return false;
  }
}

// ── Step 1: Account Types ───────────────────────────────────────────────────

let _accTypes: AccType[] = [];

async function renderAccountTypeStep(el: HTMLElement): Promise<void> {
  const body = el.querySelector<HTMLElement>('#sw-body')!;
  body.innerHTML = `
    <h3 style="margin:0 0 6px">Account Types</h3>
    <p style="font-size:.8rem;color:var(--muted);margin:0 0 16px">
      Your starter chart of account types was created with the tenant. Review the tree below and add
      any group or posting type you need — you can always add more later from the Account Type screen.
    </p>
    <div style="display:flex;gap:16px;align-items:flex-start">
      <div style="flex:1;overflow-x:auto">
        <table class="data-table" style="font-size:.85rem">
          <thead><tr><th>Code / Description</th><th>Class</th><th style="text-align:center">Posting</th><th>Group</th></tr></thead>
          <tbody id="sw-at-body"><tr><td colspan="4" class="loading-msg">Loading…</td></tr></tbody>
        </table>
      </div>
      <div style="width:280px;flex-shrink:0;background:var(--surface);border:1px solid var(--border);border-radius:8px;padding:16px">
        <strong style="font-size:.9rem;display:block;margin-bottom:10px">Add Type</strong>
        <div class="field" style="margin-bottom:10px">
          <label style="font-size:.75rem">Code</label>
          <input id="sw-at-code" type="text" maxlength="20" placeholder="auto-suggested" style="text-transform:uppercase" />
        </div>
        <div class="field" style="margin-bottom:10px">
          <label style="font-size:.75rem">Description</label>
          <input id="sw-at-desc" type="text" maxlength="80" placeholder="e.g. Cash and Bank" />
        </div>
        <div class="field" style="margin-bottom:10px">
          <label style="font-size:.75rem">Parent</label>
          <select id="sw-at-parent"><option value="">(none — root level)</option></select>
        </div>
        <div class="field" style="margin-bottom:10px">
          <label style="font-size:.75rem">Account Group</label>
          <input id="sw-at-group" type="text" maxlength="20" placeholder="e.g. CASH, BANK" />
        </div>
        <label style="display:flex;align-items:center;gap:6px;margin-bottom:12px;cursor:pointer">
          <input id="sw-at-tran" type="checkbox" checked />
          <span style="font-size:.8rem">Posting level (accounts go under it)</span>
        </label>
        <div id="sw-at-err" hidden style="color:#DC2626;font-size:.75rem;margin-bottom:8px;padding:5px 7px;background:#FEF2F2;border-radius:5px"></div>
        <button id="sw-at-add" class="btn btn-primary" style="width:100%">+ Add</button>
      </div>
    </div>
  `;

  await loadAccountTypes(el);

  el.querySelector<HTMLSelectElement>('#sw-at-parent')?.addEventListener('change', async () => {
    const parent = el.querySelector<HTMLSelectElement>('#sw-at-parent')!.value || null;
    try {
      const code = await rpc<string>('next_type_code', { ...ctx(), p_parent: parent });
      el.querySelector<HTMLInputElement>('#sw-at-code')!.value = Array.isArray(code) ? code[0] : code;
    } catch { /* ignore */ }
  });
  el.querySelector('#sw-at-add')?.addEventListener('click', () => handleAddAccountType(el));
}

async function loadAccountTypes(el: HTMLElement): Promise<void> {
  try {
    const rows = await rpc<AccType[]>('list_account_types', { ...ctx(), p_status: 'all' });
    _accTypes = Array.isArray(rows) ? rows : [];
    renderAccountTypeTable(el);
    const sel = el.querySelector<HTMLSelectElement>('#sw-at-parent')!;
    sel.innerHTML = `<option value="">(none — root level)</option>` +
      _accTypes.map(t => `<option value="${escAttr(t.acc_type)}">${'  '.repeat(t.depth)}${escHtml(t.acc_type)} — ${escHtml(t.acc_type_desc)}</option>`).join('');
  } catch (err) {
    showMsg(el, `Load failed: ${err instanceof Error ? err.message : err}`, 'error');
  }
}

function renderAccountTypeTable(el: HTMLElement): void {
  const tbody = el.querySelector<HTMLElement>('#sw-at-body')!;
  if (!_accTypes.length) { tbody.innerHTML = `<tr><td colspan="4" class="loading-msg">No account types yet</td></tr>`; return; }
  tbody.innerHTML = _accTypes.map(r => `
    <tr style="${!r.active ? 'opacity:.55' : ''}">
      <td style="padding-left:${8 + r.depth * 16}px">
        <span style="font-family:monospace;font-size:.8rem;color:var(--muted)">${escHtml(r.acc_type)}</span>
        <span>${escHtml(r.acc_type_desc)}</span>
      </td>
      <td><span style="font-size:.75rem;font-weight:600;color:${CLASS_COLOR[r.acc_class] ?? '#78716C'}">${CLASS_LABEL[r.acc_class] ?? r.acc_class}</span></td>
      <td style="text-align:center">${r.tran_level ? '✓' : ''}</td>
      <td style="font-size:.78rem">${escHtml(r.acc_group ?? '')}</td>
    </tr>
  `).join('');
}

async function handleAddAccountType(el: HTMLElement): Promise<void> {
  const codeIn  = el.querySelector<HTMLInputElement>('#sw-at-code')!;
  const descIn  = el.querySelector<HTMLInputElement>('#sw-at-desc')!;
  const parentSel = el.querySelector<HTMLSelectElement>('#sw-at-parent')!;
  const groupIn = el.querySelector<HTMLInputElement>('#sw-at-group')!;
  const tranChk = el.querySelector<HTMLInputElement>('#sw-at-tran')!;
  const errEl   = el.querySelector<HTMLElement>('#sw-at-err')!;
  errEl.hidden = true;

  if (!codeIn.value.trim() || !descIn.value.trim()) {
    errEl.textContent = 'Code and Description are required.';
    errEl.hidden = false;
    return;
  }

  try {
    await rpc('save_account_type', {
      ...ctx(),
      p_acc_type:      codeIn.value.trim().toUpperCase(),
      p_acc_type_desc: descIn.value.trim(),
      p_parent:        parentSel.value || null,
      p_tran_level:    tranChk.checked,
      p_acc_group:     groupIn.value.trim().toUpperCase() || null,
      p_active:        true,
      p_orig_type:     null,
    });
    codeIn.value = ''; descIn.value = ''; groupIn.value = ''; parentSel.value = ''; tranChk.checked = true;
    showMsg(el, 'Account type added', 'success');
    await loadAccountTypes(el);
  } catch (err) {
    errEl.textContent = err instanceof Error ? err.message : 'Save failed';
    errEl.hidden = false;
  }
}

// ── Step 2: Chart of Accounts ────────────────────────────────────────────────

let _accounts: Acct[] = [];

async function renderCoaStep(el: HTMLElement): Promise<void> {
  if (!_accTypes.length) {
    try { _accTypes = await rpc<AccType[]>('list_account_types', { ...ctx(), p_status: 'all' }); } catch { /* ignore */ }
  }
  const body = el.querySelector<HTMLElement>('#sw-body')!;
  const postingTypes = _accTypes.filter(t => t.tran_level && t.active);
  body.innerHTML = `
    <h3 style="margin:0 0 6px">Chart of Accounts</h3>
    <p style="font-size:.8rem;color:var(--muted);margin:0 0 16px">
      A starter set of accounts came with the tenant. Add whichever accounts you'll actually use — you
      can rename or add more any time from the Accounts screen.
    </p>
    <div id="sw-gen-block" style="display:flex;align-items:center;gap:12px;background:var(--surface);border:1px solid var(--border);border-radius:8px;padding:12px 16px;margin-bottom:16px">
      <div style="flex:1">
        <strong style="font-size:.85rem;display:block">Generate accounts from Account Types</strong>
        <span style="font-size:.75rem;color:var(--muted)">
          Creates one account per posting-level Account Type that doesn't have one yet — the fastest way
          to get started. Names copy the type description; rename any of them afterward.
        </span>
      </div>
      <button id="sw-gen-btn" class="btn btn-primary" style="flex-shrink:0;white-space:nowrap">Generate Accounts</button>
    </div>
    <div style="display:flex;gap:16px;align-items:flex-start">
      <div style="flex:1;overflow-x:auto">
        <table class="data-table" style="font-size:.85rem">
          <thead><tr><th>Account No</th><th>Name</th><th>Type</th></tr></thead>
          <tbody id="sw-am-body"><tr><td colspan="3" class="loading-msg">Loading…</td></tr></tbody>
        </table>
      </div>
      <div style="width:280px;flex-shrink:0;background:var(--surface);border:1px solid var(--border);border-radius:8px;padding:16px">
        <strong style="font-size:.9rem;display:block;margin-bottom:10px">Add Account</strong>
        <div class="field" style="margin-bottom:10px">
          <label style="font-size:.75rem">Account Type</label>
          <select id="sw-am-type"><option value="">— select type —</option>
            ${postingTypes.map(t => `<option value="${escAttr(t.acc_type)}">${escHtml(t.acc_type)} — ${escHtml(t.acc_type_desc)}</option>`).join('')}
          </select>
        </div>
        <div class="field" style="margin-bottom:10px">
          <label style="font-size:.75rem">Account No</label>
          <input id="sw-am-no" type="text" maxlength="20" placeholder="auto-suggested" />
        </div>
        <div class="field" style="margin-bottom:10px">
          <label style="font-size:.75rem">Name</label>
          <input id="sw-am-name" type="text" maxlength="100" placeholder="e.g. Cash in Hand" />
        </div>
        <div id="sw-am-err" hidden style="color:#DC2626;font-size:.75rem;margin-bottom:8px;padding:5px 7px;background:#FEF2F2;border-radius:5px"></div>
        <button id="sw-am-add" class="btn btn-primary" style="width:100%">+ Add</button>
      </div>
    </div>
  `;

  await loadAccounts(el);

  el.querySelector<HTMLSelectElement>('#sw-am-type')?.addEventListener('change', async () => {
    const accType = el.querySelector<HTMLSelectElement>('#sw-am-type')!.value;
    if (!accType) return;
    try {
      const no = await rpc<string>('next_account_no', { ...ctx(), p_acc_type: accType });
      el.querySelector<HTMLInputElement>('#sw-am-no')!.value = Array.isArray(no) ? no[0] : no;
    } catch { /* ignore */ }
  });
  el.querySelector('#sw-am-add')?.addEventListener('click', () => handleAddAccount(el));
  el.querySelector('#sw-gen-btn')?.addEventListener('click', () => handleGenerateAccounts(el));
}

async function handleGenerateAccounts(el: HTMLElement): Promise<void> {
  const btn = el.querySelector<HTMLButtonElement>('#sw-gen-btn')!;
  btn.disabled = true;
  btn.textContent = 'Generating…';
  try {
    const result = await rpc<{ created_count: number; skipped_count: number; message: string }>(
      'generate_coa_from_types', { ...ctx() }
    );
    const r = Array.isArray(result) ? result[0] : result;
    showMsg(el, r?.message ?? 'Done', 'success');
    await loadAccounts(el);
  } catch (err) {
    showMsg(el, `Generate failed: ${err instanceof Error ? err.message : err}`, 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Generate Accounts';
  }
}

async function loadAccounts(el: HTMLElement): Promise<void> {
  try {
    const rows = await rpc<Acct[]>('list_accounts', { ...ctx(), p_status: 'all', p_acc_type: null, p_term: null });
    _accounts = Array.isArray(rows) ? rows : [];
    renderAccountTable(el);
  } catch (err) {
    showMsg(el, `Load failed: ${err instanceof Error ? err.message : err}`, 'error');
  }
}

function renderAccountTable(el: HTMLElement): void {
  const tbody = el.querySelector<HTMLElement>('#sw-am-body')!;
  if (!_accounts.length) { tbody.innerHTML = `<tr><td colspan="3" class="loading-msg">No accounts yet</td></tr>`; return; }
  tbody.innerHTML = _accounts.map(a => `
    <tr style="${!a.active ? 'opacity:.55' : ''}">
      <td style="font-family:monospace;font-size:.82rem">${escHtml(a.account_no)}</td>
      <td>${escHtml(a.name)}</td>
      <td style="font-family:monospace;font-size:.78rem;color:var(--muted)">${escHtml(a.acc_type)}</td>
    </tr>
  `).join('');
}

async function handleAddAccount(el: HTMLElement): Promise<void> {
  const typeSel = el.querySelector<HTMLSelectElement>('#sw-am-type')!;
  const noIn    = el.querySelector<HTMLInputElement>('#sw-am-no')!;
  const nameIn  = el.querySelector<HTMLInputElement>('#sw-am-name')!;
  const errEl   = el.querySelector<HTMLElement>('#sw-am-err')!;
  errEl.hidden = true;

  if (!typeSel.value || !noIn.value.trim() || !nameIn.value.trim()) {
    errEl.textContent = 'Account Type, Account No and Name are required.';
    errEl.hidden = false;
    return;
  }

  try {
    await rpc('save_account', {
      ...ctx(),
      p_account_no: noIn.value.trim(),
      p_name:       nameIn.value.trim(),
      p_acc_type:   typeSel.value,
      p_party_type: null,
      p_open_balance: null,
      p_open_date:    null,
      p_requires_party: false,
      p_ask_description: false,
      p_active: true,
    });
    noIn.value = ''; nameIn.value = '';
    showMsg(el, 'Account added', 'success');
    await loadAccounts(el);
  } catch (err) {
    errEl.textContent = err instanceof Error ? err.message : 'Save failed';
    errEl.hidden = false;
  }
}

// ── Step 3: Item Groups (trading only) ──────────────────────────────────────

let _itemGroups: ItemGroup[] = [];

async function renderItemGroupStep(el: HTMLElement): Promise<void> {
  const body = el.querySelector<HTMLElement>('#sw-body')!;
  body.innerHTML = `
    <h3 style="margin:0 0 6px">Item Groups</h3>
    <p style="font-size:.8rem;color:var(--muted);margin:0 0 16px">
      Optional — group items (e.g. Medicines, Groceries) for reporting. Skip if you don't need groups yet.
    </p>
    <div style="display:flex;gap:16px;align-items:flex-start">
      <div style="flex:1;overflow-x:auto">
        <table class="data-table" style="font-size:.85rem">
          <thead><tr><th>Code</th><th>Name</th><th>Parent</th></tr></thead>
          <tbody id="sw-ig-body"><tr><td colspan="3" class="loading-msg">Loading…</td></tr></tbody>
        </table>
      </div>
      <div style="width:280px;flex-shrink:0;background:var(--surface);border:1px solid var(--border);border-radius:8px;padding:16px">
        <strong style="font-size:.9rem;display:block;margin-bottom:10px">Add Group</strong>
        <div class="field" style="margin-bottom:10px">
          <label style="font-size:.75rem">Code</label>
          <input id="sw-ig-code" type="text" maxlength="20" placeholder="e.g. MED" style="text-transform:uppercase" />
        </div>
        <div class="field" style="margin-bottom:10px">
          <label style="font-size:.75rem">Name</label>
          <input id="sw-ig-name" type="text" maxlength="80" placeholder="e.g. Groceries" />
        </div>
        <div class="field" style="margin-bottom:10px">
          <label style="font-size:.75rem">Parent (optional)</label>
          <select id="sw-ig-parent"><option value="">— none (top level) —</option></select>
        </div>
        <div id="sw-ig-err" hidden style="color:#DC2626;font-size:.75rem;margin-bottom:8px;padding:5px 7px;background:#FEF2F2;border-radius:5px"></div>
        <button id="sw-ig-add" class="btn btn-primary" style="width:100%">+ Add</button>
      </div>
    </div>
  `;

  await loadItemGroups(el);
  el.querySelector('#sw-ig-add')?.addEventListener('click', () => handleAddItemGroup(el));
}

async function loadItemGroups(el: HTMLElement): Promise<void> {
  try {
    const rows = await rpc<ItemGroup[]>('item_group_list', { ...ctx(), p_include_inactive: true });
    _itemGroups = Array.isArray(rows) ? rows : [];
    renderItemGroupTable(el);
    const sel = el.querySelector<HTMLSelectElement>('#sw-ig-parent')!;
    sel.innerHTML = `<option value="">— none (top level) —</option>` +
      _itemGroups.map(g => `<option value="${escAttr(g.code)}">${escHtml(g.code)} — ${escHtml(g.name)}</option>`).join('');
  } catch (err) {
    showMsg(el, `Load failed: ${err instanceof Error ? err.message : err}`, 'error');
  }
}

function renderItemGroupTable(el: HTMLElement): void {
  const tbody = el.querySelector<HTMLElement>('#sw-ig-body')!;
  if (!_itemGroups.length) { tbody.innerHTML = `<tr><td colspan="3" class="loading-msg">No item groups yet</td></tr>`; return; }
  tbody.innerHTML = _itemGroups.map(g => `
    <tr style="${!g.active ? 'opacity:.55' : ''}">
      <td style="font-family:monospace;font-weight:600;font-size:.85rem">${escHtml(g.code)}</td>
      <td>${escHtml(g.name)}</td>
      <td style="font-size:.78rem;color:var(--muted)">${escHtml(g.parent_name ?? '—')}</td>
    </tr>
  `).join('');
}

async function handleAddItemGroup(el: HTMLElement): Promise<void> {
  const codeIn = el.querySelector<HTMLInputElement>('#sw-ig-code')!;
  const nameIn = el.querySelector<HTMLInputElement>('#sw-ig-name')!;
  const parentSel = el.querySelector<HTMLSelectElement>('#sw-ig-parent')!;
  const errEl  = el.querySelector<HTMLElement>('#sw-ig-err')!;
  errEl.hidden = true;

  if (!codeIn.value.trim() || !nameIn.value.trim()) {
    errEl.textContent = 'Code and Name are required.';
    errEl.hidden = false;
    return;
  }

  try {
    await rpc('item_group_save', {
      ...ctx(),
      p_code: codeIn.value.trim().toUpperCase(),
      p_name: nameIn.value.trim(),
      p_parent_code: parentSel.value || null,
      p_active: true,
      p_orig_code: null,
    });
    codeIn.value = ''; nameIn.value = ''; parentSel.value = '';
    showMsg(el, 'Item group added', 'success');
    await loadItemGroups(el);
  } catch (err) {
    errEl.textContent = err instanceof Error ? err.message : 'Save failed';
    errEl.hidden = false;
  }
}

// ── Step 4: Items ────────────────────────────────────────────────────────────

let _items: Item[] = [];

async function renderItemStep(el: HTMLElement): Promise<void> {
  if (!_itemGroups.length) {
    try { _itemGroups = await rpc<ItemGroup[]>('item_group_list', { ...ctx(), p_include_inactive: true }); } catch { /* ignore */ }
  }
  const body = el.querySelector<HTMLElement>('#sw-body')!;
  body.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:baseline;margin-bottom:6px">
      <h3 style="margin:0">Items</h3>
      <button id="sw-im-import" class="btn btn-secondary" style="font-size:.8rem">Import from CSV</button>
    </div>
    <p style="font-size:.8rem;color:var(--muted);margin:0 0 16px">
      Optional — add a few items now to get going, or skip and use Import / the Items screen later for a
      larger catalog.
    </p>
    <div style="display:flex;gap:16px;align-items:flex-start">
      <div style="flex:1;overflow-x:auto">
        <table class="data-table" style="font-size:.85rem">
          <thead><tr><th>Code</th><th>Name</th><th>Group</th><th style="text-align:right">Rate</th></tr></thead>
          <tbody id="sw-im-body"><tr><td colspan="4" class="loading-msg">Loading…</td></tr></tbody>
        </table>
      </div>
      <div style="width:280px;flex-shrink:0;background:var(--surface);border:1px solid var(--border);border-radius:8px;padding:16px">
        <strong style="font-size:.9rem;display:block;margin-bottom:10px">Add Item</strong>
        <div class="field" style="margin-bottom:10px">
          <label style="font-size:.75rem">Code</label>
          <input id="sw-im-code" type="text" maxlength="30" placeholder="e.g. ITM001" />
        </div>
        <div class="field" style="margin-bottom:10px">
          <label style="font-size:.75rem">Name</label>
          <input id="sw-im-name" type="text" maxlength="120" placeholder="e.g. Rara Noodle" />
        </div>
        <div class="field" style="margin-bottom:10px">
          <label style="font-size:.75rem">Group</label>
          <select id="sw-im-group"><option value="">— none —</option>
            ${_itemGroups.filter(g => g.active).map(g => `<option value="${escAttr(g.code)}">${escHtml(g.code)} — ${escHtml(g.name)}</option>`).join('')}
          </select>
        </div>
        <div class="field" style="margin-bottom:10px">
          <label style="font-size:.75rem">Default Rate</label>
          <input id="sw-im-rate" type="number" min="0" step="0.01" value="0" />
        </div>
        <div id="sw-im-err" hidden style="color:#DC2626;font-size:.75rem;margin-bottom:8px;padding:5px 7px;background:#FEF2F2;border-radius:5px"></div>
        <button id="sw-im-add" class="btn btn-primary" style="width:100%">+ Add</button>
      </div>
    </div>
  `;

  await loadItems(el);
  el.querySelector('#sw-im-add')?.addEventListener('click', () => handleAddItem(el));
  el.querySelector('#sw-im-import')?.addEventListener('click', () => openImportWizard(itemsImportConfig, () => loadItems(el)));
}

async function loadItems(el: HTMLElement): Promise<void> {
  try {
    const rows = await rpc<Item[]>('item_list', { ...ctx(), p_include_inactive: true });
    _items = Array.isArray(rows) ? rows : [];
    renderItemTable(el);
  } catch (err) {
    showMsg(el, `Load failed: ${err instanceof Error ? err.message : err}`, 'error');
  }
}

function renderItemTable(el: HTMLElement): void {
  const tbody = el.querySelector<HTMLElement>('#sw-im-body')!;
  if (!_items.length) { tbody.innerHTML = `<tr><td colspan="4" class="loading-msg">No items yet</td></tr>`; return; }
  tbody.innerHTML = _items.map(i => `
    <tr style="${!i.active ? 'opacity:.55' : ''}">
      <td style="font-family:monospace;font-weight:600;font-size:.85rem">${escHtml(i.item_code)}</td>
      <td>${escHtml(i.item_name)}</td>
      <td style="font-size:.78rem;color:var(--muted)">${escHtml(i.item_group_name ?? '—')}</td>
      <td style="text-align:right;font-family:monospace">${i.default_rate.toFixed(2)}</td>
    </tr>
  `).join('');
}

async function handleAddItem(el: HTMLElement): Promise<void> {
  const codeIn  = el.querySelector<HTMLInputElement>('#sw-im-code')!;
  const nameIn  = el.querySelector<HTMLInputElement>('#sw-im-name')!;
  const groupSel = el.querySelector<HTMLSelectElement>('#sw-im-group')!;
  const rateIn  = el.querySelector<HTMLInputElement>('#sw-im-rate')!;
  const errEl   = el.querySelector<HTMLElement>('#sw-im-err')!;
  errEl.hidden = true;

  if (!codeIn.value.trim() || !nameIn.value.trim()) {
    errEl.textContent = 'Code and Name are required.';
    errEl.hidden = false;
    return;
  }

  try {
    await rpc('item_save', {
      ...ctx(),
      p_item_code:  codeIn.value.trim(),
      p_item_name:  nameIn.value.trim(),
      p_unit:       null,
      p_sales_account_no: null,
      p_purchase_account_no: null,
      p_default_rate: parseFloat(rateIn.value) || 0,
      p_taxable: true,
      p_active: true,
      p_tracking_mode: (_config?.track_stock === false) ? 'NONE' : 'QTY',
      p_item_group_code: groupSel.value || null,
      p_orig_code: null,
    });
    codeIn.value = ''; nameIn.value = ''; rateIn.value = '0'; groupSel.value = '';
    showMsg(el, 'Item added', 'success');
    await loadItems(el);
  } catch (err) {
    errEl.textContent = err instanceof Error ? err.message : 'Save failed';
    errEl.hidden = false;
  }
}

// ── Step 5: Cost Centres ─────────────────────────────────────────────────────

let _costCentres: CostCentre[] = [];

async function renderCostCentreStep(el: HTMLElement): Promise<void> {
  const body = el.querySelector<HTMLElement>('#sw-body')!;
  body.innerHTML = `
    <h3 style="margin:0 0 6px">Cost Centres</h3>
    <p style="font-size:.8rem;color:var(--muted);margin:0 0 16px">
      Optional — use these to split vouchers by branch, department or project. Skip if you don't need them.
    </p>
    <div style="display:flex;gap:16px;align-items:flex-start">
      <div style="flex:1;overflow-x:auto">
        <table class="data-table" style="font-size:.85rem">
          <thead><tr><th>Code</th><th>Name</th></tr></thead>
          <tbody id="sw-cc2-body"><tr><td colspan="2" class="loading-msg">Loading…</td></tr></tbody>
        </table>
      </div>
      <div style="width:280px;flex-shrink:0;background:var(--surface);border:1px solid var(--border);border-radius:8px;padding:16px">
        <strong style="font-size:.9rem;display:block;margin-bottom:10px">Add Cost Centre</strong>
        <div class="field" style="margin-bottom:10px">
          <label style="font-size:.75rem">Code</label>
          <input id="sw-cc2-code" type="text" maxlength="20" placeholder="e.g. HQ" style="text-transform:uppercase" />
        </div>
        <div class="field" style="margin-bottom:10px">
          <label style="font-size:.75rem">Name</label>
          <input id="sw-cc2-name" type="text" maxlength="80" placeholder="e.g. Head Office" />
        </div>
        <div id="sw-cc2-err" hidden style="color:#DC2626;font-size:.75rem;margin-bottom:8px;padding:5px 7px;background:#FEF2F2;border-radius:5px"></div>
        <button id="sw-cc2-add" class="btn btn-primary" style="width:100%">+ Add</button>
      </div>
    </div>
  `;

  await loadCostCentres(el);
  el.querySelector('#sw-cc2-add')?.addEventListener('click', () => handleAddCostCentre(el));
}

async function loadCostCentres(el: HTMLElement): Promise<void> {
  try {
    const rows = await rpc<CostCentre[]>('cc_list', { ...ctx(), p_include_inactive: true });
    _costCentres = Array.isArray(rows) ? rows : [];
    renderCostCentreTable(el);
  } catch (err) {
    showMsg(el, `Load failed: ${err instanceof Error ? err.message : err}`, 'error');
  }
}

function renderCostCentreTable(el: HTMLElement): void {
  const tbody = el.querySelector<HTMLElement>('#sw-cc2-body')!;
  if (!_costCentres.length) { tbody.innerHTML = `<tr><td colspan="2" class="loading-msg">No cost centres yet</td></tr>`; return; }
  tbody.innerHTML = _costCentres.map(c => `
    <tr style="${!c.active ? 'opacity:.55' : ''}">
      <td style="font-family:monospace;font-weight:600;font-size:.85rem">${escHtml(c.code)}</td>
      <td>${escHtml(c.name)}</td>
    </tr>
  `).join('');
}

async function handleAddCostCentre(el: HTMLElement): Promise<void> {
  const codeIn = el.querySelector<HTMLInputElement>('#sw-cc2-code')!;
  const nameIn = el.querySelector<HTMLInputElement>('#sw-cc2-name')!;
  const errEl  = el.querySelector<HTMLElement>('#sw-cc2-err')!;
  errEl.hidden = true;

  if (!codeIn.value.trim() || !nameIn.value.trim()) {
    errEl.textContent = 'Code and Name are required.';
    errEl.hidden = false;
    return;
  }

  try {
    await rpc('cc_save', { ...ctx(), p_code: codeIn.value.trim().toUpperCase(), p_name: nameIn.value.trim(), p_active: true });
    codeIn.value = ''; nameIn.value = '';
    showMsg(el, 'Cost centre added', 'success');
    await loadCostCentres(el);
  } catch (err) {
    errEl.textContent = err instanceof Error ? err.message : 'Save failed';
    errEl.hidden = false;
  }
}

// ── Step 6: Review & Finish ──────────────────────────────────────────────────

async function renderReviewStep(el: HTMLElement): Promise<void> {
  try {
    const [types, accs, groups, items, ccs] = await Promise.all([
      rpc<AccType[]>('list_account_types', { ...ctx(), p_status: 'all' }),
      rpc<Acct[]>('list_accounts', { ...ctx(), p_status: 'all', p_acc_type: null, p_term: null }),
      rpc<ItemGroup[]>('item_group_list', { ...ctx(), p_include_inactive: true }),
      rpc<Item[]>('item_list', { ...ctx(), p_include_inactive: true }),
      rpc<CostCentre[]>('cc_list', { ...ctx(), p_include_inactive: true }),
    ]);
    _accTypes    = Array.isArray(types)  ? types  : [];
    _accounts    = Array.isArray(accs)   ? accs   : [];
    _itemGroups  = Array.isArray(groups) ? groups : [];
    _items       = Array.isArray(items)  ? items  : [];
    _costCentres = Array.isArray(ccs)    ? ccs    : [];
  } catch { /* fall back to whatever was already loaded from earlier steps */ }

  const body = el.querySelector<HTMLElement>('#sw-body')!;
  const isDone = !!_config?.setup_completed_at;

  body.innerHTML = `
    <h3 style="margin:0 0 16px">Review &amp; Finish</h3>
    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:10px;margin-bottom:20px">
      ${statTile('Account Types', _accTypes.length)}
      ${statTile('Accounts', _accounts.length)}
      ${isTrading() ? statTile('Item Groups', _itemGroups.length) : ''}
      ${statTile('Items', _items.length)}
      ${statTile('Cost Centres', _costCentres.length)}
    </div>

    ${isDone ? `
      <div style="padding:10px 12px;background:#ECFDF5;border:1px solid #A7F3D0;border-radius:6px;color:#059669;font-size:.85rem;margin-bottom:20px">
        Setup was completed on ${escHtml(_config!.setup_completed_at!.slice(0, 10))}. You can still add more
        accounts, items, etc. from their own screens at any time.
      </div>
    ` : `
      <button id="sw-finish" class="btn btn-primary" style="margin-bottom:20px">Finish Setup</button>
    `}

    <div class="card" style="margin-top:4px">
      <h3 style="margin:0 0 8px">Sample Data</h3>
      <div style="font-size:.8rem;color:var(--muted);margin-bottom:14px">
        First-time setup seeded one sample Item and two sample Parties so you could practice a Bill or
        Voucher right away. Once you're done practicing — and have voided/deleted any practice
        transactions — use this to remove them before entering real data.
      </div>
      <div id="sw-sd-msg" hidden style="font-size:.82rem;margin-bottom:12px;padding:8px 10px;border-radius:6px"></div>
      <button id="sw-clear-sample" class="btn btn-secondary">Clear Sample Data</button>
    </div>

    ${!isDone ? `
    <div class="card" style="margin-top:16px;border-color:#FDE68A">
      <h3 style="margin:0 0 8px;color:#92400E">Start Over</h3>
      <div style="font-size:.8rem;color:var(--muted);margin-bottom:14px">
        Removes whatever this wizard created — Account Types, Accounts, Item Groups, Items and Cost
        Centres — as long as nothing has been posted against them yet. Anything already in use is left
        alone and listed so you can deal with it first. This cannot be undone.
      </div>
      <div id="sw-reset-msg" hidden style="font-size:.82rem;margin-bottom:12px;padding:8px 10px;border-radius:6px"></div>
      <button id="sw-start-over" class="btn btn-danger">Start Over</button>
    </div>` : ''}
  `;

  el.querySelector('#sw-finish')?.addEventListener('click', () => handleFinish(el));
  el.querySelector('#sw-clear-sample')?.addEventListener('click', () => handleClearSample(el));
  el.querySelector('#sw-start-over')?.addEventListener('click', () => handleStartOver(el));
}

function statTile(label: string, count: number): string {
  return `<div style="background:var(--surface);border:1px solid var(--border);border-radius:8px;padding:12px;text-align:center">
    <div style="font-size:1.4rem;font-weight:700">${count}</div>
    <div style="font-size:.72rem;color:var(--muted)">${escHtml(label)}</div>
  </div>`;
}

async function handleFinish(el: HTMLElement): Promise<void> {
  const btn = el.querySelector<HTMLButtonElement>('#sw-finish');
  if (btn) { btn.disabled = true; btn.textContent = 'Finishing…'; }
  try {
    await finishWizard();
    _config = await getCompanyConfig();
    _completed.add(6);
    showMsg(el, 'Setup completed.', 'success');
    render(el);
  } catch (err) {
    showMsg(el, err instanceof Error ? err.message : 'Finish failed', 'error');
    if (btn) { btn.disabled = false; btn.textContent = 'Finish Setup'; }
  }
}

async function handleClearSample(el: HTMLElement): Promise<void> {
  const btn = el.querySelector<HTMLButtonElement>('#sw-clear-sample')!;
  const msg = el.querySelector<HTMLElement>('#sw-sd-msg')!;
  btn.disabled = true; btn.textContent = 'Clearing…';
  msg.hidden = true;
  try {
    const result = await clearSampleData();
    const blocked = /still in use/i.test(result.message);
    msg.textContent = result.message;
    msg.style.background = blocked ? '#FFFBEB' : '#ECFDF5';
    msg.style.color      = blocked ? '#92400E' : '#059669';
    msg.style.border      = `1px solid ${blocked ? '#FDE68A' : '#A7F3D0'}`;
    msg.hidden = false;
  } catch (err) {
    msg.textContent = err instanceof Error ? err.message : String(err);
    msg.style.background = '#FEF2F2'; msg.style.color = '#DC2626'; msg.style.border = '1px solid #FECACA';
    msg.hidden = false;
  } finally {
    btn.disabled = false; btn.textContent = 'Clear Sample Data';
  }
}

async function handleStartOver(el: HTMLElement): Promise<void> {
  if (!confirm('Start Over will delete every Account Type, Account, Item Group, Item and Cost Centre this wizard created (as long as nothing has been posted against them). This cannot be undone. Continue?')) return;
  const btn = el.querySelector<HTMLButtonElement>('#sw-start-over')!;
  const msg = el.querySelector<HTMLElement>('#sw-reset-msg')!;
  btn.disabled = true; btn.textContent = 'Working…';
  msg.hidden = true;
  try {
    const result = await resetWizard();
    msg.textContent = result.message;
    msg.style.background = '#ECFDF5'; msg.style.color = '#059669'; msg.style.border = '1px solid #A7F3D0';
    msg.hidden = false;
    _completed = new Set();
    _step = 0;
    await persistProgress();
    _accTypes = []; _accounts = []; _itemGroups = []; _items = []; _costCentres = [];
    render(el);
  } catch (err) {
    msg.textContent = err instanceof Error ? err.message : String(err);
    msg.style.background = '#FEF2F2'; msg.style.color = '#DC2626'; msg.style.border = '1px solid #FECACA';
    msg.hidden = false;
    btn.disabled = false; btn.textContent = 'Start Over';
  }
}
