/**
 * views/reports/cost-calculation-sheet.ts — Import Goods Module: Cost Calculation Sheet.
 *
 * Redesigned from the "Cost Calc" tab of the costing workbook Suren shared — that sheet mixed
 * a shipment-details block, a freight ledger, and the rate derivation into one label/value
 * layout. Deliberately NOT the same layout here: this pulls the same numbers live from the
 * shipment (so it can never drift from what's actually posted) and lays them out as four
 * distinct sections — Shipment Details, Freight Forwarding, Customs/Pragyapan Patra, and the
 * Landing Cost Derivation at the bottom — each printable and exportable on its own report.
 *
 * A draft shipment shows an ESTIMATE using the same duty/capitalized-freight pooling
 * import_landing_post uses; a landed shipment shows the actual posted per-item figures summed
 * up, so the numbers here always match the real voucher once one exists.
 */

import { getSession } from '../../lib/session';
import { fmt, escHtml, q } from '../../lib/ui-helpers';
import { exportAoaToXlsx } from '../../lib/excel-export';
import {
  importShipmentGet, importShipmentLinesGet, importShipmentPpLinesGet, importShipmentFreightLinesGet,
} from '../../services/import-shipment';

export async function init(el: HTMLElement): Promise<void> {
  const s = getSession();
  if (!s) return;

  const hashQuery = window.location.hash.split('?')[1] ?? '';
  const params = new URLSearchParams(hashQuery);
  const id = params.get('id') ? Number(params.get('id')) : null;

  el.innerHTML = `<p class="loading-msg" style="padding:2rem">Loading…</p>`;
  if (!id) {
    el.innerHTML = `<p style="padding:2rem;color:#DC2626">No shipment selected — open this report from an Import Shipment's "Cost Calculation Sheet" link.</p>`;
    return;
  }

  const [head, lines, ppLines, freightLines] = await Promise.all([
    importShipmentGet(id), importShipmentLinesGet(id), importShipmentPpLinesGet(id), importShipmentFreightLinesGet(id),
  ]);
  if (!head) { el.innerHTML = `<p style="padding:2rem;color:#DC2626">Shipment not found</p>`; return; }
  // Narrowed once, reused everywhere below (including inside the print/export closures,
  // which TS can't otherwise be sure still see a non-null value).
  const h = head;

  // ---- derive the numbers (mirrors import_landing_post's pooling math) ----
  const bookedNpr = lines.reduce((sum, l) => sum + l.invoice_amount_npr, 0);
  const invoiceFc = lines.reduce((sum, l) => sum + l.invoice_amount_fc, 0);
  const dutyTotal = ppLines.reduce((sum, p) => sum + p.customs_duty_amount, 0);
  const vatTotal = ppLines.reduce((sum, p) => sum + p.import_vat_amount, 0);
  const capFreightTotal = freightLines.filter(f => f.capitalize).reduce((sum, f) => sum + f.amount, 0);
  const directFreightTotal = freightLines.filter(f => !f.capitalize).reduce((sum, f) => sum + f.amount, 0);

  const isLanded = h.status === 'landed';
  // Landed: sum the actual posted per-line figures (authoritative — no rounding drift vs the
  // real voucher). Draft: the same pool math, estimated live, clearly flagged as an estimate.
  const landingExclVat = isLanded
    ? lines.reduce((sum, l) => sum + l.landed_amount, 0)
    : bookedNpr + dutyTotal + capFreightTotal;
  const landingInclVat = landingExclVat + vatTotal;
  const ratePerFcExclVat = invoiceFc > 0 ? landingExclVat / invoiceFc : 0;
  const ratePerFcInclVat = invoiceFc > 0 ? landingInclVat / invoiceFc : 0;

  const title = `Cost Calculation Sheet — ${h.shipment_no}`;
  const creditedTo = (f: { party_code: string | null; cash_bank_account_no: string | null }) =>
    f.party_code ? `Party ${f.party_code}` : (f.cash_bank_account_no ? `Bank/Cash ${f.cash_bank_account_no}` : '—');

  const kv = (label: string, value: string, strong = false): string => `
    <div style="display:flex;justify-content:space-between;gap:12px;padding:4px 0;border-bottom:1px dashed var(--border);font-size:.85rem">
      <span style="color:var(--muted)">${escHtml(label)}</span>
      <span style="${strong ? 'font-weight:700' : ''}">${strong ? value : escHtml(value)}</span>
    </div>`;

  el.innerHTML = `
    <div class="page-header">
      <span class="page-title">${escHtml(title)}</span>
      <div style="display:flex;gap:8px">
        <button id="cc-print" class="btn btn-secondary" style="font-size:.85rem">Print</button>
        <button id="cc-export" class="btn btn-secondary" style="font-size:.85rem">Export</button>
        <a href="#import-shipment-form?id=${id}" class="btn btn-secondary" style="font-size:.85rem">Back to Shipment</a>
      </div>
    </div>

    ${!isLanded ? `
      <div style="padding:8px 12px;border-radius:6px;margin-bottom:14px;font-size:.82rem;background:#FFF7ED;color:#9A3412;border:1px solid #FED7AA">
        This shipment is still a draft — the figures below are an estimate using the same duty/freight pooling Land &amp; Post will use. They become final once posted.
      </div>` : ''}

    <div class="card">
      <h3 style="margin:0 0 12px">Shipment Details</h3>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:0 32px">
        <div>
          ${kv('Shipment No', h.shipment_no)}
          ${kv('Status', h.status)}
          ${kv('Supplier', h.supplier_name ?? '—')}
          ${kv('Supplier Country', h.supplier_country ?? '—')}
          ${kv('LC No', h.lc_no ?? '—')}
          ${kv('LC Type', h.lc_type ?? '—')}
        </div>
        <div>
          ${kv('Currency', h.currency)}
          ${kv('Invoice Amount (FC)', fmt(invoiceFc))}
          ${kv('Booked FX Rate', h.fx_rate_booked ? fmt(h.fx_rate_booked) : '—')}
          ${kv('Settled FX Rate', h.fx_rate_settled ? fmt(h.fx_rate_settled) : '—')}
          ${kv('Shipment Date', h.shipment_date ?? '—')}
          ${kv('Goods Description', h.goods_description ?? '—')}
        </div>
      </div>
    </div>

    <div class="card">
      <h3 style="margin:0 0 12px">Freight Forwarding</h3>
      <div style="overflow-x:auto">
        <table class="data-table" style="min-width:760px">
          <thead><tr><th>Description</th><th>Account</th><th>Credited To</th><th style="text-align:right">Amount</th><th>Capitalized</th></tr></thead>
          <tbody>
            ${freightLines.length ? freightLines.map(f => `
              <tr>
                <td>${escHtml(f.description || '—')}</td>
                <td style="font-family:monospace">${escHtml(f.account_no || '—')}</td>
                <td>${escHtml(creditedTo(f))}</td>
                <td style="text-align:right;font-family:monospace">${fmt(f.amount)}</td>
                <td>${f.capitalize ? 'Yes' : 'No'}</td>
              </tr>
            `).join('') : `<tr><td colspan="5" class="loading-msg">No freight lines</td></tr>`}
          </tbody>
          <tfoot>
            <tr style="font-weight:600">
              <td colspan="3" style="text-align:right">Total — Capitalized / Direct</td>
              <td style="text-align:right;font-family:monospace">${fmt(capFreightTotal)} / ${fmt(directFreightTotal)}</td>
              <td></td>
            </tr>
          </tfoot>
        </table>
      </div>
    </div>

    <div class="card">
      <h3 style="margin:0 0 12px">Customs / Pragyapan Patra</h3>
      <div style="overflow-x:auto">
        <table class="data-table" style="min-width:700px">
          <thead><tr><th>PP No</th><th>PP Date</th><th>Customs Office</th><th style="text-align:right">Assessable Value</th><th style="text-align:right">Duty %</th><th style="text-align:right">Duty Amount</th><th style="text-align:right">Import VAT</th></tr></thead>
          <tbody>
            ${ppLines.length ? ppLines.map(p => `
              <tr>
                <td>${escHtml(p.pp_no || '—')}</td>
                <td>${escHtml(p.pp_date || '—')}</td>
                <td>${escHtml(p.customs_office || '—')}</td>
                <td style="text-align:right;font-family:monospace">${fmt(p.assessable_value_npr)}</td>
                <td style="text-align:right;font-family:monospace">${fmt(p.customs_duty_pct)}</td>
                <td style="text-align:right;font-family:monospace">${fmt(p.customs_duty_amount)}</td>
                <td style="text-align:right;font-family:monospace">${fmt(p.import_vat_amount)}</td>
              </tr>
            `).join('') : `<tr><td colspan="7" class="loading-msg">No PP lines</td></tr>`}
          </tbody>
          <tfoot>
            <tr style="font-weight:600">
              <td colspan="5" style="text-align:right">Total</td>
              <td style="text-align:right;font-family:monospace">${fmt(dutyTotal)}</td>
              <td style="text-align:right;font-family:monospace">${fmt(vatTotal)}</td>
            </tr>
          </tfoot>
        </table>
      </div>
    </div>

    <div class="card">
      <h3 style="margin:0 0 12px">Landing Cost Derivation</h3>
      <div style="max-width:520px">
        ${kv('Local Invoice Value (NPR)', fmt(bookedNpr))}
        ${kv('+ Total Customs Duty', fmt(dutyTotal))}
        ${kv('+ Capitalized Freight/Forwarding', fmt(capFreightTotal))}
        ${kv('= Total Landing Amount (excl. VAT)', fmt(landingExclVat), true)}
        ${kv('+ Total Import VAT (recoverable)', fmt(vatTotal))}
        ${kv('= Total Landing Amount (incl. VAT, indicative)', fmt(landingInclVat), true)}
        ${kv('NPR per unit FC — excl. VAT', fmt(ratePerFcExclVat), true)}
        ${kv('NPR per unit FC — incl. VAT (indicative)', fmt(ratePerFcInclVat), true)}
      </div>
      <div style="font-size:.72rem;color:var(--muted);margin-top:12px">
        Direct (non-capitalized) freight of ${fmt(directFreightTotal)} was paid but isn't part of landed cost — it posts as its own direct expense, not pooled into item cost.
        Import VAT is a recoverable input credit, not a real cost — the "incl. VAT" figures are shown for pricing/costing reference only.
      </div>
    </div>
  `;

  q(el, '#cc-print').addEventListener('click', printReport);
  q(el, '#cc-export').addEventListener('click', exportExcel);

  function printReport(): void {
    const win = window.open('', '_blank', 'width=900,height=1000');
    if (!win) return;
    win.document.write(`
      <html><head><title>${escHtml(title)}</title>
      <style>
        body{font-family:Arial,sans-serif;padding:24px;color:#111}
        h2{margin:0 0 4px} h3{margin:20px 0 8px}
        table{width:100%;border-collapse:collapse;font-size:12px;margin-bottom:6px}
        th,td{border:1px solid #ccc;padding:5px 7px;text-align:left}
        th{background:#f5f5f5}
        .num{text-align:right;font-family:monospace}
        .kv{display:flex;justify-content:space-between;gap:16px;font-size:13px;padding:2px 0;border-bottom:1px dashed #ddd;max-width:520px}
        .muted{color:#666;font-size:11px;margin-top:10px}
      </style></head><body>
      <h2>${escHtml(title)}</h2>
      ${!isLanded ? `<p class="muted" style="color:#9A3412">Draft — estimated figures, not yet posted.</p>` : ''}

      <h3>Shipment Details</h3>
      <div class="kv"><span>Supplier</span><span>${escHtml(h.supplier_name ?? '—')}</span></div>
      <div class="kv"><span>LC No</span><span>${escHtml(h.lc_no ?? '—')}</span></div>
      <div class="kv"><span>Currency</span><span>${escHtml(h.currency)}</span></div>
      <div class="kv"><span>Invoice Amount (FC)</span><span>${fmt(invoiceFc)}</span></div>
      <div class="kv"><span>Booked FX Rate</span><span>${h.fx_rate_booked ? fmt(h.fx_rate_booked) : '—'}</span></div>
      <div class="kv"><span>Settled FX Rate</span><span>${h.fx_rate_settled ? fmt(h.fx_rate_settled) : '—'}</span></div>

      <h3>Freight Forwarding</h3>
      <table>
        <thead><tr><th>Description</th><th>Account</th><th>Credited To</th><th>Amount</th><th>Capitalized</th></tr></thead>
        <tbody>
          ${freightLines.map(f => `
            <tr><td>${escHtml(f.description || '—')}</td><td>${escHtml(f.account_no || '—')}</td>
              <td>${escHtml(creditedTo(f))}</td><td class="num">${fmt(f.amount)}</td><td>${f.capitalize ? 'Yes' : 'No'}</td></tr>
          `).join('')}
        </tbody>
      </table>

      <h3>Customs / Pragyapan Patra</h3>
      <table>
        <thead><tr><th>PP No</th><th>PP Date</th><th>Office</th><th>Assessable Value</th><th>Duty %</th><th>Duty Amount</th><th>Import VAT</th></tr></thead>
        <tbody>
          ${ppLines.map(p => `
            <tr><td>${escHtml(p.pp_no || '—')}</td><td>${escHtml(p.pp_date || '—')}</td><td>${escHtml(p.customs_office || '—')}</td>
              <td class="num">${fmt(p.assessable_value_npr)}</td><td class="num">${fmt(p.customs_duty_pct)}</td>
              <td class="num">${fmt(p.customs_duty_amount)}</td><td class="num">${fmt(p.import_vat_amount)}</td></tr>
          `).join('')}
        </tbody>
      </table>

      <h3>Landing Cost Derivation</h3>
      <div class="kv"><span>Local Invoice Value (NPR)</span><span>${fmt(bookedNpr)}</span></div>
      <div class="kv"><span>+ Total Customs Duty</span><span>${fmt(dutyTotal)}</span></div>
      <div class="kv"><span>+ Capitalized Freight/Forwarding</span><span>${fmt(capFreightTotal)}</span></div>
      <div class="kv" style="font-weight:700"><span>= Total Landing Amount (excl. VAT)</span><span>${fmt(landingExclVat)}</span></div>
      <div class="kv"><span>+ Total Import VAT (recoverable)</span><span>${fmt(vatTotal)}</span></div>
      <div class="kv" style="font-weight:700"><span>= Total Landing Amount (incl. VAT, indicative)</span><span>${fmt(landingInclVat)}</span></div>
      <div class="kv" style="font-weight:700"><span>NPR per unit FC — excl. VAT</span><span>${fmt(ratePerFcExclVat)}</span></div>
      <div class="kv" style="font-weight:700"><span>NPR per unit FC — incl. VAT (indicative)</span><span>${fmt(ratePerFcInclVat)}</span></div>
      <p class="muted">Direct (non-capitalized) freight of ${fmt(directFreightTotal)} was paid but isn't part of landed cost. Import VAT is a recoverable input credit shown for pricing reference only.</p>
      </body></html>
    `);
    win.document.close();
    win.focus();
    win.print();
  }

  function exportExcel(): void {
    const aoa: (string | number | null)[][] = [
      [title], [],
      ['Shipment Details'],
      ['Shipment No', h.shipment_no], ['Status', h.status],
      ['Supplier', h.supplier_name ?? ''], ['Supplier Country', h.supplier_country ?? ''],
      ['LC No', h.lc_no ?? ''], ['LC Type', h.lc_type ?? ''],
      ['Currency', h.currency], ['Invoice Amount (FC)', invoiceFc],
      ['Booked FX Rate', h.fx_rate_booked ?? null], ['Settled FX Rate', h.fx_rate_settled ?? null],
      ['Shipment Date', h.shipment_date ?? ''], ['Goods Description', h.goods_description ?? ''],
      [],
      ['Freight Forwarding'],
      ['Description', 'Account', 'Credited To', 'Amount', 'Capitalized'],
      ...freightLines.map(f => [f.description ?? '', f.account_no ?? '', creditedTo(f), f.amount, f.capitalize ? 'Yes' : 'No']),
      [],
      ['Customs / Pragyapan Patra'],
      ['PP No', 'PP Date', 'Customs Office', 'Assessable Value', 'Duty %', 'Duty Amount', 'Import VAT'],
      ...ppLines.map(p => [p.pp_no ?? '', p.pp_date ?? '', p.customs_office ?? '', p.assessable_value_npr, p.customs_duty_pct, p.customs_duty_amount, p.import_vat_amount]),
      [],
      ['Landing Cost Derivation'],
      ['Local Invoice Value (NPR)', bookedNpr],
      ['Total Customs Duty', dutyTotal],
      ['Capitalized Freight/Forwarding', capFreightTotal],
      ['Total Landing Amount (excl. VAT)', landingExclVat],
      ['Total Import VAT (recoverable)', vatTotal],
      ['Total Landing Amount (incl. VAT, indicative)', landingInclVat],
      ['NPR per unit FC — excl. VAT', ratePerFcExclVat],
      ['NPR per unit FC — incl. VAT (indicative)', ratePerFcInclVat],
      ['Direct (non-capitalized) freight — not part of landed cost', directFreightTotal],
    ];
    exportAoaToXlsx(`Cost-Calculation-Sheet-${h.shipment_no.replace(/\//g, '-')}.xlsx`, 'Cost Calc', aoa, [], [34, 20, 20, 16, 14]);
  }
}
