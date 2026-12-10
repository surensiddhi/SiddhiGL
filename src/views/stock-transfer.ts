/**
 * stock-transfer.ts — move stock from one location to another.
 *
 * No ledger posting: the goods stay in the same company. Each line writes two
 * stock rows (out of From, into To) at the company's average cost, so stock
 * value does not change. Batch is optional; when given, only that batch moves
 * and its expiry date goes with it.
 *
 * Rules (checked in stock_transfer_save; shown here only to help):
 *   - From and To must be different, active locations.
 *   - Stock-tracked items only. Not more than is in stock at From on the date,
 *     unless From's type allows negative stock.
 *   - Not on or before the lock date.
 * Void (manager+) is refused once the goods have been sold or moved on.
 *
 * RPCs: location_list, location_stock, stock_transfer_save, stock_transfer_list,
 *       stock_transfer_lines_get, stock_transfer_void, lk_items
 */

import { getSession, roleLevel } from '../lib/session';
import { lookupData } from '../services/lookup';
import { todayIso, toBS, escHtml, escAttr, q } from '../lib/ui-helpers';
import { attachTypeahead, type Typeahead } from '../components/typeahead';
import { confirmDialog } from '../components/confirm-dialog';
import {
  locationList, locationStock, transferSave, transferList, transferLines, transferVoid,
  type LocationRow, type TransferRow,
} from '../services/location';

interface Line { item_code: string; item_name: string; unit: string; qty: number; batch_no: string | null; avail: number | null }

let _locs: LocationRow[] = [];
let _lines: Line[] = [];
let _canEdit = false;
let _canVoid = false;
let _itemTa: Typeahead | null = null;
let _pick: { code: string; name: string; unit: string } | null = null;

const qtyTxt = (n: number) => Number.isInteger(n) ? String(n) : n.toFixed(2);

export async function init(el: HTMLElement): Promise<void> {
  const s = getSession();
  _canEdit = !!s && roleLevel(s) >= 2;
  _canVoid = !!s && roleLevel(s) >= 3;
  _lines = []; _pick = null;

  el.innerHTML = `
    <div class="page-header"><span class="page-title">Stock Transfer</span></div>

    <div id="tr-alert" hidden style="padding:10px 16px;border-radius:6px;margin-bottom:14px;font-size:.85rem;border:1px solid transparent"></div>

    ${_canEdit ? `
    <div class="card" style="padding:20px 24px;margin-bottom:20px">
      <h3 style="margin:0 0 16px">New transfer</h3>
      <div class="form-grid" style="margin-bottom:14px">
        <div class="field"><label>Date <span style="color:red">*</span></label><input id="tr-date" type="date" value="${todayIso()}" /></div>
        <div class="field"><label>From <span style="color:red">*</span></label><select id="tr-from" class="at-select"></select></div>
        <div class="field"><label>To <span style="color:red">*</span></label><select id="tr-to" class="at-select"></select></div>
      </div>

      <div style="border:1px solid var(--border);border-radius:6px;padding:12px 14px;margin-bottom:12px">
        <div style="display:grid;grid-template-columns:2fr 110px 140px auto;gap:10px;align-items:end">
          <div class="field" style="margin:0">
            <label>Item</label>
            <input id="tr-item" type="text" placeholder="Type item name or code, then select" />
            <div id="tr-avail" style="font-size:.72rem;color:var(--muted);margin-top:3px;min-height:14px"></div>
          </div>
          <div class="field" style="margin:0">
            <label>Qty</label>
            <input id="tr-qty" type="number" min="0.01" step="0.01" style="text-align:right;font-family:monospace" />
            <div style="min-height:14px"></div>
          </div>
          <div class="field" style="margin:0">
            <label>Batch</label>
            <input id="tr-batch" type="text" maxlength="40" placeholder="optional" />
            <div style="min-height:14px"></div>
          </div>
          <div style="padding-bottom:17px"><button type="button" id="tr-add" class="btn btn-secondary">Add</button></div>
        </div>
      </div>

      <table class="data-table" style="margin-bottom:12px">
        <thead><tr><th>Item</th><th style="width:100px;text-align:right">Qty</th><th style="width:140px">Batch</th>
          <th style="width:120px;text-align:right">In stock at From</th><th style="width:60px"></th></tr></thead>
        <tbody id="tr-lines"></tbody>
      </table>

      <div class="field" style="margin-bottom:14px">
        <label>Remarks</label>
        <input id="tr-remarks" type="text" maxlength="200" placeholder="optional, e.g. vehicle no. or who carried it" />
      </div>
      <div id="tr-err" hidden style="color:#DC2626;font-size:.8rem;margin-bottom:12px;padding:6px 8px;background:#FEF2F2;border-radius:5px"></div>
      <button type="button" id="tr-save" class="btn btn-primary">Save Transfer</button>
    </div>` : ''}

    <div class="card" style="padding:20px 24px">
      <h3 style="margin:0 0 14px">Transfers</h3>
      <div style="overflow-x:auto">
        <table class="data-table" style="min-width:820px">
          <thead><tr><th>No</th><th>Date</th><th>From → To</th><th style="text-align:right">Items</th>
            <th style="text-align:right">Total qty</th><th style="text-align:center">Status</th><th>By</th><th></th></tr></thead>
          <tbody id="tr-body"><tr><td colspan="8" class="loading-msg">Loading…</td></tr></tbody>
        </table>
      </div>
    </div>`;

  try {
    _locs = (await locationList(false)) ?? [];
  } catch (err) {
    showAlert(el, escHtml(err instanceof Error ? err.message : String(err)), 'error');
  }

  if (_canEdit) wireForm(el);
  await loadList(el);
}

