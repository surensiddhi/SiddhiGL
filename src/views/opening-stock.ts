/**
 * opening-stock.ts — Opening Stock: how much of each item the business had
 * on the day it started using SiddhiGL. Entered once, during setup.
 *
 * Built for staff who are not technical (same pattern as Stock Adjustment:
 * a small entry form above, the list of what was entered below).
 *
 * What it does and does not do:
 *   - It writes the stock ledger only (item_trans, trans_type 'OPEN'), so
 *     Stock Balance and the Near-Expiry Report start from the right count.
 *   - It posts NO ledger entry. The VALUE of opening stock goes into the
 *     opening Journal Voucher (Dr Inventory). Posting here as well would count
 *     it twice. The total at the foot of the list is there to be compared with
 *     that Inventory figure.
 *
 * Rules (enforced in the database, mirrored here only for a friendlier UI):
 *   - Quantity-tracked items only. Hash / bucket items have no stock count.
 *   - One line per item, or one line per batch when batches are used.
 *   - A line cannot be edited. To correct it: Remove, then add it again.
 *   - Remove is refused once the item has a bill or any other stock movement.
 *
 * Everyone can view. Adding and removing is manager and above (checked again
 * in open_stock_save / open_stock_remove).
 *
 * RPCs: open_stock_list, open_stock_save, open_stock_remove, lk_items
 */

import { rpc } from '../lib/rpc';
import { ctx, roleLevel, getSession } from '../lib/session';
import { lookupData } from '../services/lookup';
import { todayIso, toBS, fmt, escHtml, escAttr, q } from '../lib/ui-helpers';
import { openImportWizard } from '../lib/import-wizard';
import { openingStockImportConfig } from '../import-configs/opening-stock';

interface OpenRow {
  id:          number;
  item_code:   string;
  item_name:   string;
  unit:        string | null;
  open_date:   string;
  qty:         number;
  rate:        number;
  value:       number;
  batch_no:    string | null;
  expiry_date: string | null;
  created_by:  string | null;
  can_remove:  boolean;
}

let _canEdit = false;
let _selectedItem: { code: string; name: string } | null = null;
let _rows: OpenRow[] = [];

