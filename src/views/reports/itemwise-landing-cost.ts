/**
 * views/reports/itemwise-landing-cost.ts — Import Goods Module: Itemwise Landing Cost.
 *
 * Redesigned from the "Details" tab of the costing workbook Suren shared — that sheet was one
 * wide row per item mixing invoice, duty, VAT and landed-cost columns. This report keeps the
 * same underlying numbers but lays them out as a proper per-item table pulled live from the
 * shipment (never a static copy), with a plain-language note on the one figure that's an
 * estimate rather than a posted fact.
 *
 * A landed shipment shows the actual posted Landed Rate/Amount per item (from
 * import_shipment_line, fixed exactly by import_landing_post). A draft shipment estimates the
 * same pro-rata allocation live, clearly marked as an estimate. Import VAT isn't allocated
 * per item anywhere in the system (it posts as one lump sum to VAT Receivable) — this report
 * distributes it proportionally by invoice value purely for an indicative "cost incl. VAT"
 * column useful for pricing, not for accounting.
 */

import { getSession } from '../../lib/session';
import { fmt, escHtml, q } from '../../lib/ui-helpers';
import { exportAoaToXlsx } from '../../lib/excel-export';
import {
  importShipmentGet, importShipmentLinesGet, importShipmentPpLinesGet, importShipmentFreightLinesGet,
} from '../../services/import-shipment';

interface Row {
  item_code: string;
  description: string;
  qty: number;
  rate_fc: number;
  amount_fc: number;
  amount_npr: number;
  allocated_duty: number;
  allocated_freight: number;
  landed_amount: number;
  landed_rate: number;
  vat_per_unit: number;
  landed_rate_incl_vat: number;
}

