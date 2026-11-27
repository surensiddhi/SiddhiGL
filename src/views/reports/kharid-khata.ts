/**
 * reports/kharid-khata.ts — IRD Kharid Khata (Purchase Register), Rule 23(1)(छ).
 * Merges two sources into one register, per the locked design decision:
 *   - regular Purchase Bills (PB)   → "करयोग्य खरिद (पूंजीगत बाहेक)" columns
 *   - landed Import Shipments       → "करयोग्य पैठारी (पूंजीगत बाहेक)" columns
 * Capital-purchase columns (last pair) are left blank — no capital-vs-expense
 * flag exists in the system yet. See claude/ird-vat-reports-plan.md.
 *
 * Dates: same dual BS/AD treatment as Bikri Khata — filter row takes both
 * (synced), the on-screen grid shows both per row, and the साल/कर अवधि
 * declaration line uses the BS range since that's what the IRD filing is
 * actually against. The exported "मिति" column stays pure BS text.
 */

import { rpc } from '../../lib/rpc';
import { ctx } from '../../lib/session';
import { billVatRegister, type VatRegisterRow } from '../../services/vat-report';
import { importShipmentVatRegister } from '../../services/import-shipment';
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

interface KRow {
  date_nep: string; date_iso: string; bill_no: string; pp_no: string;
  party_name: string; party_pan: string; item_desc: string; qty: string | number; unit: string;
  total: number; exempt: number; taxable_val: number; taxable_tax: number;
  import_val: number; import_tax: number;
}