export async function init(el: HTMLElement): Promise<void> {
  const s = getSession();
  _canEdit = !!s && roleLevel(s) >= 3; // manager+, matches open_stock_save's server-side check
  _selectedItem = null;
  _rows = [];

  el.innerHTML = `
    <div class="page-header">
      <span class="page-title">Opening Stock</span>
      ${_canEdit ? `<button id="os-import" class="btn btn-secondary">Import Opening Stock</button>` : ''}
    </div>

    <div class="card" style="padding:14px 18px;margin-bottom:16px;font-size:.875rem;line-height:1.55">
      Enter how much of each item you had <strong>on the day you started using SiddhiGL</strong>.
      Do this once, before the first bill.<br/>
      <span style="color:var(--muted)">
        This sets the stock count only. It does not change the accounts: the value of your stock
        goes in the opening Journal Voucher, on the Inventory account.
      </span>
    </div>

    <div id="os-alert" hidden style="padding:10px 16px;border-radius:6px;margin-bottom:14px;
      font-size:.85rem;border:1px solid transparent"></div>

    ${_canEdit ? `
    <div class="card" style="padding:20px 24px;margin-bottom:20px">
      <h3 style="margin:0 0 16px">Add opening stock</h3>
      <form id="os-form">
        <div class="form-grid" style="margin-bottom:14px">
          <div class="field" style="position:relative">
            <label>Item <span style="color:red">*</span></label>
            <input id="os-item-in" type="text" placeholder="Type item name or code, then select from the list" autocomplete="off" />
            <div id="os-item-drop" hidden style="position:absolute;top:100%;left:0;right:0;z-index:200;
              background:var(--surface);border:1px solid var(--border);border-radius:5px;
              box-shadow:0 4px 14px rgba(0,0,0,.14);max-height:200px;overflow-y:auto"></div>
            <div id="os-item-name" style="font-size:.72rem;color:var(--muted);margin-top:3px;min-height:14px"></div>
          </div>
          <div class="field">
            <label>Opening date <span style="color:red">*</span></label>
            <input id="os-date" type="date" value="${todayIso()}" />
            <div id="os-date-bs" style="font-size:.72rem;color:var(--muted);margin-top:3px;min-height:14px"></div>
          </div>
        </div>

        <div class="form-grid" style="margin-bottom:6px">
          <div class="field">
            <label>Quantity <span style="color:red">*</span></label>
            <input id="os-qty" type="number" min="0.01" step="0.01" placeholder="0" style="text-align:right;font-family:monospace" />
          </div>
          <div class="field">
            <label>Cost of one <span style="color:red">*</span></label>
            <input id="os-rate" type="number" min="0" step="0.01" placeholder="0.00" style="text-align:right;font-family:monospace" />
            <div style="font-size:.72rem;color:var(--muted);margin-top:3px">What one unit cost you, not the selling price.</div>
          </div>
        </div>
        <div id="os-value" style="font-size:.85rem;font-family:monospace;margin-bottom:14px;min-height:18px;color:var(--muted)"></div>

        <div class="form-grid" style="margin-bottom:16px">
          <div class="field">
            <label>Batch no</label>
            <input id="os-batch" type="text" maxlength="40" placeholder="optional" />
          </div>
          <div class="field">
            <label>Expiry date</label>
            <input id="os-expiry" type="date" data-ad-only />
            <div style="font-size:.72rem;color:var(--muted);margin-top:3px">Optional. Only for goods that expire.</div>
          </div>
        </div>

        <div id="os-form-err" hidden style="color:#DC2626;font-size:.8rem;margin-bottom:12px;padding:6px 8px;background:#FEF2F2;border-radius:5px"></div>
        <button type="submit" id="os-save" class="btn btn-primary">Add</button>
      </form>
    </div>` : ''}

    <div class="card" style="padding:20px 24px">
      <h3 style="margin:0 0 16px">Opening stock entered</h3>
      <div style="overflow-x:auto">
        <table class="data-table" style="min-width:760px">
          <thead>
            <tr>
              <th>Item</th>
              <th>Opening date</th>
              <th style="text-align:right">Quantity</th>
              <th style="text-align:right">Cost of one</th>
              <th style="text-align:right">Value</th>
              <th>Batch</th>
              <th>Expiry</th>
              ${_canEdit ? `<th style="text-align:right;padding-right:12px">Actions</th>` : ''}
            </tr>
          </thead>
          <tbody id="os-body"><tr><td colspan="8" class="loading-msg">Loading…</td></tr></tbody>
          <tfoot id="os-foot"></tfoot>
        </table>
      </div>
      <div id="os-total-note" hidden style="font-size:.8rem;color:var(--muted);margin-top:10px">
        The total value should equal the Inventory figure in your opening Journal Voucher.
      </div>
    </div>
  `;

  if (_canEdit) {
    wireItemTypeahead(el);
    q(el, '#os-form').addEventListener('submit', (e) => handleSave(e, el));
    q(el, '#os-qty').addEventListener('input',  () => showValue(el));
    q(el, '#os-rate').addEventListener('input', () => showValue(el));
    const dateIn = q<HTMLInputElement>(el, '#os-date');
    const showBs = () => { q<HTMLElement>(el, '#os-date-bs').textContent = dateIn.value ? `Nepali date: ${toBS(dateIn.value)}` : ''; };
    dateIn.addEventListener('change', showBs);
    showBs();
    q(el, '#os-import').addEventListener('click', () => {
      const d = dateIn.value;
      if (!d) { showAlert(el, 'Set the Opening date first. Every line in the file gets that date.', 'error'); return; }
      openImportWizard(openingStockImportConfig(d), () => loadList(el));
    });
  }

  await loadList(el, /*firstLoad*/ true);
}

/** "Value: 100 × 18.50 = 1,850.00" under the two number boxes, as they are typed. */
function showValue(el: HTMLElement): void {
  const qty  = Number(q<HTMLInputElement>(el, '#os-qty').value);
  const rate = Number(q<HTMLInputElement>(el, '#os-rate').value);
  const out  = q<HTMLElement>(el, '#os-value');
  out.textContent = qty > 0 && rate >= 0 && q<HTMLInputElement>(el, '#os-rate').value !== ''
    ? `Value: ${qty} × ${fmt(rate)} = ${fmt(Math.round(qty * rate * 100) / 100)}`
    : '';
}