export async function init(el: HTMLElement): Promise<void> {
  const s = getSession();
  if (!s) return;

  const hashQuery = window.location.hash.split('?')[1] ?? '';
  const params = new URLSearchParams(hashQuery);
  const id = params.get('id') ? Number(params.get('id')) : null;

  el.innerHTML = `<p class="loading-msg" style="padding:2rem">Loading…</p>`;
  if (!id) {
    el.innerHTML = `<p style="padding:2rem;color:#DC2626">No shipment selected — open this report from an Import Shipment's "Itemwise Landing Cost" link.</p>`;
    return;
  }

  const [head, lines, ppLines, freightLines] = await Promise.all([
    importShipmentGet(id), importShipmentLinesGet(id), importShipmentPpLinesGet(id), importShipmentFreightLinesGet(id),
  ]);
  if (!head) { el.innerHTML = `<p style="padding:2rem;color:#DC2626">Shipment not found</p>`; return; }
  if (!lines.length) { el.innerHTML = `<p style="padding:2rem;color:#DC2626">This shipment has no item lines</p>`; return; }

  const isLanded = head.status === 'landed';
  const bookedNpr = lines.reduce((sum, l) => sum + l.invoice_amount_npr, 0);
  const dutyTotal = ppLines.reduce((sum, p) => sum + p.customs_duty_amount, 0);
  const vatTotal = ppLines.reduce((sum, p) => sum + p.import_vat_amount, 0);
  const capFreightTotal = freightLines.filter(f => f.capitalize).reduce((sum, f) => sum + f.amount, 0);
  const totalOther = dutyTotal + capFreightTotal;

  const rows: Row[] = lines.map(l => {
    const share = bookedNpr > 0 ? l.invoice_amount_npr / bookedNpr : 0;
    const allocatedFreight = isLanded ? l.allocated_freight : capFreightTotal * share;
    const allocatedDuty = isLanded ? l.allocated_duty : totalOther * share - allocatedFreight;
    const landedAmount = isLanded ? l.landed_amount : l.invoice_amount_npr + totalOther * share;
    const landedRate = isLanded ? l.landed_rate : (l.qty > 0 ? landedAmount / l.qty : 0);
    const vatShare = vatTotal * share;
    const vatPerUnit = l.qty > 0 ? vatShare / l.qty : 0;
    return {
      item_code: l.item_code, description: l.description || l.item_code, qty: l.qty,
      rate_fc: l.invoice_rate_fc, amount_fc: l.invoice_amount_fc, amount_npr: l.invoice_amount_npr,
      allocated_duty: allocatedDuty, allocated_freight: allocatedFreight,
      landed_amount: landedAmount, landed_rate: landedRate,
      vat_per_unit: vatPerUnit, landed_rate_incl_vat: landedRate + vatPerUnit,
    };
  });

  const totals = rows.reduce((t, r) => ({
    amount_fc: t.amount_fc + r.amount_fc, amount_npr: t.amount_npr + r.amount_npr,
    allocated_duty: t.allocated_duty + r.allocated_duty, allocated_freight: t.allocated_freight + r.allocated_freight,
    landed_amount: t.landed_amount + r.landed_amount,
  }), { amount_fc: 0, amount_npr: 0, allocated_duty: 0, allocated_freight: 0, landed_amount: 0 });

  const title = `Itemwise Landing Cost — ${head.shipment_no}`;
  const headCells = ['Item Code', 'Description', 'Qty', 'Rate (FC)', 'Amount (FC)', 'Invoice (NPR)',
    'Alloc. Duty', 'Alloc. Freight', 'Landed Amount', 'Landed Rate/unit', 'Incl. VAT/unit (indicative)'];

  const rowHtml = (r: Row): string => `
    <tr>
      <td style="font-family:monospace">${escHtml(r.item_code)}</td>
      <td>${escHtml(r.description)}</td>
      <td style="text-align:right;font-family:monospace">${fmt(r.qty)}</td>
      <td style="text-align:right;font-family:monospace">${fmt(r.rate_fc)}</td>
      <td style="text-align:right;font-family:monospace">${fmt(r.amount_fc)}</td>
      <td style="text-align:right;font-family:monospace">${fmt(r.amount_npr)}</td>
      <td style="text-align:right;font-family:monospace">${fmt(r.allocated_duty)}</td>
      <td style="text-align:right;font-family:monospace">${fmt(r.allocated_freight)}</td>
      <td style="text-align:right;font-family:monospace">${fmt(r.landed_amount)}</td>
      <td style="text-align:right;font-family:monospace"><strong>${fmt(r.landed_rate)}</strong></td>
      <td style="text-align:right;font-family:monospace;color:var(--muted)">${fmt(r.landed_rate_incl_vat)}</td>
    </tr>`;

  el.innerHTML = `
    <div class="page-header">
      <span class="page-title">${escHtml(title)}</span>
      <div style="display:flex;gap:8px">
        <button id="ilc-print" class="btn btn-secondary" style="font-size:.85rem">Print</button>
        <button id="ilc-export" class="btn btn-secondary" style="font-size:.85rem">Export</button>
        <a href="#import-shipment-form?id=${id}" class="btn btn-secondary" style="font-size:.85rem">Back to Shipment</a>
      </div>
    </div>

    ${!isLanded ? `
      <div style="padding:8px 12px;border-radius:6px;margin-bottom:14px;font-size:.82rem;background:#FFF7ED;color:#9A3412;border:1px solid #FED7AA">
        This shipment is still a draft — Alloc. Duty/Freight and Landed figures below are estimates; they become final and fixed at Land &amp; Post.
      </div>` : ''}

    <div class="card">
      <div style="overflow-x:auto">
        <table class="data-table" style="min-width:1080px">
          <thead><tr>${headCells.map(h => `<th style="${h === 'Item Code' || h === 'Description' ? '' : 'text-align:right'}">${h}</th>`).join('')}</tr></thead>
          <tbody>${rows.map(rowHtml).join('')}</tbody>
          <tfoot>
            <tr style="font-weight:600">
              <td colspan="4" style="text-align:right">Total</td>
              <td style="text-align:right;font-family:monospace">${fmt(totals.amount_fc)}</td>
              <td style="text-align:right;font-family:monospace">${fmt(totals.amount_npr)}</td>
              <td style="text-align:right;font-family:monospace">${fmt(totals.allocated_duty)}</td>
              <td style="text-align:right;font-family:monospace">${fmt(totals.allocated_freight)}</td>
              <td style="text-align:right;font-family:monospace">${fmt(totals.landed_amount)}</td>
              <td></td><td></td>
            </tr>
          </tfoot>
        </table>
      </div>
      <div style="font-size:.72rem;color:var(--muted);margin-top:12px">
        "Incl. VAT/unit" spreads the total Import VAT (${fmt(vatTotal)}) across items by invoice value — VAT itself is never allocated
        per item in the ledger (it posts as one lump sum to VAT Receivable, a recoverable input credit). That column is shown only as a
        pricing/costing reference, not an accounting figure.
      </div>
    </div>
  `;

  q(el, '#ilc-print').addEventListener('click', printReport);
  q(el, '#ilc-export').addEventListener('click', exportExcel);

  function printReport(): void {
    const win = window.open('', '_blank', 'width=1100,height=800');
    if (!win) return;
    win.document.write(`
      <html><head><title>${escHtml(title)}</title>
      <style>
        body{font-family:Arial,sans-serif;padding:24px;color:#111}
        h2{margin:0 0 4px}
        table{width:100%;border-collapse:collapse;font-size:11px}
        th,td{border:1px solid #ccc;padding:4px 6px;text-align:left}
        th{background:#f5f5f5}
        td.num,th.num{text-align:right;font-family:monospace}
        tfoot td{font-weight:600;border-top:2px solid #333}
        .muted{color:#666;font-size:11px;margin-top:10px}
      </style></head><body>
      <h2>${escHtml(title)}</h2>
      ${!isLanded ? `<p class="muted" style="color:#9A3412">Draft — Alloc. Duty/Freight and Landed figures are estimates.</p>` : ''}
      <table>
        <thead><tr>${headCells.map(h => `<th class="${h === 'Item Code' || h === 'Description' ? '' : 'num'}">${h}</th>`).join('')}</tr></thead>
        <tbody>
          ${rows.map(r => `
            <tr>
              <td>${escHtml(r.item_code)}</td><td>${escHtml(r.description)}</td>
              <td class="num">${fmt(r.qty)}</td><td class="num">${fmt(r.rate_fc)}</td>
              <td class="num">${fmt(r.amount_fc)}</td><td class="num">${fmt(r.amount_npr)}</td>
              <td class="num">${fmt(r.allocated_duty)}</td><td class="num">${fmt(r.allocated_freight)}</td>
              <td class="num">${fmt(r.landed_amount)}</td><td class="num">${fmt(r.landed_rate)}</td>
              <td class="num">${fmt(r.landed_rate_incl_vat)}</td>
            </tr>`).join('')}
        </tbody>
        <tfoot>
          <tr>
            <td colspan="4" style="text-align:right">Total</td>
            <td class="num">${fmt(totals.amount_fc)}</td><td class="num">${fmt(totals.amount_npr)}</td>
            <td class="num">${fmt(totals.allocated_duty)}</td><td class="num">${fmt(totals.allocated_freight)}</td>
            <td class="num">${fmt(totals.landed_amount)}</td><td></td><td></td>
          </tr>
        </tfoot>
      </table>
      <p class="muted">"Incl. VAT/unit" spreads total Import VAT (${fmt(vatTotal)}) across items by invoice value for pricing reference only — VAT posts as one lump sum to VAT Receivable in the ledger, never per item.</p>
      </body></html>
    `);
    win.document.close();
    win.focus();
    win.print();
  }

  function exportExcel(): void {
    const aoa: (string | number | null)[][] = [
      [title], [],
      headCells,
      ...rows.map(r => [
        r.item_code, r.description, r.qty, r.rate_fc, r.amount_fc, r.amount_npr,
        r.allocated_duty, r.allocated_freight, r.landed_amount, r.landed_rate, r.landed_rate_incl_vat,
      ]),
      [],
      ['', '', '', '', totals.amount_fc, totals.amount_npr, totals.allocated_duty, totals.allocated_freight, totals.landed_amount, '', ''],
    ];
    exportAoaToXlsx(`Itemwise-Landing-Cost-${head!.shipment_no.replace(/\//g, '-')}.xlsx`, 'Itemwise Cost', aoa, [], [16, 28, 8, 12, 14, 14, 12, 12, 14, 14, 16]);
  }
}
