/**
 * reports/item-ledger.ts — Item Ledger (Stock In/Out) report (24 Nov 2026).
 *
 * Pick an item and a date range (Nep / Eng, same as the General Ledger):
 *   Opening balance (everything before From)
 *   each In / Out in the range — Bill / Ref No, party, running balance
 *   period totals and closing balance.
 * Click a Bill No to open the bill detail pop-up.
 * Opened from the Inventory menu, or from Item Master's In / Out button
 * (#item-ledger?item=CODE — the item is filled in and fetched straight away).
 *
 * 10 Dec 2026: Location filter. "All locations" = whole company (transfers
 * between locations left out); one location = its own in / out incl. transfers.
 *
 * RPC: item_trans_list_loc(p_tenant, p_caller, p_item_code, p_from, p_to, p_location)
 */

import { rpc } from '../../lib/rpc';
import { ctx } from '../../lib/session';
import { lookupData } from '../../services/lookup';
import { isoToBs, bsToIso } from '../../lib/bs-calendar';
import { todayIso, fmt, escHtml, escAttr, q } from '../../lib/ui-helpers';
import { exportAoaToXlsx } from '../../lib/excel-export';
import { openBillDetail } from '../../components/bill-detail-dialog';
import { locationList } from '../../services/location';

interface Row {
  seq:        number;
  trans_date: string | null;
  trans_type: string;
  ref_type:   string | null;
  ref_id:     number | null;
  ref_no:     string | null;
  party_name: string | null;
  qty_in:     number | null;
  qty_out:    number | null;
  balance:    number;
  rate:       number | null;
  value:      number | null;
  remarks:    string | null;
}

const TYPE_NAME: Record<string, string> = {
  PB: 'Purchase', SB: 'Sale', SR: 'Sales Return', PR: 'Purchase Return', IMP: 'Import',
  OPEN: 'Opening Stock', ADJ_LOSS: 'Lost', ADJ_DAMAGE: 'Damaged',
  TRF_IN: 'Transfer In', TRF_OUT: 'Transfer Out',
};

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