function wireForm(el: HTMLElement): void {
  const fromSel = q<HTMLSelectElement>(el, '#tr-from');
  const toSel   = q<HTMLSelectElement>(el, '#tr-to');
  const opts = _locs.map(l => `<option value="${escAttr(l.code)}">${escHtml(l.name)} (${escHtml(l.code)})</option>`).join('');
  fromSel.innerHTML = opts;
  toSel.innerHTML   = opts;
  const def = _locs.find(l => l.is_default);
  if (def) fromSel.value = def.code;
  const other = _locs.find(l => l.code !== fromSel.value);
  if (other) toSel.value = other.code;
  if (_locs.length < 2) {
    q<HTMLElement>(el, '#tr-err').innerHTML = 'You need at least two active locations. Add one in <a href="#locations">Locations</a>.';
    q<HTMLElement>(el, '#tr-err').hidden = false;
  }

  const availEl = q<HTMLElement>(el, '#tr-avail');
  const showAvail = async () => {
    if (!_pick) { availEl.textContent = ''; return; }
    const n = await availAt(fromSel.value, _pick.code, q<HTMLInputElement>(el, '#tr-date').value);
    availEl.textContent = `In stock at ${fromSel.value}: ${qtyTxt(n)} ${_pick.unit}`;
  };

  _itemTa = attachTypeahead(q<HTMLInputElement>(el, '#tr-item'), {
    search: term => lookupData('items', term).then(r => r.rows.filter(x => x.row?.['tracking_mode'] !== 'NONE')),
    onPick: r => {
      _pick = { code: r.value, name: r.label, unit: String(r.row?.['unit'] ?? '') };
      void showAvail();
      q<HTMLInputElement>(el, '#tr-qty').focus();
    },
    onClear: () => { _pick = null; availEl.textContent = ''; },
  });

  fromSel.addEventListener('change', () => { void showAvail(); void refreshAvail(el); });
  q<HTMLInputElement>(el, '#tr-date').addEventListener('change', () => { void showAvail(); void refreshAvail(el); });
  q(el, '#tr-add').addEventListener('click', () => void addLine(el));
  q<HTMLInputElement>(el, '#tr-qty').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); void addLine(el); } });
  q(el, '#tr-save').addEventListener('click', () => void save(el));
  renderLines(el);
}

async function availAt(loc: string, item: string, date: string): Promise<number> {
  try {
    const rows = await locationStock(loc, date || null, item);
    return Number(rows?.[0]?.qty ?? 0);
  } catch { return 0; }
}

