/**
 * voucher-detail-dialog.ts — Read-only posted voucher pop-up (header + lines +
 * totals) with a Print button. Shared by Posted Vouchers and the General
 * Ledger drill-down (9 Dec 2026).
 *
 * DB: get_posted_voucher(p_tenant, p_caller, p_head_id) → jsonb with .lines[]
 *
 * Print: plain voucher print for JV / PV / RV and other GL vouchers.
 * Sales bills (SB) are reprinted from the bill itself with
 * "Copy of Original" marking (IRD rule): SB shows "Open Bill" instead of Print.
 */

import { getPostedVoucher } from '../services/voucher';
import { toBS, fmt, escHtml } from '../lib/ui-helpers';
import { billList } from '../services/bill';
import { openBillDetail } from './bill-detail-dialog';

const TYPE_NAME: Record<string, string> = {
  JV: 'Journal Voucher', PV: 'Payment Voucher', RV: 'Receipt Voucher',
  CV: 'Contra Voucher', SB: 'Sales Bill', PB: 'Purchase Bill',
  SR: 'Sales Return', PR: 'Purchase Return',
};

const LBL = 'font-weight:700;color:var(--muted)';
const N = (v: unknown) => Number(v ?? 0);

export function voucherTypeName(t: string): string {
  return TYPE_NAME[t] ?? t;
}