export async function init(el: HTMLElement): Promise<void> {
  const params = new URLSearchParams(window.location.hash.split('?')[1] ?? '');
  const startItem = params.get('item') ?? '';

  el.innerHTML = `
    <div class="page-header">
      <span class="page-title">Item Ledger (Stock In/Out)</span>
    </div>

    <div class="card" style="padding:16px 20px">
      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:12px;font-size:.875rem">
        <label style="${LBL}">Item</label>
        <div style="position:relative;width:340px">
          <input id="il-item" type="text" placeholder="Type item name or code…" style="${IN}" />
          <div id="il-drop" hidden style="position:absolute;top:100%;left:0;min-width:100%;width:480px;z-index:200;
            background:var(--surface);border:1px solid var(--border);border-radius:5px;
            box-shadow:0 4px 14px rgba(0,0,0,.14);max-height:260px;overflow-y:auto"></div>
        </div>
        <span id="il-item-info" style="color:var(--muted);font-size:.82rem"></span>
        <label style="${LBL};margin-left:12px">Location</label>
        <select id="il-loc" style="${IN};width:220px"><option value="">All locations</option></select>
      </div>

      <div style="display:grid;grid-template-columns:auto 1fr auto 1fr;gap:8px 12px;align-items:center;
                  margin-bottom:12px;font-size:.875rem;max-width:640px">
        <label style="${LBL}">From (Nep)</label>
        <input id="il-from-bs" data-bs-for="il-from-ad" type="text" placeholder="YYYY-MM-DD" style="${IN}" />
        <label style="${LBL}">To (Nep)</label>
        <input id="il-to-bs" data-bs-for="il-to-ad" type="text" placeholder="YYYY-MM-DD" style="${IN}" />
        <label style="${LBL}">From (Eng)</label>
        <input id="il-from-ad" type="date" style="${IN}" />
        <label style="${LBL}">To (Eng)</label>
        <input id="il-to-ad" type="date" style="${IN}" />
      </div>

      <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
        <button id="il-fetch" class="btn btn-primary" style="min-width:80px">Fetch</button>
        <button id="il-xlsx"  class="btn btn-secondary">Excel</button>
        <button id="il-print" class="btn btn-secondary">Print / PDF</button>
        <span id="il-range" style="margin-left:auto;color:var(--muted);font-size:.78rem"></span>
      </div>
    </div>

    <div class="card" style="padding:0;margin-top:12px">
      <div id="il-body" style="overflow-x:auto">
        <div class="loading-msg" style="color:var(--muted)">Select an item and date range, then press Fetch.</div>
      </div>
    </div>
  `;

  const itemIn   = q<HTMLInputElement>(el, '#il-item');
  const drop     = q<HTMLElement>(el, '#il-drop');
  const itemInfo = q<HTMLElement>(el, '#il-item-info');
  const fromBS   = q<HTMLInputElement>(el, '#il-from-bs');
  const toBS     = q<HTMLInputElement>(el, '#il-to-bs');
  const fromAD   = q<HTMLInputElement>(el, '#il-from-ad');
  const toAD     = q<HTMLInputElement>(el, '#il-to-ad');
  const rangeLbl = q<HTMLElement>(el, '#il-range');
  const bodyEl   = q<HTMLElement>(el, '#il-body');
  const locSel   = q<HTMLSelectElement>(el, '#il-loc');
  locationList(true).then(list => {
    locSel.innerHTML = '<option value="">All locations</option>' + (list ?? []).map(l =>
      `<option value="${escAttr(l.code)}">${escHtml(l.name)} (${escHtml(l.code)})</option>`).join('');
  }).catch(() => { /* filter stays at All locations */ });

  let item: { code: string; name: string; unit: string } | null = null;
  let rows: Row[] = [];

  // ── Dates (Nep ↔ Eng kept in step, like the General Ledger) ──
  fromAD.value = fyStartIso();
  toAD.value   = todayIso();
  fromBS.value = nep(fromAD.value);
  toBS.value   = nep(toAD.value);
  fromBS.addEventListener('change', () => { const i = nepToIso(fromBS.value); if (i) fromAD.value = i; else fromBS.value = nep(fromAD.value); });
  toBS.addEventListener('change',   () => { const i = nepToIso(toBS.value);   if (i) toAD.value   = i; else toBS.value   = nep(toAD.value); });
  fromAD.addEventListener('change', () => { if (fromAD.value) fromBS.value = nep(fromAD.value); });
  toAD.addEventListener('change',   () => { if (toAD.value)   toBS.value   = nep(toAD.value); });

  // ── Item pick list ──
  // 27 Nov 2026 fix: before, only a mouse click on the list set the item. Typing the
  // code, or using the arrow keys / Enter, left the text in the box but no item, so
  // Fetch said "Please select an item". Now arrow keys + Enter pick, and a typed code
  // (or a search with only one match) is accepted when Fetch is pressed or the box is left.
  type Hit = { value: string; label: string; row: Record<string, unknown> };
  let hits: Hit[] = [];
  let active = -1;

  function setItem(code: string, name: string, unit: string): void {
    clearTimeout(timer);
    item = { code, name, unit };
    itemIn.value = `${code} — ${name}`;
    itemInfo.textContent = unit ? `Unit: ${unit}` : '';
    drop.hidden = true;
  }

  const qtyItems = (rows: Hit[]) => rows.filter(r => String(r.row['tracking_mode'] ?? 'QTY') === 'QTY');

  /** Turn what the user typed into an item: exact code first, else the only match. */
  async function resolveTyped(): Promise<boolean> {
    if (item) return true;
    const typed = itemIn.value.split(' — ')[0]!.trim();
    if (!typed) return false;
    try {
      const list = qtyItems((await lookupData('items', typed)).rows as Hit[]);
      const hit = list.find(r => r.value.toLowerCase() === typed.toLowerCase())
               ?? (list.length === 1 ? list[0] : undefined);
      if (!hit) return false;
      setItem(hit.value, hit.label, String(hit.row['unit'] ?? ''));
      return true;
    } catch { return false; }
  }

  function highlight(i: number): void {
    const els = drop.querySelectorAll<HTMLElement>('.il-di');
    els.forEach(x => x.style.background = '');
    active = i;
    const cur = els[i];
    if (cur) { cur.style.background = 'var(--border)'; cur.scrollIntoView({ block: 'nearest' }); }
  }

  async function searchItems(term: string): Promise<void> {
    try {
      const res = await lookupData('items', term);
      if (item) return;                       // picked while this search was running
      const list = qtyItems(res.rows as Hit[]);
      hits = list; active = -1;
      if (!list.length) { drop.hidden = true; return; }
      drop.innerHTML = list.map(r => `
        <div class="il-di" data-v="${escAttr(r.value)}" data-l="${escAttr(r.label)}" data-u="${escAttr(String(r.row['unit'] ?? ''))}"
          style="padding:6px 10px;cursor:pointer;font-size:.82rem;border-bottom:1px solid var(--border);display:flex;gap:8px">
          <span style="font-family:monospace;font-weight:600;flex-shrink:0">${escHtml(r.value)}</span>
          <span style="color:var(--muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escHtml(r.label)}</span>
        </div>`).join('');
      drop.hidden = false;
      return;
    } catch { drop.hidden = true; }
  }

  let timer: ReturnType<typeof setTimeout>;
  itemIn.addEventListener('input', () => {
    item = null; itemInfo.textContent = '';
    clearTimeout(timer);
    const t = itemIn.value.trim();
    if (!t) { drop.hidden = true; return; }
    timer = setTimeout(() => searchItems(t), 250);
  });
  itemIn.addEventListener('focus', () => { if (!item) itemIn.select(); });
  itemIn.addEventListener('keydown', e => {
    const open = !drop.hidden && hits.length > 0;
    if (e.key === 'ArrowDown' && open) { e.preventDefault(); highlight(Math.min(active + 1, hits.length - 1)); }
    else if (e.key === 'ArrowUp' && open) { e.preventDefault(); highlight(Math.max(active - 1, 0)); }
    else if (e.key === 'Enter') {
      e.preventDefault();
      const h = open ? hits[active >= 0 ? active : 0] : undefined;
      if (h) setItem(h.value, h.label, String(h.row['unit'] ?? ''));
      else void resolveTyped();
    }
    else if (e.key === 'Escape') { drop.hidden = true; }
  });
  itemIn.addEventListener('blur', () => setTimeout(async () => {
    drop.hidden = true;
    if (!item && !(await resolveTyped())) { itemIn.value = ''; itemInfo.textContent = ''; }
  }, 200));
  drop.addEventListener('mousedown', e => {
    const d = (e.target as HTMLElement).closest<HTMLElement>('.il-di');
    if (!d) return;
    e.preventDefault();
    setItem(d.dataset['v'] ?? '', d.dataset['l'] ?? '', d.dataset['u'] ?? '');
  });
  drop.addEventListener('mouseover', e => {
    drop.querySelectorAll<HTMLElement>('.il-di').forEach(x => x.style.background = '');
    const d = (e.target as HTMLElement).closest<HTMLElement>('.il-di');
    if (d) d.style.background = 'var(--border)';
  });

  // ── Fetch ──
  async function doFetch(): Promise<void> {
    if (!item && !(await resolveTyped())) { alert('Please select an item from the list.'); itemIn.focus(); return; }
    if (!item) return;
    if (!fromAD.value || !toAD.value) { alert('Please set both From and To dates.'); return; }
    if (fromAD.value > toAD.value) { alert('From date must be before To date.'); return; }

    bodyEl.innerHTML = '<div class="loading-msg">Loading…</div>';
    try {
      rows = await rpc<Row[]>('item_trans_list_loc', {
        ...ctx(), p_item_code: item.code, p_from: fromAD.value, p_to: toAD.value,
        p_location: locSel.value || null,
      }) ?? [];
      rangeLbl.textContent = `${item.code} — ${item.name} · ${locSel.value || 'All locations'} · ${fromBS.value} to ${toBS.value}`;
      render();
    } catch (err) {
      bodyEl.innerHTML = `<div class="error-msg">${err instanceof Error ? err.message : 'Failed to load'}</div>`;
    }
  }

  const opening = () => N(rows.find(r => N(r.seq) === 0)?.balance);
  const moves   = () => rows.filter(r => N(r.seq) !== 0);
  const totals  = () => {
    const m = moves();
    return {
      in:  m.reduce((s, r) => s + N(r.qty_in), 0),
      out: m.reduce((s, r) => s + N(r.qty_out), 0),
      closing: m.length ? N(m[m.length - 1]!.balance) : opening(),
    };
  };

  function render(): void {
    const m = moves();
    const t = totals();
    const unit = escHtml(item?.unit || '');
    bodyEl.innerHTML = `
      <table class="data-table">
        <thead>
          <tr>
            <th style="width:105px">Date (Nep / Eng)</th>
            <th style="width:150px">Bill / Ref No</th>
            <th style="width:120px">Type</th>
            <th>Party / Reason</th>
            <th style="width:85px;text-align:right">In${unit ? `<div style="font-weight:400;font-size:.68rem">${unit}</div>` : ''}</th>
            <th style="width:85px;text-align:right">Out${unit ? `<div style="font-weight:400;font-size:.68rem">${unit}</div>` : ''}</th>
            <th style="width:95px;text-align:right">Balance</th>
            <th style="width:100px;text-align:right">Rate</th>
            <th style="width:115px;text-align:right">Value</th>
          </tr>
        </thead>
        <tbody>
          <tr style="color:var(--muted);font-style:italic;background:var(--bg)">
            <td>${escHtml(fromBS.value)}</td>
            <td colspan="5">Opening balance</td>
            <td style="text-align:right;font-family:monospace;font-style:normal;font-weight:600;color:var(--text)">${qtyTxt(opening())}</td>
            <td></td><td></td>
          </tr>
          ${m.length ? m.map(r => `
            <tr>
              <td style="white-space:nowrap;font-size:.85rem">${nep(r.trans_date)}
                <div style="font-size:.7rem;color:var(--muted)">${escHtml(r.trans_date ?? '')}</div></td>
              <td style="font-family:monospace;font-size:.82rem">
                ${r.ref_type === 'BILL' && r.ref_id
                  ? `<a href="javascript:void 0" class="il-bill" data-id="${r.ref_id}" data-party="${escAttr(r.party_name ?? '')}"
                       title="Open bill" style="color:var(--primary,#2563EB);text-decoration:underline">${escHtml(r.ref_no ?? '')}</a>`
                  : escHtml(r.ref_no ?? '—')}
              </td>
              <td><span class="badge badge-posted" style="font-size:.7rem">${escHtml(TYPE_NAME[r.trans_type] ?? r.trans_type)}</span></td>
              <td style="font-size:.82rem">${escHtml(r.party_name ?? r.remarks ?? '')}</td>
              <td style="text-align:right;font-family:monospace;color:#059669">${r.qty_in ? qtyTxt(r.qty_in) : ''}</td>
              <td style="text-align:right;font-family:monospace;color:#DC2626">${r.qty_out ? qtyTxt(r.qty_out) : ''}</td>
              <td style="text-align:right;font-family:monospace;font-weight:600">${qtyTxt(r.balance)}</td>
              <td style="text-align:right;font-family:monospace;font-size:.82rem">${r.rate != null ? fmt(N(r.rate)) : ''}</td>
              <td style="text-align:right;font-family:monospace;font-size:.82rem">${r.value != null ? fmt(N(r.value)) : ''}</td>
            </tr>`).join('') : `
            <tr><td colspan="9" style="text-align:center;color:var(--muted);padding:12px">No movements in this period.</td></tr>`}
        </tbody>
        <tfoot>
          <tr style="border-top:2px solid var(--border);background:var(--bg);font-weight:700">
            <td colspan="4" style="text-align:right;color:var(--muted);font-size:.8rem;padding:6px 8px">Period totals &amp; closing</td>
            <td style="text-align:right;font-family:monospace;padding:6px 8px">${qtyTxt(t.in)}</td>
            <td style="text-align:right;font-family:monospace;padding:6px 8px">${qtyTxt(t.out)}</td>
            <td style="text-align:right;font-family:monospace;padding:6px 8px">${qtyTxt(t.closing)}</td>
            <td colspan="2"></td>
          </tr>
        </tfoot>
      </table>`;

    bodyEl.querySelectorAll<HTMLElement>('.il-bill').forEach(a =>
      a.addEventListener('click', () => openBillDetail(Number(a.dataset['id']), a.dataset['party'] ?? '')));
  }

  // ── Excel ──
  function exportXlsx(): void {
    if (!rows.length || !item) { alert('Nothing to export. Press Fetch first.'); return; }
    const t = totals();
    const aoa: (string | number | null)[][] = [
      ['Item Ledger (Stock In/Out)'],
      [`${item.code} — ${item.name}${item.unit ? ` (${item.unit})` : ''} · ${locSel.value || 'All locations'}`],
      [`${fromBS.value} to ${toBS.value}  (${fromAD.value} to ${toAD.value})`],
      [],
      ['Date (Nep)', 'Date (Eng)', 'Bill / Ref No', 'Type', 'Party / Reason', 'In', 'Out', 'Balance', 'Rate', 'Value'],
      [fromBS.value, fromAD.value, '', '', 'Opening balance', null, null, opening(), null, null],
      ...moves().map(r => [
        nep(r.trans_date), r.trans_date ?? '', r.ref_no ?? '', TYPE_NAME[r.trans_type] ?? r.trans_type,
        r.party_name ?? r.remarks ?? '',
        r.qty_in ? N(r.qty_in) : null, r.qty_out ? N(r.qty_out) : null, N(r.balance),
        r.rate != null ? N(r.rate) : null, r.value != null ? N(r.value) : null,
      ]),
      ['', '', '', '', 'Period totals & closing', t.in, t.out, t.closing, null, null],
    ];
    exportAoaToXlsx(`Item-Ledger-${item.code}-${fromBS.value}-to-${toBS.value}.xlsx`, 'Item Ledger', aoa, [],
      [12, 12, 18, 14, 30, 10, 10, 10, 12, 14]);
  }

  // ── Print ──
  function printReport(): void {
    if (!rows.length || !item) { alert('Nothing to print. Press Fetch first.'); return; }
    const t = totals();
    const body = moves().map(r => `
      <tr>
        <td style="white-space:nowrap">${nep(r.trans_date)}<br><span style="font-size:8pt;color:#888">${escHtml(r.trans_date ?? '')}</span></td>
        <td style="font-family:monospace;font-size:9pt">${escHtml(r.ref_no ?? '')}</td>
        <td>${escHtml(TYPE_NAME[r.trans_type] ?? r.trans_type)}</td>
        <td>${escHtml(r.party_name ?? r.remarks ?? '')}</td>
        <td class="num">${r.qty_in ? qtyTxt(r.qty_in) : ''}</td>
        <td class="num">${r.qty_out ? qtyTxt(r.qty_out) : ''}</td>
        <td class="num">${qtyTxt(r.balance)}</td>
        <td class="num">${r.rate != null ? fmt(N(r.rate)) : ''}</td>
        <td class="num">${r.value != null ? fmt(N(r.value)) : ''}</td>
      </tr>`).join('');
    const html = `<!DOCTYPE html><html><head><title>Item Ledger</title>
      <style>
        body { font-family:Arial,sans-serif;font-size:10pt;margin:20px }
        h2 { margin-bottom:4px } p { margin:0 0 12px;color:#555;font-size:9pt }
        table { border-collapse:collapse;width:100% }
        th,td { border:1px solid #ccc;padding:3px 6px;font-size:9pt }
        th { background:#f0f0f0;text-align:left }
        .num { text-align:right;font-family:monospace }
      </style></head><body>
      <h2>Item Ledger (Stock In/Out)</h2>
      <p>${escHtml(item.code)} — ${escHtml(item.name)}${item.unit ? ` (${escHtml(item.unit)})` : ''} · ${escHtml(fromBS.value)} to ${escHtml(toBS.value)}</p>
      <table>
        <thead><tr>
          <th>Date (Nep / Eng)</th><th>Bill / Ref No</th><th>Type</th><th>Party / Reason</th>
          <th style="text-align:right">In</th><th style="text-align:right">Out</th><th style="text-align:right">Balance</th>
          <th style="text-align:right">Rate</th><th style="text-align:right">Value</th>
        </tr></thead>
        <tbody>
          <tr style="color:#888;font-style:italic"><td>${escHtml(fromBS.value)}</td><td colspan="5">Opening balance</td>
            <td class="num">${qtyTxt(opening())}</td><td></td><td></td></tr>
          ${body}
          <tr style="font-weight:bold;border-top:2px solid #ccc;background:#f8f8f8">
            <td colspan="4" style="text-align:right">Period totals &amp; closing</td>
            <td class="num">${qtyTxt(t.in)}</td><td class="num">${qtyTxt(t.out)}</td><td class="num">${qtyTxt(t.closing)}</td>
            <td></td><td></td>
          </tr>
        </tbody>
      </table></body></html>`;
    const w = window.open('', '_blank', 'width=1000,height=700');
    if (!w) { alert('Pop-up blocked. Allow pop-ups for this site.'); return; }
    w.document.write(html); w.document.close(); w.focus(); w.print();
  }

  q(el, '#il-fetch').addEventListener('click', () => doFetch());
  q(el, '#il-xlsx').addEventListener('click', exportXlsx);
  q(el, '#il-print').addEventListener('click', printReport);

  // ── Opened from Item Master: fill the item in and fetch straight away ──
  if (startItem) {
    try {
      const res = await lookupData('items', startItem);
      const hit = res.rows.find(r => r.value === startItem);
      if (hit) {
        setItem(hit.value, hit.label, String(hit.row['unit'] ?? ''));
        await doFetch();
      } else {
        itemIn.value = startItem;
      }
    } catch { /* leave blank; user can pick */ }
  }
}