async function addLine(el: HTMLElement): Promise<void> {
  const err = q<HTMLElement>(el, '#tr-err');
  err.hidden = true;
  const qty = Number(q<HTMLInputElement>(el, '#tr-qty').value);
  const batch = q<HTMLInputElement>(el, '#tr-batch').value.trim() || null;
  if (!_pick) { showErr(err, 'Select an item from the list first.'); return; }
  if (!(qty > 0)) { showErr(err, 'Quantity must be greater than zero.'); return; }
  if (_lines.some(l => l.item_code === _pick!.code && (l.batch_no ?? '') === (batch ?? ''))) {
    showErr(err, 'This item (and batch) is already on the list. Remove it and add the total.'); return;
  }
  const avail = await availAt(q<HTMLSelectElement>(el, '#tr-from').value, _pick.code, q<HTMLInputElement>(el, '#tr-date').value);
  _lines.push({ item_code: _pick.code, item_name: _pick.name, unit: _pick.unit, qty, batch_no: batch, avail });
  _itemTa?.clear(); _pick = null;
  q<HTMLInputElement>(el, '#tr-qty').value = '';
  q<HTMLInputElement>(el, '#tr-batch').value = '';
  q<HTMLElement>(el, '#tr-avail').textContent = '';
  renderLines(el);
  q<HTMLInputElement>(el, '#tr-item').focus();
}

async function refreshAvail(el: HTMLElement): Promise<void> {
  const from = q<HTMLSelectElement>(el, '#tr-from').value;
  const date = q<HTMLInputElement>(el, '#tr-date').value;
  for (const l of _lines) l.avail = await availAt(from, l.item_code, date);
  renderLines(el);
}

function renderLines(el: HTMLElement): void {
  const body = q<HTMLElement>(el, '#tr-lines');
  if (!_lines.length) {
    body.innerHTML = `<tr><td colspan="5" style="text-align:center;color:var(--muted);padding:10px">No items yet. Pick an item, type the qty, press Add.</td></tr>`;
    return;
  }
  body.innerHTML = _lines.map((l, i) => {
    const short = l.avail !== null && !l.batch_no && l.qty > l.avail;
    return `
    <tr>
      <td>${escHtml(l.item_name)} <span style="color:var(--muted);font-size:.78rem">(${escHtml(l.item_code)})</span></td>
      <td style="text-align:right;font-family:monospace;font-weight:700">${qtyTxt(l.qty)} ${escHtml(l.unit)}</td>
      <td>${escHtml(l.batch_no ?? '')}</td>
      <td style="text-align:right;font-family:monospace;${short ? 'color:#DC2626;font-weight:700' : ''}">${l.avail === null ? '' : qtyTxt(l.avail)}${short ? ' (short)' : ''}</td>
      <td><button type="button" class="btn btn-secondary tr-rm" data-i="${i}" style="padding:2px 8px;font-size:.78rem">Remove</button></td>
    </tr>`;
  }).join('');
  body.querySelectorAll<HTMLElement>('.tr-rm').forEach(b => b.addEventListener('click', () => {
    _lines.splice(Number(b.dataset['i']), 1); renderLines(el);
  }));
}

async function save(el: HTMLElement): Promise<void> {
  const err = q<HTMLElement>(el, '#tr-err');
  const btn = q<HTMLButtonElement>(el, '#tr-save');
  err.hidden = true;
  const from = q<HTMLSelectElement>(el, '#tr-from').value;
  const to   = q<HTMLSelectElement>(el, '#tr-to').value;
  const date = q<HTMLInputElement>(el, '#tr-date').value;
  if (!date) { showErr(err, 'Choose the date.'); return; }
  if (!from || !to || from === to) { showErr(err, 'From and To must be two different locations.'); return; }
  if (!_lines.length) { showErr(err, 'Add at least one item.'); return; }

  btn.disabled = true; btn.textContent = 'Saving…';
  try {
    const r = await transferSave({
      trf_date: date, from_location: from, to_location: to,
      remarks: q<HTMLInputElement>(el, '#tr-remarks').value.trim() || null,
      lines: _lines.map(l => ({ item_code: l.item_code, qty: l.qty, batch_no: l.batch_no })),
    });
    showAlert(el, `Saved as <strong>${escHtml(r.trf_no)}</strong>: ${_lines.length} item(s) from ${escHtml(from)} to ${escHtml(to)}.`, 'success');
    _lines = [];
    q<HTMLInputElement>(el, '#tr-remarks').value = '';
    renderLines(el);
    await loadList(el);
  } catch (e) {
    showErr(err, e instanceof Error ? e.message : 'Save failed');
  } finally {
    btn.disabled = false; btn.textContent = 'Save Transfer';
  }
}

