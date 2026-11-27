/**
 * reports/bikri-khata.ts — IRD Bikri Khata (Sales Register), Rule 23(1)(ज).
 * One row per posted Sales Bill (SB). Item/Qty/Unit only populated when the
 * bill has exactly one line — see bill_vat_register() in the DB. Export
 * columns (12-15) are left blank: SiddhiGL doesn't have an export module yet.
 *
 * The Excel layout (title/rule/PAN-declaration rows, grouped headers, exact
 * column order) mirrors the real IRD upload template supplied by the client
 * — see claude/ird-vat-reports-plan.md in the project for the source mapping.
 *
 * Dates: VAT is filed against the Nepali (BS) calendar, so the filter row
 * takes BS *and* AD (synced both ways, same pattern as Trial Balance/Day
 * Book), the on-screen grid shows both per row, and the साल/कर अवधि
 * declaration line in the exported sheet is built from the BS range — not
 * the AD range — since that's what actually goes on the IRD filing. The
 * exported "मिति" column itself stays pure BS text (no AD suffix), matching
 * the real IRD template exactly.
 */

import { rpc } from '../../lib/rpc';
import { ctx } from '../../lib/session';
import { billVatRegister, type VatRegisterRow } from '../../services/vat-report';
import { isoToBs, bsToIso } from '../../lib/bs-calendar';
import { fmt, toBS, escHtml, todayIso, q } from '../../lib/ui-helpers';
import { exportAoaToXlsx, type MergeRange } from '../../lib/excel-export';

interface CompanyInfo { company_name?: string; pan_no?: string; }

