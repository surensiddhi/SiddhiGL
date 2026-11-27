/**
 * bill-form.ts — Sales Bill (SB) / Purchase Bill (PB) / Sales Return (SR) /
 * Purchase Return (PR) entry. Shared implementation, same pattern as
 * pv-rv.ts: one buildView() driven by a small BConfig, exported as
 * initSaleBill / initPurchaseBill / initSalesReturn / initPurchaseReturn.
 *
 * SR/PR reuse this exact form — same header/lines/footer shape as SB/PB —
 * because a return is structurally the same document (party, lines, VAT)
 * just posted in reverse. bill_save() in the DB handles the reversal;
 * this file only needs to know which side (sales vs purchase) a bill_type
 * belongs to, via cfg.isSalesSide.
 *
 * Header: Payment Mode (Cash/Bank/Digital/Credit) → Cash/Bank A/c *or* Party
 * (+ due date) shows depending on mode; Date BS/AD; Narration.
 * Lines: Item (optional typeahead, auto-fills description/rate/account/taxable)
 *        or a plain GL account picked directly — "with and without inventory
 *        linking" in one row type. Qty × Rate → Amount (editable override).
 * Footer: taxable subtotal / VAT (live estimate; bill_save() computes the
 * authoritative figure server-side) / grand total.
 *
 * Posts immediately on Save via bill_save() — no approve/post workflow for
 * bills (that was the deliberate call for this module).
 *
 * NOTE: unlike voucher-form.ts / pv-rv.ts this does not (yet) have the
 * interactive BS calendar popup — Date BS is auto-synced from Date AD only.
 * Fast-follow if that consistency matters enough to add here too.
 *
 * Credit due date: auto-calculated as bill date + due-days when a party is
 * picked in Credit mode (party's own due_days if set, else the company-wide
 * default_sales_due_days / default_purchase_due_days) — still editable by hand.
 *
 * Purchase Bill / Purchase Return lines for QTY-tracked items also capture
 * Batch No / Expiry Date (report-only, per the locked inventory design —
 * no auto-FEFO costing).
 *
 * HS code: a picked item's HS code (from lk_items) is shown under the item on
 * the line and printed in its own column. It is display-only here — bill_save()
 * copies the code from Item Master onto the saved line itself, so the browser
 * cannot send a different one. Items with no HS code (local goods) stay blank,
 * and the printed HS Code column appears only when at least one line has a code.
 *
 * Quantity prices (sales side only): an item can carry "buy this many or more"
 * price levels from the Price List (1 pc @ 25, 2+ @ 22, 6+ @ 21). lk_items
 * returns them with the item; picking an item or changing its quantity sets the
 * rate for that quantity. The whole quantity gets the one rate. A rate typed by
 * hand is kept — it is only replaced again if the item is re-picked. Purchase
 * bills never use the price list: the supplier's price is typed.
 *
 * Prices include VAT (company setting, sales side only): when on, the rate and
 * amount on a line are what the customer pays and the VAT is taken out of the
 * total, not added on top: 66.00 = 58.41 + 7.59. calcTotals() mirrors what
 * bill_save() does in the database; the database figure is the one that counts.
 *
 * VIP discount and government bill format (13 Oct 2026): the rate is before
 * VAT and Amount = Qty x Rate. Lines are totalled, the VIP discount is
 * taken off, then VAT is worked out on the taxable lines only. Exempt
 * (no-VAT) lines are non-taxable and carry a "*" mark. A VIP discount
 * applies only when the party is VIP (Credit mode, sales side) and the
 * quantity is below the item's first quantity price. (14 Oct 2026: VIP now
 * works on every payment mode — sales Cash/Bank/Digital bills show an optional
 * customer box that defaults to the "Cash Customer" party, code CASH.) lineDisc() mirrors
 * bill_save(), which works the discount out itself and never trusts the
 * screen's figure.
 *
 * 18 Oct 2026 — two Company Settings (Discount card), both off when blank:
 *  - Level 2 VIP (vip_level2_adj_pct, sales side): from the first quantity
 *    price up to just before the second, VIP % = item VIP % + adjustment
 *    (never below 0). Level 3+: none. Same rule as _item_vip_pct().
 *  - Rate edit tolerance (rate_edit_tolerance_pct, Sales Bill only): a line
 *    whose rate/amount is not the Price List figure is "changed". Changed by
 *    more than ±tolerance: cannot be saved. Within: Save becomes "Send for
 *    approval" — no bill is created; it goes to Sales → Price Approvals.
 *    Once approved, the person who entered it opens it here
 *    (#sale-bill-form?req=ID, all fields locked) and posts it; only then the
 *    bill number is taken and it can be printed. The database
 *    (bill_save / bill_request_*) enforces all of this; the screen only warns.
 *
 * 14 Nov 2026 — amount-driven entry (Purchase Bill / Purchase Return only):
 * suppliers bill by the box, so a per-piece rate is rarely a round number.
 * Typing the Amount from the supplier bill now works the Rate out backwards
 * (Amount ÷ Qty, 6 decimals) instead of leaving a rounded rate behind, so a
 * later Qty change cannot drift the amount. An optional "Supplier bill total"
 * box under the totals is a safety net: when filled, Save is refused unless
 * the Grand Total matches it. bill_save() already takes the line amount as
 * the truth for the ledger, payable and stock value — no database change.
 * Sales side is untouched (price levels, VIP and rate approval).
 *
 * 24 Nov 2026 — purchase discount (Purchase Bill / Purchase Return only):
 * cost price = AFTER discount. Each line has a Discount box (amount, or "10%")
 * copied from the supplier bill; a "Bill discount" box under the totals takes a
 * whole-bill discount and spreads it over the lines by their net amount (the
 * last line takes the paisa left over). bill_save() posts the net amount to the
 * purchase account, payable and stock (stock rate = net ÷ qty) and keeps gross
 * and discount on the line for report 105. Items not stocked as BOX/CARTON get
 * an optional "packs × per pack" helper that only fills in the Qty.
 */

import { rpc }         from '../lib/rpc';
import { ctx }         from '../lib/session';
import { lookupData }  from '../services/lookup';
import { billSave, type BillLinePayload, type BillSavePayload, type BillType } from '../services/bill';
import { priceRequestSubmit, priceRequestList, priceRequestPost, type PriceRequestRow } from '../services/price-approval';
import { bsToIso } from '../lib/bs-calendar';
import { todayIso, toBS, fmt, escHtml, escAttr, q } from '../lib/ui-helpers';

interface BConfig {
  p:            string;         // DOM id prefix: 'sb' | 'pb' | 'sr' | 'pr'
  title:        string;
  billType:     BillType;
  partyLabel:   string;         // 'Bill To' | 'Bill From' | 'Return From' | 'Return To'
  acctHint:     string;         // placeholder hint for the line-account column
  acctColTitle: string;         // short column header, e.g. "Revenue Account"
  route:        string;
  listRoute:    string;         // hash route (no '#') for the "View List" link
  isSalesSide:  boolean;        // true for SB/SR (sales/revenue accounts + VAT Payable); false for PB/PR
  docTitle:     string;         // printed document heading
}

interface CompanyInfo {
  company_name: string;
  address?:     string;
  pan_no?:      string;
  phone?:       string;
  email?:       string;
}

const SB_CFG: BConfig = {
  p: 'sb', title: 'Sales Bill', billType: 'SB',
  partyLabel: 'Bill To (Customer)', acctHint: 'sales / revenue account',
  acctColTitle: 'Revenue Account', route: '#sale-bill-form',
  listRoute: 'sale-bill-list', isSalesSide: true, docTitle: 'TAX INVOICE',
};
const PB_CFG: BConfig = {
  p: 'pb', title: 'Purchase Bill', billType: 'PB',
  partyLabel: 'Bill From (Supplier)', acctHint: 'expense / asset account',
  acctColTitle: 'Expense Account', route: '#purchase-bill-form',
  listRoute: 'purchase-bill-list', isSalesSide: false, docTitle: 'PURCHASE BILL',
};
const SR_CFG: BConfig = {
  p: 'sr', title: 'Sales Return', billType: 'SR',
  partyLabel: 'Return From (Customer)', acctHint: 'sales / revenue account',
  acctColTitle: 'Revenue Account', route: '#sales-return-form',
  listRoute: 'sales-return-list', isSalesSide: true, docTitle: 'SALES RETURN',
};
const PR_CFG: BConfig = {
  p: 'pr', title: 'Purchase Return', billType: 'PR',
  partyLabel: 'Return To (Supplier)', acctHint: 'expense / asset account',
  acctColTitle: 'Expense Account', route: '#purchase-return-form',
  listRoute: 'purchase-return-list', isSalesSide: false, docTitle: 'PURCHASE RETURN',
};

export const initSaleBill        = (el: HTMLElement) => buildView(el, SB_CFG);
export const initPurchaseBill    = (el: HTMLElement) => buildView(el, PB_CFG);
export const initSalesReturn     = (el: HTMLElement) => buildView(el, SR_CFG);
export const initPurchaseReturn  = (el: HTMLElement) => buildView(el, PR_CFG);

const LBL = `font-weight:700;font-size:.875rem;color:var(--text);white-space:nowrap;padding-right:4px`;
const MODES = ['Cash', 'Bank', 'Digital', 'Credit'];

interface Line {
  uid:               number;
  item_code:         string;
  item_name:         string;
  hs_code:           string;    // from Item Master via lk_items; '' for local goods / plain account lines
  tiers:             { qty: number; price: number }[];   // quantity prices, lowest quantity first; [] = none
  rate_manual:       boolean;   // true once the rate was typed by hand — the price list no longer overrides it
  amt_typed:         boolean;   // purchase side: true once the Amount was typed — Qty changes then re-work the rate, not the amount
  base_rate:         number;    // the item's own price for 1 (what applies below the first quantity level)
  vip_pct:           number;    // item's VIP discount % (0 = none)
  first_break:       number;    // lowest quantity-price level for the item; 0 = no levels
  second_break:      number;    // next quantity-price level after first_break; 0 = none (level 2 has no end)
  item_locked:       boolean;   // true once an item has been picked from the list — locks item + account fields
  account_missing:   boolean;   // item picked but has no sales/purchase account configured — blocks save
  tracking_mode:     'NONE' | 'QTY' | '';
  description:       string;
  qty:               number;
  rate:              number;
  amount:            number;
  taxable:           boolean;
  account_no:        string;
  account_name:      string;
  cost_centre_code:  string;
  batch_no:          string;
  expiry_date:       string;
  // purchase side (24 Nov 2026)
  disc:              number;    // line discount from the supplier bill (amount)
  disc_txt:          string;    // as typed: "50" or "10%" (a % follows the amount)
  unit:              string;    // item unit from Item Master (for the pack helper)
  pk_n:              number;    // pack helper: number of packs/boxes (screen only)
  pk_size:           number;    // pack helper: units in each pack (screen only)
}

/** Units that are already a box — Qty means boxes, so no pack helper. */
const BOX_UNITS = ['BOX', 'BOXES', 'CARTON', 'CARTOON', 'CTN'];
const isBoxUnit = (u: string): boolean => BOX_UNITS.includes((u || '').trim().toUpperCase());

/** The price of each piece for this quantity: the highest "this many or more"
 *  level the quantity reaches, otherwise the item's own price. */
function tierRate(base: number, tiers: { qty: number; price: number }[], qty: number): number {
  let rate = base;
  for (const t of tiers) if (qty >= t.qty) rate = t.price;   // tiers are sorted, lowest quantity first
  return rate;
}

const money = (n: number): number => Math.round(n * 100) / 100;

let _uid = 0;
const makeLine = (): Line => ({
  uid: ++_uid, item_code: '', item_name: '', hs_code: '', tiers: [], rate_manual: false, amt_typed: false, base_rate: 0,
  vip_pct: 0, first_break: 0, second_break: 0, item_locked: false, account_missing: false,
  tracking_mode: '', description: '', qty: 1, rate: 0, amount: 0,
  taxable: true, account_no: '', account_name: '', cost_centre_code: '', batch_no: '', expiry_date: '',
  disc: 0, disc_txt: '', unit: '', pk_n: 0, pk_size: 0,
});