function wireItemTypeahead(el: HTMLElement): void {
  const input = q<HTMLInputElement>(el, '#os-item-in');
  const drop  = q<HTMLElement>(el, '#os-item-drop');
  const nameEl= q<HTMLElement>(el, '#os-item-name');
  let timer: ReturnType<typeof setTimeout>;

  const search = async (term: string) => {
    try {
      const res = await lookupData('items', term);
      // Only quantity-tracked items have a stock count to open with.
      const rows = res.rows.filter(r => (r.row?.['tracking_mode'] ?? 'QTY') === 'QTY');
      if (!rows.length) {
        if (term.length >= 2 && res.rows.length) {
          drop.innerHTML = `<div style="padding:8px 10px;font-size:.8rem;color:var(--muted)">
            Found, but not quantity tracked. Change its Tracking in Item Master first.</div>`;
          drop.hidden = false;
        } else {
          drop.hidden = true;
        }
        return;
      }
      drop.innerHTML = rows.map(r => `
        <div class="os-idi" data-v="${escAttr(r.value)}" data-l="${escAttr(r.label)}"
          style="padding:6px 10px;cursor:pointer;font-size:.82rem;border-bottom:1px solid var(--border);
                 display:flex;gap:8px;align-items:center">
          <span style="font-family:monospace;font-weight:600;flex-shrink:0">${escHtml(r.value)}</span>
          <span style="color:var(--muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escHtml(r.label)}</span>
        </div>`).join('');
      drop.hidden = false;
      drop.querySelectorAll<HTMLElement>('.os-idi').forEach(item => {
        item.addEventListener('mouseenter', () => item.style.background = 'var(--border)');
        item.addEventListener('mouseleave', () => item.style.background = '');
        item.addEventListener('mousedown', () => {
          const code = item.dataset['v']!, name = item.dataset['l']!;
          input.value = code; nameEl.textContent = name;
          _selectedItem = { code, name };
          drop.hidden = true;
        });
      });
    } catch { drop.hidden = true; }
  };

  input.addEventListener('input', () => {
    _selectedItem = null; nameEl.textContent = '';
    clearTimeout(timer); timer = setTimeout(() => search(input.value.trim()), 250);
  });
  input.addEventListener('focus', () => search(input.value.trim()));
  input.addEventListener('blur',  () => { setTimeout(() => { drop.hidden = true; }, 200); });
}

async function handleSave(e: Event, el: HTMLElement): Promise<void> {
  e.preventDefault();
  const itemIn  = q<HTMLInputElement>(el, '#os-item-in');
  const dateIn  = q<HTMLInputElement>(el, '#os-date');
  const qtyIn   = q<HTMLInputElement>(el, '#os-qty');
  const rateIn  = q<HTMLInputElement>(el, '#os-rate');
  const batchIn = q<HTMLInputElement>(el, '#os-batch');
  const expIn   = q<HTMLInputElement>(el, '#os-expiry');
  const errEl   = q<HTMLElement>(el, '#os-form-err');
  const saveBtn = q<HTMLButtonElement>(el, '#os-save');

  const fail = (msg: string) => { errEl.textContent = msg; errEl.hidden = false; };
  errEl.hidden = true;

  const itemCode = _selectedItem?.code || itemIn.value.trim();
  if (!itemCode)      return fail('Please select an item.');
  if (!dateIn.value)  return fail('Please set the opening date.');
  if (!qtyIn.value || Number(qtyIn.value) <= 0) return fail('Quantity must be greater than zero.');
  if (rateIn.value === '' || Number(rateIn.value) < 0) return fail('Type what one unit cost you. Type 0 only if it cost nothing.');

  saveBtn.disabled = true; saveBtn.textContent = 'Adding…';
  try {
    await rpc<number>('open_stock_save', {
      ...ctx(),
      p_item_code:   itemCode,
      p_open_date:   dateIn.value,
      p_qty:         Number(qtyIn.value),
      p_rate:        Number(rateIn.value),
      p_batch_no:    batchIn.value.trim() || null,
      p_expiry_date: expIn.value || null,
    });
    showAlert(el, `Added opening stock for <strong>${escHtml(_selectedItem?.name ?? itemCode)}</strong>`, 'success');
    // Keep the date (every line uses the same one); clear the rest for the next item.
    itemIn.value = ''; qtyIn.value = ''; rateIn.value = ''; batchIn.value = ''; expIn.value = '';
    q<HTMLElement>(el, '#os-item-name').textContent = '';
    q<HTMLElement>(el, '#os-value').textContent = '';
    _selectedItem = null;
    await loadList(el);
    itemIn.focus();
  } catch (err) {
    fail(err instanceof Error ? err.message : 'Could not add the line');
  } finally {
    saveBtn.disabled = false; saveBtn.textContent = 'Add';
  }
}

