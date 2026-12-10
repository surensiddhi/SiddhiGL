/**
 * reports/stock-balance.ts — Stock Balance report.
 *
 * 27 Nov 2026: From / To dates (Nep and Eng, kept in step like the Item Ledger),
 * Opening column, Print / PDF and Excel, and a Total row at the bottom.
 *   Opening = In - Out before From
 *   In / Out = movements between From and To
 *   Balance  = Opening + In - Out  (stock on To date)
 * Quantity only for Opening / In / Out / Balance; Avg Rate and Balance Value as before.
 * Hash/'NONE' items don't carry a quantity ledger and are excluded.
 *
 * 10 Dec 2026: Location filter. "All locations" = whole company (transfers
 * between locations left out); one location = its stock incl. transfers.
 * Avg Rate is always the company-wide average cost.
 *
 * RPC: item_stock_balance_loc(p_tenant, p_caller, p_from, p_to, p_term, p_location)
 */

import { rpc } from '../../lib/rpc';
import { ctx } from '../../lib/session';
import { isoToBs, bsToIso } from '../../lib/bs-calendar';
import { todayIso, fmt, escHtml, q } from '../../lib/ui-helpers';
import { exportAoaToXlsx } from '../../lib/excel-export';
import { locationList } from '../../services/location';

interface StockRow {
  item_code:     string;
  item_name:     string;
  unit:          string | null;
  opening_qty:   number;
  qty_in:        number;
  qty_out:       number;
  balance_qty:   number;
  avg_rate:      number;
  balance_value: number;
}

