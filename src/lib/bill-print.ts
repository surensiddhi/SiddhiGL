/**
 * bill-print.ts — The printed invoice layout, shared by the bill screen and the
 * bill detail window (9 Dec 2026), so both print exactly the same page.
 *
 * Sales Bill reprint rule (IRD): the first print of a saved bill is the
 * original; every later print carries "COPY OF ORIGINAL - n". The count comes
 * from the database (bill_print_next), which also logs who printed and when.
 */

import { rpc } from './rpc';
import { ctx } from './session';
import { fmt, escHtml } from './ui-helpers';

export interface PrintCompany {
  company_name: string;
  address?: string;
  phone?: string;
  pan_no?: string;
}

export interface PrintParty {
  name: string;
  code: string;
  mobile?: string | null;
  tax_number?: string | null;
}

export interface PrintLine {
  hs_code?: string | null;
  item_code?: string | null;
  item_name?: string | null;
  description?: string | null;
  taxable: boolean;
  qty: number;
  rate: number;
  amount: number;
}

export interface PrintTotals {
  gross: number; disc: number; nonTaxable: number; taxable: number; vat: number; grand: number;
}

export interface PrintBill {
  title: string;              // TAX INVOICE, SALES RETURN, …
  partyLabel: string;
  isSalesSide: boolean;
  company: PrintCompany;
  billNo: string | null;      // null = not saved yet
  billDate: string;           // AD (ISO)
  billDateNep: string;        // BS
  party: PrintParty | null;
  paymentText: string;        // "Cash — Cash in Hand", '' when none
  dueDate?: string | null;
  lines: PrintLine[];
  totals: PrintTotals;
  vatPct: number;
  pricesIncludeVat: boolean;
  narration?: string | null;
  footerNote?: string | null;
  /** Shown above the title: 'COPY OF ORIGINAL - 1', 'DRAFT - NOT A TAX INVOICE', or '' */
  copyLabel?: string;
}

/** Logs a print of a saved bill and returns its print number (1 = original). */
export async function billPrintNext(billId: number): Promise<number> {
  const n = await rpc<number>('bill_print_next', { ...ctx(), p_bill_id: billId });
  return Number(n);
}

/** Label for print number n: 1 → '' (original), 2 → 'COPY OF ORIGINAL - 1', … */
export function copyLabelFor(printNo: number): string {
  return printNo > 1 ? `COPY OF ORIGINAL - ${printNo - 1}` : '';
}

