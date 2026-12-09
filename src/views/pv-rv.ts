/**
 * pv-rv.ts — Payment Voucher (PV) and Receipt Voucher (RV) entry.
 *
 * Both views share one buildView() implementation driven by a VConfig.
 *
 * Header  : Party (Pay To / Received From), Mode, Cash/Bank A/c, Ref, Date BS/AD, Narration
 * Lines   : JV-style table
 *   • Row 0 (locked account)  : party's control account  ← user enters Dr (PV) or Cr (RV)
 *   • Middle rows             : free-form like JV
 *   • Last row (locked+computed): cash/bank account      ← amount auto-computed to balance
 *
 * Bank-line formula (works for both modes):
 *   net = Σ(non-bank Dr) − Σ(non-bank Cr)
 *   bankLine.credit = max(0,  net)   → PV: money going out
 *   bankLine.debit  = max(0, −net)   → RV: money coming in
 *
 * Saves via existing save_voucher RPC with tran_type = 'PV' | 'RV'.
 *
 * 9 Dec 2026 cleanup:
 *   • Party is optional — leave it blank to pay an expense (telephone, utilities…)
 *     straight from the lines. When a party is picked, its control account is
 *     used automatically and the party's outstanding balance is shown.
 *   • The party line takes only the side that applies (PV: Debit, RV: Credit).
 *   • Account lists on the lines leave out control accounts (use the party box).
 *   • Cash / Bank / Digital account list follows the chosen mode
 *     (purpose tag CASH / BANK / DIGITAL, falling back to BANK_CASH).
 *   • Cheque No shows for Bank, Transaction ID for Digital, nothing for Cash.
 *
 * Usage (main.ts):
 *   'payment-voucher': () => import('./views/pv-rv').then(m => ({ init: m.initPV }))
 *   'receipt-voucher': () => import('./views/pv-rv').then(m => ({ init: m.initRV }))
 */

import { rpc }        from '../lib/rpc';
import { ctx }        from '../lib/session';
import { lookupData } from '../services/lookup';
import { bsToIso } from '../lib/bs-calendar';
import { todayIso, toBS, fmt, escHtml, escAttr, q } from '../lib/ui-helpers';

// ── Config ─────────────────────────────────────────────────────────────────────

interface VConfig {
  p:          string;    // DOM id prefix: 'pv' | 'rv'
  title:      string;
  tranType:   'PV' | 'RV';
  partyLabel: string;    // 'Pay To' | 'Received From'
  bankLabel:  string;    // 'Paid From' | 'Received In'
  partySide:  'debit' | 'credit';   // the side the party line takes
  modeLabel:  string;    // 'Payment Mode' | 'Receipt Mode'
  route:      string;    // '#payment-voucher' | '#receipt-voucher'
}

const PV_CFG: VConfig = {
  p: 'pv', title: 'Payment Voucher', tranType: 'PV',
  partyLabel: 'Pay To', modeLabel: 'Payment Mode', route: '#payment-voucher',
  bankLabel: 'Paid From', partySide: 'debit',
};
const RV_CFG: VConfig = {
  p: 'rv', title: 'Receipt Voucher', tranType: 'RV',
  partyLabel: 'Received From', modeLabel: 'Receipt Mode', route: '#receipt-voucher',
  bankLabel: 'Received In', partySide: 'credit',
};

export const initPV = (el: HTMLElement) => buildView(el, PV_CFG);
export const initRV = (el: HTMLElement) => buildView(el, RV_CFG);

// ── Types ──────────────────────────────────────────────────────────────────────

const MODES = ['Cash', 'Bank', 'Digital'];
const LBL   = `font-weight:700;font-size:.875rem;color:var(--text);white-space:nowrap;padding-right:4px`;

interface CcRow { code: string; name: string; }

interface LineState {
  uid:              number;
  account_no:       string;
  account_name:     string;
  requires_party:   boolean;
  party_type:       string;
  party_code:       string;
  party_name:       string;
  description:      string;
  debit:            number;
  credit:           number;
  cost_centre_code: string;
  locked:           boolean;
}

let _uid = 0;

function makeLine(locked = false): LineState {
  return {
    uid: ++_uid, account_no: '', account_name: '',
    requires_party: false, party_type: '', party_code: '', party_name: '',
    description: '', debit: 0, credit: 0, cost_centre_code: '', locked,
  };
}

// ── Main builder ───────────────────────────────────────────────────────────────