const N = (v: unknown) => Number(v ?? 0);
const qtyTxt = (v: unknown): string => {
  const n = N(v);
  return Number.isInteger(n) ? String(n) : n.toFixed(2);
};
const nep = (iso: string | null): string => {
  if (!iso) return '';
  const bs = isoToBs(iso.slice(0, 10));
  return bs ? bs.replace(/\//g, '-') : '';
};
const nepToIso = (bs: string): string => bsToIso(bs.trim().replace(/-/g, '/')) ?? '';

/** First day of the current Nepali fiscal year (1 Shrawan). */
function fyStartIso(): string {
  const bsToday = isoToBs(todayIso()) ?? '';
  if (!bsToday) return todayIso();
  const [y, m] = bsToday.split('/').map(Number) as [number, number];
  return bsToIso(`${m >= 4 ? y : y - 1}/04/01`) ?? todayIso();
}

const IN = `border:1px solid var(--border);border-radius:5px;padding:5px 10px;font-size:.875rem;
  background:var(--surface);color:var(--text);width:100%;box-sizing:border-box`;
const LBL = 'font-weight:700;color:var(--text);white-space:nowrap';
const NUM = 'text-align:right;font-family:monospace';

export async function init(el: HTMLElement): Promise<void> {
  el.innerHTML = `
    <div class="page-header">
      <span class="page-title">Stock Balance</span>
    </div>

    <div class="card" style="padding:16px 20px">
      <div style="display:grid;grid-template-columns:auto 1fr auto 1fr;gap:8px 12px;align-items:center;
                  margin-bottom:12px;font-size:.875rem;max-width:640px">
        <label style="${LBL}">From (Nep)</label>
        <input id="sb-from-bs" data-bs-for="sb-from-ad" type="text" placeholder="YYYY-MM-DD" style="${IN}" />
        <label style="${LBL}">To (Nep)</label>
        <input id="sb-to-bs" data-bs-for="sb-to-ad" type="text" placeholder="YYYY-MM-DD" style="${IN}" />
        <label style="${LBL}">From (Eng)</label>
        <input id="sb-from-ad" type="date" style="${IN}" />
        <label style="${LBL}">To (Eng)</label>
        <input id="sb-to-ad" type="date" style="${IN}" />
        <label style="${LBL}">Location</label>
        <select id="sb-loc" style="${IN}"><option value="">All locations</option></select>
      </div>

      <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
        <button id="sb-fetch" class="btn btn-primary" style="min-width:80px">Fetch</button>
        <button id="sb-xlsx"  class="btn btn-secondary">Excel</button>
        <button id="sb-print" class="btn btn-secondary">Print / PDF</button>
        <input id="sb-search" type="text" placeholder="Search item code or name…"
          style="max-width:260px;${IN};margin-left:8px" />
        <span id="sb-range" style="margin-left:auto;color:var(--muted);font-size:.78rem"></span>
      </div>
    </div>

    <div class="card" style="padding:0;margin-top:12px">
      <div id="sb-body" style="overflow-x:auto">
        <div class="loading-msg" style="color:var(--muted)">Set the date range, then press Fetch.</div>
      </div>
    </div>
  `;

  const fromBS   = q<HTMLInputElement>(el, '#sb-from-bs');
  const toBS     = q<HTMLInputElement>(el, '#sb-to-bs');
  const fromAD   = q<HTMLInputElement>(el, '#sb-from-ad');
  const toAD     = q<HTMLInputElement>(el, '#sb-to-ad');
  const searchIn = q<HTMLInputElement>(el, '#sb-search');
  const rangeLbl = q<HTMLElement>(el, '#sb-range');
  const bodyEl   = q<HTMLElement>(el, '#sb-body');
  const locSel   = q<HTMLSelectElement>(el, '#sb-loc');
  const locName  = (): string => locSel.value ? (locSel.selectedOptions[0]?.textContent ?? locSel.value) : 'All locations';
  try {
    const list = await locationList(true);
    locSel.innerHTML = '<option value="">All locations</option>' + (list ?? []).map(l =>
      `<option value="${escHtml(l.code)}">${escHtml(l.name)} (${escHtml(l.code)})</option>`).join('');
  } catch { /* filter stays at All locations */ }

  let rows: StockRow[] = [];
  let fetched = false;

  // ── Dates (Nep ↔ Eng kept in step) ──
  fromAD.value = fyStartIso();
  toAD.value   = todayIso();
  fromBS.value = nep(fromAD.value);
  toBS.value   = nep(toAD.value);
  fromBS.addEventListener('change', () => { const i = nepToIso(fromBS.value); if (i) fromAD.value = i; else fromBS.value = nep(fromAD.value); });
  toBS.addEventListener('change',   () => { const i = nepToIso(toBS.value);   if (i) toAD.value   = i; else toBS.value   = nep(toAD.value); });
  fromAD.addEventListener('change', () => { if (fromAD.value) fromBS.value = nep(fromAD.value); });
  toAD.addEventListener('change',   () => { if (toAD.value)   toBS.value   = nep(toAD.value); });

  // ── Search filters what is on screen, printed and exported ──
  const shown = (): StockRow[] => {
    const term = searchIn.value.trim().toLowerCase();
    return !term ? rows : rows.filter(r =>
      r.item_code.toLowerCase().includes(term) || r.item_name.toLowerCase().includes(term));
  };
  const totals = (list: StockRow[]) => ({
    open:  list.reduce((s, r) => s + N(r.opening_qty), 0),
    in:    list.reduce((s, r) => s + N(r.qty_in), 0),
    out:   list.reduce((s, r) => s + N(r.qty_out), 0),
    bal:   list.reduce((s, r) => s + N(r.balance_qty), 0),
    value: list.reduce((s, r) => s + N(r.balance_value), 0),
  });

  // ── Fetch ──
  async function doFetch(): Promise<void> {
    if (!fromAD.value || !toAD.value) { alert('Please set both From and To dates.'); return; }
    if (fromAD.value > toAD.value) { alert('From date must be before To date.'); return; }

    bodyEl.innerHTML = '<div class="loading-msg">Loading…</div>';
    try {
      rows = await rpc<StockRow[]>('item_stock_balance_loc', {
        ...ctx(), p_from: fromAD.value, p_to: toAD.value, p_term: null, p_location: locSel.value || null,
      }) ?? [];
      fetched = true;
      rangeLbl.textContent = `${locName()} · ${fromBS.value} to ${toBS.value}`;
      render();
    } catch (err) {
      bodyEl.innerHTML = `<div class="error-msg">${err instanceof Error ? err.message : 'Failed to load'}</div>`;
    }
  }

  function render(): void {
    if (!fetched) return;
    const list = shown();
    const t = totals(list);
    bodyEl.innerHTML = `
      <table class="data-table" style="min-width:900px">
        <thead>
          <tr>
            <th>Item</th>
            <th style="width:70px">Unit</th>
            <th style="width:95px;text-align:right">Opening</th>
            <th style="width:90px;text-align:right">In</th>
            <th style="width:90px;text-align:right">Out</th>
            <th style="width:95px;text-align:right">Balance</th>
            <th style="width:100px;text-align:right">Avg Rate</th>
            <th style="width:120px;text-align:right">Balance Value</th>
          </tr>
        </thead>
        <tbody>
          ${list.length ? list.map(r => `
            <tr>
              <td>${escHtml(r.item_name)} <span style="color:var(--muted);font-size:.78rem">(${escHtml(r.item_code)})</span></td>
              <td>${escHtml(r.unit ?? '')}</td>
              <td style="${NUM}">${qtyTxt(r.opening_qty)}</td>
              <td style="${NUM};color:#059669">${N(r.qty_in) ? qtyTxt(r.qty_in) : ''}</td>
              <td style="${NUM};color:#DC2626">${N(r.qty_out) ? qtyTxt(r.qty_out) : ''}</td>
              <td style="${NUM};font-weight:700">${qtyTxt(r.balance_qty)}</td>
              <td style="${NUM}">${fmt(N(r.avg_rate))}</td>
              <td style="${NUM};font-weight:700">${fmt(N(r.balance_value))}</td>
            </tr>`).join('') : `
            <tr><td colspan="8" style="text-align:center;color:var(--muted);padding:12px">No stock-tracked items with movement.</td></tr>`}
        </tbody>
        <tfoot>
          <tr style="border-top:2px solid var(--border);background:var(--bg);font-weight:700">
            <td colspan="2" style="text-align:right;color:var(--muted);font-size:.8rem;padding:6px 8px">Total</td>
            <td style="${NUM};padding:6px 8px">${qtyTxt(t.open)}</td>
            <td style="${NUM};padding:6px 8px">${qtyTxt(t.in)}</td>
            <td style="${NUM};padding:6px 8px">${qtyTxt(t.out)}</td>
            <td style="${NUM};padding:6px 8px">${qtyTxt(t.bal)}</td>
            <td></td>
            <td style="${NUM};padding:6px 8px">${fmt(t.value)}</td>
          </tr>
        </tfoot>
      </table>`;
  }

  // ── Excel ──
  function exportXlsx(): void {
    if (!fetched || !rows.length) { alert('Nothing to export. Press Fetch first.'); return; }
    const list = shown();
    const t = totals(list);
    const aoa: (string | number | null)[][] = [
      ['Stock Balance'],
      [`${locName()} · ${fromBS.value} to ${toBS.value}  (${fromAD.value} to ${toAD.value})`],
      [],
      ['Item Code', 'Item', 'Unit', 'Opening', 'In', 'Out', 'Balance', 'Avg Rate', 'Balance Value'],
      ...list.map(r => [
        r.item_code, r.item_name, r.unit ?? '',
        N(r.opening_qty), N(r.qty_in), N(r.qty_out), N(r.balance_qty),
        N(r.avg_rate), N(r.balance_value),
      ]),
      ['', 'Total', '', t.open, t.in, t.out, t.bal, null, t.value],
    ];
    exportAoaToXlsx(`Stock-Balance-${fromBS.value}-to-${toBS.value}.xlsx`, 'Stock Balance', aoa, [],
      [12, 34, 8, 10, 10, 10, 10, 12, 14]);
  }

  // ── Print ──
  function printReport(): void {
    if (!fetched || !rows.length) { alert('Nothing to print. Press Fetch first.'); return; }
    const list = shown();
    const t = totals(list);
    const body = list.map(r => `
      <tr>
        <td>${escHtml(r.item_name)} <span style="color:#888;font-size:8pt">(${escHtml(r.item_code)})</span></td>
        <td>${escHtml(r.unit ?? '')}</td>
        <td class="num">${qtyTxt(r.opening_qty)}</td>
        <td class="num">${N(r.qty_in) ? qtyTxt(r.qty_in) : ''}</td>
        <td class="num">${N(r.qty_out) ? qtyTxt(r.qty_out) : ''}</td>
        <td class="num">${qtyTxt(r.balance_qty)}</td>
        <td class="num">${fmt(N(r.avg_rate))}</td>
        <td class="num">${fmt(N(r.balance_value))}</td>
      </tr>`).join('');
    const html = `<!DOCTYPE html><html><head><title>Stock Balance</title>
      <style>
        body { font-family:Arial,sans-serif;font-size:10pt;margin:20px }
        h2 { margin-bottom:4px } p { margin:0 0 12px;color:#555;font-size:9pt }
        table { border-collapse:collapse;width:100% }
        th,td { border:1px solid #ccc;padding:3px 6px;font-size:9pt }
        th { background:#f0f0f0;text-align:left }
        .num { text-align:right;font-family:monospace }
      </style></head><body>
      <h2>Stock Balance</h2>
      <p>${escHtml(locName())} · ${escHtml(fromBS.value)} to ${escHtml(toBS.value)} (${escHtml(fromAD.value)} to ${escHtml(toAD.value)})</p>
      <table>
        <thead><tr>
          <th>Item</th><th>Unit</th>
          <th style="text-align:right">Opening</th><th style="text-align:right">In</th>
          <th style="text-align:right">Out</th><th style="text-align:right">Balance</th>
          <th style="text-align:right">Avg Rate</th><th style="text-align:right">Balance Value</th>
        </tr></thead>
        <tbody>
          ${body}
          <tr style="font-weight:bold;border-top:2px solid #ccc;background:#f8f8f8">
            <td colspan="2" style="text-align:right">Total</td>
            <td class="num">${qtyTxt(t.open)}</td><td class="num">${qtyTxt(t.in)}</td>
            <td class="num">${qtyTxt(t.out)}</td><td class="num">${qtyTxt(t.bal)}</td>
            <td></td><td class="num">${fmt(t.value)}</td>
          </tr>
        </tbody>
      </table></body></html>`;
    const w = window.open('', '_blank', 'width=1000,height=700');
    if (!w) { alert('Pop-up blocked. Allow pop-ups for this site.'); return; }
    w.document.write(html); w.document.close(); w.focus(); w.print();
  }

  q(el, '#sb-fetch').addEventListener('click', () => doFetch());
  q(el, '#sb-xlsx').addEventListener('click', exportXlsx);
  q(el, '#sb-print').addEventListener('click', printReport);
  searchIn.addEventListener('input', render);

  await doFetch();   // show this fiscal year straight away, as the old screen did
}
