/**
 * outlet-count.ts — Outlet Count to Bill.
 *
 * For outlets that do not bill each sale: count what is left on the shelf,
 * and the system bills what was sold.
 *
 *     Sold = what the system says is at the outlet on the count date − Counted
 *
 * Example: 50 Coke at the outlet, 100 more sent by transfer, 30 counted at
 * day end → 120 sold → one sales bill for 120 Coke.
 *
 * The bill uses each item's level-1 selling price from Item Master and the
 * outlet's settings (cash account, or the party for credit), and goes through
 * the normal bill logic (VAT, ledger). Its stock comes out of the outlet.
 * Items left blank are not counted and are not billed.
 *
 * Rules (checked in stock_count_save):
 *   - Only locations whose type has "Count to bill".
 *   - Counted more than the system shows is refused: a transfer is missing.
 *   - Not before the outlet's last count, not on or before the lock date.
 * Void (manager+): latest count first; voids its bill, stock goes back.
 *
 * RPCs: location_list, location_stock, stock_count_save, stock_count_list,
 *       stock_count_lines_get, stock_count_void
 */

import { getSession, roleLevel } from '../lib/session';
import { todayIso, toBS, fmt, escHtml, escAttr, q } from '../lib/ui-helpers';
import { confirmDialog } from '../components/confirm-dialog';
import {
  locationList, locationStock, countSave, countList, countLines, countVoid,
  type LocationRow, type LocStockRow, type CountRow,
} from '../services/location';

let _outlets: LocationRow[] = [];
let _stock: LocStockRow[] = [];
let _canEdit = false;
let _canVoid = false;
let _loadedFor = '';   // "<outlet>|<date>" the table was loaded for

const N = (v: unknown) => Number(v ?? 0);
const qtyTxt = (n: number) => Number.isInteger(n) ? String(n) : n.toFixed(2);

export async function init(el: HTMLElement): Promise<void> {
  const s = getSession();
  _canEdit = !!s && roleLevel(s) >= 2;
  _canVoid = !!s && roleLevel(s) >= 3;
  _stock = []; _loadedFor = '';

  el.innerHTML = `
    <div class="page-header"><span class="page-title">Outlet Count to Bill</span></div>

    <div class="card" style="padding:14px 18px;margin-bottom:16px;font-size:.875rem;line-height:1.55">
      Count what is left at the outlet. The system bills what was sold:
      <strong>Sold = In stock − Counted</strong>.<br/>
      <span style="color:var(--muted)">Leave an item blank if you did not count it: it is not billed.
      Send stock to the outlet with <strong>Stock Transfer</strong> before counting.</span>
    </div>

    <div id="oc-alert" hidden style="padding:10px 16px;border-radius:6px;margin-bottom:14px;font-size:.85rem;border:1px solid transparent"></div>

    ${_canEdit ? `
    <div class="card" style="padding:20px 24px;margin-bottom:20px">
      <div class="form-grid" style="margin-bottom:10px">
        <div class="field"><label>Outlet <span style="color:red">*</span></label><select id="oc-loc" class="at-select"></select></div>
        <div class="field"><label>Count date <span style="color:red">*</span></label><input id="oc-date" type="date" value="${todayIso()}" /></div>
        <div class="field" style="display:flex;align-items:flex-end"><button type="button" id="oc-load" class="btn btn-primary">Show stock</button></div>
      </div>
      <div id="oc-billto" style="font-size:.8rem;color:var(--muted);margin-bottom:12px"></div>

      <div id="oc-table" style="overflow-x:auto"></div>

      <div id="oc-foot" hidden>
        <div class="field" style="margin:14px 0">
          <label>Remarks</label>
          <input id="oc-remarks" type="text" maxlength="200" placeholder="optional, e.g. counted by" />
        </div>
        <div id="oc-err" hidden style="color:#DC2626;font-size:.8rem;margin-bottom:12px;padding:6px 8px;background:#FEF2F2;border-radius:5px"></div>
        <button type="button" id="oc-save" class="btn btn-primary">Save count and make bill</button>
      </div>
    </div>` : ''}

    <div class="card" style="padding:20px 24px">
      <h3 style="margin:0 0 14px">Counts</h3>
      <div style="overflow-x:auto">
        <table class="data-table" style="min-width:820px">
          <thead><tr><th>No</th><th>Date</th><th>Outlet</th><th style="text-align:right">Items counted</th>
            <th style="text-align:right">Sold qty</th><th>Bill</th><th style="text-align:right">Amount</th>
            <th style="text-align:center">Status</th><th></th></tr></thead>
          <tbody id="oc-body"><tr><td colspan="9" class="loading-msg">Loading…</td></tr></tbody>
        </table>
      </div>
    </div>`;

  try {
    _outlets = ((await locationList(false)) ?? []).filter(l => l.count_to_bill && l.can_sell);
  } catch (err) {
    showAlert(el, escHtml(err instanceof Error ? err.message : String(err)), 'error');
  }

  if (_canEdit) wireForm(el);
  await loadList(el);
}