async function buildView(el: HTMLElement, cfg: VConfig): Promise<void> {
  _uid = 0;

  const { p } = cfg;

  // ── State ──────────────────────────────────────────────────────────────────
  let partyLine: LineState = makeLine(true);
  let midLines:  LineState[] = [makeLine()];   // one blank line ready for an expense
  let bankLine:  LineState   = makeLine(true);
  let ccRows:    CcRow[]     = [];
  let saving                 = false;
  // Last-fetched rows per mid-line, keyed by line.uid — lets blur-commit accept
  // an exact typed match without a click, mirroring attachLookup's onBlur.
  const _acctRowsByUid:  Map<number, { value: string; label: string; req: boolean; ptype: string }[]> = new Map();
  const _partyRowsByUid: Map<number, { value: string; label: string }[]> = new Map();

  // ── Shell HTML ─────────────────────────────────────────────────────────────
  el.innerHTML = `
    <div class="page-header">
      <span class="page-title">${cfg.title}</span>
      <a href="#voucher-list" class="btn btn-secondary" style="font-size:.85rem">← Back</a>
    </div>

    <div id="${p}-alert" hidden
      style="padding:10px 16px;border-radius:6px;margin-bottom:14px;
             font-size:.85rem;border:1px solid transparent"></div>

    <div class="card" style="padding:20px 24px">

      <!-- ── Header: 4-column grid, same pattern as voucher-form ── -->
      <div style="display:grid;grid-template-columns:max-content 1fr max-content 1fr;
                  gap:10px 20px;align-items:start;margin-bottom:18px">

        <!-- Row 1: Party | Date BS -->
        <label style="${LBL}">${cfg.partyLabel}</label>
        <div>
          <div style="position:relative">
            <input id="${p}-party-in" type="text" placeholder="Party (leave blank for expenses)"
              style="width:100%;box-sizing:border-box" />
            <div id="${p}-party-drop" hidden
              style="position:absolute;top:100%;left:0;right:0;z-index:200;
                     background:var(--surface);border:1px solid var(--border);border-radius:5px;
                     box-shadow:0 4px 14px rgba(0,0,0,.14);max-height:220px;overflow-y:auto"></div>
          </div>
          <div id="${p}-party-name"
            style="font-size:.72rem;color:var(--muted);margin-top:3px;min-height:14px"></div>
        </div>

        <label style="${LBL}">Date BS <span style="color:red">*</span></label>
        <input id="${p}-date-nep" data-bs-for="${p}-date" data-bs-click type="text" placeholder="YYYY-MM-DD"
            style="width:100%;box-sizing:border-box" />

        <!-- Row 2: Mode | Date AD -->
        <label style="${LBL}">${cfg.modeLabel} <span style="color:red">*</span></label>
        <select id="${p}-mode" class="at-select" style="width:100%">
          <option value="">-- select --</option>
          ${MODES.map(m => `<option>${m}</option>`).join('')}
        </select>

        <label style="${LBL}">Date AD <span style="color:red">*</span></label>
        <input id="${p}-date" type="date" value="${todayIso()}" />

        <!-- Row 3: Cash/Bank A/c | Ref No -->
        <label id="${p}-bank-lbl" style="${LBL}">Cash / Bank A/c <span style="color:red">*</span></label>
        <div>
          <div style="position:relative">
            <input id="${p}-bank-in" type="text" placeholder="Type account, then select from the list"
              style="width:100%;box-sizing:border-box" />
            <div id="${p}-bank-drop" hidden
              style="position:absolute;top:100%;left:0;right:0;z-index:200;
                     background:var(--surface);border:1px solid var(--border);border-radius:5px;
                     box-shadow:0 4px 14px rgba(0,0,0,.14);max-height:200px;overflow-y:auto"></div>
          </div>
          <div id="${p}-bank-name"
            style="font-size:.72rem;color:var(--muted);margin-top:3px;min-height:14px"></div>
        </div>

        <label id="${p}-ref-lbl" style="${LBL}">Cheque No</label>
        <input id="${p}-ref" type="text" placeholder="optional" />

      </div>

      <!-- Narration -->
      <div class="field" style="margin-bottom:20px">
        <label style="${LBL}">Narration</label>
        <input id="${p}-narration" type="text"
          placeholder="Enter narration / description" style="margin-top:6px" />
      </div>

      <!-- Lines table -->
      <div id="${p}-lines-wrap" style="overflow-x:auto;margin-bottom:0"></div>

      <!-- Add Line + Balance indicator -->
      <div style="display:flex;justify-content:space-between;align-items:center;
                  padding:8px 0;margin-bottom:20px;border-top:1px solid var(--border)">
        <button id="${p}-add-line" class="btn btn-secondary" style="font-size:.85rem">+ Add Line</button>
        <div id="${p}-balance"
          style="font-family:monospace;font-weight:700;font-size:1rem;letter-spacing:.01em"></div>
      </div>

      <!-- Footer note -->
      <div class="field" style="margin-bottom:24px">
        <label style="${LBL}">Footer Note</label>
        <textarea id="${p}-footer-note" rows="2" placeholder="Prepared by / remarks"
          style="resize:vertical;width:100%;box-sizing:border-box;margin-top:6px;
                 border:1px solid var(--border);border-radius:5px;
                 padding:8px 10px;font-size:.875rem;
                 background:var(--surface);color:var(--text)"></textarea>
      </div>

      <!-- Actions -->
      <div style="display:flex;gap:8px">
        <button id="${p}-save"  class="btn btn-primary">Save</button>
        <button id="${p}-print" class="btn btn-secondary">Print</button>
        <button id="${p}-new"   class="btn btn-secondary">New / Clear</button>
        <a href="#voucher-list" class="btn btn-secondary">Cancel</a>
      </div>
    </div>
  `;

  // ── DOM refs ───────────────────────────────────────────────────────────────
  const nepInput   = q<HTMLInputElement>(el, `#${p}-date-nep`);
  const adInput    = q<HTMLInputElement>(el, `#${p}-date`);
  const modeEl     = q<HTMLSelectElement>(el,`#${p}-mode`);
  const bankLblEl  = q<HTMLElement>(el,      `#${p}-bank-lbl`);
  const refLblEl   = q<HTMLElement>(el,      `#${p}-ref-lbl`);
  const refEl      = q<HTMLInputElement>(el, `#${p}-ref`);
  const bankInEl   = q<HTMLInputElement>(el, `#${p}-bank-in`);
  const bankDropEl = q<HTMLElement>(el,      `#${p}-bank-drop`);
  const bankNameEl = q<HTMLElement>(el,      `#${p}-bank-name`);
  const partyInEl  = q<HTMLInputElement>(el, `#${p}-party-in`);
  const partyDropEl= q<HTMLElement>(el,      `#${p}-party-drop`);
  const partyNameEl= q<HTMLElement>(el,      `#${p}-party-name`);

  // ── BS Calendar ────────────────────────────────────────────────────────────
  nepInput.value = toBS(adInput.value || todayIso());

  nepInput.addEventListener('change', () => {
    const raw = nepInput.value.trim().replace(/-/g, '/');
    const iso = bsToIso(raw);
    if (iso) { adInput.value = iso; nepInput.value = raw.replace(/\//g, '-'); }
    else nepInput.value = toBS(adInput.value || todayIso());
  });
  adInput.addEventListener('change', () => {
    nepInput.value = toBS(adInput.value || todayIso());
  });

  // ── Mode selector ──────────────────────────────────────────────────────────
  function updateModeUI(): void {
    const mode = modeEl.value;
    const modeMap: Record<string, string> = {
      Cash: 'Cash A/c', Bank: 'Bank A/c', Digital: 'Digital A/c',
    };
    bankLblEl.innerHTML = `${cfg.bankLabel} (${modeMap[mode] ?? 'Cash / Bank A/c'}) <span style="color:red">*</span>`;
    const showRef = mode === 'Bank' || mode === 'Digital';
    refLblEl.textContent      = mode === 'Digital' ? 'Transaction ID' : 'Cheque No';
    refLblEl.style.visibility = showRef ? '' : 'hidden';
    refEl.style.visibility    = showRef ? '' : 'hidden';
    if (!showRef) refEl.value = '';
  }
  modeEl.addEventListener('change', () => {
    // A different mode means a different account list — clear the old pick.
    bankLine.account_no = ''; bankLine.account_name = '';
    bankInEl.value = ''; bankNameEl.textContent = '';
    updateModeUI();
    renderLines(); updateTotals();
  });
  updateModeUI();

  // ── Header party typeahead ─────────────────────────────────────────────────
  let partyTimer: ReturnType<typeof setTimeout>;
  // Last-fetched rows, kept so blur-commit (below) can accept an exact typed
  // match without requiring a click — mirrors attachLookup's onBlur behaviour.
  let _partyRows: { code: string; name: string; type: string; ctrl: string }[] = [];

  partyInEl.addEventListener('input', () => {
    clearTimeout(partyTimer);
    partyTimer = setTimeout(() => fetchHeaderParty(partyInEl.value.trim()), 280);
  });
  partyInEl.addEventListener('focus', () => fetchHeaderParty(partyInEl.value.trim()));
  partyInEl.addEventListener('blur',  () => {
    setTimeout(() => {
      partyDropEl.hidden = true;
      const term = partyInEl.value.trim();
      if (!term) { if (partyLine.party_code) clearParty(); return; }
      if (term.toLowerCase() === partyLine.party_code.toLowerCase()) return;
      const lc = term.toLowerCase();
      const match = _partyRows.find(r => r.code.toLowerCase() === lc || r.name.toLowerCase() === lc);
      if (match) {
        selectPartyRow(match.code, match.name, match.type, match.ctrl);
      } else {
        // Typed text never got picked and doesn't exactly match anything we know —
        // revert to whatever was actually selected rather than leaving stray text
        // that looks chosen but was never committed to the line.
        partyInEl.value = partyLine.party_code;
      }
    }, 200);
  });

  function selectPartyRow(code: string, name: string, type: string, ctrl: string): void {
    partyInEl.value         = code;
    partyNameEl.textContent  = name + (type ? `  (${type})` : '');
    partyDropEl.hidden       = true;

    // Set party line
    partyLine.account_no     = ctrl;
    partyLine.requires_party = true;
    partyLine.party_type     = type;
    partyLine.party_code     = code;
    partyLine.party_name     = name;

    // Resolve account name for the control account, then show it with the balance
    partyNameEl.textContent = name;
    resolveAcctName(ctrl).then(n => {
      partyLine.account_name = n;
      renderLines();
      showPartyInfo(type, code, ctrl, n);
    });
  }

  function clearParty(): void {
    const keepUid = partyLine.uid;
    partyLine = makeLine(true);
    partyLine.uid = keepUid;
    partyInEl.value = '';
    partyNameEl.textContent = '';
    renderLines(); updateTotals();
  }

  /** "Control: 1041101 Sundry Debtors · Outstanding: Rs 45,000.00" under the party box. */
  async function showPartyInfo(type: string, code: string, ctrl: string, ctrlName: string): Promise<void> {
    const base = `${partyLine.party_name}  ·  Control: ${ctrl} ${ctrlName}`;
    partyNameEl.textContent = base;
    try {
      // Opening balance before tomorrow = balance as of today (posted only)
      const t = new Date(); t.setDate(t.getDate() + 1);
      const tomorrow = t.toISOString().slice(0, 10);
      const rows = await rpc<any[]>('get_ledger', {
        ...ctx(), p_mode: 'party', p_from: tomorrow, p_to: tomorrow,
        p_account_no: null, p_party_type: type, p_party_code: code, p_status: 'posted',
      });
      if (partyLine.party_code !== code) return;   // party changed meanwhile
      const bal = Number(rows?.[0]?.running_balance ?? 0);
      const txt = Math.abs(bal) < 0.005 ? 'Nothing outstanding'
        : bal > 0 ? `Outstanding: Rs ${fmt(bal)}` : `Advance: Rs ${fmt(-bal)}`;
      partyNameEl.textContent = `${base}  ·  ${txt}`;
    } catch { /* balance is only a help */ }
  }

  async function fetchHeaderParty(term: string): Promise<void> {
    try {
      const rows = await rpc<any[]>('list_parties', {
        ...ctx(), p_party_type: null, p_status: 'active', p_term: term || null,
      });
      _partyRows = (rows ?? []).map((r: any) => ({
        code: r.party_code ?? '', name: r.party_name ?? '',
        type: r.party_type ?? '', ctrl: r.control_account_no ?? '',
      }));
      if (!rows?.length) { partyDropEl.hidden = true; return; }

      partyDropEl.innerHTML = rows.map(r => `
        <div class="${p}-hpdi"
          data-code="${escAttr(r.party_code ?? '')}"
          data-name="${escAttr(r.party_name ?? '')}"
          data-type="${escAttr(r.party_type ?? '')}"
          data-ctrl="${escAttr(r.control_account_no ?? '')}"
          style="padding:6px 10px;cursor:pointer;font-size:.82rem;
                 border-bottom:1px solid var(--border);
                 display:flex;gap:8px;align-items:center">
          <span style="font-family:monospace;font-weight:600;flex-shrink:0">${escHtml(r.party_code ?? '')}</span>
          <span style="color:var(--muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escHtml(r.party_name ?? '')}</span>
          <span style="font-size:.7rem;color:var(--muted);flex-shrink:0;margin-left:auto">${escHtml(r.party_type ?? '')}</span>
        </div>`).join('');
      partyDropEl.hidden = false;

      partyDropEl.querySelectorAll<HTMLElement>(`.${p}-hpdi`).forEach(item => {
        item.addEventListener('mouseenter', () => item.style.background = 'var(--border)');
        item.addEventListener('mouseleave', () => item.style.background = '');
        item.addEventListener('mousedown', () => {
          selectPartyRow(item.dataset['code']!, item.dataset['name']!, item.dataset['type']!, item.dataset['ctrl']!);
        });
      });
    } catch { partyDropEl.hidden = true; }
  }

  async function resolveAcctName(code: string): Promise<string> {
    try {
      const res = await lookupData('accounts', code);
      return res.rows.find(r => r.value === code)?.label ?? code;
    } catch { return code; }
  }

  // ── Bank account typeahead ─────────────────────────────────────────────────
  let bankTimer: ReturnType<typeof setTimeout>;
  // Last-fetched rows, kept so blur-commit (below) can accept an exact typed
  // match without requiring a click — mirrors attachLookup's onBlur behaviour.
  let _bankRows: { value: string; label: string }[] = [];
  const _tagHasAccounts: Record<string, boolean> = {};

  bankInEl.addEventListener('input', () => {
    clearTimeout(bankTimer);
    bankTimer = setTimeout(() => fetchBankDrop(bankInEl.value.trim()), 280);
  });
  bankInEl.addEventListener('focus', () => {
    if (!modeEl.value) { showAlert(el, p, `Please select the ${cfg.modeLabel.toLowerCase()} first.`, 'warning'); modeEl.focus(); return; }
    fetchBankDrop(bankInEl.value.trim());
  });
  bankInEl.addEventListener('blur',  () => {
    setTimeout(() => {
      bankDropEl.hidden = true;
      const term = bankInEl.value.trim();
      if (!term || term.toLowerCase() === bankLine.account_no.toLowerCase()) return;
      const lc = term.toLowerCase();
      const match = _bankRows.find(r => r.value.toLowerCase() === lc || r.label.toLowerCase() === lc);
      if (match) {
        selectBankRow(match.value, match.label);
      } else {
        // Typed text never got picked and doesn't exactly match anything we know —
        // revert to whatever was actually selected rather than leaving stray text
        // that looks chosen but was never committed to the line.
        bankInEl.value = bankLine.account_no;
      }
    }, 200);
  });

  function selectBankRow(value: string, label: string): void {
    bankLine.account_no   = value;
    bankLine.account_name = label;
    bankLine.description  = modeEl.value || cfg.tranType;
    bankInEl.value         = bankLine.account_no;
    bankNameEl.textContent = bankLine.account_name;
    bankDropEl.hidden      = true;
    computeBankLine(); renderLines(); updateTotals();
  }

  async function fetchBankDrop(term: string): Promise<void> {
    try {
      // Accounts tagged for the chosen mode (CASH / BANK / DIGITAL). A tenant that
      // has no account with that tag yet still uses the older BANK_CASH list.
      const tag = ({ Cash: 'CASH', Bank: 'BANK', Digital: 'DIGITAL' } as Record<string, string>)[modeEl.value] ?? 'BANK_CASH';
      if (!(tag in _tagHasAccounts)) {
        const probe = await lookupData('accounts_by_purpose', '', `purpose=eq.${tag}`);
        _tagHasAccounts[tag] = probe.rows.length > 0;
      }
      const useTag = _tagHasAccounts[tag] ? tag : 'BANK_CASH';
      const res = await lookupData('accounts_by_purpose', term, `purpose=eq.${useTag}`);
      _bankRows = res.rows.map(r => ({ value: r.value, label: r.label }));
      if (!res.rows.length) { bankDropEl.hidden = true; return; }

      bankDropEl.innerHTML = res.rows.map(r => `
        <div class="${p}-bdi" data-v="${escAttr(r.value)}" data-l="${escAttr(r.label)}"
          style="padding:6px 10px;cursor:pointer;font-size:.82rem;
                 border-bottom:1px solid var(--border);display:flex;gap:8px;align-items:center">
          <span style="font-family:monospace;font-weight:600;flex-shrink:0">${escHtml(r.value)}</span>
          <span style="color:var(--muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escHtml(r.label)}</span>
        </div>`).join('');
      bankDropEl.hidden = false;

      bankDropEl.querySelectorAll<HTMLElement>(`.${p}-bdi`).forEach(item => {
        item.addEventListener('mouseenter', () => item.style.background = 'var(--border)');
        item.addEventListener('mouseleave', () => item.style.background = '');
        item.addEventListener('mousedown', () => selectBankRow(item.dataset['v']!, item.dataset['l']!));
      });
    } catch { bankDropEl.hidden = true; }
  }

  // ── Load cost centres ──────────────────────────────────────────────────────
  try {
    const rows = await rpc<any[]>('cc_list', { ...ctx(), p_include_inactive: false });
    ccRows = (rows ?? []).map((r: any) => ({ code: r.code, name: r.name }));
  } catch { /* optional */ }

  // ── Shared input style (must be declared before the initial renderLines() call
  //    below — renderLines() → rowHtml() reads IN_STYLE synchronously) ─────────
  const IN_STYLE = `width:100%;box-sizing:border-box;border:1px solid var(--border);
    border-radius:5px;padding:5px 7px;font-size:.82rem;
    background:var(--surface);color:var(--text)`;

  // ── Initial render ─────────────────────────────────────────────────────────
  renderLines();
  updateTotals();

  // ── Button wiring ──────────────────────────────────────────────────────────
  q(el, `#${p}-add-line`).addEventListener('click', () => {
    midLines.push(makeLine());
    renderLines(); updateTotals();
    // Focus last unlocked account input
    const inputs = Array.from(el.querySelectorAll<HTMLInputElement>(`.${p}-acct-in`));
    inputs[inputs.length - 1]?.focus();
  });

  q(el, `#${p}-save`).addEventListener('click', handleSave);
  q(el, `#${p}-print`).addEventListener('click', () => window.print());
  q(el, `#${p}-new`).addEventListener('click', () => {
    window.location.hash = cfg.route;
    _uid = 0;
    buildView(el, cfg);
  });

  // ── Compute bank line ──────────────────────────────────────────────────────
  function computeBankLine(): void {
    const pl = partyLine.party_code ? partyLine : null;
    const nonBankDr = (pl?.debit  ?? 0) + midLines.reduce((s, l) => s + (l.debit  || 0), 0);
    const nonBankCr = (pl?.credit ?? 0) + midLines.reduce((s, l) => s + (l.credit || 0), 0);
    const net = nonBankDr - nonBankCr;
    bankLine.credit = Math.max(0,  net);
    bankLine.debit  = Math.max(0, -net);
  }

  // ── Render lines table ─────────────────────────────────────────────────────

  function renderLines(): void {
    const wrap     = q<HTMLElement>(el, `#${p}-lines-wrap`);
    const allLines = activeLines();

    wrap.innerHTML = `
      <table class="data-table" style="min-width:860px;table-layout:fixed">
        <colgroup>
          <col style="width:200px"><col style="width:160px"><col style="width:200px">
          <col style="width:110px"><col style="width:110px"><col style="width:140px">
          <col style="width:36px">
        </colgroup>
        <thead>
          <tr>
            <th style="font-size:.85rem;font-weight:700">Account</th>
            <th style="font-size:.85rem;font-weight:700">Party</th>
            <th style="font-size:.85rem;font-weight:700">Description</th>
            <th style="text-align:right;font-size:.85rem;font-weight:700">Debit</th>
            <th style="text-align:right;font-size:.85rem;font-weight:700">Credit</th>
            <th style="font-size:.85rem;font-weight:700">Cost Centre</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          ${allLines.map(l => rowHtml(l)).join('')}
        </tbody>
        <tfoot>
          <tr style="border-top:2px solid var(--border);background:var(--bg)">
            <td colspan="3"
              style="text-align:right;font-weight:600;color:var(--muted);
                     font-size:.8rem;padding:6px 8px">Column Totals</td>
            <td id="${p}-col-dr"
              style="text-align:right;font-family:monospace;font-weight:700;
                     font-size:.9rem;padding:6px 8px;color:var(--text)">0.00</td>
            <td id="${p}-col-cr"
              style="text-align:right;font-family:monospace;font-weight:700;
                     font-size:.9rem;padding:6px 8px;color:var(--text)">0.00</td>
            <td colspan="2"></td>
          </tr>
        </tfoot>
      </table>`;

    allLines.forEach(l => wireRow(l));
    // Sync computed bank amounts after full re-render
    computeBankLine();
    refreshBankAmounts();
    updateTotals();
  }

  /** Party line only when a party is picked (blank party = expense voucher). */
  function activeLines(): LineState[] {
    return partyLine.party_code ? [partyLine, ...midLines, bankLine] : [...midLines, bankLine];
  }

  function rowHtml(l: LineState): string {
    const isParty = l.uid === partyLine.uid;
    const isBank  = l.uid === bankLine.uid;
    const drVal   = l.debit  ? l.debit.toString()  : '';
    const crVal   = l.credit ? l.credit.toString() : '';

    // Locked row gets a subtle left border
    const ROW_STYLE = l.locked
      ? 'border-left:3px solid #D97706;background:var(--bg)'
      : '';

    return `
    <tr data-uid="${l.uid}" style="${ROW_STYLE}">

      <!-- Account -->
      <td style="padding:6px 8px;vertical-align:top">
        ${l.locked
          ? `<div style="font-family:monospace;font-size:.82rem;padding:5px 7px;
                         color:var(--text);word-break:break-all">${escHtml(l.account_no) || '—'}</div>`
          : `<div style="position:relative">
               <input class="${p}-acct-in" data-uid="${l.uid}" type="text"
                 value="${escHtml(l.account_no)}" placeholder="Type account, then select from list"
                 style="${IN_STYLE}" />
               <div class="${p}-acct-drop" data-uid="${l.uid}" hidden
                 style="position:absolute;top:100%;left:0;right:0;z-index:200;
                   background:var(--surface);border:1px solid var(--border);border-radius:5px;
                   box-shadow:0 4px 14px rgba(0,0,0,.14);max-height:200px;overflow-y:auto"></div>
             </div>`
        }
        <div class="${p}-acct-name" data-uid="${l.uid}"
          style="font-size:.72rem;color:var(--muted);margin-top:3px;min-height:14px;
                 white-space:nowrap;overflow:hidden;text-overflow:ellipsis">
          ${escHtml(l.account_name)}
        </div>
      </td>

      <!-- Party -->
      <td style="padding:6px 8px;vertical-align:top">
        ${isParty
          ? `<div style="font-family:monospace;font-size:.82rem;padding:5px 0;color:var(--text)">${escHtml(l.party_code) || '—'}</div>
             <div style="font-size:.72rem;color:var(--muted);min-height:14px">${escHtml(l.party_name)}</div>`
          : isBank
            ? `<span style="color:var(--muted);font-size:.85rem">—</span>`
            : l.requires_party
              ? `<div style="position:relative">
                   <input class="${p}-party-in" data-uid="${l.uid}" type="text"
                     value="${escHtml(l.party_code)}" placeholder="Type party, then select from list"
                     style="${IN_STYLE}" />
                   <div class="${p}-party-drop" data-uid="${l.uid}" hidden
                     style="position:absolute;top:100%;left:0;right:0;z-index:200;
                       background:var(--surface);border:1px solid var(--border);border-radius:5px;
                       box-shadow:0 4px 14px rgba(0,0,0,.14);max-height:180px;overflow-y:auto"></div>
                 </div>
                 <div class="${p}-party-name" data-uid="${l.uid}"
                   style="font-size:.72rem;color:var(--muted);margin-top:3px;min-height:14px">
                   ${escHtml(l.party_name)}
                 </div>`
              : `<span style="color:var(--muted);font-size:.85rem;line-height:2">—</span>`
        }
      </td>

      <!-- Description -->
      <td style="padding:6px 8px;vertical-align:top">
        ${isBank
          ? `<div style="font-size:.82rem;padding:5px 0;color:var(--muted);font-style:italic">
               ${escHtml(l.description) || '(computed)'}
             </div>`
          : `<textarea class="${p}-desc" data-uid="${l.uid}" rows="2"
               placeholder="description" style="${IN_STYLE}resize:vertical;"
             >${escHtml(l.description)}</textarea>`
        }
      </td>

      <!-- Debit -->
      <td style="padding:6px 8px;vertical-align:top">
        ${isParty && cfg.partySide !== 'debit'
          ? `<span style="color:var(--muted);font-size:.85rem;line-height:2">—</span>`
          : isBank
          ? `<div class="${p}-dr-val" style="font-family:monospace;text-align:right;
               padding:5px 0;font-size:.85rem;color:var(--text)">
               ${bankLine.debit ? fmt(bankLine.debit) : '—'}
             </div>`
          : `<input class="${p}-dr" data-uid="${l.uid}" type="number" min="0" step="0.01"
               value="${drVal}" placeholder="0.00"
               style="${IN_STYLE}text-align:right;font-family:monospace" />`
        }
      </td>

      <!-- Credit -->
      <td style="padding:6px 8px;vertical-align:top">
        ${isParty && cfg.partySide !== 'credit'
          ? `<span style="color:var(--muted);font-size:.85rem;line-height:2">—</span>`
          : isBank
          ? `<div class="${p}-cr-val" style="font-family:monospace;text-align:right;
               padding:5px 0;font-size:.85rem;color:var(--text)">
               ${bankLine.credit ? fmt(bankLine.credit) : '—'}
             </div>`
          : `<input class="${p}-cr" data-uid="${l.uid}" type="number" min="0" step="0.01"
               value="${crVal}" placeholder="0.00"
               style="${IN_STYLE}text-align:right;font-family:monospace" />`
        }
      </td>

      <!-- Cost Centre -->
      <td style="padding:6px 8px;vertical-align:top">
        ${isBank
          ? `<span style="color:var(--muted);font-size:.85rem">—</span>`
          : `<div style="position:relative">
               <input class="${p}-cc-in" data-uid="${l.uid}" type="text"
                 value="${escHtml(l.cost_centre_code)}" placeholder="optional - type and select"
                 style="${IN_STYLE}" />
               <div class="${p}-cc-drop" data-uid="${l.uid}" hidden
                 style="position:absolute;top:100%;left:0;right:0;z-index:200;
                   background:var(--surface);border:1px solid var(--border);border-radius:5px;
                   box-shadow:0 4px 14px rgba(0,0,0,.14);max-height:160px;overflow-y:auto"></div>
             </div>`
        }
      </td>

      <!-- Delete (mid lines only) -->
      <td style="padding:6px 4px;vertical-align:top;text-align:center">
        ${!l.locked
          ? `<button class="${p}-del" data-uid="${l.uid}"
               style="background:none;border:none;cursor:pointer;color:#EF4444;
                      font-size:1.3rem;line-height:1;padding:3px 5px" title="Remove">×</button>`
          : ''
        }
      </td>
    </tr>`;
  }

  // ── Wire a single row ──────────────────────────────────────────────────────
  function wireRow(line: LineState): void {
    const uid = line.uid;
    const row = el.querySelector<HTMLElement>(`tr[data-uid="${uid}"]`);
    if (!row) return;

    const isBank = uid === bankLine.uid;
    if (isBank) return;   // bank line is fully computed — nothing to wire

    // Amount inputs — shared logic for party line and mid lines
    const drInput = row.querySelector<HTMLInputElement>(`.${p}-dr`);
    const crInput = row.querySelector<HTMLInputElement>(`.${p}-cr`);

    if (drInput) {
      drInput.addEventListener('input', () => {
        line.debit = parseFloat(drInput.value) || 0;
        if (line.debit && crInput) { line.credit = 0; crInput.value = ''; }
        computeBankLine(); refreshBankAmounts(); updateTotals();
      });
    }
    if (crInput) {
      crInput.addEventListener('input', () => {
        line.credit = parseFloat(crInput.value) || 0;
        if (line.credit && drInput) { line.debit = 0; drInput.value = ''; }
        computeBankLine(); refreshBankAmounts(); updateTotals();
      });
    }

    // Description
    row.querySelector<HTMLTextAreaElement>(`.${p}-desc`)?.addEventListener('input', e => {
      line.description = (e.target as HTMLTextAreaElement).value;
    });

    // Cost centre
    const ccIn   = row.querySelector<HTMLInputElement>(`.${p}-cc-in`);
    const ccDrop = row.querySelector<HTMLElement>(`.${p}-cc-drop`);
    if (ccIn && ccDrop) wireCcDrop(line, ccIn, ccDrop);

    // ── Mid-line only ──
    const isParty = uid === partyLine.uid;
    if (isParty) return;   // party line has no account typeahead or delete

    // Account typeahead
    const acctIn   = row.querySelector<HTMLInputElement>(`.${p}-acct-in`);
    const acctDrop = row.querySelector<HTMLElement>(`.${p}-acct-drop`);
    if (acctIn && acctDrop) {
      let timer: ReturnType<typeof setTimeout>;
      acctIn.addEventListener('input', () => {
        clearTimeout(timer);
        timer = setTimeout(() => fetchAcctDrop(line, acctIn, acctDrop, acctIn.value.trim()), 280);
      });
      acctIn.addEventListener('focus', () => {
        if (acctIn.value.trim()) fetchAcctDrop(line, acctIn, acctDrop, acctIn.value.trim());
      });
      acctIn.addEventListener('blur', () => {
        setTimeout(() => {
          acctDrop.hidden = true;
          const term = acctIn.value.trim();
          if (!term || term.toLowerCase() === line.account_no.toLowerCase()) return;
          const lc = term.toLowerCase();
          const rows = _acctRowsByUid.get(line.uid) ?? [];
          const match = rows.find(r => r.value.toLowerCase() === lc || r.label.toLowerCase() === lc);
          if (match) {
            selectAcctRow(line, acctIn, match.value, match.label, match.req, match.ptype);
          } else {
            acctIn.value = line.account_no;
          }
        }, 200);
      });
    }

    // Party typeahead (when account requires_party)
    const partyIn   = row.querySelector<HTMLInputElement>(`.${p}-party-in`);
    const partyDrop = row.querySelector<HTMLElement>(`.${p}-party-drop`);
    if (partyIn && partyDrop) {
      let pt: ReturnType<typeof setTimeout>;
      partyIn.addEventListener('input', () => {
        clearTimeout(pt);
        pt = setTimeout(() => fetchLinePDrop(line, partyIn, partyDrop, partyIn.value.trim()), 280);
      });
      partyIn.addEventListener('focus', () =>
        fetchLinePDrop(line, partyIn, partyDrop, partyIn.value.trim()));
      partyIn.addEventListener('blur', () => {
        setTimeout(() => {
          partyDrop.hidden = true;
          const term = partyIn.value.trim();
          if (!term || term.toLowerCase() === line.party_code.toLowerCase()) return;
          const lc = term.toLowerCase();
          const rows = _partyRowsByUid.get(line.uid) ?? [];
          const match = rows.find(r => r.value.toLowerCase() === lc || r.label.toLowerCase() === lc);
          if (match) {
            selectLinePartyRow(line, partyIn, match.value, match.label);
          } else {
            partyIn.value = line.party_code;
          }
        }, 200);
      });
    }

    // Delete — middle lines are optional; a plain party + bank voucher
    // (no extra charges/deductions) is valid, so this can go to zero.
    row.querySelector<HTMLButtonElement>(`.${p}-del`)?.addEventListener('click', () => {
      midLines = midLines.filter(l => l.uid !== uid);
      renderLines(); updateTotals();
    });
  }

  // ── Refresh bank-line amount cells without full re-render ──────────────────
  function refreshBankAmounts(): void {
    const bankRow = el.querySelector<HTMLElement>(`tr[data-uid="${bankLine.uid}"]`);
    if (!bankRow) return;
    const drEl = bankRow.querySelector<HTMLElement>(`.${p}-dr-val`);
    const crEl = bankRow.querySelector<HTMLElement>(`.${p}-cr-val`);
    if (drEl) drEl.textContent = bankLine.debit  ? fmt(bankLine.debit)  : '—';
    if (crEl) crEl.textContent = bankLine.credit ? fmt(bankLine.credit) : '—';
  }

  // ── Account typeahead (mid lines) ──────────────────────────────────────────
  function selectAcctRow(
    line: LineState, input: HTMLInputElement, value: string, label: string, req: boolean, ptype: string
  ): void {
    const prevReq       = line.requires_party;
    line.account_no     = value;
    line.account_name   = label;
    line.requires_party = req;
    line.party_type     = ptype;
    if (!line.requires_party) { line.party_code = ''; line.party_name = ''; }
    input.value = line.account_no;
    if (prevReq !== line.requires_party) { renderLines(); }
    else {
      const nameEl = el.querySelector<HTMLElement>(`.${p}-acct-name[data-uid="${line.uid}"]`);
      if (nameEl) nameEl.textContent = line.account_name;
    }
  }

  async function fetchAcctDrop(
    line: LineState, input: HTMLInputElement, drop: HTMLElement, term: string
  ): Promise<void> {
    try {
      const all = await lookupData('accounts', term);
      // Control accounts are left out here: a party goes in the "${cfg.partyLabel}" box,
      // which picks its control account automatically. (JV keeps them.)
      const result = { ...all, rows: all.rows.filter(r => !r.row['requires_party']) };
      _acctRowsByUid.set(line.uid, result.rows.map(r => ({
        value: r.value, label: r.label,
        req: r.row['requires_party'] as boolean, ptype: String(r.row['party_type'] ?? ''),
      })));
      if (!result.rows.length) { drop.hidden = true; return; }

      drop.innerHTML = result.rows.map(r => {
        const req   = r.row['requires_party'] as boolean;
        const ptype = String(r.row['party_type'] ?? '');
        return `<div class="${p}-di" data-v="${escAttr(r.value)}" data-l="${escAttr(r.label)}"
          data-req="${req}" data-pt="${escAttr(ptype)}"
          style="padding:6px 10px;cursor:pointer;font-size:.82rem;
                 border-bottom:1px solid var(--border);display:flex;gap:8px;align-items:center">
          <span style="font-family:monospace;font-weight:600;flex-shrink:0">${escHtml(r.value)}</span>
          <span style="color:var(--muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escHtml(r.label)}</span>
        </div>`;
      }).join('');
      drop.hidden = false;

      drop.querySelectorAll<HTMLElement>(`.${p}-di`).forEach(item => {
        item.addEventListener('mouseenter', () => item.style.background = 'var(--border)');
        item.addEventListener('mouseleave', () => item.style.background = '');
        item.addEventListener('mousedown', () => {
          selectAcctRow(line, input, item.dataset['v']!, item.dataset['l']!,
            item.dataset['req'] === 'true', item.dataset['pt'] ?? '');
          drop.hidden = true;
        });
      });
    } catch { drop.hidden = true; }
  }

  // ── Party typeahead (mid-line party column) ────────────────────────────────
  function selectLinePartyRow(line: LineState, input: HTMLInputElement, value: string, label: string): void {
    line.party_code = value;
    line.party_name = label;
    input.value = line.party_code;
    const nameEl = el.querySelector<HTMLElement>(`.${p}-party-name[data-uid="${line.uid}"]`);
    if (nameEl) nameEl.textContent = line.party_name;
  }

  async function fetchLinePDrop(
    line: LineState, input: HTMLInputElement, drop: HTMLElement, term: string
  ): Promise<void> {
    if (!line.account_no) { drop.hidden = true; return; }
    try {
      const result = await lookupData('parties_by_account', term, `control=eq.${line.account_no}`);
      _partyRowsByUid.set(line.uid, result.rows.map(r => ({ value: r.value, label: r.label })));
      if (!result.rows.length) { drop.hidden = true; return; }

      drop.innerHTML = result.rows.map(r =>
        `<div class="${p}-di" data-v="${escAttr(r.value)}" data-l="${escAttr(r.label)}"
          style="padding:6px 10px;cursor:pointer;font-size:.82rem;
                 border-bottom:1px solid var(--border);display:flex;gap:8px;align-items:center">
          <span style="font-family:monospace;font-weight:600;flex-shrink:0">${escHtml(r.value)}</span>
          <span style="color:var(--muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escHtml(r.label)}</span>
        </div>`
      ).join('');
      drop.hidden = false;

      drop.querySelectorAll<HTMLElement>(`.${p}-di`).forEach(item => {
        item.addEventListener('mouseenter', () => item.style.background = 'var(--border)');
        item.addEventListener('mouseleave', () => item.style.background = '');
        item.addEventListener('mousedown', () => {
          selectLinePartyRow(line, input, item.dataset['v']!, item.dataset['l']!);
          drop.hidden = true;
        });
      });
    } catch { drop.hidden = true; }
  }

  // ── Cost centre dropdown ───────────────────────────────────────────────────
  function wireCcDrop(line: LineState, input: HTMLInputElement, drop: HTMLElement): void {
    input.addEventListener('input', () => {
      line.cost_centre_code = input.value.trim().toUpperCase();
      input.value = line.cost_centre_code;
      showCcDrop(line, input, drop, input.value.toLowerCase());
    });
    input.addEventListener('focus', () =>
      showCcDrop(line, input, drop, input.value.trim().toLowerCase()));
    input.addEventListener('blur', () => { setTimeout(() => { drop.hidden = true; }, 200); });
  }

  function showCcDrop(line: LineState, input: HTMLInputElement, drop: HTMLElement, term: string): void {
    const matches = ccRows.filter(c =>
      !term || c.code.toLowerCase().includes(term) || c.name.toLowerCase().includes(term)
    ).slice(0, 15);
    if (!matches.length) { drop.hidden = true; return; }

    drop.innerHTML = matches.map(c =>
      `<div class="${p}-di" data-code="${escAttr(c.code)}"
        style="padding:6px 10px;cursor:pointer;font-size:.82rem;
               border-bottom:1px solid var(--border);display:flex;gap:8px;align-items:center">
        <span style="font-family:monospace;font-weight:600;flex-shrink:0">${escHtml(c.code)}</span>
        <span style="color:var(--muted)">${escHtml(c.name)}</span>
      </div>`
    ).join('');
    drop.hidden = false;

    drop.querySelectorAll<HTMLElement>(`.${p}-di`).forEach(item => {
      item.addEventListener('mouseenter', () => item.style.background = 'var(--border)');
      item.addEventListener('mouseleave', () => item.style.background = '');
      item.addEventListener('mousedown', () => {
        line.cost_centre_code = item.dataset['code']!;
        input.value = line.cost_centre_code;
        drop.hidden = true;
      });
    });
  }

  // ── Live totals ────────────────────────────────────────────────────────────
  function updateTotals(): void {
    const allLines = activeLines();
    const dr   = allLines.reduce((s, l) => s + (l.debit  || 0), 0);
    const cr   = allLines.reduce((s, l) => s + (l.credit || 0), 0);
    const diff = dr - cr;

    const colDr = el.querySelector(`#${p}-col-dr`);
    const colCr = el.querySelector(`#${p}-col-cr`);
    if (colDr) colDr.textContent = fmt(dr);
    if (colCr) colCr.textContent = fmt(cr);

    const balEl = q<HTMLElement>(el, `#${p}-balance`);
    if (Math.abs(diff) < 0.005) {
      balEl.textContent = 'Balanced ✓';
      balEl.style.color = '#059669';
    } else {
      balEl.textContent = `Unbalanced  ${diff > 0 ? 'Dr>' : 'Cr>'}  Diff: ${fmt(Math.abs(diff))}`;
      balEl.style.color = '#DC2626';
    }
  }

  // ── Save ───────────────────────────────────────────────────────────────────
  async function handleSave(): Promise<void> {
    if (saving) return;

    // Validate header
    const hasParty = !!partyLine.party_code;
    if (partyInEl.value.trim() && !hasParty) { showAlert(el, p, 'Select the party from the list, or clear the box for an expense.', 'error'); return; }
    if (!modeEl.value)            { showAlert(el, p, `Please select a ${cfg.modeLabel.toLowerCase()}.`, 'error'); return; }
    if (!bankLine.account_no)     { showAlert(el, p, 'Please select the cash / bank account.', 'error'); return; }
    if (hasParty && !partyLine.account_no) { showAlert(el, p, 'Party control account not found — re-select the party.', 'error'); return; }
    const sideWord = cfg.partySide === 'debit' ? 'Debit' : 'Credit';
    if (hasParty && !partyLine[cfg.partySide]) {
      showAlert(el, p, `Enter the party amount in the ${sideWord} column of the party line.`, 'error'); return;
    }
    if (!hasParty && !midLines.some(l => l.account_no.trim() && (l.debit || l.credit))) {
      showAlert(el, p, 'Pick a party, or add a line with the expense / income account and amount.', 'error'); return;
    }
    const blankAmt = midLines.find(l => l.account_no.trim() && !l.debit && !l.credit);
    if (blankAmt) { showAlert(el, p, `Enter an amount for account ${escHtml(blankAmt.account_no)}, or remove that line.`, 'error'); return; }

    computeBankLine();

    // Build payload lines (exclude blank mid lines)
    const allLines = [...(hasParty ? [partyLine] : []), ...midLines.filter(l => l.account_no.trim()), bankLine];

    const dr = allLines.reduce((s, l) => s + (l.debit  || 0), 0);
    const cr = allLines.reduce((s, l) => s + (l.credit || 0), 0);
    if (Math.abs(dr - cr) >= 0.005) {
      showAlert(el, p, `Voucher does not balance.  Dr: ${fmt(dr)}  Cr: ${fmt(cr)}  Diff: ${fmt(dr - cr)}`, 'error');
      return;
    }

    saving = true;
    const saveBtn = q<HTMLButtonElement>(el, `#${p}-save`);
    saveBtn.disabled = true; saveBtn.textContent = 'Saving…';

    const { p_tenant, p_caller } = ctx();
    const narration = q<HTMLInputElement>(el, `#${p}-narration`).value;
    const ref       = q<HTMLInputElement>(el, `#${p}-ref`).value;
    const descFull  = [narration, ref ? `Ref: ${ref}` : ''].filter(Boolean).join('  ');

    const payload = {
      tenant:           p_tenant,
      caller:           p_caller,
      id:               null,
      tran_type:        cfg.tranType,
      voucher_date:     adInput.value,
      voucher_date_nep: nepInput.value.replace(/-/g, '/'),
      description:      descFull || cfg.tranType,
      footer_note:      q<HTMLTextAreaElement>(el, `#${p}-footer-note`).value,
      lines: allLines.map(l => ({
        account_no:       l.account_no,
        description:      l.description || narration || cfg.tranType,
        debit:            l.debit  || 0,
        credit:           l.credit || 0,
        cost_centre_code: l.cost_centre_code || null,
        party_type:       l.requires_party ? (l.party_type  || null) : null,
        party_code:       l.requires_party ? (l.party_code  || null) : null,
      })),
    };

    try {
      const result = await rpc<{ id: number; voucher_no: string }>('save_voucher', { payload });
      showAlert(el, p, `Saved as <strong>${result?.voucher_no ?? 'voucher'}</strong>`, 'success');
      setTimeout(() => { window.location.hash = '#voucher-list'; }, 1000);
    } catch (err) {
      showAlert(el, p, `Save failed: ${err instanceof Error ? err.message : err}`, 'error');
    } finally {
      saving = false; saveBtn.disabled = false; saveBtn.textContent = 'Save';
    }
  }
}

// ── Alert helper ───────────────────────────────────────────────────────────────
function showAlert(el: HTMLElement, p: string, html: string, type: 'info'|'warning'|'error'|'success'): void {
  const a = el.querySelector<HTMLElement>(`#${p}-alert`);
  if (!a) return;
  const styles = {
    info:    { bg: '#EFF6FF', color: '#1D4ED8', border: '#BFDBFE' },
    warning: { bg: '#FEF3C7', color: '#92400E', border: '#FDE68A' },
    error:   { bg: '#FEF2F2', color: '#991B1B', border: '#FECACA' },
    success: { bg: '#ECFDF5', color: '#065F46', border: '#A7F3D0' },
  };
  const s = styles[type]!;
  a.innerHTML = html;
  a.style.background  = s.bg;
  a.style.color       = s.color;
  a.style.borderColor = s.border;
  a.hidden = false;
}