export function invoiceHtml(b: PrintBill): string {
  const t = b.totals;
  const showHs = b.lines.some(l => l.hs_code);
  const anyExempt = b.lines.some(l => !l.taxable);
  const vatTag = b.pricesIncludeVat ? ' (incl. VAT)' : '';

  const partyBlock = b.party
    ? `<strong>${escHtml(b.party.name)}</strong>${b.party.code === 'CASH' ? '' : ` (${escHtml(b.party.code)})`}<br/>
       ${b.party.mobile ? `Mobile: ${escHtml(b.party.mobile)}<br/>` : ''}
       ${b.party.tax_number ? `PAN/VAT No: ${escHtml(b.party.tax_number)}<br/>` : ''}
       ${b.paymentText ? `Payment: <strong>${escHtml(b.paymentText)}</strong>` : ''}`
    : b.paymentText ? `Payment: <strong>${escHtml(b.paymentText)}</strong>` : '—';

  const rowsHtml = b.lines.map((l, i) => `
      <tr>
        <td style="text-align:center">${i + 1}</td>
        ${showHs ? `<td>${escHtml(l.hs_code)}</td>` : ''}
        <td>${escHtml(l.item_code ? `${l.item_code} — ${l.description || l.item_name || ''}` : (l.description || ''))}${l.taxable ? '' : ' <strong>*</strong>'}</td>
        <td style="text-align:right">${l.qty || ''}</td>
        <td style="text-align:right">${l.qty ? fmt(l.rate) : ''}</td>
        <td style="text-align:right">${fmt(l.amount)}</td>
      </tr>`).join('');

  let dueRow = '';
  if (b.dueDate) {
    const days = Math.round((new Date(b.dueDate).getTime() - new Date(b.billDate).getTime()) / 86400000);
    dueRow = `<div><span class="lbl">Due Date</span> ${escHtml(b.dueDate)}</div>
              <div><span class="lbl">Credit Term</span> ${days} day${days === 1 ? '' : 's'}</div>`;
  }

  const c = b.company;
  const companyMeta = [c.address, c.phone ? `Ph: ${c.phone}` : '', c.pan_no ? `PAN/VAT No: ${c.pan_no}` : '']
    .filter(Boolean).map(v => escHtml(String(v))).join(' &nbsp;|&nbsp; ');

  return `<!doctype html><html><head><meta charset="utf-8"><title>${escHtml(b.title)} ${escHtml(b.billNo ?? '')}</title>
<style>
  * { box-sizing: border-box; }
  body { font-family: Arial, Helvetica, sans-serif; color:#111; margin:0; padding:32px; font-size:13px; }
  .header { text-align:center; margin-bottom:18px; border-bottom:2px solid #111; padding-bottom:12px; }
  .company-name { font-size:22px; font-weight:700; letter-spacing:.3px; }
  .company-meta { font-size:11.5px; color:#444; margin-top:2px; }
  .doc-title { font-size:15px; font-weight:700; letter-spacing:1.5px; margin-top:10px; }
  .copy-label { display:inline-block; margin-top:6px; border:1.5px solid #111; padding:2px 10px; font-size:12px; font-weight:700; letter-spacing:1px; }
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
    <div class="company-name">${escHtml(c.company_name || '')}</div>
    <div class="company-meta">${companyMeta}</div>
    <div class="doc-title">${escHtml(b.title)}</div>
    ${b.copyLabel ? `<div class="copy-label">${escHtml(b.copyLabel)}</div>` : ''}
  </div>

  <div class="meta-row">
    <div class="meta-block">
      <div class="lbl">${escHtml(b.partyLabel)}</div>
      ${partyBlock}
    </div>
    <div class="meta-block" style="text-align:right">
      <div><span class="lbl">Bill No</span> <strong>${escHtml(b.billNo ?? '(not yet saved)')}</strong></div>
      <div><span class="lbl">Date</span> ${escHtml(b.billDate)} (${escHtml(b.billDateNep)} BS)</div>
      ${dueRow}
    </div>
  </div>

  <table>
    <thead><tr>
      <th style="width:34px">S.N.</th>${showHs ? `<th style="width:84px">HS Code</th>` : ''}<th>Description</th>
      <th style="width:70px;text-align:right">Qty</th>
      <th style="width:90px;text-align:right">Rate${vatTag}</th>
      <th style="width:100px;text-align:right">Amount${vatTag}</th>
    </tr></thead>
    <tbody>${rowsHtml}</tbody>
  </table>

  <div class="totals">
    <div><span>Total${vatTag}</span><span>${fmt(t.gross)}</span></div>
    ${t.disc > 0 ? `<div><span>Less: Discount</span><span>${fmt(t.disc)}</span></div>` : ''}
    ${t.nonTaxable > 0 ? `<div><span>Non-taxable Amount</span><span>${fmt(t.nonTaxable)}</span></div>` : ''}
    <div><span>Taxable Amount</span><span>${fmt(t.taxable)}</span></div>
    <div><span>VAT (${b.vatPct}%)</span><span>${fmt(t.vat)}</span></div>
    <div class="grand"><span>Grand Total</span><span>${fmt(t.grand)}</span></div>
  </div>
  ${anyExempt ? `<div class="note">* No VAT item (exempt)</div>` : ''}

  ${b.narration ? `<div class="note"><strong>Narration:</strong> ${escHtml(b.narration)}</div>` : ''}
  ${b.footerNote ? `<div class="note">${escHtml(b.footerNote)}</div>` : ''}

  <div class="footer">
    <div class="sign">Prepared By</div>
    <div class="sign">${b.isSalesSide ? 'Received By' : 'Checked By'}</div>
    <div class="sign">Authorized Signatory</div>
  </div>
</body></html>`;
}

/** Open the print window straight from the click (before any await), or the
 *  browser's pop-up blocker stops it. null = pop-up blocked. */
export function openPrintWindow(): Window | null {
  const w = window.open('', '_blank', 'width=900,height=1000');
  if (w) w.document.write('<p style="font-family:Arial;padding:30px">Preparing the bill…</p>');
  return w;
}

export function writeAndPrint(w: Window, html: string): void {
  w.document.open();
  w.document.write(html);
  w.document.close();
  w.focus();
  setTimeout(() => w.print(), 300);
}