function wireForm(el: HTMLElement): void {
  const locSel = q<HTMLSelectElement>(el, '#oc-loc');
  if (!_outlets.length) {
    locSel.innerHTML = '<option value="">No outlet set up</option>';
    q<HTMLElement>(el, '#oc-billto').innerHTML =
      'No location bills by count yet. In <a href="#locations">Locations</a>, give an outlet a type with "Count to bill" ticked.';
    q<HTMLButtonElement>(el, '#oc-load').disabled = true;
    return;
  }
  locSel.innerHTML = _outlets.map(l => `<option value="${escAttr(l.code)}">${escHtml(l.name)} (${escHtml(l.code)})</option>`).join('');
  const billTo = () => {
    const l = _outlets.find(x => x.code === locSel.value);
    q<HTMLElement>(el, '#oc-billto').textContent = !l ? '' : l.count_payment_mode === 'Credit'
      ? `Bill goes on credit to ${l.count_party_name ?? l.count_party_code ?? '-'}.`
      : `Bill is paid into ${l.count_cash_account_name ?? l.count_cash_account_no ?? '-'}${l.count_party_name ? `, customer ${l.count_party_name}` : ''}.`;
  };
  locSel.addEventListener('change', () => { billTo(); clearTable(el); });
  q<HTMLInputElement>(el, '#oc-date').addEventListener('change', () => clearTable(el));
  billTo();
  q(el, '#oc-load').addEventListener('click', () => void loadStock(el));
  q(el, '#oc-save').addEventListener('click', () => void save(el));
}

function clearTable(el: HTMLElement): void {
  _stock = []; _loadedFor = '';
  q<HTMLElement>(el, '#oc-table').innerHTML = '';
  q<HTMLElement>(el, '#oc-foot').hidden = true;
}

async function loadStock(el: HTMLElement): Promise<void> {
  const loc = q<HTMLSelectElement>(el, '#oc-loc').value;
  const date = q<HTMLInputElement>(el, '#oc-date').value;
  const box = q<HTMLElement>(el, '#oc-table');
  if (!loc || !date) return;
  box.innerHTML = '<div class="loading-msg">Loading…</div>';
  try {
    _stock = ((await locationStock(loc, date)) ?? []).filter(r => N(r.qty) > 0);
    _loadedFor = `${loc}|${date}`;
  } catch (e) {
    box.innerHTML = `<div class="error-msg">${escHtml(e instanceof Error ? e.message : 'Load failed')}</div>`;
    return;
  }
  if (!_stock.length) {
    box.innerHTML = `<div class="loading-msg">Nothing in stock at this outlet on ${escHtml(date)}. Send stock with Stock Transfer first.</div>`;
    q<HTMLElement>(el, '#oc-foot').hidden = true;
    return;
  }
  box.innerHTML = `
    <table class="data-table" style="min-width:760px">
      <thead><tr><th>Item</th><th style="width:70px">Unit</th>
        <th style="width:100px;text-align:right">In stock</th><th style="width:120px;text-align:right">Counted</th>
        <th style="width:90px;text-align:right">Sold</th><th style="width:100px;text-align:right">Rate</th>
        <th style="width:120px;text-align:right">Amount</th></tr></thead>
      <tbody>
        ${_stock.map((r, i) => `
          <tr>
            <td>${escHtml(r.item_name)} <span style="color:var(--muted);font-size:.78rem">(${escHtml(r.item_code)})</span></td>
            <td>${escHtml(r.unit ?? '')}</td>
            <td style="text-align:right;font-family:monospace">${qtyTxt(N(r.qty))}</td>
            <td><input class="oc-cnt" data-i="${i}" type="number" min="0" step="0.01" placeholder="not counted"
                  style="width:100%;text-align:right;font-family:monospace" /></td>
            <td class="oc-sold" style="text-align:right;font-family:monospace;font-weight:700"></td>
            <td style="text-align:right;font-family:monospace">${fmt(N(r.sell_rate))}</td>
            <td class="oc-amt" style="text-align:right;font-family:monospace"></td>
          </tr>`).join('')}
      </tbody>
      <tfoot><tr style="border-top:2px solid var(--border);background:var(--bg);font-weight:700">
        <td colspan="4" style="text-align:right;color:var(--muted);font-size:.8rem;padding:6px 8px">Total (before VAT)</td>
        <td id="oc-tsold" style="text-align:right;font-family:monospace;padding:6px 8px"></td><td></td>
        <td id="oc-tamt" style="text-align:right;font-family:monospace;padding:6px 8px"></td>
      </tr></tfoot>
    </table>`;
  const inputs = Array.from(box.querySelectorAll<HTMLInputElement>('.oc-cnt'));
  inputs.forEach((inp, i) => {
    inp.addEventListener('input', () => { q<HTMLElement>(el, '#oc-err').hidden = true; recalc(el); });
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); inputs[i + 1]?.focus(); } });
  });
  recalc(el);
  q<HTMLElement>(el, '#oc-foot').hidden = false;
  inputs[0]?.focus();
}

