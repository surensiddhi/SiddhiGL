/**
 * import-shipment-form.ts — Import Goods Module: LC → Freight → Pragyapan
 * Patra → landed-cost posting, one page per shipment.
 *
 * A shipment is freely editable while status = 'draft' (import_shipment_save
 * does a full header + line replace each save — no partial-update tracking
 * needed). "Land & Post" calls import_landing_post, which sums duty/VAT
 * across all Pragyapan Patra lines and capitalized Freight lines into one
 * landed-cost pool, allocates it pro-rata by line invoice value, posts any
 * non-capitalized Freight lines as direct expenses to their own chosen
 * accounts, computes the FX gain/loss against the settled rate, and posts
 * one consolidated voucher. After that the shipment is locked
 * (status = 'landed') — this view just shows it read-only.
 *
 * lc_status (Issued/Shipped/Received/Settled/Closed) is purely informational
 * — a separate field from the draft/landed/voided workflow lock above, so
 * setting it never changes what can be edited.
 */

import { getSession } from '../lib/session';
import { escHtml, fmt, q } from '../lib/ui-helpers';
import { attachLookup } from '../components/lookup-overlay';
import {
  importShipmentGet, importShipmentSave, importShipmentLinesGet,
  importShipmentPpLinesGet, importShipmentFreightLinesGet, importLandingPost, importLandingPreview,
  LC_TYPES, LC_STATUSES, NON_LC_TYPES,
  type ImportShipmentLinePayload, type ImportShipmentPpLinePayload, type ImportShipmentFreightLinePayload,
  type LcType, type LcStatus,
} from '../services/import-shipment';
import { postingPreviewDialog } from '../components/posting-preview-dialog';

interface Line {
  uid: number;
  item_code: string;
  item_label: string;
  description: string;
  qty: number;
  invoice_rate_fc: number;
  batch_no: string;
  expiry_date: string;
  /** Posted figures from the server — only set once a shipment is landed; null while draft/estimated client-side. */
  posted_landed_rate: number | null;
  posted_landed_amount: number | null;
}

interface PpLine {
  uid: number;
  pp_no: string;
  pp_date: string;
  customs_office: string;
  assessable_value_npr: number;
  customs_duty_pct: number;
  customs_duty_amount: number;
  import_vat_amount: number;
}

interface FreightLine {
  uid: number;
  description: string;
  account_no: string;
  /** Account name shown as a caption under the Account box, same pattern as voucher-form.ts. */
  account_name: string;
  amount: number;
  invoice_no: string;
  invoice_date: string;
  capitalize: boolean;
  /** Mandatory: who gets credited. 'PARTY' credits the party's own control account (e.g. a
   *  Forwarding Agent) — the house rule is a control account is never posted to without a
   *  party. 'CASH_BANK' credits a chosen Bank/Cash account directly, for a charge already
   *  paid with no vendor relationship. */
  payment_mode: 'PARTY' | 'CASH_BANK';
  /** Used when payment_mode = 'PARTY'. */
  party_type: string;
  party_code: string;
  /** Caption under the Payable Party box once one is picked — "Party Name — a/c NNNNN". */
  party_name: string;
  /** Used when payment_mode = 'CASH_BANK'. */
  cash_bank_account_no: string;
  /** Caption under the Bank/Cash box once one is picked. */
  cash_bank_account_name: string;
}

// Shared input styling for the line-entry tables below (Item/PP/Freight lines) — matches
// the pattern already used in voucher-form.ts: explicit column widths via <colgroup> instead
// of relying on bare <input> defaults, and consistent padding so cells don't look cramped.
const ROW_INPUT_STYLE = `
  width:100%;box-sizing:border-box;border:1px solid var(--border);border-radius:5px;
  padding:5px 7px;font-size:.82rem;background:var(--surface);color:var(--text)`;
const ROW_TD_STYLE = 'padding:6px 8px;vertical-align:top';
const ROW_NAME_STYLE = `
  font-size:.72rem;color:var(--muted);margin-top:3px;min-height:14px;
  white-space:nowrap;overflow:hidden;text-overflow:ellipsis`;

let _uid = 0;
const newLine = (): Line => ({ uid: ++_uid, item_code: '', item_label: '', description: '', qty: 0, invoice_rate_fc: 0, batch_no: '', expiry_date: '', posted_landed_rate: null, posted_landed_amount: null });
const newPpLine = (): PpLine => ({ uid: ++_uid, pp_no: '', pp_date: '', customs_office: '', assessable_value_npr: 0, customs_duty_pct: 0, customs_duty_amount: 0, import_vat_amount: 0 });
const newFreightLine = (): FreightLine => ({
  uid: ++_uid, description: '', account_no: '', account_name: '', amount: 0, invoice_no: '', invoice_date: '',
  capitalize: true, payment_mode: 'PARTY', party_type: '', party_code: '', party_name: '',
  cash_bank_account_no: '', cash_bank_account_name: '',
});

