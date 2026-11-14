/**
 * posting-preview-dialog.ts
 * Shows the debit/credit lines a posting action is about to create, and lets
 * the user confirm or cancel before anything is actually written to the
 * ledger. First used by Import LC's "Land & Post" — the frontend calls a
 * read-only "preview" RPC that computes the exact same numbers the real
 * post would, then only calls the real post if the user confirms here.
 *
 * Usage: const ok = await postingPreviewDialog(rows, 'Confirm Landing Voucher');
 */

import { fmt, escHtml } from '../lib/ui-helpers';
import { exportAoaToXlsx } from '../lib/excel-export';

export interface PreviewLine {
  account_no:    string;
  account_name?: string | null;
  /** Set only for a credit line routed to a Payable Party — shown separately from
   *  account_name so it's clear exactly who this credit is owed to, not just the generic
   *  control-account title. */
  party_name?:   string | null;
  description:   string;
  debit:         number;
  credit:        number;
}

export function postingPreviewDialog(lines: PreviewLine[], title = 'Confirm Posting'): Promise<boolean> {
  return new Promise(resolve => {
    const totalDebit  = lines.reduce((s, l) => s + Number(l.debit || 0), 0);
    const totalCredit = lines.reduce((s, l) => s + Number(l.credit || 0), 0);
    const balanced = Math.abs(totalDebit - totalCredit) < 0.01;

    const overlay = document.createElement('div');
    overlay.style.cssText = `
      position:fixed;inset:0;background:rgba(0,0,0,.45);
      display:flex;align-items:center;justify-content:center;z-index:9999;padding:16px
    `;
    overlay.innerHTML = `
      <div style="background:#fff;border-radius:10px;padding:24px 28px;max-width:640px;width:100%;
                   max-height:85vh;overflow-y:auto;box-shadow:0 20px 60px rgba(0,0,0,.25)">
        <h3 style="margin-bottom:6px;font-size:1.05rem">${escHtml(title)}</h3>
        <p style="color:#78716C;margin-bottom:16px;font-size:.82rem">
          These are the exact entries that will be posted. Nothing is saved until you confirm.
        </p>
        <div style="overflow-x:auto">
          <table class="data-table" style="min-width:520px;font-size:.85rem">
            <thead>
              <tr>
                <th>Account</th>
                <th>Description</th>
                <th style="text-align:right">Debit</th>
                <th style="text-align:right">Credit</th>
              </tr>
            </thead>
            <tbody>
              ${lines.map(l => `
                <tr>
                  <td style="font-family:monospace;white-space:nowrap;vertical-align:top">
                    ${escHtml(l.account_no)}
                    ${l.account_name ? `<div style="font-size:.72rem;color:var(--muted);font-family:inherit">${escHtml(l.account_name)}</div>` : ''}
                    ${l.party_name ? `<div style="font-size:.72rem;color:var(--text);font-weight:600;font-family:inherit">${escHtml(l.party_name)}</div>` : ''}
                  </td>
                  <td style="vertical-align:top">${escHtml(l.description)}</td>
                  <td style="text-align:right;font-family:monospace;vertical-align:top">${Number(l.debit) ? fmt(Number(l.debit)) : ''}</td>
                  <td style="text-align:right;font-family:monospace;vertical-align:top">${Number(l.credit) ? fmt(Number(l.credit)) : ''}</td>
                </tr>
              `).join('')}
            </tbody>
            <tfoot>
              <tr style="font-weight:600;border-top:2px solid var(--border)">
                <td colspan="2" style="text-align:right;padding-right:8px">Total</td>
                <td style="text-align:right;font-family:monospace">${fmt(totalDebit)}</td>
                <td style="text-align:right;font-family:monospace">${fmt(totalCredit)}</td>
              </tr>
            </tfoot>
          </table>
        </div>
        ${!balanced ? `
          <div style="margin-top:10px;padding:8px 12px;border-radius:6px;font-size:.8rem;
                       background:#FEF2F2;color:#DC2626;border:1px solid #FECACA">
            Debit and credit totals don't match. Please do not post this — contact support instead.
          </div>` : ''}
        <div style="display:flex;gap:10px;justify-content:flex-end;margin-top:20px;flex-wrap:wrap">
          <button id="ppd-print" class="btn btn-secondary">Print</button>
          <button id="ppd-export" class="btn btn-secondary">Export</button>
          <div style="flex:1 1 auto"></div>
          <button id="ppd-cancel" class="btn btn-secondary">Cancel</button>
          <button id="ppd-ok" class="btn btn-primary" ${!balanced ? 'disabled' : ''}>Confirm &amp; Post</button>
        </div>
      </div>
    `;

    const close = (result: boolean) => { overlay.remove(); resolve(result); };
    overlay.querySelector('#ppd-ok')!.addEventListener('click', () => close(true));
    overlay.querySelector('#ppd-cancel')!.addEventListener('click', () => close(false));
    overlay.addEventListener('click', e => { if (e.target === overlay) close(false); });

    // Print: a clean, standalone printable copy — not a screenshot of the on-screen dialog,
    // so it prints cleanly without the overlay chrome/buttons around it.
    overlay.querySelector('#ppd-print')!.addEventListener('click', () => {
      const win = window.open('', '_blank', 'width=800,height=900');
      if (!win) return;
      win.document.write(`
        <html><head><title>${escHtml(title)}</title>
        <style>
          body{font-family:Arial,sans-serif;padding:24px;color:#111}
          h2{margin:0 0 16px}
          table{width:100%;border-collapse:collapse;font-size:13px}
          th,td{border:1px solid #ccc;padding:6px 8px;text-align:left;vertical-align:top}
          th{background:#f5f5f5}
          td.num{text-align:right;font-family:monospace}
          .muted{color:#666;font-size:11px;margin-top:2px}
          .party{font-weight:600;font-size:11px;margin-top:2px}
          tfoot td{font-weight:600;border-top:2px solid #333}
        </style></head><body>
        <h2>${escHtml(title)}</h2>
        <table>
          <thead><tr><th>Account</th><th>Description</th><th>Debit</th><th>Credit</th></tr></thead>
          <tbody>
            ${lines.map(l => `
              <tr>
                <td>${escHtml(l.account_no)}
                  ${l.account_name ? `<div class="muted">${escHtml(l.account_name)}</div>` : ''}
                  ${l.party_name ? `<div class="party">${escHtml(l.party_name)}</div>` : ''}
                </td>
                <td>${escHtml(l.description)}</td>
                <td class="num">${Number(l.debit) ? fmt(Number(l.debit)) : ''}</td>
                <td class="num">${Number(l.credit) ? fmt(Number(l.credit)) : ''}</td>
              </tr>
            `).join('')}
          </tbody>
          <tfoot><tr><td colspan="2" style="text-align:right">Total</td><td class="num">${fmt(totalDebit)}</td><td class="num">${fmt(totalCredit)}</td></tr></tfoot>
        </table>
        </body></html>
      `);
      win.document.close();
      win.focus();
      win.print();
    });

    // Export: same data as a real .xlsx, so it can be filed or emailed before/without posting.
    overlay.querySelector('#ppd-export')!.addEventListener('click', () => {
      const aoa: (string | number | null)[][] = [
        [title],
        [],
        ['Account', 'Account Name', 'Party', 'Description', 'Debit', 'Credit'],
        ...lines.map(l => [
          l.account_no, l.account_name ?? '', l.party_name ?? '', l.description,
          Number(l.debit) || null, Number(l.credit) || null,
        ]),
        [],
        ['', '', '', 'Total', totalDebit, totalCredit],
      ];
      const safeName = title.replace(/[^\w-]+/g, '_').replace(/^_+|_+$/g, '') || 'Posting_Preview';
      exportAoaToXlsx(`${safeName}.xlsx`, 'Preview', aoa, [], [14, 26, 22, 34, 14, 14]);
    });

    document.body.appendChild(overlay);
  });
}