function recalc(el: HTMLElement): { sold: number; amount: number; lines: { item_code: string; counted_qty: number }[]; bad: string | null } {
  const box = q<HTMLElement>(el, '#oc-table');
  let sold = 0, amount = 0, bad: string | null = null;
  const lines: { item_code: string; counted_qty: number }[] = [];
  box.querySelectorAll<HTMLInputElement>('.oc-cnt').forEach(inp => {
    const r = _stock[Number(inp.dataset['i'])]!;
    const tr = inp.closest('tr')!;
    const soldEl = tr.querySelector<HTMLElement>('.oc-sold')!;
    const amtEl = tr.querySelector<HTMLElement>('.oc-amt')!;
    if (inp.value.trim() === '') { soldEl.textContent = ''; amtEl.textContent = ''; inp.style.borderColor = ''; return; }
    const cnt = Number(inp.value);
    const s = N(r.qty) - cnt;
    if (!(cnt >= 0) || s < 0) {
      inp.style.borderColor = '#DC2626';
      soldEl.textContent = '?'; amtEl.textContent = '';
      bad ??= `${r.item_name}: counted ${inp.value} but only ${qtyTxt(N(r.qty))} in stock. Record the missing transfer first.`;
      return;
    }
    inp.style.borderColor = '';
    const a = Math.round(s * N(r.sell_rate) * 100) / 100;
    soldEl.textContent = qtyTxt(s);
    amtEl.textContent = s ? fmt(a) : '';
    sold += s; amount += a;
    lines.push({ item_code: r.item_code, counted_qty: cnt });
  });
  q<HTMLElement>(el, '#oc-tsold').textContent = qtyTxt(sold);
  q<HTMLElement>(el, '#oc-tamt').textContent = fmt(amount);
  return { sold, amount, lines, bad };
}

async function save(el: HTMLElement): Promise<void> {
  const err = q<HTMLElement>(el, '#oc-err');
  const btn = q<HTMLButtonElement>(el, '#oc-save');
  err.hidden = true;
  const loc = q<HTMLSelectElement>(el, '#oc-loc').value;
  const date = q<HTMLInputElement>(el, '#oc-date').value;
  if (_loadedFor !== `${loc}|${date}`) { showErr(err, 'The outlet or date changed. Press "Show stock" again.'); return; }
  const r = recalc(el);
  if (r.bad) { showErr(err, r.bad); return; }
  if (!r.lines.length) { showErr(err, 'Enter the counted quantity for at least one item.'); return; }

  const msg = r.sold > 0
    ? `${r.lines.length} item(s) counted. A sales bill will be made for ${qtyTxt(r.sold)} sold, Rs ${fmt(r.amount)} before VAT.`
    : `${r.lines.length} item(s) counted. Nothing was sold, so no bill will be made.`;
  if (!(await confirmDialog(msg, 'Save count'))) return;

  btn.disabled = true; btn.textContent = 'Saving…';
  try {
    const res = await countSave({
      location_code: loc, count_date: date, count_date_nep: toBS(date) || null,
      remarks: q<HTMLInputElement>(el, '#oc-remarks').value.trim() || null,
      lines: r.lines,
    });
    showAlert(el, res.bill_no
      ? `Count <strong>${escHtml(res.count_no)}</strong> saved. Bill <strong>${escHtml(res.bill_no)}</strong> made for Rs ${fmt(N(res.total_amount))}.`
      : `Count <strong>${escHtml(res.count_no)}</strong> saved. Nothing sold, no bill.`, 'success');
    q<HTMLInputElement>(el, '#oc-remarks').value = '';
    clearTable(el);
    await loadList(el);
  } catch (e) {
    showErr(err, e instanceof Error ? e.message : 'Save failed');
  } finally {
    btn.disabled = false; btn.textContent = 'Save count and make bill';
  }
}