async function handleRemove(el: HTMLElement, id: number): Promise<void> {
  const row = _rows.find(r => r.id === id);
  if (!row) return;
  const what = `${row.item_name} (${row.item_code})${row.batch_no ? `, batch ${row.batch_no}` : ''}`;
  if (!confirm(`Remove the opening stock of ${what}?\nYou can add it again afterwards.`)) return;
  try {
    await rpc('open_stock_remove', { ...ctx(), p_id: id });
    showAlert(el, `Removed opening stock for <strong>${escHtml(row.item_name)}</strong>`, 'success');
    await loadList(el);
  } catch (err) {
    showAlert(el, escHtml(err instanceof Error ? err.message : 'Could not remove the line'), 'error');
  }
}

async function loadList(el: HTMLElement, firstLoad = false): Promise<void> {
  const body = q<HTMLElement>(el, '#os-body');
  const foot = q<HTMLElement>(el, '#os-foot');
  const note = q<HTMLElement>(el, '#os-total-note');
  const cols = _canEdit ? 8 : 7;
  try {
    const rows = await rpc<OpenRow[]>('open_stock_list', { ...ctx() });
    _rows = (Array.isArray(rows) ? rows : []).map(r => ({
      ...r, qty: Number(r.qty), rate: Number(r.rate), value: Number(r.value),
    }));

    // Every line normally shares one opening date: start the box on the one already in use.
    if (firstLoad && _canEdit && _rows.length) {
      const dateIn = q<HTMLInputElement>(el, '#os-date');
      dateIn.value = _rows[0]!.open_date;
      dateIn.dispatchEvent(new Event('change'));
    }

    if (!_rows.length) {
      body.innerHTML = `<tr><td colspan="${cols}" class="loading-msg">No opening stock entered yet</td></tr>`;
      foot.innerHTML = ''; note.hidden = true;
      return;
    }

    body.innerHTML = _rows.map(r => `
      <tr>
        <td>${escHtml(r.item_name)} <span style="color:var(--muted);font-size:.78rem">(${escHtml(r.item_code)})</span></td>
        <td style="font-size:.85rem">${escHtml(r.open_date)}<div style="font-size:.7rem;color:var(--muted)">${toBS(r.open_date)}</div></td>
        <td style="text-align:right;font-family:monospace">${r.qty}${r.unit ? ` <span style="color:var(--muted);font-size:.75rem">${escHtml(r.unit)}</span>` : ''}</td>
        <td style="text-align:right;font-family:monospace">${fmt(r.rate)}</td>
        <td style="text-align:right;font-family:monospace;font-weight:700">${fmt(r.value)}</td>
        <td style="font-size:.85rem">${escHtml(r.batch_no ?? '—')}</td>
        <td style="font-size:.85rem">${escHtml(r.expiry_date ?? '—')}</td>
        ${_canEdit ? `
        <td style="text-align:right;white-space:nowrap;padding-right:8px">
          ${r.can_remove
            ? `<button class="os-remove btn btn-secondary" data-id="${r.id}" style="font-size:.75rem;padding:3px 8px">Remove</button>`
            : `<span style="font-size:.72rem;color:var(--muted)" title="This item already has bills or other stock movements">in use</span>`}
        </td>` : ''}
      </tr>
    `).join('');

    const total = _rows.reduce((s, r) => s + r.value, 0);
    foot.innerHTML = `
      <tr style="border-top:2px solid var(--border);background:var(--bg);font-weight:700">
        <td colspan="4" style="padding:6px 8px;font-size:.85rem;color:var(--muted)">Total value (${_rows.length} line${_rows.length === 1 ? '' : 's'})</td>
        <td style="text-align:right;font-family:monospace;padding:6px 8px">${fmt(Math.round(total * 100) / 100)}</td>
        <td colspan="${cols - 5}"></td>
      </tr>`;
    note.hidden = false;

    body.querySelectorAll<HTMLElement>('.os-remove').forEach(btn =>
      btn.addEventListener('click', () => handleRemove(el, Number(btn.dataset['id']))));
  } catch (err) {
    body.innerHTML = `<tr><td colspan="${cols}" class="loading-msg">Load failed: ${escHtml(err instanceof Error ? err.message : String(err))}</td></tr>`;
    foot.innerHTML = ''; note.hidden = true;
  }
}

function showAlert(el: HTMLElement, html: string, type: 'error' | 'success'): void {
  const a = el.querySelector<HTMLElement>('#os-alert');
  if (!a) return;
  const styles = {
    error:   { bg: '#FEF2F2', color: '#991B1B', border: '#FECACA' },
    success: { bg: '#ECFDF5', color: '#065F46', border: '#A7F3D0' },
  };
  const s = styles[type];
  a.innerHTML = html;
  a.style.background = s.bg; a.style.color = s.color; a.style.borderColor = s.border;
  a.hidden = false;
  setTimeout(() => { a.hidden = true; }, 4000);
}