export async function init(el: HTMLElement): Promise<void> {
  el.innerHTML = `
    <div class="page-header">
      <span class="page-title">Kharid Khata (Purchase Register)</span>
    </div>

    <div class="toolbar" style="gap:8px 16px;margin-bottom:12px;align-items:center;flex-wrap:wrap">
      <label style="font-size:.8rem;color:var(--muted)">From (Nep)</label>
      <input id="kk-from-bs" data-bs-for="kk-from-ad" type="text" placeholder="YYYY-MM-DD" style="width:100px" />
      <label style="font-size:.8rem;color:var(--muted)">From (Eng)</label>
      <input id="kk-from-ad" type="date" />
      <label style="font-size:.8rem;color:var(--muted)">To (Nep)</label>
      <input id="kk-to-bs" data-bs-for="kk-to-ad" type="text" placeholder="YYYY-MM-DD" style="width:100px" />
      <label style="font-size:.8rem;color:var(--muted)">To (Eng)</label>
      <input id="kk-to-ad" type="date" value="${todayIso()}" />
      <button id="kk-fetch" class="btn btn-primary" style="font-size:.85rem">Fetch</button>
      <button id="kk-export" class="btn btn-secondary" style="font-size:.85rem" disabled>Export to Excel (IRD format)</button>
    </div>

    <div style="overflow-x:auto">
      <table class="data-table" style="min-width:1300px">
        <thead>
          <tr>
            <th>Date (BS / AD)</th><th>Invoice No</th><th>Decl. No</th><th>Supplier</th><th>PAN</th>
            <th>Item</th><th style="text-align:right">Qty</th><th>Unit</th>
            <th style="text-align:right">Total</th><th style="text-align:right">Exempt</th>
            <th style="text-align:right">Taxable Purchase</th><th style="text-align:right">Tax</th>
            <th style="text-align:right">Taxable Import</th><th style="text-align:right">Import Tax</th>
          </tr>
        </thead>
        <tbody id="kk-body"><tr><td colspan="14" class="loading-msg">Pick a date range and Fetch</td></tr></tbody>
      </table>
    </div>
  `;

  let rows: KRow[] = [];

  const fromBsEl = q<HTMLInputElement>(el, '#kk-from-bs');
  const toBsEl   = q<HTMLInputElement>(el, '#kk-to-bs');
  const fromAdEl = q<HTMLInputElement>(el, '#kk-from-ad');
  const toAdEl   = q<HTMLInputElement>(el, '#kk-to-ad');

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

  q(el, '#kk-fetch').addEventListener('click', () => load());
  q(el, '#kk-export').addEventListener('click', () => exportExcel(rows));

  async function load(): Promise<void> {
    const from = fromAdEl.value || undefined;
    const to   = toAdEl.value   || undefined;
    const body = q<HTMLElement>(el, '#kk-body');
    const exportBtn = q<HTMLButtonElement>(el, '#kk-export');
    body.innerHTML = `<tr><td colspan="14" class="loading-msg">Loading…</td></tr>`;
    exportBtn.disabled = true;
    try {
      const [pbRows, shipments] = await Promise.all([
        billVatRegister('PB', from, to),
        importShipmentVatRegister(from, to),
      ]);

      const pbMapped: KRow[] = pbRows.map((r: VatRegisterRow) => ({
        date_nep: r.bill_date_nep ?? toBS(r.bill_date), date_iso: r.bill_date,
        bill_no: r.bill_no, pp_no: '',
        party_name: r.party_name ?? 'Cash Purchase', party_pan: r.party_pan ?? '',
        item_desc: r.item_desc ?? '', qty: r.qty ?? '', unit: r.unit ?? '',
        total: r.total_amount, exempt: r.exempt_amount,
        taxable_val: r.taxable_amount, taxable_tax: r.vat_amount,
        import_val: 0, import_tax: 0,
      }));

      const impMapped: KRow[] = shipments.map(s => ({
        date_nep: toBS(s.pp_date ?? ''), date_iso: s.pp_date ?? '',
        bill_no: '', pp_no: s.pp_no ?? '',
        party_name: s.supplier_name ?? '', party_pan: '',
        item_desc: s.goods_description ?? '', qty: '', unit: '',
        total: s.total, exempt: 0,
        taxable_val: 0, taxable_tax: 0,
        import_val: s.assessable_value_npr || 0, import_tax: s.import_vat_amount || 0,
      }));

      rows = [...pbMapped, ...impMapped].sort((a, b) => a.date_iso.localeCompare(b.date_iso));

      if (!rows.length) {
        body.innerHTML = `<tr><td colspan="14" class="loading-msg">No posted purchase bills or landed shipments in this range</td></tr>`;
        return;
      }
      body.innerHTML = rows.map(r => `
        <tr>
          <td style="font-size:.85rem"><span class="date-bs">${escHtml(r.date_nep)}</span><span class="date-ad">(${escHtml(r.date_iso)})</span></td>
          <td style="font-family:monospace;font-size:.85rem">${escHtml(r.bill_no || '—')}</td>
          <td style="font-family:monospace;font-size:.85rem">${escHtml(r.pp_no || '—')}</td>
          <td>${escHtml(r.party_name)}</td>
          <td style="font-family:monospace">${escHtml(r.party_pan || '—')}</td>
          <td>${escHtml(r.item_desc || '—')}</td>
          <td style="text-align:right;font-family:monospace">${r.qty}</td>
          <td>${escHtml(r.unit)}</td>
          <td style="text-align:right;font-family:monospace">${fmt(r.total)}</td>
          <td style="text-align:right;font-family:monospace">${fmt(r.exempt)}</td>
          <td style="text-align:right;font-family:monospace">${fmt(r.taxable_val)}</td>
          <td style="text-align:right;font-family:monospace">${fmt(r.taxable_tax)}</td>
          <td style="text-align:right;font-family:monospace">${fmt(r.import_val)}</td>
          <td style="text-align:right;font-family:monospace">${fmt(r.import_tax)}</td>
        </tr>`).join('');
      exportBtn.disabled = false;
    } catch (err) {
      body.innerHTML = `<tr><td colspan="14" class="loading-msg">Load failed: ${err instanceof Error ? err.message : err}</td></tr>`;
    }
  }

  async function exportExcel(data: KRow[]): Promise<void> {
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
      ['खरिद खाता', ...Array(15).fill(null)],
      ['(नियम २३ को उपनियम (१) को खण्ड  (छ) संग सम्बन्धित ) ', ...Array(15).fill(null)],
      [null, ...Array(15).fill(null)],
      [declLine, ...Array(15).fill(null)],
      ['बीजक / प्रज्ञापनपत्र नम्बर', null, null, null, null, null, null, null,
        'जम्मा खरिद मूल्य (रु)', 'कर छुट हुने वस्तु वा सेवाको खरिद / पैठारी मूल्य (रु)',
        'करयोग्य खरिद (पूंजीगत बाहेक)', null, 'करयोग्य पैठारी (पूंजीगत बाहेक)', null,
        'पूंजीगत करयोग्य खरिद / पैठारी ', null],
      ['मिति', 'बीजक नं.', 'प्रज्ञापनपत्र नं.', 'आपूर्तिकर्ताको नाम', 'आपूर्तिकर्ताको स्थायी लेखा नम्बर',
        'खरिद/पैठारी गरिएका वस्तु वा सेवाको विवरण', 'खरिद/पैठारी गरिएका वस्तु वा सेवाको परिमाण',
        'खरिद/पैठारी गरिएका वस्तु वा सेवा मापन गर्ने इकाइ', null, null,
        'मूल्य (रु)', 'कर (रु)', 'मूल्य (रु)', 'कर (रु)', ' मूल्य (रु)', 'कर (रु)'],
      ...data.map(r => [
        r.date_nep, r.bill_no, r.pp_no, r.party_name, r.party_pan,
        r.item_desc, r.qty, r.unit,
        r.total, r.exempt, r.taxable_val, r.taxable_tax, r.import_val, r.import_tax, 0, 0,
      ]),
    ];

    const merges: MergeRange[] = [
      { s: { r: 0, c: 0 }, e: { r: 0, c: 15 } },
      { s: { r: 1, c: 0 }, e: { r: 1, c: 15 } },
      { s: { r: 2, c: 0 }, e: { r: 2, c: 15 } },
      { s: { r: 3, c: 0 }, e: { r: 3, c: 15 } },
      { s: { r: 4, c: 0 }, e: { r: 4, c: 7 } },
      { s: { r: 4, c: 8 }, e: { r: 5, c: 8 } },
      { s: { r: 4, c: 9 }, e: { r: 5, c: 9 } },
      { s: { r: 4, c: 10 }, e: { r: 4, c: 11 } },
      { s: { r: 4, c: 12 }, e: { r: 4, c: 13 } },
      { s: { r: 4, c: 14 }, e: { r: 4, c: 15 } },
    ];

    const colWidths = [12, 14, 14, 22, 16, 24, 10, 10, 14, 16, 12, 12, 12, 12, 12, 12];
    const fileTag = (s: string) => s.replace(/\//g, '-') || 'all';
    exportAoaToXlsx(`Kharid-Khata-${fileTag(fromBs)}_to_${fileTag(toBsVal)}.xlsx`, 'Nepali PB', aoa, merges, colWidths);
  }
}