function isoToNep(iso: string): string {
  const bs = isoToBs(iso);
  return bs ? bs.replace(/\//g, '-') : '';
}
function nepToIso(nep: string): string | null {
  return bsToIso(nep.replace(/-/g, '/'));
}

export async function init(el: HTMLElement): Promise<void> {
  el.innerHTML = `
    <div class="page-header">
      <span class="page-title">Bikri Khata (Sales Register)</span>
    </div>

    <div class="toolbar" style="gap:8px 16px;margin-bottom:12px;align-items:center;flex-wrap:wrap">
      <label style="font-size:.8rem;color:var(--muted)">From (Nep)</label>
      <input id="bk-from-bs" data-bs-for="bk-from-ad" type="text" placeholder="YYYY-MM-DD" style="width:100px" />
      <label style="font-size:.8rem;color:var(--muted)">From (Eng)</label>
      <input id="bk-from-ad" type="date" />
      <label style="font-size:.8rem;color:var(--muted)">To (Nep)</label>
      <input id="bk-to-bs" data-bs-for="bk-to-ad" type="text" placeholder="YYYY-MM-DD" style="width:100px" />
      <label style="font-size:.8rem;color:var(--muted)">To (Eng)</label>
      <input id="bk-to-ad" type="date" value="${todayIso()}" />
      <button id="bk-fetch" class="btn btn-primary" style="font-size:.85rem">Fetch</button>
      <button id="bk-export" class="btn btn-secondary" style="font-size:.85rem" disabled>Export to Excel (IRD format)</button>
    </div>

    <div style="overflow-x:auto">
      <table class="data-table" style="min-width:1100px">
        <thead>
          <tr>
            <th>Date (BS / AD)</th><th>Invoice No</th><th>Buyer</th><th>PAN</th>
            <th>Item</th><th style="text-align:right">Qty</th><th>Unit</th>
            <th style="text-align:right">Total</th><th style="text-align:right">Exempt</th>
            <th style="text-align:right">Taxable</th><th style="text-align:right">VAT</th>
          </tr>
        </thead>
        <tbody id="bk-body"><tr><td colspan="11" class="loading-msg">Pick a date range and Fetch</td></tr></tbody>
      </table>
    </div>
  `;

  let rows: VatRegisterRow[] = [];

  const fromBsEl = q<HTMLInputElement>(el, '#bk-from-bs');
  const toBsEl   = q<HTMLInputElement>(el, '#bk-to-bs');
  const fromAdEl = q<HTMLInputElement>(el, '#bk-from-ad');
  const toAdEl   = q<HTMLInputElement>(el, '#bk-to-ad');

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

  q(el, '#bk-fetch').addEventListener('click', () => load());
  q(el, '#bk-export').addEventListener('click', () => exportExcel(rows));

  async function load(): Promise<void> {
    const from = fromAdEl.value || undefined;
    const to   = toAdEl.value   || undefined;
    const body = q<HTMLElement>(el, '#bk-body');
    const exportBtn = q<HTMLButtonElement>(el, '#bk-export');
    body.innerHTML = `<tr><td colspan="11" class="loading-msg">Loading…</td></tr>`;
    exportBtn.disabled = true;
    try {
      rows = await billVatRegister('SB', from, to);
      if (!rows.length) {
        body.innerHTML = `<tr><td colspan="11" class="loading-msg">No posted sales bills in this range</td></tr>`;
        return;
      }
      body.innerHTML = rows.map(r => {
        const bsDate = r.bill_date_nep ?? toBS(r.bill_date);
        return `
        <tr>
          <td style="font-size:.85rem"><span class="date-bs">${escHtml(bsDate)}</span><span class="date-ad">(${escHtml(r.bill_date)})</span></td>
          <td style="font-family:monospace;font-weight:600;font-size:.85rem">${escHtml(r.bill_no)}</td>
          <td>${escHtml(r.party_name ?? 'Cash Sale')}</td>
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
      exportBtn.disabled = false;
    } catch (err) {
      body.innerHTML = `<tr><td colspan="11" class="loading-msg">Load failed: ${err instanceof Error ? err.message : err}</td></tr>`;
    }
  }

  async function exportExcel(data: VatRegisterRow[]): Promise<void> {
    if (!data.length) return;
    let company: CompanyInfo = {};
    try { company = await rpc<CompanyInfo>('get_company_config', ctx()); } catch { /* optional */ }

    const fromBs = fromBsEl.value.trim() || isoToNep(fromAdEl.value);
    const toBsVal = toBsEl.value.trim() || isoToNep(toAdEl.value);
    const periodLabel = [fromBs, toBsVal].filter(Boolean).join(' to ');
    const yearLabel = (fromBs || toBsVal || '').slice(0, 4);

    const declLine =
      `करदाता दर्ता नं (PAN) : ${company.pan_no ?? ''}        ` +
      `करदाताको नाम: ${company.company_name ?? ''}         ` +
      `साल    ${yearLabel}      कर अवधि: ${periodLabel}`;

    const aoa: (string | number | null)[][] = [
      ['बिक्री खाता', ...Array(14).fill(null)],
      ['(नियम २३ को उपनियम (१) को खण्ड  (ज) संग सम्बन्धित ) ', ...Array(14).fill(null)],
      [null, ...Array(14).fill(null)],
      [declLine, ...Array(14).fill(null)],
      ['बीजक', null, null, null, null, null, null,
        'जम्मा बिक्री / निकासी (रु)', 'स्थानीय कर छुटको बिक्री  मूल्य (रु)',
        'करयोग्य बिक्री', null, 'निकासी', null, null, null],
      ['मिति', 'बीजक नम्बर', 'खरिदकर्ताको नाम', 'खरिदकर्ताको स्थायी लेखा नम्बर',
        'वस्तु वा सेवाको नाम', 'वस्तु वा सेवाको परिमाण', 'वस्तु वा सेवाको परिमाण मापन गर्ने इकाइ',
        null, null, 'मूल्य (रु)', 'कर (रु)',
        'निकासी गरेको वस्तु वा सेवाको मूल्य (रु)', 'निकासी गरेको देश',
        'निकासी प्रज्ञापनपत्र नम्बर', 'निकासी प्रज्ञापनपत्र मिति'],
      ...data.map(r => [
        r.bill_date_nep ?? toBS(r.bill_date), r.bill_no, r.party_name ?? 'Cash Sale', r.party_pan ?? '',
        r.item_desc ?? '', r.qty ?? '', r.unit ?? '',
        r.total_amount, r.exempt_amount, r.taxable_amount, r.vat_amount,
        0, '', '', '',
      ]),
    ];

    const merges: MergeRange[] = [
      { s: { r: 0, c: 0 }, e: { r: 0, c: 14 } },
      { s: { r: 1, c: 0 }, e: { r: 1, c: 14 } },
      { s: { r: 2, c: 0 }, e: { r: 2, c: 14 } },
      { s: { r: 3, c: 0 }, e: { r: 3, c: 14 } },
      { s: { r: 4, c: 0 }, e: { r: 4, c: 6 } },
      { s: { r: 4, c: 7 }, e: { r: 5, c: 7 } },
      { s: { r: 4, c: 8 }, e: { r: 5, c: 8 } },
      { s: { r: 4, c: 9 }, e: { r: 4, c: 10 } },
      { s: { r: 4, c: 11 }, e: { r: 4, c: 14 } },
    ];

    const colWidths = [12, 14, 22, 16, 24, 10, 10, 14, 16, 12, 12, 16, 14, 16, 16];
    const fileTag = (s: string) => s.replace(/\//g, '-') || 'all';
    exportAoaToXlsx(`Bikri-Khata-${fileTag(fromBs)}_to_${fileTag(toBsVal)}.xlsx`, 'Nepali SB', aoa, merges, colWidths);
  }
}
