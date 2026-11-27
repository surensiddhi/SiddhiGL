/**
 * reports/return-register.ts — Sales Return Register / Purchase Return
 * Register. DELIBERATELY generic-grid + CSV only for now — the exact IRD
 * return-annex Excel layout is not yet available (client confirmed IRD does
 * have one, template not supplied yet). Reads bill_vat_register() with
 * bill_type SR/PR, same query the Bikri/Kharid Khata screens use, so wiring
 * in the real Excel export later is a pure UI change — no data-layer rework.
 * See claude/ird-vat-reports-plan.md.
 *
 * Dates: same dual BS/AD treatment as Bikri/Kharid Khata — filter row takes
 * both (synced), the grid shows both per row. Since there's no fixed IRD
 * template to match yet, the CSV export is free to carry Date (BS) and
 * Date (AD) as two separate columns — same convention Day Book's CSV uses.
 */

import { billVatRegister, type VatRegisterRow } from '../../services/vat-report';
import { isoToBs, bsToIso } from '../../lib/bs-calendar';
import { fmt, toBS, escHtml, todayIso, q } from '../../lib/ui-helpers';
import type { BillType } from '../../services/bill';

function isoToNep(iso: string): string {
  const bs = isoToBs(iso);
  return bs ? bs.replace(/\//g, '-') : '';
}
function nepToIso(nep: string): string | null {
  return bsToIso(nep.replace(/-/g, '/'));
}

interface RConfig {
  p:         string;
  title:     string;
  billType:  Extract<BillType, 'SR' | 'PR'>;
  partyCol:  string;
}

const SR_CFG: RConfig = { p: 'srr', title: 'Sales Return Register',    billType: 'SR', partyCol: 'Customer' };
const PR_CFG: RConfig = { p: 'prr', title: 'Purchase Return Register', billType: 'PR', partyCol: 'Supplier' };

export const initSalesReturnRegister    = (el: HTMLElement) => buildView(el, SR_CFG);
export const initPurchaseReturnRegister = (el: HTMLElement) => buildView(el, PR_CFG);

async function buildView(el: HTMLElement, cfg: RConfig): Promise<void> {
  const { p } = cfg;
  el.innerHTML = `
    <div class="page-header">
      <span class="page-title">${cfg.title}</span>
    </div>
    <div style="padding:8px 12px;border-radius:6px;margin-bottom:12px;font-size:.8rem;
                background:#FFFBEB;color:#92400E;border:1px solid #FDE68A">
      IRD's exact return-annex Excel format hasn't been supplied yet — this screen shows the
      data on-screen and as CSV for now. Once the template is available, this becomes a
      one-for-one Excel export like Bikri/Kharid Khata.
    </div>

    <div class="toolbar" style="gap:8px 16px;margin-bottom:12px;align-items:center;flex-wrap:wrap">
      <label style="font-size:.8rem;color:var(--muted)">From (Nep)</label>
      <input id="${p}-from-bs" data-bs-for="${p}-from-ad" type="text" placeholder="YYYY-MM-DD" style="width:100px" />
      <label style="font-size:.8rem;color:var(--muted)">From (Eng)</label>
      <input id="${p}-from-ad" type="date" />
      <label style="font-size:.8rem;color:var(--muted)">To (Nep)</label>
      <input id="${p}-to-bs" data-bs-for="${p}-to-ad" type="text" placeholder="YYYY-MM-DD" style="width:100px" />
      <label style="font-size:.8rem;color:var(--muted)">To (Eng)</label>
      <input id="${p}-to-ad" type="date" value="${todayIso()}" />
      <button id="${p}-fetch" class="btn btn-primary" style="font-size:.85rem">Fetch</button>
      <button id="${p}-csv" class="btn btn-secondary" style="font-size:.85rem" disabled>Export CSV</button>
    </div>

    <div style="overflow-x:auto">
      <table class="data-table" style="min-width:1000px">
        <thead>
          <tr>
            <th>Date (BS / AD)</th><th>Bill No</th><th>${cfg.partyCol}</th><th>PAN</th>
            <th>Item</th><th style="text-align:right">Qty</th><th>Unit</th>
            <th style="text-align:right">Total</th><th style="text-align:right">Exempt</th>
            <th style="text-align:right">Taxable</th><th style="text-align:right">VAT</th>
          </tr>
        </thead>
        <tbody id="${p}-body"><tr><td colspan="11" class="loading-msg">Pick a date range and Fetch</td></tr></tbody>
      </table>
    </div>
  `;

  let rows: VatRegisterRow[] = [];

  const fromBsEl = q<HTMLInputElement>(el, `#${p}-from-bs`);
  const toBsEl   = q<HTMLInputElement>(el, `#${p}-to-bs`);
  const fromAdEl = q<HTMLInputElement>(el, `#${p}-from-ad`);
  const toAdEl   = q<HTMLInputElement>(el, `#${p}-to-ad`);

  toBsEl.value = isoToNep(toAdEl.value);

  fromBsEl.addEventListener('change', () => {
    const iso = nepToIso(fromBsEl.value.trim());
    if (iso) fromAdEl.value = iso; else fromBsEl.value = isoToNep(fromAdEl.value);
  });
  toBsEl.addEventListener('change', () => {
    const iso = nepToIso(toBsEl.value.trim());
    if (iso) toAdEl.value = iso; else toBsEl.value = isoToNep(toAdEl.value);
  });
  fromAdEl.addEventListener('change', () => { if (fromAdEl.value) fromBsEl.value = isoToNep(fromAdEl.value); });
  toAdEl.addEventListener('change',   () => { if (toAdEl.value)   toBsEl.value   = isoToNep(toAdEl.value);   });

  q(el, `#${p}-fetch`).addEventListener('click', () => load());
  q(el, `#${p}-csv`).addEventListener('click', () => exportCsv(rows, cfg));

  async function load(): Promise<void> {
    const from = fromAdEl.value || undefined;
    const to   = toAdEl.value   || undefined;
    const body = q<HTMLElement>(el, `#${p}-body`);
    const csvBtn = q<HTMLButtonElement>(el, `#${p}-csv`);
    body.innerHTML = `<tr><td colspan="11" class="loading-msg">Loading…</td></tr>`;
    csvBtn.disabled = true;
    try {
      rows = await billVatRegister(cfg.billType, from, to);
      if (!rows.length) {
        body.innerHTML = `<tr><td colspan="11" class="loading-msg">No posted returns in this range</td></tr>`;
        return;
      }
      body.innerHTML = rows.map(r => {
        const bsDate = r.bill_date_nep ?? toBS(r.bill_date);
        return `
        <tr>
          <td style="font-size:.85rem"><span class="date-bs">${escHtml(bsDate)}</span><span class="date-ad">(${escHtml(r.bill_date)})</span></td>
          <td style="font-family:monospace;font-weight:600;font-size:.85rem">${escHtml(r.bill_no)}</td>
          <td>${escHtml(r.party_name ?? '—')}</td>
          <td style="font-family:monospace">${escHtml(r.party_pan ?? '—')}</td>
          <td>${escHtml(r.item_desc ?? '—')}</td>
          <td style="text-align:right;font-family:monospace">${r.qty ?? ''}</td>
          <td>${escHtml(r.unit ?? '')}</td>
          <td style="text-align:right;font-family:monospace">${fmt(r.total_amount)}</td>
          <td style="text-align:right;font-family:monospace">${fmt(r.exempt_amount)}</td>
          <td style="text-align:right;font-family:monospace">${fmt(r.taxable_amount)}</td>
          <td style="text-align:right;font-family:monospace">${fmt(r.vat_amount)}</td>
        </tr>`;
      }).join('');
      csvBtn.disabled = false;
    } catch (err) {
      body.innerHTML = `<tr><td colspan="11" class="loading-msg">Load failed: ${err instanceof Error ? err.message : err}</td></tr>`;
    }
  }
}

function exportCsv(rows: VatRegisterRow[], cfg: RConfig): void {
  if (!rows.length) return;
  const header = ['Date (BS)', 'Date (AD)', 'Bill No', cfg.partyCol, 'PAN', 'Item', 'Qty', 'Unit', 'Total', 'Exempt', 'Taxable', 'VAT'];
  const csvRows = rows.map(r => [
    r.bill_date_nep ?? toBS(r.bill_date), r.bill_date, r.bill_no, r.party_name ?? '', r.party_pan ?? '',
    r.item_desc ?? '', r.qty ?? '', r.unit ?? '', r.total_amount, r.exempt_amount, r.taxable_amount, r.vat_amount,
  ]);
  const csv = [header, ...csvRows]
    .map(row => row.map(v => `"${String(v ?? '').replace(/"/g, '""')}"`).join(','))
    .join('\r\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${cfg.title.replace(/\s+/g, '-')}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}