export async function openVoucherDetail(headId: number): Promise<void> {
  document.getElementById('vdd-modal')?.remove();
  const modal = document.createElement('div');
  modal.id = 'vdd-modal';
  modal.style.cssText = `position:fixed;inset:0;z-index:600;background:rgba(0,0,0,.45);
    display:flex;align-items:flex-start;justify-content:center;padding:40px 16px;overflow-y:auto`;
  modal.innerHTML = `
    <div style="background:var(--surface);border-radius:10px;width:100%;max-width:900px;
                box-shadow:0 8px 40px rgba(0,0,0,.3);margin:auto">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;
                  padding:14px 20px;border-bottom:1px solid var(--border)">
        <span id="vdd-title" style="font-weight:700;font-size:1rem;color:var(--text);font-family:monospace">Loading…</span>
        <span style="display:flex;gap:8px">
          <button id="vdd-bill"  class="btn btn-secondary" style="padding:3px 12px;font-size:.82rem" hidden>Open Bill</button>
          <button id="vdd-print" class="btn btn-secondary" style="padding:3px 12px;font-size:.82rem" hidden>Print</button>
          <button id="vdd-close" class="btn btn-secondary" style="padding:3px 12px;font-size:.82rem">✕ Close</button>
        </span>
      </div>
      <div id="vdd-body" style="padding:20px 24px"><div class="loading-msg">Loading…</div></div>
    </div>`;
  document.body.appendChild(modal);

  const close = () => modal.remove();
  modal.querySelector('#vdd-close')!.addEventListener('click', close);
  modal.addEventListener('click', e => { if (e.target === modal) close(); });

  const title    = modal.querySelector<HTMLElement>('#vdd-title')!;
  const body     = modal.querySelector<HTMLElement>('#vdd-body')!;
  const printBtn = modal.querySelector<HTMLButtonElement>('#vdd-print')!;

  try {
    const v = await getPostedVoucher(headId);
    const lines: any[] = Array.isArray(v.lines) ? v.lines : [];
    const adDate = String(v.voucher_date ?? '').slice(0, 10);
    const bsDate = v.voucher_date_nep ? String(v.voucher_date_nep).replace(/\//g, '-') : (adDate ? toBS(adDate) : '');
    const totalDr = lines.reduce((s, l) => s + N(l.debit), 0);
    const totalCr = lines.reduce((s, l) => s + N(l.credit), 0);
    const diff = Math.abs(totalDr - totalCr);
    const type = String(v.tran_type ?? '');

    title.textContent = `${v.voucher_no ?? ''} — ${voucherTypeName(type)}`;

    body.innerHTML = `
      <div style="display:grid;grid-template-columns:140px 1fr 140px 1fr;gap:6px 20px;margin-bottom:20px;font-size:.875rem">
        <span style="${LBL}">Voucher No</span><span style="font-family:monospace">${escHtml(v.voucher_no)}</span>
        <span style="${LBL}">Date (BS)</span><span>${bsDate}</span>
        <span style="${LBL}">Type</span><span><span class="badge badge-posted" style="font-size:.7rem">${escHtml(type)}</span></span>
        <span style="${LBL}">Date (AD)</span><span>${adDate}</span>
        <span style="${LBL}">Description</span><span style="grid-column:2 / -1">${escHtml(v.description)}</span>
        ${v.footer_note ? `<span style="${LBL}">Note</span><span style="grid-column:2 / -1">${escHtml(v.footer_note)}</span>` : ''}
      </div>
      <div style="overflow-x:auto">
        <table class="data-table">
          <thead><tr>
            <th style="width:120px">Account</th><th style="width:110px">Party</th><th>Line Description</th>
            <th style="width:120px;text-align:right">Debit</th><th style="width:120px;text-align:right">Credit</th>
            <th style="width:100px">Cost Centre</th>
          </tr></thead>
          <tbody>
            ${lines.length ? lines.map(l => `
              <tr>
                <td style="font-family:monospace;font-size:.82rem;vertical-align:top">${escHtml(l.account_no)}
                  ${l.account_name ? `<div style="font-size:.7rem;color:var(--muted);margin-top:2px">${escHtml(l.account_name)}</div>` : ''}</td>
                <td style="font-size:.82rem;vertical-align:top">${escHtml(l.party_code)}
                  ${l.party_name ? `<div style="font-size:.7rem;color:var(--muted);margin-top:2px">${escHtml(l.party_name)}</div>` : ''}</td>
                <td style="font-size:.82rem">${escHtml(l.description)}</td>
                <td style="text-align:right;font-family:monospace;font-size:.85rem">${N(l.debit) ? fmt(N(l.debit)) : ''}</td>
                <td style="text-align:right;font-family:monospace;font-size:.85rem">${N(l.credit) ? fmt(N(l.credit)) : ''}</td>
                <td style="font-size:.82rem;color:var(--muted)">${escHtml(l.cost_centre_code)}</td>
              </tr>`).join('')
              : `<tr><td colspan="6" style="text-align:center;color:var(--muted);padding:12px">No line items found.</td></tr>`}
          </tbody>
          <tfoot>
            <tr style="border-top:2px solid var(--border);background:var(--bg)">
              <td colspan="3" style="text-align:right;font-weight:600;color:var(--muted);font-size:.8rem;padding:6px 8px">Totals</td>
              <td style="text-align:right;font-family:monospace;font-weight:700;padding:6px 8px">${fmt(totalDr)}</td>
              <td style="text-align:right;font-family:monospace;font-weight:700;padding:6px 8px">${fmt(totalCr)}</td>
              <td></td>
            </tr>
            ${diff > 0.001 ? `<tr><td colspan="3" style="text-align:right;font-size:.78rem;color:#b91c1c;padding:3px 8px">Difference</td>
              <td colspan="2" style="text-align:right;font-family:monospace;font-size:.78rem;color:#b91c1c;padding:3px 8px">${fmt(diff)}</td><td></td></tr>` : ''}
          </tfoot>
        </table>
      </div>
      ${type === 'SB' ? `<div style="margin-top:12px;font-size:.8rem;color:var(--muted)">
        This is the accounting entry of a sales bill. Use <strong>Open Bill</strong> to see or reprint the bill.</div>` : ''}`;

    // Sales bills are reprinted from the bill (IRD copy marking), not from here.
    if (type === 'SB') {
      const billBtn = modal.querySelector<HTMLButtonElement>('#vdd-bill')!;
      billBtn.hidden = false;
      billBtn.addEventListener('click', async () => {
        billBtn.disabled = true;
        try {
          const rows = await billList('SB', adDate, adDate);
          const b = (rows ?? []).find(r => r.bill_no === v.voucher_no);
          if (!b) { alert(`Bill ${v.voucher_no} not found.`); return; }
          close();
          await openBillDetail(b.id, b.party_name ?? '');
        } catch (err) {
          alert(err instanceof Error ? err.message : 'Could not open the bill');
        } finally { billBtn.disabled = false; }
      });
    } else {
      printBtn.hidden = false;
      printBtn.addEventListener('click', () => printVoucher(v, lines, bsDate, adDate, totalDr, totalCr));
    }
  } catch (err: unknown) {
    title.textContent = 'Voucher';
    body.innerHTML = `<div class="error-msg">${err instanceof Error ? escHtml(err.message) : 'Failed to load voucher'}</div>`;
  }
}

/** Prints the voucher in its own window, marked as a reprint (DUPLICATE). */
function printVoucher(v: any, lines: any[], bs: string, ad: string, dr: number, cr: number): void {
  const w = window.open('', '_blank', 'width=900,height=700');
  if (!w) { alert('Please allow pop-ups for this site to print the voucher.'); return; }
  const rows = lines.map(l => `
    <tr>
      <td>${escHtml(l.account_no)}<div class="s">${escHtml(l.account_name)}</div></td>
      <td>${escHtml(l.party_code)}<div class="s">${escHtml(l.party_name)}</div></td>
      <td>${escHtml(l.description)}</td>
      <td class="r">${N(l.debit) ? fmt(N(l.debit)) : ''}</td>
      <td class="r">${N(l.credit) ? fmt(N(l.credit)) : ''}</td>
    </tr>`).join('');
  w.document.write(`<!DOCTYPE html><html><head><title>${escHtml(v.voucher_no)}</title>
    <style>
      body{font-family:Arial,sans-serif;font-size:10pt;margin:20px;color:#000}
      h2{margin:0 0 4px;font-size:14pt} .dup{float:right;border:1px solid #000;padding:2px 8px;font-weight:bold}
      .hd{display:grid;grid-template-columns:110px 1fr 110px 1fr;gap:3px 12px;margin:12px 0}
      .hd b{color:#444} table{width:100%;border-collapse:collapse;margin-top:8px}
      th,td{border:1px solid #999;padding:4px 6px;vertical-align:top;text-align:left}
      th{background:#eee} .r{text-align:right;font-family:monospace} .s{font-size:8pt;color:#555}
      .sig{display:flex;justify-content:space-between;margin-top:60px}
      .sig div{border-top:1px solid #000;width:28%;text-align:center;padding-top:3px}
    </style></head><body>
    <span class="dup">DUPLICATE</span>
    <h2>${escHtml(voucherTypeName(String(v.tran_type ?? '')))}</h2>
    <div class="hd">
      <b>Voucher No</b><span>${escHtml(v.voucher_no)}</span>
      <b>Date (BS)</b><span>${bs}</span>
      <b>Description</b><span>${escHtml(v.description)}</span>
      <b>Date (AD)</b><span>${ad}</span>
    </div>
    <table><thead><tr><th>Account</th><th>Party</th><th>Description</th><th class="r">Debit</th><th class="r">Credit</th></tr></thead>
      <tbody>${rows}</tbody>
      <tfoot><tr><th colspan="3" class="r">Total</th><th class="r">${fmt(dr)}</th><th class="r">${fmt(cr)}</th></tr></tfoot>
    </table>
    ${v.footer_note ? `<p>${escHtml(v.footer_note)}</p>` : ''}
    <div class="sig"><div>Prepared by</div><div>Checked by</div><div>Approved by</div></div>
    </body></html>`);
  w.document.close();
  setTimeout(() => w.print(), 300);
}