export async function init(el: HTMLElement): Promise<void> {
  const s = getSession();
  if (!s) return;

  const hashQuery = window.location.hash.split('?')[1] ?? '';
  const params = new URLSearchParams(hashQuery);
  const idParam = params.get('id');
  const id = idParam ? Number(idParam) : null;

  let lines: Line[] = [newLine()];
  let ppLines: PpLine[] = [newPpLine()];
  let freightLines: FreightLine[] = [newFreightLine()];
  let currency = 'USD';
  let fxRateBooked = 0;
  let status: 'draft' | 'landed' | 'voided' = 'draft';
  let shipmentNo = '(auto-numbered on save)';
  let trackedVoucherNo: string | null = null;

  el.innerHTML = `<p class="loading-msg" style="padding:2rem">Loading…</p>`;

  if (id) {
    const [head, ln, ppl, fl] = await Promise.all([
      importShipmentGet(id), importShipmentLinesGet(id), importShipmentPpLinesGet(id), importShipmentFreightLinesGet(id),
    ]);
    if (!head) { el.innerHTML = `<p style="padding:2rem;color:red">Shipment not found</p>`; return; }
    status = head.status;
    shipmentNo = head.shipment_no;
    currency = head.currency;
    fxRateBooked = head.fx_rate_booked;
    lines = ln.map(l => ({
      uid: ++_uid, item_code: l.item_code, item_label: l.item_code, description: l.description ?? '',
      qty: l.qty, invoice_rate_fc: l.invoice_rate_fc, batch_no: l.batch_no ?? '', expiry_date: l.expiry_date ?? '',
      posted_landed_rate: head.status === 'landed' ? l.landed_rate : null,
      posted_landed_amount: head.status === 'landed' ? l.landed_amount : null,
    }));
    ppLines = ppl.length ? ppl.map(p => ({
      uid: ++_uid, pp_no: p.pp_no ?? '', pp_date: p.pp_date ?? '', customs_office: p.customs_office ?? '',
      assessable_value_npr: p.assessable_value_npr, customs_duty_pct: p.customs_duty_pct,
      customs_duty_amount: p.customs_duty_amount, import_vat_amount: p.import_vat_amount,
    })) : [newPpLine()];
    freightLines = fl.length ? fl.map(f => ({
      uid: ++_uid, description: f.description ?? '', account_no: f.account_no ?? '', account_name: '',
      amount: f.amount, invoice_no: f.invoice_no ?? '', invoice_date: f.invoice_date ?? '', capitalize: f.capitalize,
      payment_mode: f.payment_mode,
      party_type: f.party_type ?? '', party_code: f.party_code ?? '',
      cash_bank_account_no: f.cash_bank_account_no ?? '',
      // Captions are blank until the user re-picks — not worth a second round trip
      // just to redisplay the account/party/bank name for an already-saved line.
      party_name: '', cash_bank_account_name: '',
    })) : [newFreightLine()];
    renderForm(head);
  } else {
    renderForm(null);
  }

  function renderForm(head: Awaited<ReturnType<typeof importShipmentGet>>): void {
    const readOnly = status !== 'draft';
    const dis = readOnly ? 'disabled' : '';
    const lcTypeOptions = LC_TYPES.map(t => `<option value="${t.value}">${escHtml(t.label)}</option>`).join('');
    const lcStatusOptions = LC_STATUSES.map(st => `<option value="${st}">${escHtml(st.charAt(0) + st.slice(1).toLowerCase())}</option>`).join('');

    el.innerHTML = `
      <div class="page-header">
        <span class="page-title">Import Shipment ${id ? `— ${escHtml(shipmentNo)}` : '(New)'}</span>
        <div style="display:flex;gap:8px">
          ${id ? `
            <a href="#cost-calculation-sheet?id=${id}" class="btn btn-secondary" style="font-size:.85rem">Cost Calculation Sheet</a>
            <a href="#itemwise-landing-cost?id=${id}" class="btn btn-secondary" style="font-size:.85rem">Itemwise Landing Cost</a>
          ` : ''}
          <a href="#import-shipment-list" class="btn btn-secondary" style="font-size:.85rem">View List</a>
          <button id="is-new" class="btn btn-secondary" style="font-size:.85rem">New / Clear</button>
        </div>
      </div>

      ${readOnly ? `
        <div style="padding:10px 14px;border-radius:6px;margin-bottom:14px;font-size:.85rem;
          background:${status === 'landed' ? '#ECFDF5' : '#FEF2F2'};color:${status === 'landed' ? '#059669' : '#DC2626'};
          border:1px solid ${status === 'landed' ? '#A7F3D0' : '#FECACA'}">
          This shipment is <strong>${escHtml(status)}</strong> and can no longer be edited.
          ${head?.tran_head_id ? `Posting voucher: <strong>${escHtml(head.shipment_no)}</strong>` : ''}
          ${head?.fx_gain_loss != null ? ` — FX ${head.fx_gain_loss >= 0 ? 'Loss' : 'Gain'}: ${fmt(Math.abs(head.fx_gain_loss))}` : ''}
        </div>` : ''}

      <div class="card">
        <h3 style="margin:0 0 16px">Letter of Credit</h3>
        <div class="form-grid" style="margin-bottom:14px">
          <div class="field"><label>LC Type</label>
            <select id="is-lc-type" ${dis}><option value="">— select —</option>${lcTypeOptions}</select></div>
          <div class="field"><label>LC Status</label>
            <select id="is-lc-status" ${dis}>${lcStatusOptions}</select></div>
        </div>

        <div id="is-lc-fields">
          <div class="form-grid" style="margin-bottom:14px">
            <div class="field"><label>LC No</label><input id="is-lc-no" type="text" ${dis} /></div>
            <div class="field"><label>LC Date</label><input id="is-lc-date" type="date" ${dis} /></div>
            <div class="field"><label>Issuing Bank</label><input id="is-issuing-bank" type="text" ${dis} /></div>
          </div>
        </div>

        <div id="is-confirming-field" style="margin-bottom:14px">
          <div class="form-grid"><div class="field"><label>Confirming Bank</label><input id="is-confirming-bank" type="text" ${dis} /></div></div>
        </div>

        <div class="form-grid" style="margin-bottom:14px">
          <div class="field"><label>Supplier Name</label><input id="is-supplier-name" type="text" ${dis} /></div>
          <div class="field"><label>Supplier Country</label><input id="is-supplier-country" type="text" ${dis} /></div>
          <div class="field"><label>Incoterm</label><input id="is-incoterm" type="text" placeholder="e.g. CIF, FOB" ${dis} /></div>
        </div>
        <div class="form-grid" style="margin-bottom:14px">
          <div class="field"><label>Currency</label><input id="is-currency" type="text" value="${escHtml(currency)}" maxlength="10" ${dis} /></div>
          <div class="field"><label>Amount (FC)</label><input id="is-lc-amount" type="number" step="0.01" min="0" ${dis} /></div>
          <div class="field"><label>Booked FX Rate (FC → NPR) <span style="color:red">*</span></label>
            <input id="is-fx-booked" type="number" step="0.0001" min="0" value="${fxRateBooked || ''}" ${dis} /></div>
        </div>

        <div id="is-usance-fields" style="margin-bottom:14px">
          <div class="form-grid">
            <div class="field"><label>Usance Days</label><input id="is-usance-days" type="number" step="1" min="0" ${dis} /></div>
            <div class="field"><label>Usance Maturity Date</label><input id="is-usance-maturity" type="date" ${dis} /></div>
          </div>
        </div>

        <div style="display:flex;gap:16px;flex-wrap:wrap;margin-bottom:14px">
          <div id="is-lc-expiry-field" class="field" style="flex:0 0 180px">
            <label>LC Expiry Date</label><input id="is-lc-expiry" type="date" data-ad-only ${dis} />
          </div>
          <div class="field" style="flex:1 1 240px">
            <label>Goods Description</label><input id="is-goods-desc" type="text" ${dis} />
          </div>
        </div>
      </div>

      <div class="card">
        <h3 style="margin:0 0 16px">Shipment</h3>
        <div class="form-grid" style="margin-bottom:14px">
          <div class="field"><label>BL No</label><input id="is-bl-no" type="text" ${dis} /></div>
          <div class="field"><label>AWB No</label><input id="is-awb-no" type="text" ${dis} /></div>
          <div class="field"><label>Shipment Date</label><input id="is-ship-date" type="date" ${dis} /></div>
        </div>
        <div class="form-grid">
          <div class="field"><label>Port of Loading</label><input id="is-port-load" type="text" ${dis} /></div>
          <div class="field"><label>Port of Discharge</label><input id="is-port-disch" type="text" ${dis} /></div>
          <div class="field"><label>Vessel / Flight</label><input id="is-vessel" type="text" ${dis} /></div>
          <div class="field"><label>Package Count</label><input id="is-packages" type="number" step="1" min="0" ${dis} /></div>
        </div>
      </div>

      <div class="card">
        <h3 style="margin:0 0 16px">Freight Forwarding</h3>
        <div style="font-size:.72rem;color:var(--muted);margin-bottom:10px">
          Each line picks its own GL account (scoped to accounts tagged for freight/customs use in
          Account Master — Description auto-fills from the account you pick, or type your own).
          "Capitalize" adds a line into landed cost, allocated pro-rata across items; uncheck it to
          post that line as a direct expense instead. Every line must also say who gets credited:
          <strong>Payable to Party</strong> (e.g. a Forwarding Agent — credited straight to that
          party's own control account) or <strong>Paid via Bank/Cash</strong> (already settled —
          credited to whichever bank/cash account it came out of). A voucher is never posted to a
          control account without a party, so one of the two is always required.
        </div>
        <div id="is-freight-lines-wrap" style="overflow-x:auto"></div>
        <button id="is-add-freight-line" class="btn btn-secondary" style="font-size:.85rem;margin-top:10px" ${dis}>+ Add Line</button>
        <div id="is-freight-totals" style="margin-top:10px;font-size:.85rem;text-align:right"></div>
      </div>

      <div class="card">
        <h3 style="margin:0 0 16px">Customs / Pragyapan Patra</h3>
        <div style="font-size:.72rem;color:var(--muted);margin-bottom:10px">
          Multiple lines let one shipment clear customs across more than one Pragyapan Patra declaration.
          Duty is capitalized into landed cost; import VAT posts to VAT Receivable (input tax credit).
        </div>
        <div id="is-pp-lines-wrap" style="overflow-x:auto"></div>
        <button id="is-add-pp-line" class="btn btn-secondary" style="font-size:.85rem;margin-top:10px" ${dis}>+ Add Line</button>
        <div id="is-pp-totals" style="margin-top:10px;font-size:.85rem;text-align:right"></div>
        <div class="form-grid" style="margin-top:14px">
          <div class="field" style="position:relative"><label>Customs Payment Account</label>
            <input id="is-customs-bank" type="text" placeholder="defaults to Settlement Account below" autocomplete="off" ${dis} /></div>
        </div>
      </div>

      <div class="card">
        <h3 style="margin:0 0 16px">Lines</h3>
        <div id="is-lines-wrap" style="overflow-x:auto"></div>
        <button id="is-add-line" class="btn btn-secondary" style="font-size:.85rem;margin-top:10px" ${dis}>+ Add Line</button>
        <div id="is-totals" style="margin-top:12px;font-size:.85rem;text-align:right"></div>
        <div id="is-landed-preview-note" style="margin-top:6px;font-size:.72rem;color:var(--muted);text-align:right"></div>
      </div>

      <div class="card">
        <h3 style="margin:0 0 16px">Settlement</h3>
        <div class="form-grid" style="margin-bottom:14px">
          <div class="field" style="position:relative"><label>Settlement Account (pays the LC/goods value) <span style="color:red">*</span></label>
            <input id="is-bank" type="text" placeholder="bank/cash account" autocomplete="off" ${dis} /></div>
          <div class="field"><label>Settled FX Rate (FC → NPR) — needed to Land &amp; Post</label>
            <input id="is-fx-settled" type="number" step="0.0001" min="0" ${dis} /></div>
        </div>
        <div class="field"><label>Narration</label><input id="is-narration" type="text" ${dis} /></div>
      </div>

      <div id="is-err" hidden style="color:#DC2626;font-size:.85rem;margin-bottom:12px;padding:8px 10px;background:#FEF2F2;border-radius:6px"></div>
      <div id="is-ok" hidden style="color:#065F46;font-size:.85rem;margin-bottom:12px;padding:8px 10px;background:#D1FAE5;border-radius:6px"></div>

      ${!readOnly ? `
        <div style="display:flex;gap:10px">
          <button id="is-save" class="btn btn-primary">Save Draft</button>
          ${id ? `<button id="is-land" class="btn btn-primary" style="background:#065F46">Land &amp; Post</button>` : ''}
        </div>` : ''}
    `;

    if (head) fillHeader(head);
    wireAcctTypeahead('is-customs-bank');
    wireAcctTypeahead('is-bank');

    renderLines();
    renderPpLines();
    renderFreightLines();
    updateTotals();
    updatePpTotals();
    updateFreightTotals();
    applyLcTypeVisibility();

    q(el, '#is-new').addEventListener('click', () => { window.location.hash = '#import-shipment-form'; });
    q<HTMLInputElement>(el, '#is-fx-booked').addEventListener('input', () => { updateTotals(); });
    q<HTMLInputElement>(el, '#is-currency').addEventListener('input', (e) => { currency = (e.target as HTMLInputElement).value.trim() || 'USD'; });
    q<HTMLSelectElement>(el, '#is-lc-type').addEventListener('change', applyLcTypeVisibility);

    if (!readOnly) {
      q(el, '#is-add-line').addEventListener('click', () => { lines.push(newLine()); renderLines(); updateTotals(); });
      q(el, '#is-add-pp-line').addEventListener('click', () => { ppLines.push(newPpLine()); renderPpLines(); updatePpTotals(); });
      q(el, '#is-add-freight-line').addEventListener('click', () => { freightLines.push(newFreightLine()); renderFreightLines(); updateFreightTotals(); });
      q(el, '#is-save').addEventListener('click', () => handleSave(false));
      const landBtn = el.querySelector<HTMLButtonElement>('#is-land');
      landBtn?.addEventListener('click', () => handleSave(true));
    }

    function applyLcTypeVisibility(): void {
      const lcType = (el.querySelector<HTMLSelectElement>('#is-lc-type')?.value ?? '') as LcType | '';
      const isNonLc = NON_LC_TYPES.includes(lcType as LcType);
      const showFor = (sel: string, show: boolean) => {
        const node = el.querySelector<HTMLElement>(sel);
        if (node) node.style.display = show ? '' : 'none';
      };
      showFor('#is-lc-fields', !isNonLc);
      showFor('#is-lc-expiry-field', !isNonLc);
      showFor('#is-usance-fields', lcType === 'USANCE');
      showFor('#is-confirming-field', lcType === 'CONFIRMED');
    }

    function fillHeader(h: NonNullable<typeof head>): void {
      const set = (sel: string, v: string | number | null | undefined) => {
        const input = el.querySelector<HTMLInputElement | HTMLSelectElement>(sel);
        if (input) input.value = v == null ? '' : String(v);
      };
      set('#is-lc-type', h.lc_type); set('#is-lc-status', h.lc_status);
      set('#is-lc-no', h.lc_no); set('#is-lc-date', h.lc_date); set('#is-issuing-bank', h.issuing_bank);
      set('#is-confirming-bank', h.confirming_bank);
      set('#is-supplier-name', h.supplier_name); set('#is-supplier-country', h.supplier_country); set('#is-incoterm', h.incoterm);
      set('#is-lc-amount', h.lc_amount_fc); set('#is-lc-expiry', h.lc_expiry_date); set('#is-goods-desc', h.goods_description);
      set('#is-usance-days', h.usance_days); set('#is-usance-maturity', h.usance_maturity_date);
      set('#is-bl-no', h.bl_no); set('#is-awb-no', h.awb_no); set('#is-ship-date', h.shipment_date);
      set('#is-port-load', h.port_of_loading); set('#is-port-disch', h.port_of_discharge); set('#is-vessel', h.vessel_flight);
      set('#is-packages', h.package_count);
      set('#is-customs-bank', h.customs_bank_account_no);
      set('#is-bank', h.bank_account_no); set('#is-fx-settled', h.fx_rate_settled); set('#is-narration', h.narration);
    }

    function wireAcctTypeahead(
      idPrefix: string,
      configName = 'accounts_by_purpose',
      runtimeFilter = 'purpose=eq.BANK_CASH',
      nameElId?: string,
    ): void {
      const input = el.querySelector<HTMLInputElement>(`#${idPrefix}`);
      if (!input || readOnly) return;
      const nameEl = nameElId ? el.querySelector<HTMLElement>(nameElId) : null;
      input.placeholder = input.placeholder || 'Type account, then select from the list';
      attachLookup(input, {
        configName,
        runtimeFilter,
        onSelect: (row) => {
          input.value = row.value; input.style.borderColor = ''; input.title = '';
          if (nameEl) nameEl.textContent = row.label;
        },
        onClear: () => { if (nameEl) nameEl.textContent = ''; },
        onInvalid: () => {
          input.value = ''; input.style.borderColor = '#DC2626';
          input.title = 'No matching account — search again and select one from the dropdown list';
          if (nameEl) nameEl.textContent = '';
        },
      });
    }

    // ---------- Item lines ----------

    // Batch/Expiry and the computed Landed Rate/Amount columns were dropped from this grid
    // to make room (six columns is what fits without cramming/overflow) — landed cost per item
    // is fully visible in the Itemwise Landing Cost report instead. batch_no/expiry_date still
    // exist on the line record and are still sent on save; there's just no input for them here.
    function renderLines(): void {
      const wrap = q<HTMLElement>(el, '#is-lines-wrap');
      wrap.innerHTML = `
        <table class="data-table" style="min-width:760px;width:100%;table-layout:fixed">
          <colgroup>
            <col style="width:190px">
            <col>
            <col style="width:80px">
            <col style="width:110px">
            <col style="width:110px">
            <col style="width:120px">
            ${readOnly ? '' : '<col style="width:40px">'}
          </colgroup>
          <thead>
            <tr>
              <th>Item Code</th>
              <th>Description</th>
              <th>Qty</th>
              <th>Rate</th>
              <th>FCY</th>
              <th>NPR</th>
              ${readOnly ? '' : '<th></th>'}
            </tr>
          </thead>
          <tbody>${lines.map(rowHtml).join('')}</tbody>
        </table>
      `;
      lines.forEach(wireRow);
    }

    function rowHtml(l: Line): string {
      const amtFc = l.qty * l.invoice_rate_fc;
      const amtNpr = amtFc * fxRateBooked;
      return `
        <tr data-uid="${l.uid}">
          <td style="${ROW_TD_STYLE}"><input class="is-item" type="text" value="${escHtml(l.item_label)}" placeholder="Type item name or code, then select from the list" autocomplete="off" style="${ROW_INPUT_STYLE}" ${dis} /></td>
          <td style="${ROW_TD_STYLE}"><input class="is-desc" type="text" value="${escHtml(l.description)}" style="${ROW_INPUT_STYLE}" ${dis} /></td>
          <td style="${ROW_TD_STYLE}"><input class="is-qty" type="number" step="0.01" min="0" value="${l.qty || ''}" style="${ROW_INPUT_STYLE}" ${dis} /></td>
          <td style="${ROW_TD_STYLE}"><input class="is-rate" type="number" step="0.0001" min="0" value="${l.invoice_rate_fc || ''}" style="${ROW_INPUT_STYLE}" ${dis} /></td>
          <td style="${ROW_TD_STYLE}text-align:right;font-family:monospace;padding-top:11px">${fmt(amtFc)}</td>
          <td style="${ROW_TD_STYLE}text-align:right;font-family:monospace;padding-top:11px">${fmt(amtNpr)}</td>
          ${readOnly ? '' : `<td style="${ROW_TD_STYLE}"><button class="is-del btn btn-secondary" style="padding:2px 8px">✕</button></td>`}
        </tr>
      `;
    }

    function wireRow(l: Line): void {
      const row = el.querySelector<HTMLTableRowElement>(`tr[data-uid="${l.uid}"]`);
      if (!row) return;

      if (!readOnly) {
        const itemInput = row.querySelector<HTMLInputElement>('.is-item')!;
        attachLookup(itemInput, {
          configName: 'items',
          onSelect: (r) => {
            l.item_code = r.value;
            l.item_label = `${r.value} — ${r.label}`;
            itemInput.value = l.item_label;
            itemInput.style.borderColor = '';
            itemInput.title = '';
            const rate = (r.row as { default_rate?: number })?.default_rate;
            if (rate && !l.invoice_rate_fc) { l.invoice_rate_fc = rate; row.querySelector<HTMLInputElement>('.is-rate')!.value = String(rate); }
            renderLines(); updateTotals();
          },
          onClear: () => {
            l.item_code = ''; l.item_label = '';
            itemInput.style.borderColor = '';
            itemInput.title = '';
          },
          // Left the box with text that doesn't match any item — it was never actually
          // picked, so the line would otherwise silently drop out of the save. Flag it
          // right here instead of letting the person find out only after clicking Save.
          onInvalid: () => {
            l.item_code = ''; l.item_label = '';
            itemInput.style.borderColor = '#DC2626';
            itemInput.title = 'No matching item — search again and select one from the dropdown list';
          },
        });
      }

      row.querySelector<HTMLInputElement>('.is-desc')?.addEventListener('input', (e) => { l.description = (e.target as HTMLInputElement).value; });
      // Qty/Rate update the row's computed cells in place (via updateTotals) rather than calling
      // renderLines() — a full innerHTML rebuild on every keystroke destroys and recreates this very
      // input, which drops focus mid-type (you'd only ever get the first digit to "stick").
      row.querySelector<HTMLInputElement>('.is-qty')?.addEventListener('input', (e) => { l.qty = Number((e.target as HTMLInputElement).value) || 0; updateTotals(); });
      row.querySelector<HTMLInputElement>('.is-rate')?.addEventListener('input', (e) => { l.invoice_rate_fc = Number((e.target as HTMLInputElement).value) || 0; updateTotals(); });
      row.querySelector<HTMLButtonElement>('.is-del')?.addEventListener('click', () => {
        lines = lines.filter(x => x.uid !== l.uid);
        if (!lines.length) lines.push(newLine());
        renderLines(); updateTotals();
      });
    }

    function updateTotals(): void {
      fxRateBooked = Number(q<HTMLInputElement>(el, '#is-fx-booked').value) || 0;
      const totalFc = lines.reduce((s, l) => s + l.qty * l.invoice_rate_fc, 0);
      const totalNpr = totalFc * fxRateBooked;
      q<HTMLElement>(el, '#is-totals').innerHTML = `
        Total Invoice Value: <strong>${fmt(totalFc)} ${escHtml(currency)}</strong>
        &nbsp;=&nbsp; <strong>NPR ${fmt(totalNpr)}</strong> at booked rate
      `;
      lines.forEach(l => {
        const rowEl = el.querySelector<HTMLTableRowElement>(`tr[data-uid="${l.uid}"]`);
        if (!rowEl) return;
        const amtFc = l.qty * l.invoice_rate_fc;
        const cells = rowEl.querySelectorAll('td');
        if (cells[4]) cells[4].textContent = fmt(amtFc);
        if (cells[5]) cells[5].textContent = fmt(amtFc * fxRateBooked);
      });
      refreshLandedPreview();
    }

    /**
     * Landed cost preview — the same math import_landing_post() does on the server (duty from all
     * PP lines + capitalized freight lines pooled, allocated pro-rata by each line's invoice value —
     * VAT is never in this pool, it always posts straight to VAT Receivable), computed live here so
     * you can see per-unit landed cost while still editing, before Land & Post makes it official.
     * For an already-landed shipment this shows the real posted figures instead of re-estimating.
     */
    // Landed Rate/Amount per item are no longer shown on this grid (moved to the Itemwise
    // Landing Cost report — see the "Reports" card below) — this just keeps the one-line
    // summary of what's pooled and how it'll be allocated.
    function refreshLandedPreview(): void {
      const dutyTotal = ppLines.reduce((s, p) => s + p.customs_duty_amount, 0);
      const capFreightTotal = freightLines.filter(f => f.capitalize).reduce((s, f) => s + f.amount, 0);
      const pool = dutyTotal + capFreightTotal;

      const noteEl = el.querySelector<HTMLElement>('#is-landed-preview-note');
      if (noteEl) {
        noteEl.textContent = status === 'draft'
          ? `Estimated — duty (${fmt(dutyTotal)}) + capitalized freight (${fmt(capFreightTotal)}) = ${fmt(pool)} pooled and allocated pro-rata by invoice value. See the Itemwise Landing Cost report for the per-item breakdown; final figures are fixed exactly at Land & Post.`
          : 'See the Itemwise Landing Cost report for the actual posted per-item figures.';
      }
    }

    // ---------- Pragyapan Patra lines ----------

    function renderPpLines(): void {
      const wrap = q<HTMLElement>(el, '#is-pp-lines-wrap');
      wrap.innerHTML = `
        <table class="data-table" style="min-width:980px;table-layout:fixed">
          <colgroup>
            <col style="width:130px">
            <col style="width:130px">
            <col>
            <col style="width:150px">
            <col style="width:90px">
            <col style="width:140px">
            <col style="width:140px">
            ${readOnly ? '' : '<col style="width:40px">'}
          </colgroup>
          <thead>
            <tr>
              <th>PP No</th>
              <th>PP Date</th>
              <th>Customs Office</th>
              <th>Assessable Value (NPR)</th>
              <th>Duty %</th>
              <th>Duty Amount (NPR)</th>
              <th>Import VAT (NPR)</th>
              ${readOnly ? '' : '<th></th>'}
            </tr>
          </thead>
          <tbody>${ppLines.map(ppRowHtml).join('')}</tbody>
        </table>
      `;
      ppLines.forEach(wirePpRow);
    }

    function ppRowHtml(p: PpLine): string {
      return `
        <tr data-uid="${p.uid}">
          <td style="${ROW_TD_STYLE}"><input class="is-pp-no" type="text" value="${escHtml(p.pp_no)}" style="${ROW_INPUT_STYLE}" ${dis} /></td>
          <td style="${ROW_TD_STYLE}"><input class="is-pp-date" type="date" value="${p.pp_date}" style="${ROW_INPUT_STYLE}" ${dis} /></td>
          <td style="${ROW_TD_STYLE}"><input class="is-pp-office" type="text" value="${escHtml(p.customs_office)}" style="${ROW_INPUT_STYLE}" ${dis} /></td>
          <td style="${ROW_TD_STYLE}"><input class="is-pp-assess" type="number" step="0.01" min="0" value="${p.assessable_value_npr || ''}" style="${ROW_INPUT_STYLE}text-align:right" ${dis} /></td>
          <td style="${ROW_TD_STYLE}"><input class="is-pp-dutypct" type="number" step="0.01" min="0" value="${p.customs_duty_pct || ''}" style="${ROW_INPUT_STYLE}text-align:right" ${dis} /></td>
          <td style="${ROW_TD_STYLE}"><input class="is-pp-dutyamt" type="number" step="0.01" min="0" value="${p.customs_duty_amount || ''}" style="${ROW_INPUT_STYLE}text-align:right" ${dis} /></td>
          <td style="${ROW_TD_STYLE}"><input class="is-pp-vat" type="number" step="0.01" min="0" value="${p.import_vat_amount || ''}" style="${ROW_INPUT_STYLE}text-align:right" ${dis} /></td>
          ${readOnly ? '' : `<td style="${ROW_TD_STYLE}"><button class="is-pp-del btn btn-secondary" style="padding:2px 8px">✕</button></td>`}
        </tr>
      `;
    }

    function wirePpRow(p: PpLine): void {
      const row = el.querySelector<HTMLTableRowElement>(`#is-pp-lines-wrap tr[data-uid="${p.uid}"]`);
      if (!row) return;
      row.querySelector<HTMLInputElement>('.is-pp-no')?.addEventListener('input', (e) => { p.pp_no = (e.target as HTMLInputElement).value; });
      row.querySelector<HTMLInputElement>('.is-pp-date')?.addEventListener('input', (e) => { p.pp_date = (e.target as HTMLInputElement).value; });
      row.querySelector<HTMLInputElement>('.is-pp-office')?.addEventListener('input', (e) => { p.customs_office = (e.target as HTMLInputElement).value; });
      row.querySelector<HTMLInputElement>('.is-pp-assess')?.addEventListener('input', (e) => { p.assessable_value_npr = Number((e.target as HTMLInputElement).value) || 0; });
      row.querySelector<HTMLInputElement>('.is-pp-dutypct')?.addEventListener('input', (e) => { p.customs_duty_pct = Number((e.target as HTMLInputElement).value) || 0; });
      row.querySelector<HTMLInputElement>('.is-pp-dutyamt')?.addEventListener('input', (e) => { p.customs_duty_amount = Number((e.target as HTMLInputElement).value) || 0; updatePpTotals(); });
      row.querySelector<HTMLInputElement>('.is-pp-vat')?.addEventListener('input', (e) => { p.import_vat_amount = Number((e.target as HTMLInputElement).value) || 0; updatePpTotals(); });
      row.querySelector<HTMLButtonElement>('.is-pp-del')?.addEventListener('click', () => {
        ppLines = ppLines.filter(x => x.uid !== p.uid);
        if (!ppLines.length) ppLines.push(newPpLine());
        renderPpLines(); updatePpTotals();
      });
    }

    function updatePpTotals(): void {
      const dutyTotal = ppLines.reduce((s, p) => s + p.customs_duty_amount, 0);
      const vatTotal = ppLines.reduce((s, p) => s + p.import_vat_amount, 0);
      q<HTMLElement>(el, '#is-pp-totals').innerHTML =
        `Total Duty: <strong>${fmt(dutyTotal)}</strong> &nbsp; Total Import VAT: <strong>${fmt(vatTotal)}</strong>`;
      refreshLandedPreview();
    }

    // ---------- Freight Forwarding lines ----------

    function renderFreightLines(): void {
      const wrap = q<HTMLElement>(el, '#is-freight-lines-wrap');
      wrap.innerHTML = `
        <table class="data-table" style="min-width:1260px;table-layout:fixed">
          <colgroup>
            <col style="width:190px">
            <col style="width:170px">
            <col style="width:240px">
            <col style="width:110px">
            <col style="width:120px">
            <col style="width:120px">
            <col style="width:80px">
            ${readOnly ? '' : '<col style="width:40px">'}
          </colgroup>
          <thead>
            <tr>
              <th>Description</th>
              <th>Account (Dr)</th>
              <th>Credited To</th>
              <th>Amount (NPR)</th>
              <th>Invoice No</th>
              <th>Invoice Date</th>
              <th>Capitalize</th>
              ${readOnly ? '' : '<th></th>'}
            </tr>
          </thead>
          <tbody>${freightLines.map(freightRowHtml).join('')}</tbody>
        </table>
      `;
      freightLines.forEach(wireFreightRow);
    }

    function freightRowHtml(f: FreightLine): string {
      return `
        <tr data-uid="${f.uid}">
          <td style="${ROW_TD_STYLE}"><input class="is-f-desc" type="text" value="${escHtml(f.description)}" placeholder="Freight, Insurance, Clearing and Forwarding…" style="${ROW_INPUT_STYLE}" ${dis} /></td>
          <td style="${ROW_TD_STYLE}">
            <input class="is-f-account" type="text" value="${escHtml(f.account_no)}" placeholder="Type account, then select from the list" autocomplete="off" style="${ROW_INPUT_STYLE}" ${dis} />
            <div class="is-f-account-name" style="${ROW_NAME_STYLE}">${escHtml(f.account_name)}</div>
          </td>
          <td style="${ROW_TD_STYLE}">
            <select class="is-f-mode" style="${ROW_INPUT_STYLE}margin-bottom:4px" ${dis}>
              <option value="PARTY" ${f.payment_mode === 'PARTY' ? 'selected' : ''}>Payable to Party</option>
              <option value="CASH_BANK" ${f.payment_mode === 'CASH_BANK' ? 'selected' : ''}>Paid via Bank/Cash</option>
            </select>
            <div class="is-f-party-wrap" style="display:${f.payment_mode === 'PARTY' ? 'block' : 'none'}">
              <input class="is-f-party" type="text" value="${escHtml(f.party_code)}" placeholder="Type party, then select" autocomplete="off" style="${ROW_INPUT_STYLE}" ${dis} />
              <div class="is-f-party-name" style="${ROW_NAME_STYLE}">${escHtml(f.party_name)}</div>
            </div>
            <div class="is-f-cashbank-wrap" style="display:${f.payment_mode === 'CASH_BANK' ? 'block' : 'none'}">
              <input class="is-f-cashbank" type="text" value="${escHtml(f.cash_bank_account_no)}" placeholder="Type bank/cash account, then select" autocomplete="off" style="${ROW_INPUT_STYLE}" ${dis} />
              <div class="is-f-cashbank-name" style="${ROW_NAME_STYLE}">${escHtml(f.cash_bank_account_name)}</div>
            </div>
          </td>
          <td style="${ROW_TD_STYLE}"><input class="is-f-amount" type="number" step="0.01" min="0" value="${f.amount || ''}" style="${ROW_INPUT_STYLE}text-align:right" ${dis} /></td>
          <td style="${ROW_TD_STYLE}"><input class="is-f-invno" type="text" value="${escHtml(f.invoice_no)}" style="${ROW_INPUT_STYLE}" ${dis} /></td>
          <td style="${ROW_TD_STYLE}"><input class="is-f-invdate" type="date" value="${f.invoice_date}" style="${ROW_INPUT_STYLE}" ${dis} /></td>
          <td style="${ROW_TD_STYLE}text-align:center;padding-top:11px"><input class="is-f-cap" type="checkbox" ${f.capitalize ? 'checked' : ''} ${dis} /></td>
          ${readOnly ? '' : `<td style="${ROW_TD_STYLE}"><button class="is-f-del btn btn-secondary" style="padding:2px 8px">✕</button></td>`}
        </tr>
      `;
    }

    function wireFreightRow(f: FreightLine): void {
      const row = el.querySelector<HTMLTableRowElement>(`#is-freight-lines-wrap tr[data-uid="${f.uid}"]`);
      if (!row) return;

      if (!readOnly) {
        const fAcctInput = row.querySelector<HTMLInputElement>('.is-f-account')!;
        const fAcctNameEl = row.querySelector<HTMLElement>('.is-f-account-name')!;
        // Scoped to accounts tagged purpose=FREIGHT_EXPENSE (Account Master's
        // "Show in Freight Line accounts" checkbox) instead of the full Chart
        // of Accounts — narrows this dropdown to the accounts actually meant
        // for freight/customs-type lines. Description isn't a fixed list any more —
        // it auto-fills from whichever account you pick (still free-text to override).
        // The account NAME is shown as a caption under the box (same pattern as
        // voucher-form.ts) so the code alone isn't the only thing on screen.
        attachLookup(fAcctInput, {
          configName: 'accounts_by_purpose',
          runtimeFilter: 'purpose=eq.FREIGHT_EXPENSE',
          onSelect: (r) => {
            f.account_no = r.value; fAcctInput.value = r.value; fAcctInput.style.borderColor = ''; fAcctInput.title = '';
            f.account_name = r.label; fAcctNameEl.textContent = r.label;
            if (!f.description) {
              f.description = r.label;
              const descInput = row.querySelector<HTMLInputElement>('.is-f-desc');
              if (descInput) descInput.value = r.label;
            }
          },
          onClear: () => { f.account_name = ''; fAcctNameEl.textContent = ''; },
          onInvalid: () => {
            f.account_no = ''; f.account_name = ''; fAcctNameEl.textContent = '';
            fAcctInput.style.borderColor = '#DC2626'; fAcctInput.title = 'No matching account — search again and select one from the dropdown list';
          },
        });

        const fPartyInput = row.querySelector<HTMLInputElement>('.is-f-party')!;
        const fPartyNameEl = row.querySelector<HTMLElement>('.is-f-party-name')!;
        // Any active Payable party (a Forwarding Agent, typically) — picking one routes this
        // line's credit straight to the party's own control account at Land & Post.
        // control_account_no/party_type ride along on the lookup row itself, so no second
        // round trip is needed to resolve them. Input shows the party CODE (matching the
        // Account box's convention); the name + resolved account number shows as a caption
        // underneath.
        attachLookup(fPartyInput, {
          configName: 'parties',
          onSelect: (r) => {
            const row_ = r.row as { party_type?: string; control_account_no?: string };
            f.party_type = row_.party_type ?? '';
            f.party_code = r.value;
            fPartyInput.value = r.value;
            f.party_name = `${r.label} — a/c ${row_.control_account_no ?? '?'}`;
            fPartyNameEl.textContent = f.party_name;
            fPartyInput.style.borderColor = ''; fPartyInput.title = '';
          },
          onClear: () => { f.party_type = ''; f.party_code = ''; f.party_name = ''; fPartyNameEl.textContent = ''; },
          onInvalid: () => {
            f.party_type = ''; f.party_code = ''; f.party_name = ''; fPartyNameEl.textContent = '';
            fPartyInput.style.borderColor = '#DC2626';
            fPartyInput.title = 'No matching party — search again and select one from the dropdown list';
          },
        });

        const fCashInput = row.querySelector<HTMLInputElement>('.is-f-cashbank')!;
        const fCashNameEl = row.querySelector<HTMLElement>('.is-f-cashbank-name')!;
        // A direct Bank/Cash account — for a freight charge already paid with no vendor
        // relationship to track. Never a control account, so no party is needed here.
        attachLookup(fCashInput, {
          configName: 'accounts_by_purpose',
          runtimeFilter: 'purpose=eq.BANK_CASH',
          onSelect: (r) => {
            f.cash_bank_account_no = r.value; fCashInput.value = r.value;
            fCashInput.style.borderColor = ''; fCashInput.title = '';
            f.cash_bank_account_name = r.label; fCashNameEl.textContent = r.label;
          },
          onClear: () => { f.cash_bank_account_no = ''; f.cash_bank_account_name = ''; fCashNameEl.textContent = ''; },
          onInvalid: () => {
            f.cash_bank_account_no = ''; f.cash_bank_account_name = ''; fCashNameEl.textContent = '';
            fCashInput.style.borderColor = '#DC2626';
            fCashInput.title = 'No matching account — search again and select one from the dropdown list';
          },
        });

        const fModeSel = row.querySelector<HTMLSelectElement>('.is-f-mode')!;
        const partyWrap = row.querySelector<HTMLElement>('.is-f-party-wrap')!;
        const cashWrap = row.querySelector<HTMLElement>('.is-f-cashbank-wrap')!;
        fModeSel.addEventListener('change', (e) => {
          f.payment_mode = (e.target as HTMLSelectElement).value as 'PARTY' | 'CASH_BANK';
          partyWrap.style.display = f.payment_mode === 'PARTY' ? 'block' : 'none';
          cashWrap.style.display = f.payment_mode === 'CASH_BANK' ? 'block' : 'none';
        });
      }

      row.querySelector<HTMLInputElement>('.is-f-desc')?.addEventListener('input', (e) => { f.description = (e.target as HTMLInputElement).value; });
      row.querySelector<HTMLInputElement>('.is-f-account')?.addEventListener('input', (e) => { f.account_no = (e.target as HTMLInputElement).value; });
      row.querySelector<HTMLInputElement>('.is-f-amount')?.addEventListener('input', (e) => { f.amount = Number((e.target as HTMLInputElement).value) || 0; updateFreightTotals(); });
      row.querySelector<HTMLInputElement>('.is-f-invno')?.addEventListener('input', (e) => { f.invoice_no = (e.target as HTMLInputElement).value; });
      row.querySelector<HTMLInputElement>('.is-f-invdate')?.addEventListener('input', (e) => { f.invoice_date = (e.target as HTMLInputElement).value; });
      row.querySelector<HTMLInputElement>('.is-f-cap')?.addEventListener('change', (e) => { f.capitalize = (e.target as HTMLInputElement).checked; updateFreightTotals(); });
      row.querySelector<HTMLButtonElement>('.is-f-del')?.addEventListener('click', () => {
        freightLines = freightLines.filter(x => x.uid !== f.uid);
        if (!freightLines.length) freightLines.push(newFreightLine());
        renderFreightLines(); updateFreightTotals();
      });
    }

    function updateFreightTotals(): void {
      const capTotal = freightLines.filter(f => f.capitalize).reduce((s, f) => s + f.amount, 0);
      const directTotal = freightLines.filter(f => !f.capitalize).reduce((s, f) => s + f.amount, 0);
      q<HTMLElement>(el, '#is-freight-totals').innerHTML =
        `Capitalized (into landed cost): <strong>${fmt(capTotal)}</strong> &nbsp; Direct expense: <strong>${fmt(directTotal)}</strong>
         &nbsp; Total paid: <strong>${fmt(capTotal + directTotal)}</strong>`;
      refreshLandedPreview();
    }

    // ---------- Save ----------

    async function handleSave(thenLand: boolean): Promise<void> {
      const errBox = q<HTMLElement>(el, '#is-err');
      const okBox = q<HTMLElement>(el, '#is-ok');
      errBox.hidden = true; okBox.hidden = true;

      const val = (sel: string) => el.querySelector<HTMLInputElement | HTMLSelectElement>(sel)?.value ?? '';
      const numOrNull = (sel: string) => { const v = val(sel); return v.trim() === '' ? null : Number(v); };

      const linePayload: ImportShipmentLinePayload[] = lines
        .filter(l => l.item_code && l.qty > 0)
        .map(l => ({
          item_code: l.item_code, description: l.description || null, qty: l.qty,
          invoice_rate_fc: l.invoice_rate_fc, batch_no: l.batch_no || null, expiry_date: l.expiry_date || null,
        }));

      if (!linePayload.length) {
        errBox.textContent = 'Add at least one line: search for an item, select it from the dropdown list (a red box means nothing was selected), then enter a quantity.';
        errBox.hidden = false;
        return;
      }
      const fxBooked = Number(val('#is-fx-booked'));
      if (!fxBooked) { errBox.textContent = 'Booked FX Rate is required'; errBox.hidden = false; return; }

      const ppLinePayload: ImportShipmentPpLinePayload[] = ppLines
        .filter(p => p.pp_no || p.customs_duty_amount || p.import_vat_amount || p.assessable_value_npr)
        .map(p => ({
          pp_no: p.pp_no || null, pp_date: p.pp_date || null, customs_office: p.customs_office || null,
          assessable_value_npr: p.assessable_value_npr || 0, customs_duty_pct: p.customs_duty_pct || 0,
          customs_duty_amount: p.customs_duty_amount || 0, import_vat_amount: p.import_vat_amount || 0,
        }));

      const freightLinePayload: ImportShipmentFreightLinePayload[] = freightLines
        .filter(f => f.description || f.amount)
        .map(f => ({
          description: f.description || null, account_no: f.account_no || null, amount: f.amount || 0,
          invoice_no: f.invoice_no || null, invoice_date: f.invoice_date || null, capitalize: f.capitalize,
          payment_mode: f.payment_mode,
          party_type: f.payment_mode === 'PARTY' ? (f.party_type || null) : null,
          party_code: f.payment_mode === 'PARTY' ? (f.party_code || null) : null,
          cash_bank_account_no: f.payment_mode === 'CASH_BANK' ? (f.cash_bank_account_no || null) : null,
        }));

      for (const f of freightLinePayload) {
        const label = f.description || '(no description)';
        if (!f.capitalize && !f.account_no) {
          errBox.textContent = `Freight line "${label}" needs an account since it isn't capitalized`;
          errBox.hidden = false;
          return;
        }
        if (f.payment_mode === 'PARTY' && !f.party_code) {
          errBox.textContent = `Freight line "${label}" needs a Payable Party selected`;
          errBox.hidden = false;
          return;
        }
        if (f.payment_mode === 'CASH_BANK' && !f.cash_bank_account_no) {
          errBox.textContent = `Freight line "${label}" needs a Bank/Cash account selected`;
          errBox.hidden = false;
          return;
        }
      }

      const saveBtn = el.querySelector<HTMLButtonElement>('#is-save');
      const landBtn = el.querySelector<HTMLButtonElement>('#is-land');
      if (saveBtn) { saveBtn.disabled = true; saveBtn.textContent = 'Saving…'; }
      if (landBtn) landBtn.disabled = true;

      try {
        const result = await importShipmentSave({
          id: id ?? null,
          lc_type: (val('#is-lc-type') || null) as LcType | null,
          lc_status: (val('#is-lc-status') || 'ISSUED') as LcStatus,
          lc_no: val('#is-lc-no') || null, lc_date: val('#is-lc-date') || null, issuing_bank: val('#is-issuing-bank') || null,
          confirming_bank: val('#is-confirming-bank') || null,
          usance_days: numOrNull('#is-usance-days'), usance_maturity_date: val('#is-usance-maturity') || null,
          supplier_name: val('#is-supplier-name') || null, supplier_country: val('#is-supplier-country') || null,
          currency: val('#is-currency') || 'USD', lc_amount_fc: numOrNull('#is-lc-amount'), fx_rate_booked: fxBooked,
          incoterm: val('#is-incoterm') || null, goods_description: val('#is-goods-desc') || null, lc_expiry_date: val('#is-lc-expiry') || null,
          bl_no: val('#is-bl-no') || null, awb_no: val('#is-awb-no') || null, shipment_date: val('#is-ship-date') || null,
          port_of_loading: val('#is-port-load') || null, port_of_discharge: val('#is-port-disch') || null,
          vessel_flight: val('#is-vessel') || null, package_count: numOrNull('#is-packages'),
          customs_bank_account_no: val('#is-customs-bank') || null,
          bank_account_no: val('#is-bank') || null, narration: val('#is-narration') || null,
          lines: linePayload,
          pp_lines: ppLinePayload,
          freight_lines: freightLinePayload,
        });

        if (!thenLand) {
          okBox.textContent = `Saved as ${result.shipment_no}.`;
          okBox.hidden = false;
          if (!id) { window.location.hash = `#import-shipment-form?id=${result.id}`; }
          return;
        }

        const fxSettled = Number(val('#is-fx-settled'));
        if (!fxSettled) throw new Error('Settled FX Rate is required to Land & Post');
        if (!val('#is-bank')) throw new Error('Settlement Account is required to Land & Post');

        // Show the exact entries before anything is actually posted — the preview RPC does the
        // same allocation/FX math as import_landing_post but writes nothing, so what's shown
        // here is guaranteed to match what actually gets posted if the user confirms.
        const previewRows = await importLandingPreview(result.id, fxSettled);
        const confirmed = await postingPreviewDialog(previewRows, `Confirm Landing Voucher — ${result.shipment_no}`);
        if (!confirmed) {
          okBox.textContent = `Saved as ${result.shipment_no}. Not posted — review the entries and try Land & Post again when ready.`;
          okBox.hidden = false;
          return;
        }

        const posted = await importLandingPost(result.id, fxSettled);
        trackedVoucherNo = posted?.[0]?.voucher_no ?? null;
        okBox.textContent = `Landed and posted${trackedVoucherNo ? ` — voucher ${trackedVoucherNo}` : ''}.`;
        okBox.hidden = false;
        setTimeout(() => { window.location.hash = `#import-shipment-form?id=${result.id}`; }, 900);
      } catch (err: unknown) {
        errBox.textContent = err instanceof Error ? err.message : String(err);
        errBox.hidden = false;
      } finally {
        if (saveBtn) { saveBtn.disabled = false; saveBtn.textContent = 'Save Draft'; }
        if (landBtn) landBtn.disabled = false;
      }
    }
  }
}

