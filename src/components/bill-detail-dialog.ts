/**
 * bill-detail-dialog.ts — Read-only Bill detail pop-up (header + item lines +
 * totals), styled like the Posted voucher detail. Used by the Bill Lists and
 * the Item Ledger report (24 Nov 2026).
 */

import { billGet, billLinesGet } from '../services/bill';
import { toBS, fmt, escHtml } from '../lib/ui-helpers';
import { rpc } from '../lib/rpc';
import { ctx } from '../lib/session';
import { invoiceHtml, openPrintWindow, writeAndPrint, billPrintNext, copyLabelFor } from '../lib/bill-print';
import type { BillHead, BillLine } from '../services/bill';

const TYPE_NAME: Record<string, string> = {
  SB: 'Sale Bill', PB: 'Purchase Bill', SR: 'Sales Return', PR: 'Purchase Return',
};
const PARTY_LBL: Record<string, string> = { SB: 'Customer', SR: 'Customer', PB: 'Supplier', PR: 'Supplier' };

const N = (v: unknown) => Number(v ?? 0);
const LBL = 'font-weight:700;color:var(--muted)';

export async function openBillDetail(id: number, partyName = ''): Promise<void> {
  document.getElementById('bdd-modal')?.remove();
  const modal = document.createElement('div');
  modal.id = 'bdd-modal';
  modal.style.cssText = `position:fixed;inset:0;z-index:600;background:rgba(0,0,0,.45);
    align-items:flex-start;justify-content:center;padding:40px 16px;overflow-y:auto`;
  modal.innerHTML = `
    <div style="background:var(--surface);border-radius:10px;width:100%;max-width:1000px;
                box-shadow:0 8px 40px rgba(0,0,0,.3);margin:auto">
      <div style="display:flex;align-items:center;justify-content:space-between;
                  padding:14px 20px;border-bottom:1px solid var(--border)">
        <span id="bdd-title" style="font-weight:700;font-size:1rem;color:var(--text);font-family:monospace">Bill Detail</span>
        <span style="display:flex;gap:8px">
          <button id="bdd-print" class="btn btn-secondary" style="padding:3px 12px;font-size:.82rem" hidden>Print</button>
          <button id="bdd-close" class="btn btn-secondary" style="padding:3px 12px;font-size:.82rem">✕ Close</button>
        </span>
      </div>
      <div id="bdd-body" style="padding:20px 24px"></div>
    </div>`;
  document.body.appendChild(modal);
  modal.querySelector('#bdd-close')!.addEventListener('click', () => modal.remove());
  modal.addEventListener('click', e => { if (e.target === modal) modal.remove(); });
  const title = modal.querySelector<HTMLElement>('#bdd-title')!;
  const body  = modal.querySelector<HTMLElement>('#bdd-body')!;
  title.textContent = 'Loading…';
  body.innerHTML = '<div class="loading-msg">Loading…</div>';
  modal.hidden = false;
  modal.style.display = 'flex';

  try {
    const [h, lines] = await Promise.all([billGet(id), billLinesGet(id)]);
    if (!h) { body.innerHTML = '<div class="error-msg">Bill not found</div>'; return; }

    title.textContent = `${h.bill_no} — ${TYPE_NAME[h.bill_type] ?? h.bill_type}`;

    // Reprint: posted Sales Bills only. Each print is logged and marked
    // "COPY OF ORIGINAL - n" (IRD). Purchase bills: the supplier's bill is the original.
    if (h.bill_type === 'SB' && h.status === 'posted') {
      const printBtn = modal.querySelector<HTMLButtonElement>('#bdd-print')!;
      printBtn.hidden = false;
      printBtn.addEventListener('click', () => { void reprintSalesBill(h, lines, partyName); });
    }
    const gross = lines.reduce((s, l) => s + N(l.qty) * N(l.rate), 0);
    const lineDisc = lines.reduce((s, l) => s + N(l.discount_amount), 0);

    body.innerHTML = `
      <div style="display:grid;grid-template-columns:140px 1fr 140px 1fr;gap:6px 20px;margin-bottom:20px;font-size:.875rem">
        <span style="${LBL}">Bill No</span>
        <span style="font-family:monospace">${escHtml(h.bill_no)}</span>
        <span style="${LBL}">Date (BS)</span>
        <span>${h.bill_date_nep ? escHtml(h.bill_date_nep) : toBS(h.bill_date)}</span>

        <span style="${LBL}">${PARTY_LBL[h.bill_type] ?? 'Party'}</span>
        <span>${escHtml(partyName || h.party_code || '—')}${h.party_code ? ` <span style="color:var(--muted);font-family:monospace;font-size:.78rem">(${escHtml(h.party_code)})</span>` : ''}</span>
        <span style="${LBL}">Date (AD)</span>
        <span>${h.bill_date}</span>

        <span style="${LBL}">Payment</span>
        <span>${escHtml(h.payment_mode)}${h.bank_account_no ? ` — ${escHtml(h.bank_account_no)}` : ''}</span>
        <span style="${LBL}">Status</span>
        <span>${h.status === 'posted'
          ? '<span class="badge badge-posted">posted</span>'
          : '<span class="badge badge-pending">voided</span>'}</span>

        ${h.narration ? `<span style="${LBL}">Narration</span><span style="grid-column:2 / -1">${escHtml(h.narration)}</span>` : ''}
        ${h.footer_note ? `<span style="${LBL}">Note</span><span style="grid-column:2 / -1">${escHtml(h.footer_note)}</span>` : ''}
      </div>

      <div style="overflow-x:auto">
        <table class="data-table">
          <thead>
            <tr>
              <th style="width:36px">#</th>
              <th>Item</th>
              <th style="width:100px;text-align:right">Qty</th>
              <th style="width:100px;text-align:right">Rate</th>
              <th style="width:90px;text-align:right">Discount</th>
              <th style="width:120px;text-align:right">Amount</th>
              <th style="width:50px;text-align:center">VAT</th>
              <th style="width:120px">Account</th>
            </tr>
          </thead>
          <tbody>
            ${lines.length ? lines.map(l => `
              <tr>
                <td style="font-size:.82rem;color:var(--muted);vertical-align:top">${l.line_no}</td>
                <td style="font-size:.82rem;vertical-align:top">
                  ${escHtml(l.item_name ?? l.item_code ?? '')}
                  <div style="font-size:.7rem;color:var(--muted);margin-top:2px">
                    ${escHtml(l.item_code ?? '')}${l.description ? ` · ${escHtml(l.description)}` : ''}
                  </div>
                </td>
                <td style="text-align:right;font-family:monospace;font-size:.85rem;vertical-align:top">
                  ${fmt(N(l.qty))}<div style="font-size:.7rem;color:var(--muted)">${escHtml(l.unit ?? '')}</div>
                </td>
                <td style="text-align:right;font-family:monospace;font-size:.85rem;vertical-align:top">${fmt(N(l.rate))}</td>
                <td style="text-align:right;font-family:monospace;font-size:.85rem;vertical-align:top">${N(l.discount_amount) ? fmt(N(l.discount_amount)) : ''}</td>
                <td style="text-align:right;font-family:monospace;font-size:.85rem;vertical-align:top">${fmt(N(l.amount))}</td>
                <td style="text-align:center;font-size:.8rem;vertical-align:top">${l.taxable ? 'Yes' : 'No'}</td>
                <td style="font-family:monospace;font-size:.82rem;vertical-align:top">${escHtml(l.account_no)}</td>
              </tr>`).join('') : `
              <tr><td colspan="8" style="text-align:center;color:var(--muted);padding:12px">No line items found.</td></tr>`}
          </tbody>
          <tfoot>
            ${totRow('Gross', gross)}
            ${lineDisc ? totRow('Line Discount', -lineDisc) : ''}
            ${N(h.discount_amount) && Math.abs(N(h.discount_amount) - lineDisc) > 0.001 ? totRow('Bill Discount', -(N(h.discount_amount) - lineDisc)) : ''}
            ${N(h.non_taxable_amount) ? totRow('Non-taxable', N(h.non_taxable_amount)) : ''}
            ${totRow('Taxable', N(h.taxable_amount))}
            ${totRow('VAT', N(h.vat_amount))}
            ${totRow('Total', N(h.total_amount), true)}
          </tfoot>
        </table>
      </div>`;
  } catch (err) {
    body.innerHTML = `<div class="error-msg">${err instanceof Error ? err.message : 'Failed to load bill detail'}</div>`;
  }
}