async function loadList(el: HTMLElement): Promise<void> {
  const body = q<HTMLElement>(el, '#tr-body');
  let rows: TransferRow[] = [];
  try { rows = (await transferList(null, null)) ?? []; }
  catch (e) {
    body.innerHTML = `<tr><td colspan="8" class="loading-msg">Load failed: ${escHtml(e instanceof Error ? e.message : String(e))}</td></tr>`;
    return;
  }
  if (!rows.length) { body.innerHTML = `<tr><td colspan="8" class="loading-msg">No transfers yet</td></tr>`; return; }
  body.innerHTML = rows.map(r => `
    <tr style="${r.status === 'voided' ? 'opacity:.55' : ''}">
      <td style="font-family:monospace;font-weight:600">${escHtml(r.trf_no)}</td>
      <td style="font-size:.85rem">${r.trf_date}<div style="font-size:.7rem;color:var(--muted)">${toBS(r.trf_date)}</div></td>
      <td>${escHtml(r.from_name)} → ${escHtml(r.to_name)}${r.remarks ? `<div style="font-size:.72rem;color:var(--muted)">${escHtml(r.remarks)}</div>` : ''}</td>
      <td style="text-align:right;font-family:monospace">${r.line_count}</td>
      <td style="text-align:right;font-family:monospace">${qtyTxt(Number(r.total_qty))}</td>
      <td style="text-align:center"><span class="badge ${r.status === 'voided' ? 'badge-pending' : 'badge-approved'}">${escHtml(r.status)}</span></td>
      <td style="font-size:.8rem">${escHtml(r.created_by ?? '')}</td>
      <td style="white-space:nowrap">
        <button class="btn btn-secondary tr-view" data-id="${r.id}" style="padding:2px 8px;font-size:.78rem">View</button>
        ${_canVoid && r.status !== 'voided' ? `<button class="btn btn-secondary tr-void" data-id="${r.id}" data-no="${escAttr(r.trf_no)}" style="padding:2px 8px;font-size:.78rem;color:#DC2626">Void</button>` : ''}
      </td>
    </tr>
    <tr id="tr-det-${r.id}" hidden><td colspan="8" style="background:var(--bg);padding:8px 16px"></td></tr>`).join('');

  body.querySelectorAll<HTMLElement>('.tr-view').forEach(b => b.addEventListener('click', async () => {
    const id = Number(b.dataset['id']);
    const row = q<HTMLElement>(el, `#tr-det-${id}`);
    if (!row.hidden) { row.hidden = true; return; }
    const cell = row.firstElementChild as HTMLElement;
    cell.textContent = 'Loading…'; row.hidden = false;
    try {
      const lines = await transferLines(id);
      cell.innerHTML = `<table class="data-table"><thead><tr><th>Item</th><th style="text-align:right">Qty</th><th>Batch</th><th>Expiry</th></tr></thead><tbody>
        ${lines.map(l => `<tr><td>${escHtml(l.item_name)} <span style="color:var(--muted);font-size:.78rem">(${escHtml(l.item_code)})</span></td>
          <td style="text-align:right;font-family:monospace">${qtyTxt(Number(l.qty))} ${escHtml(l.unit ?? '')}</td>
          <td>${escHtml(l.batch_no ?? '')}</td><td>${escHtml(l.expiry_date ?? '')}</td></tr>`).join('')}</tbody></table>`;
    } catch (e) { cell.textContent = e instanceof Error ? e.message : 'Load failed'; }
  }));

  body.querySelectorAll<HTMLElement>('.tr-void').forEach(b => b.addEventListener('click', async () => {
    const ok = await confirmDialog(`Void transfer ${escHtml(b.dataset['no'] ?? '')}? The stock goes back to the From location.`, 'Void transfer');
    if (!ok) return;
    try {
      await transferVoid(Number(b.dataset['id']));
      showAlert(el, `Transfer <strong>${escHtml(b.dataset['no'] ?? '')}</strong> voided.`, 'success');
      await loadList(el);
    } catch (e) {
      showAlert(el, escHtml(e instanceof Error ? e.message : 'Void failed'), 'error');
    }
  }));
}

function showErr(err: HTMLElement, msg: string): void { err.textContent = msg; err.hidden = false; }

function showAlert(el: HTMLElement, html: string, type: 'error' | 'success'): void {
  const a = el.querySelector<HTMLElement>('#tr-alert');
  if (!a) return;
  const st = type === 'success'
    ? { bg: '#ECFDF5', color: '#065F46', border: '#A7F3D0' }
    : { bg: '#FEF2F2', color: '#991B1B', border: '#FECACA' };
  a.innerHTML = html;
  a.style.background = st.bg; a.style.color = st.color; a.style.borderColor = st.border;
  a.hidden = false;
  if (type === 'success') setTimeout(() => { a.hidden = true; }, 5000);
}