async function buildView(el: HTMLElement, cfg: BConfig): Promise<void> {
  _uid = 0;
  const { p } = cfg;

  let lines: Line[] = [makeLine()];
  let saving = false;
  let vatPct = 0;
  let defaultDueDays = 0;
  let pricesIncludeVat = false;   // company setting; only ever true on the sales side
  let company: CompanyInfo = { company_name: '' };
  let savedBillNo: string | null = null;
  let rateTol: number | null = null;    // Sales Bill only: rate edit limit ±%; null = off (no approval)
  let vipL2Adj: number | null = null;   // sales side: level 2 VIP adjustment %; null = no VIP on level 2
  let sentReqId: number | null = null;  // set once this bill was sent for approval (nothing more to save)
  /** Posting an approved request: #sale-bill-form?req=ID (Sales Bill only). */
  const reqParam = cfg.billType === 'SB'
    ? Number(new URLSearchParams(window.location.hash.split('?')[1] ?? '').get('req') || 0) : 0;
  let postReq: PriceRequestRow | null = null;

  try {
    const c = await rpc<CompanyInfo & { vat_pct?: number; default_sales_due_days?: number; default_purchase_due_days?: number;
      prices_include_vat?: boolean; rate_edit_tolerance_pct?: number | null; vip_level2_adj_pct?: number | null }>(
      'get_company_config', ctx());
    company = c ?? { company_name: '' };
    vatPct = Number(c?.vat_pct ?? 0);
    pricesIncludeVat = cfg.isSalesSide && !!c?.prices_include_vat && vatPct > 0;
    defaultDueDays = Number((cfg.isSalesSide ? c?.default_sales_due_days : c?.default_purchase_due_days) ?? 0);
    if (cfg.billType === 'SB' && c?.rate_edit_tolerance_pct != null) rateTol = Number(c.rate_edit_tolerance_pct);
    if (cfg.isSalesSide && c?.vip_level2_adj_pct != null) vipL2Adj = Number(c.vip_level2_adj_pct);
  } catch { /* optional */ }

  el.innerHTML = `
    <div class="page-header">
      <span class="page-title">${cfg.title}</span>
      <a href="#${cfg.listRoute}" class="btn btn-secondary" style="font-size:.85rem">View List</a>
    </div>

    <div id="${p}-alert" hidden style="padding:10px 16px;border-radius:6px;margin-bottom:14px;
      font-size:.85rem;border:1px solid transparent"></div>

    <div class="card" style="padding:20px 24px">

      <div style="display:grid;grid-template-columns:max-content 1fr max-content 1fr;
                  gap:10px 20px;align-items:start;margin-bottom:18px">

        <label style="${LBL}">Payment Mode <span style="color:red">*</span></label>
        <select id="${p}-mode" class="at-select" style="width:100%">
          <option value="">-- select --</option>
          ${MODES.map(m => `<option>${m}</option>`).join('')}
        </select>

        <label style="${LBL}">Date AD <span style="color:red">*</span></label>
        <input id="${p}-date" type="date" value="${todayIso()}" />

        <label id="${p}-bank-lbl" style="${LBL}">Cash / Bank A/c <span style="color:red">*</span></label>
        <div id="${p}-bank-wrap" style="position:relative">
          <input id="${p}-bank-in" type="text" placeholder="Type account, then select from the list" style="width:100%;box-sizing:border-box" />
          <div id="${p}-bank-drop" hidden style="position:absolute;top:100%;left:0;right:0;z-index:200;
            background:var(--surface);border:1px solid var(--border);border-radius:5px;
            box-shadow:0 4px 14px rgba(0,0,0,.14);max-height:200px;overflow-y:auto"></div>
          <div id="${p}-bank-name" style="font-size:.72rem;color:var(--muted);margin-top:3px;min-height:14px"></div>
        </div>

        <label style="${LBL}">Date BS</label>
        <input id="${p}-date-nep" data-bs-for="${p}-date" type="text" value="${toBS(todayIso())}" placeholder="YYYY-MM-DD" />

        <label id="${p}-party-lbl" style="${LBL}">${cfg.partyLabel} <span style="color:red">*</span></label>
        <div id="${p}-party-wrap" hidden style="position:relative">
          <input id="${p}-party-in" type="text" placeholder="Type party, then select from the list" style="width:100%;box-sizing:border-box" />
          <div id="${p}-party-drop" hidden style="position:absolute;top:100%;left:0;right:0;z-index:200;
            background:var(--surface);border:1px solid var(--border);border-radius:5px;
            box-shadow:0 4px 14px rgba(0,0,0,.14);max-height:220px;overflow-y:auto"></div>
          <div id="${p}-party-name" style="font-size:.72rem;color:var(--muted);margin-top:3px;min-height:14px"></div>
        </div>

        <label id="${p}-due-lbl" style="${LBL}" hidden>Due Date</label>
        <div id="${p}-due-wrap" hidden>
          <input id="${p}-due" type="date" />
          <div id="${p}-due-info" style="font-size:.72rem;margin-top:3px;min-height:14px"></div>
        </div>

      </div>

      <div style="display:flex;align-items:center;gap:10px;margin-bottom:12px">
        <label for="${p}-narration" style="${LBL};min-width:80px">Narration</label>
        <input id="${p}-narration" type="text" placeholder="Enter narration / description" style="flex:1" />
      </div>

      <div id="${p}-lines-wrap" style="overflow-x:auto;margin-bottom:0;position:relative"></div>

      <!-- Add Line | (purchase) Bill discount + Supplier bill total | Totals — one row (24 Nov 2026) -->
      <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:16px;flex-wrap:wrap;
                  padding:6px 0;margin-bottom:8px;border-top:1px solid var(--border)">
        <button id="${p}-add-line" class="btn btn-secondary" style="font-size:.85rem">+ Add Line</button>
        ${!cfg.isSalesSide ? `
        <div style="display:grid;grid-template-columns:auto 130px auto;gap:6px 8px;align-items:center;margin-left:auto">
          <label for="${p}-bill-disc" style="${LBL};text-align:right">Bill discount</label>
          <input id="${p}-bill-disc" type="text" inputmode="decimal" placeholder="amount or 10%"
            title="A discount given on the whole supplier bill. It is shared over the lines by their amount."
            style="width:130px;text-align:right;font-family:monospace" />
          <div id="${p}-bill-disc-info" style="font-size:.75rem;min-width:140px;color:var(--muted)"></div>
          <label for="${p}-sup-total" style="${LBL};text-align:right">Supplier bill total</label>
          <input id="${p}-sup-total" type="number" min="0" step="any" placeholder="optional"
            style="width:130px;text-align:right;font-family:monospace" />
          <div id="${p}-sup-check" style="font-size:.75rem;min-width:140px"></div>
        </div>` : ''}
        <div id="${p}-totals" style="font-family:monospace;font-size:.9rem;text-align:right;line-height:1.6"></div>
      </div>

      <div style="display:flex;align-items:flex-start;gap:10px;margin-bottom:14px">
        <label for="${p}-footer-note" style="${LBL};min-width:80px;padding-top:7px">Footer Note</label>
        <textarea id="${p}-footer-note" rows="1" placeholder="Prepared by / remarks"
          style="resize:vertical;flex:1;box-sizing:border-box;
                 border:1px solid var(--border);border-radius:5px;padding:8px 10px;font-size:.875rem;
                 background:var(--surface);color:var(--text)"></textarea>
      </div>

      <div style="display:flex;gap:8px">
        <button id="${p}-save"  class="btn btn-primary">Save</button>
        <button id="${p}-print" class="btn btn-secondary">Print</button>
        <button id="${p}-new"   class="btn btn-secondary">New / Clear</button>
      </div>
    </div>
  `;

  const modeEl     = q<HTMLSelectElement>(el, `#${p}-mode`);
  const bankLblEl  = q<HTMLElement>(el,       `#${p}-bank-lbl`);
  const bankWrapEl = q<HTMLElement>(el,       `#${p}-bank-wrap`);
  const bankInEl   = q<HTMLInputElement>(el,  `#${p}-bank-in`);
  const bankDropEl = q<HTMLElement>(el,       `#${p}-bank-drop`);
  const bankNameEl = q<HTMLElement>(el,       `#${p}-bank-name`);
  const partyLblEl = q<HTMLElement>(el,       `#${p}-party-lbl`);
  const partyWrapEl= q<HTMLElement>(el,       `#${p}-party-wrap`);
  const partyInEl  = q<HTMLInputElement>(el,  `#${p}-party-in`);
  const partyDropEl= q<HTMLElement>(el,       `#${p}-party-drop`);
  const partyNameEl= q<HTMLElement>(el,       `#${p}-party-name`);
  const dueLblEl   = q<HTMLElement>(el,       `#${p}-due-lbl`);
  const dueWrapEl  = q<HTMLElement>(el,       `#${p}-due-wrap`);
  const dueEl      = q<HTMLInputElement>(el,  `#${p}-due`);
  const dueInfoEl  = q<HTMLElement>(el,       `#${p}-due-info`);
  const nepInput   = q<HTMLInputElement>(el,  `#${p}-date-nep`);
  const adInput    = q<HTMLInputElement>(el,  `#${p}-date`);

  type Party = { type: string; code: string; name: string; due_days: number | null; mobile: string; tax_number: string; is_vip: boolean };
  let selectedParty: Party | null = null;

  /** Sales side, Cash/Bank/Digital (14 Oct 2026): the customer is optional.
   *  If none is picked the bill goes to the tenant's "Cash Customer" party
   *  (party code CASH, type D) — only when that party exists, so a tenant
   *  without one keeps the old behaviour (no party on non-credit bills).
   *  The party on a non-credit bill is for the VIP discount, the printed bill
   *  and reports only — bill_save() never posts it to the party ledger. */
  let cashParty: Party | null = null;
  if (cfg.isSalesSide) {
    try {
      const rows = await rpc<any[]>('list_parties', { ...ctx(), p_party_type: null, p_status: 'active', p_term: 'CASH' });
      const r = (rows ?? []).find((x: any) => x.party_code === 'CASH' && x.party_type === 'D');
      if (r) cashParty = { type: 'D', code: 'CASH', name: r.party_name ?? 'Cash Customer', due_days: null,
                           mobile: r.mobile ?? '', tax_number: r.tax_number ?? '', is_vip: !!r.is_vip };
    } catch { /* optional */ }
  }

  /** Customer shown on the bill: on Credit the picked party; on other modes
   *  (sales side) the picked customer, else the Cash Customer. */
  const billParty = (): Party | null =>
    modeEl.value === 'Credit' ? selectedParty : (cfg.isSalesSide ? (selectedParty ?? cashParty) : null);

  /** True when this bill gets VIP discounts: sales side, any payment mode, VIP party. */
  const vipOn = (): boolean => cfg.isSalesSide && !!billParty()?.is_vip;

  /** VIP % for a line's quantity level — the same rule as _item_vip_pct().
   *  Level 1 (below the first quantity price, or no levels): item VIP %.
   *  Level 2 (first price up to before the second): item VIP % + adjustment,
   *  only when the adjustment is set. Level 3+: none. */
  function lineVipPct(l: Line): number {
    if (!vipOn() || !l.item_code || l.vip_pct <= 0) return 0;
    if (l.first_break <= 0 || l.qty < l.first_break) return l.vip_pct;
    if (l.second_break > 0 && l.qty >= l.second_break) return 0;
    if (vipL2Adj == null) return 0;
    return Math.min(Math.max(l.vip_pct + vipL2Adj, 0), 100);
  }

  /** Discount on a line.
   *  Sales side: the VIP discount — the same rule bill_save() applies.
   *  Purchase side: the line's own discount plus its share of the bill discount. */
  function lineDisc(l: Line): number {
    if (!cfg.isSalesSide) return money(ownDisc(l) + (billShare.get(l.uid) ?? 0));
    const pct = lineVipPct(l);
    return pct > 0 ? money((l.amount || 0) * pct / 100) : 0;
  }

  // ── Purchase discount (24 Nov 2026) ──
  /** "50" → 50; "10%" → 10% of base. null = blank or not a number. */
  function parseDisc(txt: string, base: number): number | null {
    const s = (txt || '').trim().replace(/,/g, '');
    if (s === '') return null;
    if (s.endsWith('%')) {
      const pct = parseFloat(s.slice(0, -1));
      return isFinite(pct) ? money(base * pct / 100) : null;
    }
    const n = parseFloat(s);
    return isFinite(n) ? money(n) : null;
  }
  /** The line's own discount, never below 0 or above its amount. */
  const ownDisc = (l: Line): number => Math.min(Math.max(l.disc || 0, 0), Math.max(l.amount || 0, 0));

  /** Bill discount share of each line (uid → amount), by net amount after
   *  the line's own discount; the last line takes the paisa left over. */
  let billShare = new Map<number, number>();
  let billDiscTotal = 0;
  function billDiscBase(ls: Line[]): number {
    return money(ls.reduce((s, l) => s + Math.max((l.amount || 0) - ownDisc(l), 0), 0));
  }
  function refreshBillShare(ls: Line[]): void {
    billShare = new Map();
    billDiscTotal = 0;
    if (cfg.isSalesSide) return;
    const txt = el.querySelector<HTMLInputElement>(`#${p}-bill-disc`)?.value ?? '';
    const base = billDiscBase(ls);
    const total = parseDisc(txt, base) ?? 0;
    if (total <= 0 || base <= 0) return;
    billDiscTotal = total;
    const parts = ls.filter(l => (l.amount || 0) - ownDisc(l) > 0);
    let left = total;
    parts.forEach((l, i) => {
      const net = (l.amount || 0) - ownDisc(l);
      const share = i === parts.length - 1 ? money(left) : money(total * net / base);
      billShare.set(l.uid, share);
      left = money(left - share);
    });
  }

  /** Purchase line: "Net 1,800.00 · 75.00 / PKT" under the discount box. */
  function pDiscNote(l: Line): string {
    const d = lineDisc(l);
    if (!(l.amount > 0)) return '';
    const net = money(l.amount - d);
    const uq = unitQty(l);
    const per = uq > 0 ? Math.round(net / uq * 100) / 100 : 0;
    const share = billShare.get(l.uid) ?? 0;
    return `${share > 0 ? `+${fmt(share)} bill disc.<br/>` : ''}Net ${fmt(net)}` +
      (l.qty > 0 ? `<br/>${fmt(per)} / ${escHtml(l.unit || 'unit')}` : '');
  }

  /** Price List rate for this line's quantity, or 0 when there is none to compare
   *  with (setting off, not a Sales Bill, no item, untracked item, no price). */
  function listRate(l: Line): number {
    if (rateTol == null || cfg.billType !== 'SB' || !l.item_locked || l.tracking_mode === 'NONE' || l.qty <= 0) return 0;
    return tierRate(l.base_rate, l.tiers, l.qty);
  }

  /** % difference from the Price List when the rate or amount was changed; null = not changed.
   *  Same test as _bill_price_edits() in the database. */
  function rateDiff(l: Line): number | null {
    const lr = listRate(l);
    if (lr <= 0) return null;
    if (Math.abs((l.amount || 0) - money(l.qty * lr)) <= 0.005 && Math.abs((l.rate || 0) - lr) < 0.005) return null;
    return Math.round(((l.amount || 0) / l.qty - lr) / lr * 10000) / 100;
  }
  const isChanged  = (l: Line): boolean => rateDiff(l) !== null;
  const isTooFar   = (l: Line): boolean => { const d = rateDiff(l); return d !== null && rateTol != null && Math.abs(d) > rateTol; };

  function rateNote(l: Line): string {
    const d = rateDiff(l);
    if (d === null) return '';
    const sign = d > 0 ? '+' : '';
    if (postReq) return `<span style="color:#059669;font-weight:600">${sign}${d}% — approved</span>`;
    return isTooFar(l)
      ? `<span style="color:#DC2626;font-weight:600">${sign}${d}% — over the ±${rateTol}% limit</span>`
      : `<span style="color:#B45309;font-weight:600">${sign}${d}% — needs approval</span>`;
  }

  function recalcDueDate(): void {
    if (modeEl.value !== 'Credit') return;
    const days = selectedParty?.due_days ?? defaultDueDays;
    const base = adInput.value || todayIso();
    const d = new Date(base);
    d.setDate(d.getDate() + (Number(days) || 0));
    dueEl.value = d.toISOString().slice(0, 10);
    updateDueInfo();
  }

  /** Shows the credit term as "X days" with a ±10% tolerance check against the
   *  party's own due_days (or the company default) — flags when the actual
   *  due date drifts outside that band, e.g. if the user hand-edits it. */
  function updateDueInfo(): void {
    if (modeEl.value !== 'Credit' || !dueEl.value) { dueInfoEl.textContent = ''; return; }
    const base = adInput.value || todayIso();
    const msPerDay = 86400000;
    const actualDays = Math.round((new Date(dueEl.value).getTime() - new Date(base).getTime()) / msPerDay);
    const expected = Number(selectedParty?.due_days ?? defaultDueDays) || 0;
    if (expected <= 0) {
      dueInfoEl.style.color = 'var(--muted)';
      dueInfoEl.textContent = `${actualDays} day${actualDays === 1 ? '' : 's'} credit`;
      return;
    }
    const low = expected * 0.9, high = expected * 1.1;
    const within = actualDays >= low && actualDays <= high;
    dueInfoEl.style.color = within ? '#059669' : '#D97706';
    dueInfoEl.textContent = within
      ? `${actualDays} days credit (term: ${expected} days)`
      : `${actualDays} days credit — outside normal term of ${expected} days (±10%: ${Math.round(low)}–${Math.round(high)})`;
  }
  dueEl.addEventListener('change', updateDueInfo);

  adInput.addEventListener('change', () => { nepInput.value = toBS(adInput.value || todayIso()); recalcDueDate(); });
  nepInput.addEventListener('change', () => {
    const iso = bsToIso(nepInput.value.trim().replace(/-/g, '/'));
    if (iso) adInput.value = iso;
  });

  // ── Payment mode toggling ──
  function updateModeUI(): void {
    const mode = modeEl.value;
    const isCredit = mode === 'Credit';
    // Sales side: the customer box also shows for Cash/Bank/Digital (optional).
    const showParty = isCredit || (cfg.isSalesSide && !!mode);
    bankWrapEl.hidden  = isCredit;
    bankLblEl.hidden   = isCredit;
    partyWrapEl.hidden = !showParty;
    partyLblEl.hidden  = !showParty;
    partyLblEl.innerHTML = isCredit
      ? `${cfg.partyLabel} <span style="color:red">*</span>`
      : `${cfg.partyLabel} <span style="font-weight:400;color:var(--muted);font-size:.75rem">(optional)</span>`;
    partyInEl.placeholder = !isCredit && cashParty
      ? `Leave blank for ${cashParty.name}, or type to pick a customer`
      : 'Type party, then select from the list';
    if (!isCredit && !selectedParty) partyNameEl.textContent = cashParty ? `${cashParty.name} (default)` : '';
    if (isCredit && !selectedParty) partyNameEl.textContent = '';
    dueLblEl.hidden    = !isCredit;
    dueWrapEl.hidden   = !isCredit;
    const modeMap: Record<string, string> = { Cash: 'Cash A/c', Bank: 'Bank Account', Digital: 'Digital A/c' };
    bankLblEl.innerHTML = (modeMap[mode] ?? 'Cash / Bank A/c') + ' <span style="color:red">*</span>';
    if (isCredit) recalcDueDate(); else updateDueInfo();
  }
  /** Changing the payment mode starts the header fresh: the account list is
   *  different per mode, and a customer picked under the old mode must not
   *  stay on screen (or on the bill) by accident. */
  function clearHeaderPicks(): void {
    bankInEl.value = ''; delete bankInEl.dataset['v']; bankNameEl.textContent = ''; bankNameEl.style.color = '';
    _bankRows = []; bankDropEl.hidden = true;
    selectedParty = null; partyInEl.value = ''; partyNameEl.textContent = ''; partyDropEl.hidden = true;
    dueEl.value = ''; dueInfoEl.textContent = '';
  }
  modeEl.addEventListener('change', () => {
    clearHeaderPicks();
    updateModeUI(); renderLines(); updateTotals();
    if (modeEl.value && modeEl.value !== 'Credit') void autoPickBank();
  });
  updateModeUI();

  // ── Bank account typeahead ──
  let bankTimer: ReturnType<typeof setTimeout>;
  // Last-fetched rows, kept so blur-commit (below) can accept an exact typed
  // match without requiring a click — mirrors attachLookup's onBlur behaviour.
  let _bankRows: { value: string; label: string }[] = [];
  bankInEl.addEventListener('input', () => {
    clearTimeout(bankTimer);
    bankTimer = setTimeout(() => fetchBankDrop(bankInEl.value.trim()), 250);
  });
  bankInEl.addEventListener('focus', () => fetchBankDrop(bankInEl.value.trim()));
  bankInEl.addEventListener('blur',  () => {
    setTimeout(() => {
      bankDropEl.hidden = true;
      const term = bankInEl.value.trim();
      if (!term || term.toLowerCase() === bankInEl.dataset['v']?.toLowerCase()) return;
      const lc = term.toLowerCase();
      const match = _bankRows.find(r => r.value.toLowerCase() === lc || r.label.toLowerCase() === lc);
      if (match) {
        selectBankRow(match.value, match.label);
      } else {
        bankInEl.value = bankInEl.dataset['v'] ?? '';
      }
    }, 200);
  });

  function selectBankRow(v: string, l: string): void {
    bankInEl.value = v; bankInEl.dataset['v'] = v; bankNameEl.style.color = ''; bankNameEl.textContent = l; bankDropEl.hidden = true;
  }

  /** Payment mode → the account Purpose tag whose accounts it may use
   *  (Account Master → Purpose). Strict: an untagged tenant gets a
   *  "not set up" message, never the whole Chart of Accounts. */
  const MODE_PURPOSE: Record<string, string> = { Cash: 'CASH', Bank: 'BANK', Digital: 'DIGITAL' };

  async function modeAccounts(term: string): Promise<{ value: string; label: string }[]> {
    const tag = MODE_PURPOSE[modeEl.value];
    if (!tag) return [];
    const rows = await rpc<{ value: string; label: string }[]>('lk_accounts',
      { ...ctx(), p_term: term || null, p_purpose: [tag], p_strict: true });
    return (rows ?? []).map(r => ({ value: r.value, label: r.label }));
  }

  function showNoAccount(): void {
    const mode = modeEl.value;
    bankNameEl.style.color = '#B45309';
    bankNameEl.textContent = `No ${mode} account set up. Tag one in Account Master (Purpose: ${mode}).`;
  }

  /** On choosing Cash/Bank/Digital: fill the account in when there is only one. */
  async function autoPickBank(): Promise<void> {
    const mode = modeEl.value;
    try {
      const rows = await modeAccounts('');
      if (modeEl.value !== mode) return;               // mode changed again meanwhile
      _bankRows = rows;
      if (rows.length === 1) selectBankRow(rows[0]!.value, rows[0]!.label);
      else if (!rows.length) showNoAccount();
    } catch { /* leave it for the user to pick */ }
  }

  async function fetchBankDrop(term: string): Promise<void> {
    try {
      const rows = await modeAccounts(term);
      _bankRows = rows;
      if (!rows.length) { bankDropEl.hidden = true; if (!term) showNoAccount(); return; }
      bankDropEl.innerHTML = rows.map(r => rowHtmlDrop(r.value, r.label)).join('');
      showDropAt(bankInEl, bankDropEl);
      wireDropClicks(bankDropEl, (v, l) => selectBankRow(v, l));
    } catch { bankDropEl.hidden = true; }
  }

  // ── Party typeahead ──
  let partyTimer: ReturnType<typeof setTimeout>;
  // Last-fetched rows, kept so blur-commit (below) can accept an exact typed
  // match without requiring a click — mirrors attachLookup's onBlur behaviour.
  let _partyRows: { code: string; name: string; type: string; due: string; mobile: string; tax: string; vip: boolean }[] = [];
  partyInEl.addEventListener('input', () => {
    clearTimeout(partyTimer);
    partyTimer = setTimeout(() => fetchPartyDrop(partyInEl.value.trim()), 250);
  });
  partyInEl.addEventListener('focus', () => fetchPartyDrop(partyInEl.value.trim()));
  partyInEl.addEventListener('blur',  () => {
    setTimeout(() => {
      partyDropEl.hidden = true;
      const term = partyInEl.value.trim();
      // Box cleared: drop the picked customer (non-credit bills fall back to Cash Customer).
      if (!term) {
        if (selectedParty) { selectedParty = null; partyNameEl.textContent = ''; updateModeUI(); renderLines(); updateTotals(); }
        return;
      }
      if (term.toLowerCase() === (selectedParty?.code ?? '').toLowerCase()) return;
      const lc = term.toLowerCase();
      const match = _partyRows.find(r => r.code.toLowerCase() === lc || r.name.toLowerCase() === lc);
      if (match) {
        selectPartyRow(match.code, match.name, match.type, match.due, match.mobile, match.tax, match.vip);
      } else {
        partyInEl.value = selectedParty?.code ?? '';
      }
    }, 200);
  });

  function selectPartyRow(code: string, name: string, type: string, dueRaw: string, mobile: string, tax: string, vip: boolean): void {
    partyInEl.value = code;
    partyNameEl.textContent = name + (type ? `  (${type})` : '') + (vip && cfg.isSalesSide ? '  — VIP customer' : '');
    selectedParty = {
      type, code, name, due_days: dueRaw ? Number(dueRaw) : null,
      mobile: mobile ?? '', tax_number: tax ?? '', is_vip: !!vip,
    };
    partyDropEl.hidden = true;
    recalcDueDate();
    renderLines(); updateTotals();
  }

  async function fetchPartyDrop(term: string): Promise<void> {
    try {
      // Sales side lists customers (Debtors, D) only; purchase side suppliers (Creditors, C) only.
      const rows = await rpc<any[]>('list_parties',
        { ...ctx(), p_party_type: cfg.isSalesSide ? 'D' : 'C', p_status: 'active', p_term: term || null });
      _partyRows = (rows ?? []).map((r: any) => ({
        code: r.party_code ?? '', name: r.party_name ?? '', type: r.party_type ?? '',
        due: String(r.due_days ?? ''), mobile: r.mobile ?? '', tax: r.tax_number ?? '', vip: !!r.is_vip,
      }));
      if (!rows?.length) { partyDropEl.hidden = true; return; }
      partyDropEl.innerHTML = rows.map(r => `
        <div class="${p}-pdi" data-code="${escAttr(r.party_code ?? '')}" data-name="${escAttr(r.party_name ?? '')}"
          data-type="${escAttr(r.party_type ?? '')}" data-due="${escAttr(String(r.due_days ?? ''))}"
          data-mobile="${escAttr(r.mobile ?? '')}" data-tax="${escAttr(r.tax_number ?? '')}" data-vip="${r.is_vip ? '1' : ''}"
          style="padding:6px 10px;cursor:pointer;font-size:.82rem;border-bottom:1px solid var(--border);
                 display:flex;gap:8px;align-items:center">
          <span style="font-family:monospace;font-weight:600;flex-shrink:0">${escHtml(r.party_code ?? '')}</span>
          <span style="color:var(--muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escHtml(r.party_name ?? '')}</span>
          <span style="font-size:.7rem;color:var(--muted);flex-shrink:0;margin-left:auto">${r.is_vip && cfg.isSalesSide ? '<strong style="color:#B45309">VIP</strong> ' : ''}${escHtml(r.party_type ?? '')}</span>
        </div>`).join('');
      showDropAt(partyInEl, partyDropEl);
      partyDropEl.querySelectorAll<HTMLElement>(`.${p}-pdi`).forEach(item => {
        item.addEventListener('mouseenter', () => item.style.background = 'var(--border)');
        item.addEventListener('mouseleave', () => item.style.background = '');
        item.addEventListener('mousedown', () => {
          selectPartyRow(
            item.dataset['code']!, item.dataset['name']!, item.dataset['type']!,
            item.dataset['due'] ?? '', item.dataset['mobile'] ?? '', item.dataset['tax'] ?? '',
            item.dataset['vip'] === '1'
          );
        });
      });
    } catch { partyDropEl.hidden = true; }
  }

  /** Opens a dropdown as position:fixed, sized/placed off the trigger input's
   *  own bounding rect. The line-items table sits inside a horizontally
   *  scrolling wrapper (overflow-x:auto), and per the CSS overflow spec a
   *  scroll container with overflow-x set forces overflow-y to 'auto' too —
   *  so a position:absolute dropdown gets silently clipped there. Fixed
   *  positioning escapes that clipping entirely. */
  function showDropAt(input: HTMLInputElement, drop: HTMLElement, minWidth = 0): void {
    const r = input.getBoundingClientRect();
    // A list may be wider than its box (item names), but never past the window edge.
    const w = Math.min(Math.max(r.width, minWidth), window.innerWidth - r.left - 8);
    drop.style.position = 'fixed';
    drop.style.top   = `${r.bottom + 2}px`;
    drop.style.left  = `${r.left}px`;
    drop.style.width = `${w}px`;
    drop.style.right = 'auto';
    drop.hidden = false;
  }

  function rowHtmlDrop(v: string, l: string): string {
    return `<div class="${p}-ddi" data-v="${escAttr(v)}" data-l="${escAttr(l)}"
      style="padding:6px 10px;cursor:pointer;font-size:.82rem;border-bottom:1px solid var(--border);
             display:flex;gap:8px;align-items:center">
      <span style="font-family:monospace;font-weight:600;flex-shrink:0">${escHtml(v)}</span>
      <span style="color:var(--muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escHtml(l)}</span>
    </div>`;
  }
  function wireDropClicks(dropEl: HTMLElement, onPick: (v: string, l: string) => void): void {
    dropEl.querySelectorAll<HTMLElement>(`.${p}-ddi`).forEach(item => {
      item.addEventListener('mouseenter', () => item.style.background = 'var(--border)');
      item.addEventListener('mouseleave', () => item.style.background = '');
      item.addEventListener('mousedown', () => onPick(item.dataset['v']!, item.dataset['l']!));
    });
  }

  // ── Lines ──
  const IN_STYLE = `width:100%;box-sizing:border-box;border:1px solid var(--border);
    border-radius:5px;padding:5px 7px;font-size:.82rem;background:var(--surface);color:var(--text)`;
  const showBatch = cfg.billType === 'PB' || cfg.billType === 'PR';

  renderLines();
  updateTotals();

  q(el, `#${p}-add-line`).addEventListener('click', () => {
    lines.push(makeLine());
    renderLines(); updateTotals();
    const inputs = Array.from(el.querySelectorAll<HTMLInputElement>(`.${p}-item-in`));
    inputs[inputs.length - 1]?.focus();
  });

  el.querySelector<HTMLInputElement>(`#${p}-sup-total`)?.addEventListener('input', () => updateTotals());
  el.querySelector<HTMLInputElement>(`#${p}-bill-disc`)?.addEventListener('input', () => updateTotals());
  q(el, `#${p}-save`).addEventListener('click', handleSave);
  q(el, `#${p}-print`).addEventListener('click', printInvoice);
  q(el, `#${p}-new`).addEventListener('click', () => {
    // Opened from Price Approvals (?req=): a fresh bill means leaving that link.
    if (reqParam > 0) { window.location.hash = cfg.route; return; }
    _uid = 0; buildView(el, cfg);
  });

  function renderLines(): void {
    const wrap = q<HTMLElement>(el, `#${p}-lines-wrap`);
    const H = 'font-size:.85rem;font-weight:700';
    const sub = (t: string) => `<div style="font-weight:400;font-size:.68rem;text-transform:none">${t}</div>`;
    const vatTxt = pricesIncludeVat ? 'incl. VAT' : 'before VAT';

    if (!cfg.isSalesSide) {
      // Purchase side (24 Nov 2026): Description sits under the Item (second line),
      // Box helper sits under Qty, Qty/Rate are always per unit, account column last.
      wrap.innerHTML = `
        <table class="data-table" style="min-width:${showBatch ? 1180 : 960}px;table-layout:fixed">
          <colgroup>
            <col style="width:330px"><col style="width:90px"><col style="width:105px">
            <col style="width:110px"><col style="width:105px"><col style="width:45px">
            ${showBatch ? `<col style="width:100px"><col style="width:120px">` : ''}
            <col style="width:95px"><col style="width:150px"><col style="width:36px">
          </colgroup>
          <thead>
            <tr>
              <th style="${H}">Item${sub('description below (optional)')}</th>
              <th style="text-align:right;${H}">Qty${sub('boxes, or units')}</th>
              <th style="text-align:right;${H}">Rate${sub(`per box / unit, ${vatTxt}`)}</th>
              <th style="text-align:right;${H}">Amount${sub('type bill amount')}</th>
              <th style="text-align:right;${H}">Discount${sub('from bill, or 10%')}</th>
              <th style="text-align:center;${H}">VAT</th>
              ${showBatch ? `<th style="${H}">Batch No</th><th style="${H}">Expiry Date</th>` : ''}
              <th style="${H}">Cost Centre</th>
              <th style="${H}">${cfg.acctColTitle}</th>
              <th></th>
            </tr>
          </thead>
          <tbody>${lines.map(l => rowHtml(l)).join('')}</tbody>
        </table>`;
    } else {
      wrap.innerHTML = `
        <table class="data-table" style="min-width:1175px;table-layout:fixed">
          <colgroup>
            <col style="width:320px"><col style="width:130px"><col style="width:65px">
            <col style="width:95px"><col style="width:105px"><col style="width:85px"><col style="width:55px">
            <col style="width:130px"><col style="width:100px">
            ${showBatch ? `<col style="width:110px"><col style="width:120px">` : ''}
            <col style="width:36px">
          </colgroup>
          <thead>
            <tr>
              <th style="${H}">Item</th>
              <th style="${H}">Description</th>
              <th style="text-align:right;${H}">Qty</th>
              <th style="text-align:right;${H}">Rate${sub(vatTxt)}</th>
              <th style="text-align:right;${H}">Amount${sub(pricesIncludeVat ? 'incl. VAT' : 'Qty × Rate')}</th>
              <th style="text-align:right;${H}">Discount${sub('VIP')}</th>
              <th style="text-align:center;${H}">VAT</th>
              <th style="${H}">${cfg.acctColTitle}</th>
              <th style="${H}">Cost Centre</th>
              ${showBatch ? `<th style="${H}">Batch No</th><th style="${H}">Expiry Date</th>` : ''}
              <th></th>
            </tr>
          </thead>
          <tbody>${lines.map(l => rowHtml(l)).join('')}</tbody>
        </table>`;
    }
    lines.forEach(l => wireRow(l));
    if (postReq) lockInputs();
  }

  /** Purchase side box entry (24 Nov 2026): when "Box of" is filled, Qty = boxes
   *  and Rate = per box. Stock is saved in units: qty × box size, rate ÷ box size. */
  const boxOn    = (l: Line): boolean => !cfg.isSalesSide && l.pk_size > 0;
  const unitQty  = (l: Line): number  => boxOn(l) ? Math.round(l.qty * l.pk_size * 1e4) / 1e4 : l.qty;
  const unitRate = (l: Line): number  => boxOn(l) ? Math.round(l.rate / l.pk_size * 1e6) / 1e6 : l.rate;
  function qtyUnitTxt(l: Line): string {
    const u = escHtml(l.unit || 'units');
    return boxOn(l) ? `box · = ${unitQty(l)} ${u}` : u;
  }
  function rateUnitTxt(l: Line): string {
    return boxOn(l) ? 'per box' : `per ${escHtml(l.unit || 'unit')}`;
  }

  function rowHtml(l: Line): string {
    const TD = 'padding:6px 8px;vertical-align:top';
    const DROP = `hidden style="position:absolute;top:100%;left:0;right:0;z-index:200;
          background:var(--surface);border:1px solid var(--border);border-radius:5px;
          box-shadow:0 4px 14px rgba(0,0,0,.14);max-height:200px;overflow-y:auto"`;
    const showPack = !cfg.isSalesSide && l.item_locked && l.tracking_mode === 'QTY' && !isBoxUnit(l.unit);

    const descInput = (extra: string) => `
        <input class="${p}-desc" data-uid="${l.uid}" type="text" value="${escHtml(l.description)}"
          placeholder="description (optional)" ${extra} style="${IN_STYLE}${cfg.isSalesSide ? '' : 'padding:2px 5px;font-size:.7rem;height:22px;margin-top:4px;color:var(--muted)'}" />`;

    const itemCell = `
      <td style="${TD};position:relative">
        <div style="display:flex;gap:4px;align-items:center">
          <input class="${p}-item-in" data-uid="${l.uid}" type="text"
            value="${l.item_locked ? escHtml(`${l.item_code} — ${l.item_name}`) : escHtml(l.item_code)}"
            placeholder="Type item name or code, then select from the list" ${l.item_locked ? 'readonly' : ''}
            style="${IN_STYLE}${l.item_locked ? 'background:var(--border);cursor:default' : ''}" />
          ${l.item_locked
            ? `<button class="${p}-item-clear" data-uid="${l.uid}" type="button" title="Change item"
                 style="background:none;border:none;cursor:pointer;color:#EF4444;font-size:1rem;
                        line-height:1;padding:3px 4px;flex-shrink:0">×</button>`
            : ''}
        </div>
        <div class="${p}-item-drop" data-uid="${l.uid}" ${DROP}></div>
        ${!cfg.isSalesSide ? descInput('tabindex="-1"') : ''}
        <div style="display:flex;gap:8px;font-size:.7rem;margin-top:2px">
          ${l.item_locked && l.hs_code ? `<span style="color:var(--muted);font-family:monospace">HS ${escHtml(l.hs_code)}</span>` : ''}
          <span class="${p}-novat" data-uid="${l.uid}" ${l.taxable ? 'hidden' : ''} style="color:#B45309;font-weight:600">* No VAT item</span>
        </div>
      </td>`;

    const descCell = cfg.isSalesSide ? `<td style="${TD}">${descInput('')}</td>` : '';

    const qtyCell = `
      <td style="${TD}">
        <input class="${p}-qty" data-uid="${l.uid}" type="number" min="0" step="0.01" value="${l.qty}"
          placeholder="0.00" style="${IN_STYLE}text-align:right;font-family:monospace" />
        ${showPack ? `
        <div style="display:flex;align-items:center;gap:3px;margin-top:4px;font-size:.66rem;color:var(--muted)">
          <span style="white-space:nowrap">Box of</span>
          <input class="${p}-pack" data-uid="${l.uid}" type="number" min="0" step="any" tabindex="-1"
            value="${l.pk_size || ''}" placeholder="—"
            title="Optional. Units in one box (e.g. 12). Then Qty = number of boxes and Rate = per box. Stock is saved in ${escAttr(l.unit || 'units')}."
            style="${IN_STYLE}padding:2px 5px;font-size:.7rem;height:22px;text-align:right" />
        </div>` : ''}
        ${!cfg.isSalesSide && l.item_locked ? `<div class="${p}-qunit" data-uid="${l.uid}" style="font-size:.66rem;color:var(--muted);margin-top:2px;text-align:right;white-space:nowrap">${qtyUnitTxt(l)}</div>` : ''}
      </td>`;

    const rateCell = `
      <td style="${TD}">
        <input class="${p}-rate" data-uid="${l.uid}" type="number" min="0" step="${cfg.isSalesSide ? '0.01' : 'any'}" value="${l.rate}"
          placeholder="0.00" style="${IN_STYLE}text-align:right;font-family:monospace" />
        ${cfg.isSalesSide && l.tiers.length
          ? `<div title="Quantity prices from the Price List" style="font-size:.68rem;color:var(--muted);margin-top:2px;text-align:right;white-space:nowrap">${
              escHtml(l.tiers.map(t => `${t.qty}+ @ ${t.price}`).join(', '))}</div>`
          : ''}
        ${!cfg.isSalesSide && l.item_locked ? `<div class="${p}-runit" data-uid="${l.uid}" style="font-size:.66rem;color:var(--muted);margin-top:2px;text-align:right">${rateUnitTxt(l)}</div>` : ''}
        <div class="${p}-rnote" data-uid="${l.uid}" style="font-size:.66rem;margin-top:2px;text-align:right">${rateNote(l)}</div>
      </td>`;

    const amtCell = `
      <td style="${TD}">
        <input class="${p}-amt" data-uid="${l.uid}" type="number" min="0" step="0.01" value="${l.amount.toFixed(2)}"
          style="${IN_STYLE}text-align:right;font-family:monospace" />
      </td>`;

    const discTd = cfg.isSalesSide ? `
      <td style="${TD};text-align:right;font-family:monospace;font-size:.82rem">
        <div class="${p}-disc" data-uid="${l.uid}" style="padding-top:6px">${discCell(l)}</div>
      </td>` : `
      <td style="${TD}">
        <input class="${p}-pdisc" data-uid="${l.uid}" type="text" inputmode="decimal" value="${escAttr(l.disc_txt)}"
          placeholder="0" title="Discount on this line from the supplier bill: an amount, or a % such as 10%"
          style="${IN_STYLE}text-align:right;font-family:monospace" />
        <div class="${p}-pnote" data-uid="${l.uid}" style="font-size:.66rem;color:var(--muted);margin-top:2px;text-align:right;line-height:1.35">${pDiscNote(l)}</div>
      </td>`;

    const vatCell = `
      <td style="${TD};text-align:center">
        <input class="${p}-tax" data-uid="${l.uid}" type="checkbox" ${l.taxable ? 'checked' : ''} disabled
          title="Set on the item (Item Master). Cannot be changed on the bill." style="margin-top:8px;cursor:not-allowed" />
      </td>`;

    const acctCell = `
      <td style="${TD};position:relative">
        <input class="${p}-acct-in" data-uid="${l.uid}" type="text" value="${escHtml(l.account_no)}"
          placeholder="Type account, then select from the list" ${l.item_locked ? 'readonly tabindex="-1"' : ''}
          style="${IN_STYLE}${l.item_locked ? 'background:var(--border);cursor:default' : ''}" />
        <div class="${p}-acct-drop" data-uid="${l.uid}" ${DROP}></div>
        <div class="${p}-acct-name" data-uid="${l.uid}" style="font-size:.7rem;color:var(--muted);margin-top:2px;
          white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${escHtml(l.account_name)}</div>
        ${l.account_missing
          ? `<div style="font-size:.68rem;color:#DC2626;margin-top:2px">
               ⚠ No ${cfg.isSalesSide ? 'sales' : 'purchase'} account set for this item — fix in Item Master</div>`
          : ''}
      </td>`;

    const ccCell = `
      <td style="${TD};position:relative">
        <input class="${p}-cc" data-uid="${l.uid}" type="text" value="${escHtml(l.cost_centre_code)}"
          placeholder="optional" style="${IN_STYLE}" />
        <div class="${p}-cc-drop" data-uid="${l.uid}" ${DROP}></div>
      </td>`;

    const batchCells = showBatch ? `
      <td style="${TD}">
        <input class="${p}-batch" data-uid="${l.uid}" type="text" value="${escHtml(l.batch_no)}"
          placeholder="${l.tracking_mode === 'QTY' ? 'optional' : '—'}" ${l.tracking_mode !== 'QTY' ? 'disabled' : ''}
          style="${IN_STYLE}" />
      </td>
      <td style="${TD}">
        <input class="${p}-expiry" data-uid="${l.uid}" type="date" data-ad-only value="${escHtml(l.expiry_date)}"
          ${l.tracking_mode !== 'QTY' ? 'disabled' : ''} style="${IN_STYLE}" />
      </td>` : '';

    const delCell = `
      <td style="padding:6px 4px;vertical-align:top;text-align:center">
        ${lines.length > 1
          ? `<button class="${p}-del" data-uid="${l.uid}" style="background:none;border:none;cursor:pointer;
               color:#EF4444;font-size:1.3rem;line-height:1;padding:3px 5px" title="Remove">×</button>`
          : ''}
      </td>`;

    const cells = cfg.isSalesSide
      ? itemCell + descCell + qtyCell + rateCell + amtCell + discTd + vatCell + acctCell + ccCell + batchCells + delCell
      : itemCell + qtyCell + rateCell + amtCell + discTd + vatCell + batchCells + ccCell + acctCell + delCell;
    return `<tr data-uid="${l.uid}">${cells}</tr>`;
  }

  function wireRow(line: Line): void {
    const row = el.querySelector<HTMLElement>(`tr[data-uid="${line.uid}"]`);
    if (!row) return;

    const qtyIn  = row.querySelector<HTMLInputElement>(`.${p}-qty`)!;
    const rateIn = row.querySelector<HTMLInputElement>(`.${p}-rate`)!;
    const amtIn  = row.querySelector<HTMLInputElement>(`.${p}-amt`)!;

    const recompute = () => {
      line.qty  = parseFloat(qtyIn.value)  || 0;
      line.rate = parseFloat(rateIn.value) || 0;
      line.amount = Math.round(line.qty * line.rate * 100) / 100;
      amtIn.value = line.amount.toFixed(2);
      updateTotals();
    };
    qtyIn.addEventListener('input', () => {
      // Sales side: the quantity decides the rate (Price List levels), unless
      // the rate on this line was typed by hand.
      if (cfg.isSalesSide && line.item_locked && line.tiers.length && !line.rate_manual) {
        rateIn.value = String(tierRate(line.base_rate, line.tiers, parseFloat(qtyIn.value) || 0));
      }
      // Purchase side, Amount already typed from the supplier bill: keep it,
      // and work the rate out again for the new quantity.
      if (!cfg.isSalesSide && line.amt_typed) {
        line.qty = parseFloat(qtyIn.value) || 0;
        if (line.qty > 0) {
          line.rate = Math.round(line.amount / line.qty * 1e6) / 1e6;
          rateIn.value = String(line.rate);
        }
        updateTotals();
        return;
      }
      recompute();
    });
    rateIn.addEventListener('input', () => { line.rate_manual = true; line.amt_typed = false; recompute(); });
    amtIn.addEventListener('input', () => {
      line.amount = parseFloat(amtIn.value) || 0;
      line.amt_typed = true;
      // Purchase side: the bill amount is the truth — work the rate out from it
      // (6 decimals), so Qty × Rate rounds back to exactly this amount.
      if (!cfg.isSalesSide) {
        const qty = parseFloat(qtyIn.value) || 0;
        if (qty > 0) {
          line.rate = Math.round(line.amount / qty * 1e6) / 1e6;
          rateIn.value = String(line.rate);
        }
      }
      updateTotals();
    });

    // Purchase side: line discount (amount or %), and the pack helper that fills Qty.
    row.querySelector<HTMLInputElement>(`.${p}-pdisc`)?.addEventListener('input', e => {
      line.disc_txt = (e.target as HTMLInputElement).value;
      line.disc = parseDisc(line.disc_txt, line.amount || 0) ?? 0;
      updateTotals();
    });
    // Box of N: Qty and Rate stay as typed (boxes, per box); only the meaning changes.
    const unitTexts = () => {
      const qu = row.querySelector<HTMLElement>(`.${p}-qunit`);
      const ru = row.querySelector<HTMLElement>(`.${p}-runit`);
      if (qu) qu.innerHTML = qtyUnitTxt(line);
      if (ru) ru.innerHTML = rateUnitTxt(line);
    };
    row.querySelector<HTMLInputElement>(`.${p}-pack`)?.addEventListener('input', e => {
      line.pk_size = parseFloat((e.target as HTMLInputElement).value) || 0;
      unitTexts();
      updateTotals();
    });
    if (!cfg.isSalesSide) qtyIn.addEventListener('input', unitTexts);

    row.querySelector<HTMLInputElement>(`.${p}-desc`)!.addEventListener('input', e => {
      line.description = (e.target as HTMLInputElement).value;
    });
    // VAT tick is read-only: it always follows the item's own setting (Item Master).
    // Cost Centre typeahead
    const ccIn = row.querySelector<HTMLInputElement>(`.${p}-cc`)!;
    const ccDrop = row.querySelector<HTMLElement>(`.${p}-cc-drop`)!;
    let ccTimer: ReturnType<typeof setTimeout>;
    ccIn.addEventListener('input', () => {
      line.cost_centre_code = ccIn.value.trim().toUpperCase();
      clearTimeout(ccTimer);
      ccTimer = setTimeout(() => fetchCcDrop(line, ccIn, ccDrop, ccIn.value.trim()), 250);
    });
    ccIn.addEventListener('focus', () => fetchCcDrop(line, ccIn, ccDrop, ccIn.value.trim()));
    ccIn.addEventListener('blur', () => { setTimeout(() => { ccDrop.hidden = true; }, 200); });
    row.querySelector<HTMLInputElement>(`.${p}-batch`)?.addEventListener('input', e => {
      line.batch_no = (e.target as HTMLInputElement).value;
    });
    row.querySelector<HTMLInputElement>(`.${p}-expiry`)?.addEventListener('change', e => {
      line.expiry_date = (e.target as HTMLInputElement).value;
    });

    // Item pick list — only a real pick from the dropdown sets item_code (never free
    // text), so a bill line can never reference an item that doesn't exist.
    const itemIn = row.querySelector<HTMLInputElement>(`.${p}-item-in`)!;
    const itemDrop = row.querySelector<HTMLElement>(`.${p}-item-drop`)!;
    if (!line.item_locked) {
      let itTimer: ReturnType<typeof setTimeout>;
      itemIn.addEventListener('input', () => {
        clearTimeout(itTimer);
        itTimer = setTimeout(() => fetchItemDrop(line, itemIn, itemDrop, itemIn.value.trim()), 250);
      });
      itemIn.addEventListener('focus', () => fetchItemDrop(line, itemIn, itemDrop, itemIn.value.trim()));
      itemIn.addEventListener('blur', () => {
        setTimeout(() => {
          itemDrop.hidden = true;
          // Typed text that was never picked isn't a real item — clear it back out.
          if (!line.item_locked) itemIn.value = '';
        }, 200);
      });
    }
    row.querySelector<HTMLButtonElement>(`.${p}-item-clear`)?.addEventListener('click', () => {
      line.item_code = ''; line.item_name = ''; line.hs_code = ''; line.item_locked = false;
      line.tiers = []; line.rate_manual = false; line.amt_typed = false; line.base_rate = 0; line.vip_pct = 0; line.first_break = 0; line.second_break = 0;
      line.unit = ''; line.pk_n = 0; line.pk_size = 0;
      line.account_missing = false; line.account_no = ''; line.account_name = '';
      line.tracking_mode = ''; line.rate = 0; line.amount = Math.round(line.qty * line.rate * 100) / 100;
      renderLines(); updateTotals();
      el.querySelector<HTMLInputElement>(`.${p}-item-in[data-uid="${line.uid}"]`)?.focus();
    });

    // Account typeahead — disabled once an item has locked the account in.
    const acctIn = row.querySelector<HTMLInputElement>(`.${p}-acct-in`)!;
    const acctDrop = row.querySelector<HTMLElement>(`.${p}-acct-drop`)!;
    if (!line.item_locked) {
      let acTimer: ReturnType<typeof setTimeout>;
      acctIn.addEventListener('input', () => {
        line.account_no = acctIn.value.trim();
        clearTimeout(acTimer);
        acTimer = setTimeout(() => fetchAcctDrop(line, acctIn, acctDrop, acctIn.value.trim()), 250);
      });
      acctIn.addEventListener('focus', () => fetchAcctDrop(line, acctIn, acctDrop, acctIn.value.trim()));
      acctIn.addEventListener('blur', () => { setTimeout(() => { acctDrop.hidden = true; }, 200); });
    }

    row.querySelector<HTMLButtonElement>(`.${p}-del`)?.addEventListener('click', () => {
      lines = lines.filter(x => x.uid !== line.uid);
      renderLines(); updateTotals();
    });
  }

  async function fetchItemDrop(line: Line, input: HTMLInputElement, drop: HTMLElement, term: string): Promise<void> {
    try {
      const res = await lookupData('items', term);
      if (!res.rows.length) { drop.hidden = true; return; }
      drop.innerHTML = res.rows.map(r => `
        <div class="${p}-idi" data-v="${escAttr(r.value)}" data-l="${escAttr(r.label)}"
          data-rate="${escAttr(String(r.row['default_rate'] ?? 0))}"
          data-tax="${escAttr(String(r.row['taxable'] ?? true))}"
          data-sacc="${escAttr(String(r.row['sales_account_no'] ?? ''))}"
          data-pacc="${escAttr(String(r.row['purchase_account_no'] ?? ''))}"
          data-track="${escAttr(String(r.row['tracking_mode'] ?? 'QTY'))}"
          data-hs="${escAttr(String(r.row['hs_code'] ?? ''))}"
          data-brk="${escAttr(JSON.stringify(r.row['breaks'] ?? []))}"
          data-vip="${escAttr(String(r.row['vip_disc_pct'] ?? 0))}"
          data-unit="${escAttr(String(r.row['unit'] ?? ''))}"
          style="padding:6px 10px;cursor:pointer;font-size:.82rem;border-bottom:1px solid var(--border);
                 display:flex;gap:8px;align-items:center">
          <span style="font-family:monospace;font-weight:600;flex-shrink:0">${escHtml(r.value)}</span>
          <span style="color:var(--muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${escAttr(r.label)}">${escHtml(r.label)}</span>
        </div>`).join('');
      showDropAt(input, drop, 480);
      drop.querySelectorAll<HTMLElement>(`.${p}-idi`).forEach(item => {
        item.addEventListener('mouseenter', () => item.style.background = 'var(--border)');
        item.addEventListener('mouseleave', () => item.style.background = '');
        item.addEventListener('mousedown', () => {
          line.item_code = item.dataset['v']!;
          line.item_name = item.dataset['l']!;
          line.hs_code = item.dataset['hs'] ?? '';
          line.unit = item.dataset['unit'] ?? '';
          line.pk_n = 0; line.pk_size = 0;
          line.item_locked = true;
          line.description = line.description || item.dataset['l']!;
          line.taxable = item.dataset['tax'] === 'true';
          line.tracking_mode = (item.dataset['track'] as 'NONE' | 'QTY') || 'QTY';
          // Rate defaults to 0 for untracked (NONE) items; QTY-tracked items default
          // to the item's own price, which the user can still override.
          line.base_rate = line.tracking_mode === 'NONE' ? 0 : (parseFloat(item.dataset['rate'] ?? '0') || 0);
          line.rate_manual = false; line.amt_typed = false;
          line.tiers = [];
          line.vip_pct = parseFloat(item.dataset['vip'] ?? '0') || 0;
          line.first_break = 0;
          line.second_break = 0;
          try {
            const all = JSON.parse(item.dataset['brk'] || '[]') as { qty: unknown }[];
            const qs = (Array.isArray(all) ? all : []).map(t => Number(t.qty)).filter(n => isFinite(n) && n > 0);
            line.first_break = qs.length ? Math.min(...qs) : 0;
            const above = qs.filter(n => n > line.first_break);
            line.second_break = above.length ? Math.min(...above) : 0;
          } catch { line.first_break = 0; line.second_break = 0; }
          if (cfg.isSalesSide && line.tracking_mode !== 'NONE') {
            try {
              const raw = JSON.parse(item.dataset['brk'] || '[]') as { qty: unknown; price: unknown }[];
              line.tiers = (Array.isArray(raw) ? raw : [])
                .map(t => ({ qty: Number(t.qty), price: Number(t.price) }))
                .filter(t => isFinite(t.qty) && isFinite(t.price) && t.qty > 0)
                .sort((a, b) => a.qty - b.qty);
            } catch { line.tiers = []; }
          }
          // Sales side: the price for the quantity already on the line.
          line.rate = tierRate(line.base_rate, line.tiers, line.qty);
          line.amount = Math.round(line.qty * line.rate * 100) / 100;
          const acct = cfg.isSalesSide ? item.dataset['sacc'] : item.dataset['pacc'];
          line.account_no = acct || '';
          line.account_name = '';
          line.account_missing = !acct;
          input.value = line.item_code;
          drop.hidden = true;
          renderLines(); updateTotals();
        });
      });
    } catch { drop.hidden = true; }
  }

  async function fetchAcctDrop(line: Line, input: HTMLInputElement, drop: HTMLElement, term: string): Promise<void> {
    try {
      const res = await lookupData('accounts', term);
      if (!res.rows.length) { drop.hidden = true; return; }
      drop.innerHTML = res.rows.map(r => rowHtmlDrop(r.value, r.label)).join('');
      showDropAt(input, drop);
      wireDropClicks(drop, (v, l) => {
        line.account_no = v; line.account_name = l;
        input.value = v; drop.hidden = true;
        const nameEl = el.querySelector<HTMLElement>(`.${p}-acct-name[data-uid="${line.uid}"]`);
        if (nameEl) nameEl.textContent = l;
      });
    } catch { drop.hidden = true; }
  }

  async function fetchCcDrop(line: Line, input: HTMLInputElement, drop: HTMLElement, term: string): Promise<void> {
    try {
      const res = await lookupData('cost_centres', term);
      if (!res.rows.length) { drop.hidden = true; return; }
      drop.innerHTML = res.rows.map(r => rowHtmlDrop(r.value, r.label)).join('');
      showDropAt(input, drop);
      wireDropClicks(drop, (v) => {
        line.cost_centre_code = v;
        input.value = v; drop.hidden = true;
      });
    } catch { drop.hidden = true; }
  }

  // ── Totals ──
  /** Bill totals, worked out the same way bill_save() does it.
   *  VAT on top (the default):  grand = sum of lines + VAT on the taxable ones.
   *  Prices include VAT:        grand = sum of lines; the VAT is taken out of
   *  the taxable part once, on the bill total, so the total never moves. */
  interface Totals { gross: number; disc: number; nonTaxable: number; taxable: number; vat: number; grand: number; }

  /** Order: amounts (qty x rate) → total → less discount → VAT on the taxable
   *  lines only. Exempt lines are non-taxable. Same as bill_save(). */
  function calcTotals(ls: Line[]): Totals {
    if (!cfg.isSalesSide) {
      // a "10%" line discount follows the line amount
      ls.forEach(l => { if (l.disc_txt.trim().endsWith('%')) l.disc = parseDisc(l.disc_txt, l.amount || 0) ?? 0; });
      refreshBillShare(ls);
    }
    const gross     = money(ls.reduce((s, l) => s + (l.amount || 0), 0));
    const disc       = money(ls.reduce((s, l) => s + lineDisc(l), 0));
    const nonTaxable = money(ls.reduce((s, l) => s + (l.taxable ? 0 : (l.amount || 0) - lineDisc(l)), 0));
    const taxedPart  = money(gross - disc - nonTaxable);   // taxable lines after discount
    if (pricesIncludeVat) {
      const vat = money(taxedPart - money(taxedPart / (1 + vatPct / 100)));
      return { gross, disc, nonTaxable, taxable: money(taxedPart - vat), vat, grand: money(gross - disc) };
    }
    const vat = Math.round(taxedPart * vatPct) / 100;
    return { gross, disc, nonTaxable, taxable: taxedPart, vat, grand: money(gross - disc + vat) };
  }

  function discCell(l: Line): string {
    const d = lineDisc(l);
    if (d > 0) return `${fmt(d)}<div style="font-size:.66rem;color:var(--muted)">${lineVipPct(l)}%</div>`;
    if (vipOn() && l.vip_pct > 0 && l.first_break > 0 && l.qty >= l.first_break)
      return `<span style="font-size:.66rem;color:var(--muted)" title="VIP discount is only below ${l.first_break}">qty price</span>`;
    return '<span style="color:var(--muted)">—</span>';
  }

  /** Purchase side: the optional "Supplier bill total" box. null = left blank. */
  function supplierTotal(): number | null {
    const v = el.querySelector<HTMLInputElement>(`#${p}-sup-total`)?.value.trim() ?? '';
    if (v === '') return null;
    const n = parseFloat(v);
    return isFinite(n) ? money(n) : null;
  }

  function updateTotals(): void {
    const t = calcTotals(lines);
    const supChk = el.querySelector<HTMLElement>(`#${p}-sup-check`);
    if (supChk) {
      const st = supplierTotal();
      const diff = st == null ? 0 : money(t.grand - st);
      supChk.innerHTML = st == null ? ''
        : Math.abs(diff) < 0.005 ? '<span style="color:#15803D;font-weight:600">✓ Matches the bill</span>'
        : `<span style="color:#DC2626;font-weight:600">Differs by ${fmt(Math.abs(diff))} (screen is ${diff > 0 ? 'more' : 'less'})</span>`;
    }
    const bdInfo = el.querySelector<HTMLElement>(`#${p}-bill-disc-info`);
    if (bdInfo) {
      const txt = el.querySelector<HTMLInputElement>(`#${p}-bill-disc`)?.value.trim() ?? '';
      const base = billDiscBase(lines);
      const want = parseDisc(txt, base);
      bdInfo.innerHTML = txt === '' ? ''
        : want == null || want < 0 ? '<span style="color:#DC2626;font-weight:600">Not a valid amount</span>'
        : want > base ? `<span style="color:#DC2626;font-weight:600">More than the lines (${fmt(base)})</span>`
        : `Shared over ${billShare.size} line${billShare.size === 1 ? '' : 's'}: ${fmt(billDiscTotal)}`;
    }
    lines.forEach(l => {
      const c = el.querySelector<HTMLElement>(`.${p}-disc[data-uid="${l.uid}"]`);
      if (c) c.innerHTML = discCell(l);
      const pn = el.querySelector<HTMLElement>(`.${p}-pnote[data-uid="${l.uid}"]`);
      if (pn) pn.innerHTML = pDiscNote(l);
      const n = el.querySelector<HTMLElement>(`.${p}-rnote[data-uid="${l.uid}"]`);
      if (n) n.innerHTML = rateNote(l);
    });
    // Sales Bill with a changed rate: Save sends it for approval instead.
    const sb = el.querySelector<HTMLButtonElement>(`#${p}-save`);
    if (sb && !saving) {
      sb.textContent = postReq ? 'Post approved bill'
        : lines.some(isChanged) ? 'Send for approval' : 'Save';
    }
    const totalsEl = q<HTMLElement>(el, `#${p}-totals`);
    const row = (label: string, v: number, strong = false) =>
      `<div style="display:flex;justify-content:space-between;gap:24px${strong ? ';font-weight:700;font-size:1.05rem' : ''}"><span>${label}</span><span>${fmt(v)}</span></div>`;
    totalsEl.innerHTML =
      row(pricesIncludeVat ? 'Total (incl. VAT)' : 'Total', t.gross) +
      (t.disc > 0 ? row(cfg.isSalesSide ? 'Less: VIP discount' : 'Less: Discount', t.disc) : '') +
      (t.nonTaxable > 0 ? row('Non-taxable', t.nonTaxable) : '') +
      row('Taxable', t.taxable) +
      row(`VAT (${vatPct}%)`, t.vat) +
      row('Grand Total', t.grand, true);
  }

  // ── Print (a real invoice layout, opened in its own window so the app
  //    chrome — sidebar, buttons — never bleeds into the printed page) ──
  function printInvoice(): void {
    const mode = modeEl.value;
    const billDate = adInput.value || todayIso();
    const billDateNep = nepInput.value;
    const narration = q<HTMLInputElement>(el, `#${p}-narration`).value;
    const footerNote = q<HTMLTextAreaElement>(el, `#${p}-footer-note`).value;

    const printLines = lines.filter(l => l.amount > 0 || l.account_no.trim());
    if (!printLines.length) {
      showAlert(el, p, 'Add at least one line before printing.', 'error');
      return;
    }
    // A changed rate needs approval first: no VAT bill may be printed before the bill exists.
    if (!savedBillNo && printLines.some(isChanged)) {
      showAlert(el, p, 'This bill has a changed rate. It can be printed only after it is approved and posted.', 'error');
      return;
    }

    const bp = billParty();
    const payLine = mode && mode !== 'Credit'
      ? `Payment: <strong>${escHtml(mode)}</strong>${bankNameEl.textContent ? ` — ${escHtml(bankNameEl.textContent)}` : ''}`
      : '';
    const partyBlock = bp
      ? `<strong>${escHtml(bp.name)}</strong>${bp.code === 'CASH' ? '' : ` (${escHtml(bp.code)})`}<br/>
         ${bp.mobile ? `Mobile: ${escHtml(bp.mobile)}<br/>` : ''}
         ${bp.tax_number ? `PAN/VAT No: ${escHtml(bp.tax_number)}<br/>` : ''}
         ${payLine}`
      : mode
        ? `Payment: <strong>${escHtml(mode)}</strong>${bankNameEl.textContent ? ` — ${escHtml(bankNameEl.textContent)}` : ''}`
        : '—';

    const t = calcTotals(printLines);
    const anyExempt = printLines.some(l => !l.taxable);

    // HS Code column prints only when at least one line carries a code, so a
    // business that never uses HS codes keeps the same invoice as before.
    const showHs = printLines.some(l => l.hs_code);

    const rowsHtml = printLines.map((l, i) => `
      <tr>
        <td style="text-align:center">${i + 1}</td>
        ${showHs ? `<td>${escHtml(l.hs_code)}</td>` : ''}
        <td>${escHtml(l.item_code ? `${l.item_code} — ${l.description || l.item_name}` : (l.description || ''))}${l.taxable ? '' : ' <strong>*</strong>'}</td>
        <td style="text-align:right">${l.qty || ''}</td>
        <td style="text-align:right">${l.qty ? fmt(l.rate) : ''}</td>
        <td style="text-align:right">${fmt(l.amount)}</td>
      </tr>`).join('');

    let dueRow = '';
    if (mode === 'Credit' && dueEl.value) {
      const msPerDay = 86400000;
      const creditDays = Math.round((new Date(dueEl.value).getTime() - new Date(billDate).getTime()) / msPerDay);
      dueRow = `<div><span class="lbl">Due Date</span> ${escHtml(dueEl.value)}</div>
                <div><span class="lbl">Credit Term</span> ${creditDays} day${creditDays === 1 ? '' : 's'}</div>`;
    }

    const title = cfg.docTitle;
    const companyMeta = [company.address, company.phone ? `Ph: ${company.phone}` : '', company.pan_no ? `PAN/VAT No: ${company.pan_no}` : '']
      .filter(Boolean).map(v => escHtml(String(v))).join(' &nbsp;|&nbsp; ');

    const html = `<!doctype html><html><head><meta charset="utf-8"><title>${escHtml(title)} ${escHtml(savedBillNo ?? '')}</title>
<style>
  * { box-sizing: border-box; }
  body { font-family: Arial, Helvetica, sans-serif; color:#111; margin:0; padding:32px; font-size:13px; }
  .header { text-align:center; margin-bottom:18px; border-bottom:2px solid #111; padding-bottom:12px; }
  .company-name { font-size:22px; font-weight:700; letter-spacing:.3px; }
  .company-meta { font-size:11.5px; color:#444; margin-top:2px; }
  .doc-title { font-size:15px; font-weight:700; letter-spacing:1.5px; margin-top:10px; }
  .meta-row { display:flex; justify-content:space-between; margin:16px 0; gap:24px; }
  .meta-block { font-size:12px; line-height:1.7; }
  .meta-block .lbl { color:#666; font-size:10.5px; text-transform:uppercase; letter-spacing:.5px; }
  table { width:100%; border-collapse:collapse; margin-top:10px; }
  th, td { border:1px solid #ccc; padding:6px 8px; font-size:12px; }
  th { background:#f3f4f6; text-align:left; font-size:11px; text-transform:uppercase; letter-spacing:.3px; }
  .totals { width:280px; margin-left:auto; margin-top:12px; font-size:13px; }
  .totals div { display:flex; justify-content:space-between; padding:3px 0; }
  .totals .grand { border-top:2px solid #111; margin-top:4px; padding-top:6px; font-weight:700; font-size:15px; }
  .footer { margin-top:50px; display:flex; justify-content:space-between; font-size:12px; }
  .sign { width:200px; text-align:center; border-top:1px solid #999; padding-top:6px; margin-top:50px; }
  .note { margin-top:22px; font-size:11.5px; color:#555; }
  @page { margin: 14mm; }
</style></head>
<body>
  <div class="header">
    <div class="company-name">${escHtml(company.company_name || '')}</div>
    <div class="company-meta">${companyMeta}</div>
    <div class="doc-title">${escHtml(title)}</div>
  </div>

  <div class="meta-row">
    <div class="meta-block">
      <div class="lbl">${escHtml(cfg.partyLabel)}</div>
      ${partyBlock}
    </div>
    <div class="meta-block" style="text-align:right">
      <div><span class="lbl">Bill No</span> <strong>${escHtml(savedBillNo ?? '(not yet saved)')}</strong></div>
      <div><span class="lbl">Date</span> ${escHtml(billDate)} (${escHtml(billDateNep)} BS)</div>
      ${dueRow}
    </div>
  </div>

  <table>
    <thead><tr>
      <th style="width:34px">S.N.</th>${showHs ? `<th style="width:84px">HS Code</th>` : ''}<th>Description</th>
      <th style="width:70px;text-align:right">Qty</th>
      <th style="width:90px;text-align:right">Rate${pricesIncludeVat ? ' (incl. VAT)' : ''}</th>
      <th style="width:100px;text-align:right">Amount${pricesIncludeVat ? ' (incl. VAT)' : ''}</th>
    </tr></thead>
    <tbody>${rowsHtml}</tbody>
  </table>

  <div class="totals">
    <div><span>Total${pricesIncludeVat ? ' (incl. VAT)' : ''}</span><span>${fmt(t.gross)}</span></div>
    ${t.disc > 0 ? `<div><span>Less: Discount</span><span>${fmt(t.disc)}</span></div>` : ''}
    ${t.nonTaxable > 0 ? `<div><span>Non-taxable Amount</span><span>${fmt(t.nonTaxable)}</span></div>` : ''}
    <div><span>Taxable Amount</span><span>${fmt(t.taxable)}</span></div>
    <div><span>VAT (${vatPct}%)</span><span>${fmt(t.vat)}</span></div>
    <div class="grand"><span>Grand Total</span><span>${fmt(t.grand)}</span></div>
  </div>
  ${anyExempt ? `<div class="note">* No VAT item (exempt)</div>` : ''}

  ${narration ? `<div class="note"><strong>Narration:</strong> ${escHtml(narration)}</div>` : ''}
  ${footerNote ? `<div class="note">${escHtml(footerNote)}</div>` : ''}

  <div class="footer">
    <div class="sign">Prepared By</div>
    <div class="sign">${cfg.isSalesSide ? 'Received By' : 'Checked By'}</div>
    <div class="sign">Authorized Signatory</div>
  </div>
</body></html>`;

    const w = window.open('', '_blank', 'width=900,height=1000');
    if (!w) { showAlert(el, p, 'Please allow pop-ups for this site to print the invoice.', 'error'); return; }
    w.document.open();
    w.document.write(html);
    w.document.close();
    w.focus();
    setTimeout(() => w.print(), 300);
  }

  // ── Save ──
  async function handleSave(): Promise<void> {
    if (saving) return;
    if (postReq) { await postApproved(); return; }
    if (sentReqId) {
      showAlert(el, p, `This bill was already sent for approval as request <strong>#${sentReqId}</strong>. ` +
        `Use New / Clear to start another bill.`, 'error');
      return;
    }

    const mode = modeEl.value;
    if (!mode) { showAlert(el, p, `Please select a payment mode.`, 'error'); return; }
    if (mode !== 'Credit' && !bankInEl.value.trim()) {
      showAlert(el, p, 'Please select the cash / bank account.', 'error'); return;
    }
    if (mode === 'Credit' && !selectedParty) {
      showAlert(el, p, `Please select ${cfg.partyLabel.toLowerCase()}.`, 'error'); return;
    }
    const activeLines = lines.filter(l => l.item_locked || l.account_no.trim() || l.amount > 0);
    const missingAcct = activeLines.filter(l => l.item_locked && l.account_missing);
    if (missingAcct.length) {
      const codes = missingAcct.map(l => l.item_code).join(', ');
      showAlert(el, p,
        `Cannot save: item(s) <strong>${escHtml(codes)}</strong> have no ` +
        `${cfg.isSalesSide ? 'sales' : 'purchase'} account configured. Set it in Item Master first.`,
        'error');
      return;
    }
    const validLines = activeLines.filter(l => l.account_no.trim() && l.amount > 0);
    if (!validLines.length) {
      showAlert(el, p, 'Add at least one line with an account and amount.', 'error'); return;
    }
    if (validLines.length !== activeLines.length) {
      showAlert(el, p, 'Every line needs both an account and an amount greater than zero.', 'error'); return;
    }
    const tooFar = validLines.filter(isTooFar);
    if (tooFar.length) {
      showAlert(el, p,
        `Cannot save: the rate of <strong>${escHtml(tooFar.map(l => l.item_code).join(', '))}</strong> is changed by more than ` +
        `±${rateTol}% from the Price List. Use a rate within the limit, or the Price List rate.`, 'error');
      return;
    }
    if (!cfg.isSalesSide) {
      const badDisc = validLines.filter(l =>
        (l.disc_txt.trim() !== '' && parseDisc(l.disc_txt, l.amount) == null) || l.disc < 0 || l.disc > l.amount);
      if (badDisc.length) {
        showAlert(el, p,
          `Cannot save: a line discount is not valid (it must be an amount or a %, and not more than the line amount). ` +
          `Check line(s) ${badDisc.map(l => lines.indexOf(l) + 1).join(', ')}.`, 'error');
        return;
      }
      const bdTxt = el.querySelector<HTMLInputElement>(`#${p}-bill-disc`)?.value.trim() ?? '';
      if (bdTxt !== '') {
        const base = billDiscBase(validLines);
        const want = parseDisc(bdTxt, base);
        if (want == null || want < 0 || want > base) {
          showAlert(el, p,
            `Cannot save: the Bill discount must be an amount or a %, and not more than the lines after their own discount (${fmt(base)}).`, 'error');
          return;
        }
      }
    }
    const supTot = supplierTotal();
    if (supTot != null) {
      const diff = money(calcTotals(lines).grand - supTot);
      if (Math.abs(diff) >= 0.005) {
        showAlert(el, p,
          `Cannot save: the Grand Total differs from the Supplier bill total by <strong>${fmt(Math.abs(diff))}</strong>. ` +
          `Check each line's Amount against the supplier bill, or clear the Supplier bill total box.`, 'error');
        return;
      }
    }
    const needsApproval = validLines.some(isChanged);

    saving = true;
    const saveBtn = q<HTMLButtonElement>(el, `#${p}-save`);
    saveBtn.disabled = true; saveBtn.textContent = needsApproval ? 'Sending…' : 'Saving…';

    const narration = q<HTMLInputElement>(el, `#${p}-narration`).value;
    if (!cfg.isSalesSide) calcTotals(validLines);   // bill discount shares for exactly these lines
    const payloadLines: BillLinePayload[] = validLines.map(l => ({
      item_code: l.item_code || null,
      description: l.description || narration || cfg.title,
      qty: unitQty(l), rate: unitRate(l), amount: l.amount, taxable: l.taxable,
      // Purchase side: the supplier-bill discount (line + share of bill discount).
      // Sales side sends none — bill_save() works out the VIP discount itself.
      ...(!cfg.isSalesSide ? { discount_amount: lineDisc(l) } : {}),
      account_no: l.account_no, cost_centre_code: l.cost_centre_code || null,
      ...(showBatch && l.tracking_mode === 'QTY'
        ? { batch_no: l.batch_no || null, expiry_date: l.expiry_date || null }
        : {}),
    }));

    const payload: BillSavePayload = {
      bill_type: cfg.billType,
      bill_date: adInput.value,
      bill_date_nep: nepInput.value.replace(/-/g, '/'),
      // Credit: the picked party. Sales Cash/Bank/Digital: picked customer or Cash Customer.
      party_type: billParty()?.type ?? null,
      party_code: billParty()?.code ?? null,
      payment_mode: mode as any,
      bank_account_no: mode !== 'Credit' ? bankInEl.value.trim() : null,
      due_date: mode === 'Credit' ? (dueEl.value || null) : null,
      narration,
      footer_note: q<HTMLTextAreaElement>(el, `#${p}-footer-note`).value,
      lines: payloadLines,
    };

    try {
      if (needsApproval) {
        await sendForApproval(payload);
      } else {
        try {
          const [result] = await billSave(payload);
          savedBillNo = result?.bill_no ?? null;
          showAlert(el, p,
            `Saved as <strong>${escHtml(savedBillNo ?? 'bill')}</strong>. ` +
            `You can Print it now, or start a new ${cfg.title.toLowerCase()}.`,
            'success');
        } catch (err) {
          // The database found a changed rate the screen did not: send it for approval instead.
          if (err instanceof Error && /PRICE_APPROVAL_NEEDED/.test(err.message)) await sendForApproval(payload);
          else throw err;
        }
      }
    } catch (err) {
      showAlert(el, p, `Save failed: ${err instanceof Error ? err.message : err}`, 'error');
    } finally {
      saving = false; saveBtn.disabled = !!sentReqId;
      updateTotals();
    }
  }

  /** Sales Bill with a changed rate: no bill is created, it goes to the approval stack. */
  async function sendForApproval(payload: BillSavePayload): Promise<void> {
    const r = await priceRequestSubmit(payload);
    sentReqId = r.req_id;
    showAlert(el, p,
      `Sent for approval as request <strong>#${r.req_id}</strong>. The bill is <strong>not created yet</strong> ` +
      `(no bill number, nothing posted, cannot be printed). A manager approves it in ` +
      `<a href="#price-approval">Sales → Price Approvals</a>; after that, open it there and post it.`,
      'success');
  }

  /** #sale-bill-form?req=ID: create the real bill from the approved request. */
  async function postApproved(): Promise<void> {
    if (!postReq || savedBillNo) return;
    saving = true;
    const saveBtn = q<HTMLButtonElement>(el, `#${p}-save`);
    saveBtn.disabled = true; saveBtn.textContent = 'Posting…';
    try {
      const r = await priceRequestPost(postReq.req_id, adInput.value || todayIso(), nepInput.value.replace(/-/g, '/'));
      savedBillNo = r.new_bill_no;
      showAlert(el, p, `Posted as <strong>${escHtml(savedBillNo)}</strong>. You can Print it now.`, 'success');
    } catch (err) {
      showAlert(el, p, `Post failed: ${err instanceof Error ? err.message : err}`, 'error');
    } finally {
      saving = false; saveBtn.disabled = !!savedBillNo;
      updateTotals();
    }
  }

  /** Opens an approved request in this form, every field locked, ready to post.
   *  Lines are rebuilt from Item Master (name, HS code, prices, VIP) and keep
   *  the approved rate and amount. */
  async function loadRequest(id: number): Promise<void> {
    let rows: PriceRequestRow[] = [];
    try { rows = await priceRequestList(null); } catch (err) {
      showAlert(el, p, `Could not open request #${id}: ${err instanceof Error ? err.message : err}`, 'error');
      return;
    }
    const r = rows.find(x => x.req_id === id);
    if (!r) { showAlert(el, p, `Request #${id} was not found.`, 'error'); return; }
    if (!r.can_post) {
      showAlert(el, p, `Request #${id} is <strong>${escHtml(r.status)}</strong>` +
        (r.status === 'approved' ? ` — only ${escHtml(r.created_by)} (who entered it) or the admin can post it.` : '.') +
        ` <a href="#price-approval">Back to Price Approvals</a>`, 'error');
      return;
    }
    const pl = r.payload;

    modeEl.value = pl.payment_mode;
    updateModeUI();
    if (pl.payment_mode !== 'Credit' && pl.bank_account_no) {
      let label = '';
      try { label = (await modeAccounts(pl.bank_account_no)).find(a => a.value === pl.bank_account_no)?.label ?? ''; } catch { /* name only */ }
      selectBankRow(pl.bank_account_no, label);
    }
    if (pl.party_code) {
      try {
        const ps = await rpc<any[]>('list_parties', { ...ctx(), p_party_type: pl.party_type ?? null, p_status: 'active', p_term: pl.party_code });
        const x = (ps ?? []).find((y: any) => y.party_code === pl.party_code && (!pl.party_type || y.party_type === pl.party_type));
        if (x) selectPartyRow(x.party_code, x.party_name ?? '', x.party_type ?? '', String(x.due_days ?? ''),
                              x.mobile ?? '', x.tax_number ?? '', !!x.is_vip);
      } catch { /* shown by code only */ }
    }
    // Same credit days as entered; the database moves the due date the same way.
    if (pl.payment_mode === 'Credit' && pl.due_date && pl.bill_date) {
      const days = Math.round((new Date(pl.due_date).getTime() - new Date(pl.bill_date).getTime()) / 86400000);
      const d = new Date(adInput.value || todayIso()); d.setDate(d.getDate() + days);
      dueEl.value = d.toISOString().slice(0, 10);
      updateDueInfo();
    }
    q<HTMLInputElement>(el, `#${p}-narration`).value = pl.narration ?? '';
    q<HTMLTextAreaElement>(el, `#${p}-footer-note`).value = pl.footer_note ?? '';

    const built: Line[] = [];
    for (const pLine of pl.lines) {
      const l = makeLine();
      l.description = pLine.description ?? '';
      l.qty = Number(pLine.qty) || 0;
      l.rate = Number(pLine.rate) || 0;
      l.amount = Number(pLine.amount) || 0;
      l.taxable = !!pLine.taxable;
      l.account_no = pLine.account_no ?? '';
      l.cost_centre_code = pLine.cost_centre_code ?? '';
      if (pLine.item_code) {
        l.item_code = pLine.item_code; l.item_name = pLine.item_code; l.item_locked = true; l.rate_manual = true;
        try {
          const items = await rpc<any[]>('lk_items', { ...ctx(), p_term: pLine.item_code });
          const it = (items ?? []).find((y: any) => y.value === pLine.item_code);
          if (it) {
            l.item_name = it.label ?? pLine.item_code;
            l.hs_code = it.hs_code ?? '';
            l.tracking_mode = (it.tracking_mode as 'NONE' | 'QTY') || 'QTY';
            l.base_rate = l.tracking_mode === 'NONE' ? 0 : Number(it.default_rate ?? 0);
            l.vip_pct = Number(it.vip_disc_pct ?? 0);
            const brk = (Array.isArray(it.breaks) ? it.breaks : []) as { qty: unknown; price: unknown }[];
            const qs = brk.map(t => Number(t.qty)).filter(n => isFinite(n) && n > 0);
            l.first_break = qs.length ? Math.min(...qs) : 0;
            const above = qs.filter(n => n > l.first_break);
            l.second_break = above.length ? Math.min(...above) : 0;
            if (l.tracking_mode !== 'NONE') {
              l.tiers = brk.map(t => ({ qty: Number(t.qty), price: Number(t.price) }))
                .filter(t => isFinite(t.qty) && isFinite(t.price) && t.qty > 0)
                .sort((a, b) => a.qty - b.qty);
            }
          }
        } catch { /* keeps the code; the database has the real item */ }
      }
      built.push(l);
    }
    lines = built.length ? built : [makeLine()];
    postReq = r;
    renderLines(); updateTotals();

    const when = r.decided_at ? new Date(r.decided_at).toLocaleString() : '';
    showAlert(el, p,
      `Approved request <strong>#${r.req_id}</strong> (approved by ${escHtml(r.decided_by ?? '')}${when ? ' on ' + escHtml(when) : ''}` +
      `${r.decision_note ? ' — “' + escHtml(r.decision_note) + '”' : ''}). ` +
      `Nothing can be changed. Press <strong>Post approved bill</strong> to create the bill with today's date, then Print.`,
      'success');
  }

  /** Approved request: the bill is posted exactly as approved — lock every field. */
  function lockInputs(): void {
    el.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>('input, select, textarea')
      .forEach(x => { x.disabled = true; });
    el.querySelectorAll<HTMLButtonElement>(`#${p}-add-line, .${p}-del, .${p}-item-clear`)
      .forEach(b => { b.disabled = true; b.style.display = 'none'; });
  }

  if (reqParam > 0) await loadRequest(reqParam);
}

function showAlert(el: HTMLElement, p: string, html: string, type: 'error' | 'success'): void {
  const a = el.querySelector<HTMLElement>(`#${p}-alert`);
  if (!a) return;
  const styles = {
    error:   { bg: '#FEF2F2', color: '#991B1B', border: '#FECACA' },
    success: { bg: '#ECFDF5', color: '#065F46', border: '#A7F3D0' },
  };
  const s = styles[type];
  a.innerHTML = html;
  a.style.background = s.bg; a.style.color = s.color; a.style.borderColor = s.border;
  a.hidden = false;
}