async function loadList(el: HTMLElement): Promise<void> {
  const body = q<HTMLElement>(el, '#oc-body');
  let rows: CountRow[] = [];
  try { rows = (await countList(null, null, null)) ?? []; }
  catch (e) {
    body.innerHTML = `<tr><td colspan="9" class="loading-msg">Load failed: ${escHtml(e instanceof Error ? e.message : String(e))}</td></tr>`;
    return;
  }
  if (!rows.length) { body.innerHTML = `<tr><td colspan="9" class="loading-msg">No counts yet</td></tr>`; return; }
  const badge = (s: string) => s === 'billed' ? 'badge-approved' : 'badge-pending';
  body.innerHTML = rows.map(r => `
    <tr style="${r.status === 'voided' ? 'opacity:.55' : ''}">
      <td style="font-family:monospace;font-weight:600">${escHtml(r.count_no)}</td>
      <td style="font-size:.85rem">${r.count_date}<div style="font-size:.7rem;color:var(--muted)">${toBS(r.count_date)}</div></td>
      <td>${escHtml(r.location_name)}</td>
      <td style="text-align:right;font-family:monospace">${r.item_count}</td>
      <td style="text-align:right;font-family:monospace">${qtyTxt(N(r.sold_qty))}</td>
      <td style="font-family:monospace;font-size:.82rem">${escHtml(r.bill_no ?? '—')}</td>
      <td style="text-align:right;font-family:monospace">${N(r.total_amount) ? fmt(N(r.total_amount)) : ''}</td>
      <td style="text-align:center"><span class="badge ${badge(r.status)}">${escHtml(r.status.replace('_', ' '))}</span></td>
      <td style="white-space:nowrap">
        <button class="btn btn-secondary oc-view" data-id="${r.id}" style="padding:2px 8px;font-size:.78rem">View</button>
        ${_canVoid && r.status !== 'voided' ? `<button class="btn btn-secondary oc-void" data-id="${r.id}" data-no="${escAttr(r.count_no)}" style="padding:2px 8px;font-size:.78rem;color:#DC2626">Void</button>` : ''}
      </td>
    </tr>
    <tr id="oc-det-${r.id}" hidden><td colspan="9" style="background:var(--bg);padding:8px 16px"></td></tr>`).join('');

  body.querySelectorAll<HTMLElement>('.oc-view').forEach(b => b.addEventListener('click', async () => {
    const id = Number(b.dataset['id']);
    const row = q<HTMLElement>(el, `#oc-det-${id}`);
    if (!row.hidden) { row.hidden = true; return; }
    const cell = row.firstElementChild as HTMLElement;
    cell.textContent = 'Loading…'; row.hidden = false;
    try {
      const lines = await countLines(id);
      cell.innerHTML = `<table class="data-table"><thead><tr><th>Item</th><th style="text-align:right">In stock</th>
        <th style="text-align:right">Counted</th><th style="text-align:right">Sold</th><th style="text-align:right">Rate</th>
        <th style="text-align:right">Amount</th></tr></thead><tbody>
        ${lines.map(l => `<tr><td>${escHtml(l.item_name)} <span style="color:var(--muted);font-size:.78rem">(${escHtml(l.item_code)})</span></td>
          <td style="text-align:right;font-family:monospace">${qtyTxt(N(l.system_qty))}</td>
          <td style="text-align:right;font-family:monospace">${qtyTxt(N(l.counted_qty))}</td>
          <td style="text-align:right;font-family:monospace;font-weight:700">${qtyTxt(N(l.sold_qty))}</td>
          <td style="text-align:right;font-family:monospace">${N(l.rate) ? fmt(N(l.rate)) : ''}</td>
          <td style="text-align:right;font-family:monospace">${N(l.amount) ? fmt(N(l.amount)) : ''}</td></tr>`).join('')}</tbody></table>`;
    } catch (e) { cell.textContent = e instanceof Error ? e.message : 'Load failed'; }
  }));

  body.querySelectorAll<HTMLElement>('.oc-void').forEach(b => b.addEventListener('click', async () => {
    const ok = await confirmDialog(`Void count ${escHtml(b.dataset['no'] ?? '')}? Its sales bill is voided too and the stock goes back to the outlet.`, 'Void count');
    if (!ok) return;
    try {
      await countVoid(Number(b.dataset['id']));
      showAlert(el, `Count <strong>${escHtml(b.dataset['no'] ?? '')}</strong> voided.`, 'success');
      await loadList(el);
    } catch (e) {
      showAlert(el, escHtml(e instanceof Error ? e.message : 'Void failed'), 'error');
    }
  }));
}

function showErr(err: HTMLElement, msg: string): void { err.textContent = msg; err.hidden = false; }

function showAlert(el: HTMLElement, html: string, type: 'error' | 'success'): void {
  const a = el.querySelector<HTMLElement>('#oc-alert');
  if (!a) return;
  const st = type === 'success'
    ? { bg: '#ECFDF5', color: '#065F46', border: '#A7F3D0' }
    : { bg: '#FEF2F2', color: '#991B1B', border: '#FECACA' };
  a.innerHTML = html;
  a.style.background = st.bg; a.style.color = st.color; a.style.borderColor = st.border;
  a.hidden = false;
  if (type === 'success') setTimeout(() => { a.hidden = true; }, 6000);
}