function totRow(label: string, v: number, bold = false): string {
  return `
    <tr style="${bold ? 'border-top:2px solid var(--border);' : ''}background:var(--bg)">
      <td colspan="5" style="text-align:right;font-weight:600;color:var(--muted);font-size:.8rem;padding:4px 8px">${label}</td>
      <td style="text-align:right;font-family:monospace;font-weight:${bold ? 700 : 500};font-size:${bold ? '.95rem' : '.85rem'};padding:4px 8px;color:var(--text)">${fmt(v)}</td>
      <td colspan="2"></td>
    </tr>`;
}


/** Prints a saved Sales Bill with its logged copy number. */
async function reprintSalesBill(h: BillHead, lines: BillLine[], partyName: string): Promise<void> {
  const w = openPrintWindow();   // from the click, before any await (pop-up blocker)
  if (!w) { alert('Please allow pop-ups for this site to print the bill.'); return; }
  try {
    const [company, parties] = await Promise.all([
      rpc<any>('get_company_config', ctx()),
      h.party_code
        ? rpc<any[]>('list_parties', { ...ctx(), p_party_type: h.party_type, p_status: 'all', p_term: h.party_code })
        : Promise.resolve([] as any[]),
    ]);
    const pr = (parties ?? []).find(r => r.party_code === h.party_code);
    const printNo = await billPrintNext(h.id);

    const sumAmt = lines.reduce((s, l) => s + N(l.amount), 0);
    writeAndPrint(w, invoiceHtml({
      title: 'TAX INVOICE', partyLabel: 'Bill To (Customer)', isSalesSide: true,
      company: company ?? { company_name: '' },
      billNo: h.bill_no, billDate: h.bill_date,
      billDateNep: h.bill_date_nep ? h.bill_date_nep.replace(/\//g, '-') : toBS(h.bill_date),
      party: h.party_code
        ? { name: pr?.party_name ?? partyName ?? h.party_code, code: h.party_code,
            mobile: pr?.mobile ?? null, tax_number: pr?.tax_number ?? null }
        : null,
      paymentText: h.payment_mode !== 'Credit'
        ? `${h.payment_mode}${h.bank_account_no ? ` — ${h.bank_account_no}` : ''}` : '',
      dueDate: h.payment_mode === 'Credit' ? h.due_date : null,
      lines: lines.map(l => ({
        hs_code: l.hs_code, item_code: l.item_code, item_name: l.item_name, description: l.description,
        taxable: l.taxable, qty: N(l.qty), rate: N(l.rate), amount: N(l.amount),
      })),
      totals: {
        gross: h.gross_amount != null ? N(h.gross_amount) : sumAmt,
        disc: N(h.discount_amount), nonTaxable: N(h.non_taxable_amount),
        taxable: N(h.taxable_amount), vat: N(h.vat_amount), grand: N(h.total_amount),
      },
      vatPct: N(company?.vat_pct), pricesIncludeVat: !!(h as any).prices_include_vat,
      narration: h.narration, footerNote: h.footer_note,
      copyLabel: copyLabelFor(printNo),
    }));
  } catch (err) {
    w.close();
    alert(`Bill not printed: ${err instanceof Error ? err.message : err}`);
  }
}
