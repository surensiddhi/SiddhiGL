/**
 * price-list.ts — Price List: see prices, change them one item at a time, print them.
 *
 * Built for staff who are not technical:
 *   - The list is read-only. Nothing can be changed by accident.
 *   - "Change price" on an item opens a small form beside the list (the same
 *     pattern as HS Code and Item Group). One item at a time.
 *   - Every box in the form sits inside a sentence:
 *     "Buy 2 pkt or more: 22 each".
 *   - "+ Add quantity price" adds a line, "Remove" takes one away, and Save is
 *     inside the form, right under what was typed.
 *
 * Two kinds of price, both the price of ONE piece:
 *   - Price for 1        the item's own rate (item_master.default_rate) — the
 *                        same figure Item Master shows.
 *   - Quantity prices    a cheaper price each when more is bought:
 *                        1 pc @ 25, 2 or more @ 22, 6 or more @ 21.
 *                        Stored in item_price as qty = "this many or more",
 *                        price = price of each piece.
 *
 * Billing rule (in the database, _item_price_rate): the whole quantity gets the
 * price of the highest level it reaches. 5 pcs = 5 x 22 = 110; 6 pcs = 6 x 21.
 * (The first version of this screen stored a box total instead — "12 for 1000".
 * That was replaced on 7 Oct 2026: staff think in price-each, and typed it so.)
 *
 * Bulk change and the print options are kept out of the way behind their own
 * buttons. Bulk change saves at once, after a confirmation that says how many
 * items it will touch.
 *
 * Everyone can view, print and export. Changing prices is manager and above
 * (checked again in item_price_save).
 *
 * Price for 1 incl. VAT: shown on screen, in print and in Excel. Worked out
 * here from the company VAT rate (exempt items: same as the price). Not stored.
 *
 * RPCs: item_price_grid, item_price_save, item_group_list, get_company_config
 */

import { rpc } from '../lib/rpc';
import { ctx, roleLevel, getSession } from '../lib/session';
import { escHtml, escAttr, fmt, todayIso, toBS } from '../lib/ui-helpers';

interface Pack { qty: number; price: number }

interface GridRow {
  item_code:        string;
  item_name:        string;
  unit:             string | null;
  item_group_code:  string | null;
  item_group_name:  string | null;
  hs_code:          string | null;
  taxable:          boolean;
  price:            number;
  breaks:           Pack[] | null;
  total_count:      number;
}

/** What is being typed in the form. Text, exactly as typed, until Save. */
interface Draft {
  item:   GridRow;
  price:  string;
  packs:  { qty: string; price: string }[];
  orig:   string;   // signature when the form opened, to spot unsaved typing
}

interface CompanyInfo { company_name?: string; address?: string; pan_no?: string; phone?: string; vat_pct?: number }

/** Rows shown on screen at once. Print, Excel and Bulk change take everything. */
const SCREEN_LIMIT = 200;

const BOX = `border:1px solid var(--border);border-radius:5px;padding:7px 8px;font-size:.95rem;
  background:var(--surface);color:var(--text);text-align:right;font-family:monospace;box-sizing:border-box;`;

/** "1000.00" -> "1000", "83.50" -> "83.5": numbers shown the way a person types them. */
function plain(n: number | string | null | undefined): string {
  const v = Number(n);
  return n === null || n === undefined || n === '' || !isFinite(v) ? '' : String(v);
}

/** '' -> null (nothing typed), not a number -> NaN, otherwise the number. Commas are allowed. */
function num(s: string): number | null {
  const t = s.trim().replace(/,/g, '');
  if (t === '') return null;
  const v = Number(t);
  return isFinite(v) ? v : NaN;
}

function draftPacks(d: Draft): Pack[] {
  return d.packs
    .filter(p => p.qty.trim() !== '' || p.price.trim() !== '')
    .map(p => ({ qty: num(p.qty) as number, price: num(p.price) as number }))
    .sort((a, b) => a.qty - b.qty);
}

function signature(d: Draft): string {
  return JSON.stringify([num(d.price), draftPacks(d)]);
}

/** Empty string = the form is fine. Written for the person typing, not for a programmer. */
function draftError(d: Draft): string {
  const unit = d.item.unit || 'piece';
  const price = num(d.price);
  if (price === null) return `Type the price for 1 ${unit}. Use 0 if there is no price yet.`;
  if (isNaN(price) || price < 0) return `The price for 1 ${unit} must be a number, 0 or more.`;
  const seen = new Set<number>();
  for (const p of d.packs) {
    const q = num(p.qty), pr = num(p.price);
    if (q === null && pr === null) continue;   // an untouched empty line is ignored
    if (q === null) return 'One quantity price has no quantity. Type how many, or press Remove.';
    if (pr === null) return `Type the price each for ${plain(q)} or more, or press Remove.`;
    if (isNaN(q) || isNaN(pr)) return 'Quantity and price must be numbers.';
    if (q <= 1) return `The quantity must be more than 1. The price for 1 goes in the first box.`;
    if (pr < 0) return 'A price cannot be less than 0.';
    if (seen.has(q)) return `"${plain(q)} or more" is entered twice. Remove one of them.`;
    seen.add(q);
  }
  return '';
}

function packsText(r: GridRow): string {
  return (r.breaks ?? []).map(b => `${plain(b.qty)}+ @ ${fmt(Number(b.price))}`).join('   ·   ');
}

/** Price for 1 with VAT added (read-only, worked out here, never stored).
 *  Exempt items carry no VAT, so the figure is the same as the price. */
function withVat(r: GridRow, vatPct: number): number {
  const p = Number(r.price) || 0;
  return r.taxable === false ? p : Math.round(p * (100 + vatPct)) / 100;
}

export async function init(el: HTMLElement): Promise<void> {
  const s = getSession();
  const canEdit = !!s && roleLevel(s) >= 3;   // manager+, matches item_price_save

  let rows: GridRow[] = [];
  let total = 0;
  let term = '';
  let group = '';
  let draft: Draft | null = null;
  let busy = false;
  let vatPct = 13;                 // replaced by the company's own rate on load
  let company: CompanyInfo = {};

  el.innerHTML = `
    <div class="page-header">
      <span class="page-title">Price List</span>
      <div style="display:flex;gap:8px;align-items:center">
        ${canEdit ? `<button id="pl-bulk-btn" class="btn btn-secondary" style="font-size:.85rem">Bulk change</button>` : ''}
        <button id="pl-excel" class="btn btn-secondary" style="font-size:.85rem">Excel</button>
        <button id="pl-print-btn" class="btn btn-primary" style="font-size:.85rem">Print</button>
      </div>
    </div>

    <div class="toolbar" style="gap:8px;margin-bottom:10px;display:flex;align-items:center;flex-wrap:wrap">
      <input id="pl-search" type="text" placeholder="Search item code or name…"
        style="flex:1;min-width:180px;max-width:280px;border:1px solid var(--border);border-radius:5px;
               padding:5px 10px;font-size:.875rem;background:var(--surface);color:var(--text)" />
      <select id="pl-group" class="at-select"><option value="">All groups</option></select>
      <span id="pl-count" style="font-size:.8rem;color:var(--muted)"></span>
    </div>

    <div id="pl-print-bar" hidden style="display:flex;gap:14px;align-items:center;flex-wrap:wrap;margin-bottom:10px;padding:10px 12px;
                background:var(--surface);border:1px solid var(--border);border-radius:6px;font-size:.85rem">
      <strong>Print the price list</strong>
      <label style="display:flex;align-items:center;gap:5px;cursor:pointer">
        <input id="pl-opt-hs" type="checkbox" /> show HS code
      </label>
      <label style="display:flex;align-items:center;gap:5px;cursor:pointer">
        <input id="pl-opt-hide0" type="checkbox" checked /> leave out items with no price
      </label>
      <select id="pl-opt-vat" class="at-select" style="font-size:.85rem">
        <option value="Quantity prices are before VAT." selected>Note: Quantity prices are before VAT</option>
        <option value="">No VAT note</option>
      </select>
      <button id="pl-print" class="btn btn-primary" style="font-size:.85rem">Print now</button>
    </div>

    ${canEdit ? `
    <div id="pl-bulk-bar" hidden style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:10px;padding:10px 12px;
                background:var(--surface);border:1px solid var(--border);border-radius:6px;font-size:.85rem">
      <strong>Change all listed prices by</strong>
      <input id="pl-pct" type="text" inputmode="decimal" placeholder="5 or -3" style="${BOX}width:90px;padding:5px 7px;font-size:.85rem" />
      <span>%</span>
      <span style="margin-left:8px">round to</span>
      <select id="pl-round" class="at-select">
        <option value="0.01">0.01</option>
        <option value="1" selected>1 rupee</option>
        <option value="5">5 rupees</option>
        <option value="10">10 rupees</option>
      </select>
      <label style="display:flex;align-items:center;gap:5px;cursor:pointer;margin-left:8px">
        <input id="pl-pct-packs" type="checkbox" checked /> quantity prices too
      </label>
      <button id="pl-apply" class="btn btn-primary" style="font-size:.82rem">Change prices</button>
      <span style="color:var(--muted)">You will be asked to confirm first.</span>
    </div>` : ''}

    <div id="pl-msg" hidden style="padding:8px 12px;border-radius:6px;margin-bottom:10px;font-size:.875rem"></div>

    <div style="display:flex;gap:16px;align-items:flex-start;flex-wrap:wrap">

      <div style="flex:1;min-width:420px;overflow-x:auto">
        <table class="data-table" style="font-size:.9rem">
          <thead>
            <tr>
              <th>Item</th>
              <th style="width:60px">Unit</th>
              <th style="width:110px;text-align:right">Price for 1<div style="font-weight:400;font-size:.68rem;text-transform:none">before VAT</div></th>
              <th style="width:110px;text-align:right">Price for 1<div style="font-weight:400;font-size:.68rem;text-transform:none">incl. VAT</div></th>
              <th>Quantity prices</th>
              ${canEdit ? `<th style="width:120px"></th>` : ''}
            </tr>
          </thead>
          <tbody id="pl-body"><tr><td colspan="6" class="loading-msg">Loading…</td></tr></tbody>
        </table>
      </div>

      <div id="pl-panel" hidden style="
        width:420px;max-width:100%;flex-shrink:0;background:var(--surface);
        border:1px solid var(--border);border-radius:8px;padding:20px;position:sticky;top:0">
        <div style="display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:14px;gap:8px">
          <div>
            <strong id="pl-p-name" style="font-size:1.05rem"></strong>
            <div id="pl-p-code" style="font-size:.78rem;color:var(--muted);font-family:monospace"></div>
          </div>
          <button id="pl-p-close" type="button" title="Close" style="background:none;border:none;cursor:pointer;font-size:1.4rem;color:var(--muted);line-height:1">&times;</button>
        </div>

        <form id="pl-form" autocomplete="off">
          <label for="pl-p-price" id="pl-p-price-lbl" style="display:block;font-weight:700;font-size:.9rem;margin-bottom:5px"></label>
          <input id="pl-p-price" type="text" inputmode="decimal" style="${BOX}width:150px;font-size:1.1rem" />

          <div style="font-weight:700;font-size:.9rem;margin:18px 0 2px">Quantity prices</div>
          <div id="pl-p-help" style="font-size:.78rem;color:var(--muted);margin-bottom:8px"></div>
          <div id="pl-p-packs"></div>
          <button type="button" id="pl-p-add" class="btn btn-secondary" style="font-size:.85rem;margin-top:4px">+ Add quantity price</button>

          <div id="pl-p-err" hidden style="color:#DC2626;font-size:.85rem;margin-top:14px;padding:8px 10px;background:#FEF2F2;border-radius:5px"></div>

          <div style="display:flex;gap:8px;margin-top:18px">
            <button type="button" id="pl-p-cancel" class="btn btn-secondary" style="flex:1;justify-content:center;text-align:center">Cancel</button>
            <button type="submit" id="pl-p-save" class="btn btn-primary" style="flex:1;justify-content:center;text-align:center">Save</button>
          </div>
        </form>
      </div>

    </div>
  `;

  const $ = <T extends HTMLElement>(sel: string) => el.querySelector<T>(sel)!;
  const body     = $<HTMLElement>('#pl-body');
  const countEl  = $<HTMLElement>('#pl-count');
  const searchEl = $<HTMLInputElement>('#pl-search');
  const groupEl  = $<HTMLSelectElement>('#pl-group');
  const panel    = $<HTMLElement>('#pl-panel');
  const packsEl  = $<HTMLElement>('#pl-p-packs');
  const priceIn  = $<HTMLInputElement>('#pl-p-price');
  const errEl    = $<HTMLElement>('#pl-p-err');
  const saveBtn  = $<HTMLButtonElement>('#pl-p-save');
  const printBar = $<HTMLElement>('#pl-print-bar');
  const bulkBar  = el.querySelector<HTMLElement>('#pl-bulk-bar');
  const cols     = canEdit ? 6 : 5;

  // The bars carry display:flex inline, which would beat the hidden attribute.
  const showBar = (bar: HTMLElement | null, on: boolean) => { if (bar) { bar.hidden = !on; bar.style.display = on ? 'flex' : 'none'; } };
  showBar(printBar, false); showBar(bulkBar, false);

  // ── list ───────────────────────────────────────────────────────────────────

  function renderList(): void {
    if (!rows.length) {
      body.innerHTML = `<tr><td colspan="${cols}" class="loading-msg">${term || group ? 'No items match' : 'No items yet. Add items in Item Master first.'}</td></tr>`;
    } else {
      body.innerHTML = rows.map((r, i) => {
        const packs = packsText(r);
        const open = draft?.item.item_code === r.item_code;
        return `
        <tr data-i="${i}" style="${canEdit ? 'cursor:pointer;' : ''}${open ? 'box-shadow:inset 3px 0 0 var(--amber);background:color-mix(in srgb, var(--amber) 8%, transparent)' : ''}">
          <td>
            <span style="font-family:monospace;font-weight:600;font-size:.85rem">${escHtml(r.item_code)}</span>
            <span style="margin-left:6px">${escHtml(r.item_name)}</span>
            <div style="font-size:.7rem;color:var(--muted)">${escHtml([r.item_group_name ?? '', r.hs_code ? `HS ${r.hs_code}` : ''].filter(Boolean).join('  ·  '))}</div>
          </td>
          <td style="color:var(--muted)">${escHtml(r.unit ?? '')}</td>
          <td style="text-align:right;font-family:monospace;font-weight:700">${Number(r.price) > 0 ? fmt(Number(r.price)) : `<span style="color:var(--muted);font-weight:400">no price</span>`}</td>
          <td style="text-align:right;font-family:monospace">${Number(r.price) > 0 ? fmt(withVat(r, vatPct)) + (r.taxable === false ? `<div style="font-size:.68rem;color:#B45309;font-family:inherit">* no VAT</div>` : '') : ''}</td>
          <td style="font-family:monospace;font-size:.85rem">${packs ? escHtml(packs) : `<span style="color:var(--muted)">none</span>`}</td>
          ${canEdit ? `<td style="text-align:right;padding-right:8px">
            <button type="button" class="pl-edit btn btn-secondary" style="font-size:.78rem;padding:4px 10px">Change price</button></td>` : ''}
        </tr>`;
      }).join('');
    }
    countEl.textContent = total > rows.length
      ? `Showing ${rows.length} of ${total} items. Search or pick a group to see the others.`
      : `${rows.length} item${rows.length === 1 ? '' : 's'}`;
  }

  function fetchGrid(limit: number | null): Promise<GridRow[]> {
    return rpc<GridRow[]>('item_price_grid', {
      ...ctx(), p_term: term || null, p_group: group || null, p_limit: limit,
    }).then(d => Array.isArray(d) ? d : []);
  }

  async function load(): Promise<void> {
    try {
      const data = await fetchGrid(SCREEN_LIMIT);
      rows  = data;
      total = data.length ? Number(data[0]!.total_count) || data.length : 0;
      renderList();
    } catch (err) {
      body.innerHTML = `<tr><td colspan="${cols}" class="error-msg">Load failed: ${escHtml(err instanceof Error ? err.message : String(err))}</td></tr>`;
    }
  }

  // A click anywhere on the row opens the form, not only the button.
  body.addEventListener('click', e => {
    if (!canEdit) return;
    const tr = (e.target as HTMLElement).closest<HTMLElement>('tr[data-i]');
    const r = tr ? rows[Number(tr.dataset['i'])] : undefined;
    if (r) openPanel(r);
  });

  // ── form ───────────────────────────────────────────────────────────────────

  /** Asks before throwing away typing that was not saved. true = go ahead. */
  function okToLeave(): boolean {
    if (!draft || signature(draft) === draft.orig) return true;
    return confirm(`The new price for "${draft.item.item_name}" is not saved. Leave without saving?`);
  }

  function openPanel(r: GridRow): void {
    if (draft?.item.item_code === r.item_code) { priceIn.focus(); return; }
    if (!okToLeave()) return;
    const unit = r.unit || 'piece';
    draft = {
      item: r,
      price: plain(r.price),
      packs: (r.breaks ?? []).map(b => ({ qty: plain(b.qty), price: plain(b.price) })),
      orig: '',
    };
    draft.orig = signature(draft);

    $<HTMLElement>('#pl-p-name').textContent = r.item_name;
    $<HTMLElement>('#pl-p-code').textContent = r.item_code;
    $<HTMLElement>('#pl-p-price-lbl').textContent = `Price for 1 ${unit}`;
    $<HTMLElement>('#pl-p-help').textContent =
      `Only if buying more makes each ${unit} cheaper. Example: 2 or more at 22 each — type 2 and 22.`;
    priceIn.value = draft.price;
    errEl.hidden = true;
    renderPacks();
    panel.hidden = false;
    renderList();
    priceIn.focus(); priceIn.select();
  }

  function closePanel(): void {
    draft = null;
    panel.hidden = true;
    renderList();
  }

  function eachText(p: { qty: string; price: string }): { text: string; warn: boolean } {
    const q = num(p.qty), pr = num(p.price), single = draft ? num(draft.price) : null;
    if (q === null || pr === null || isNaN(q) || isNaN(pr) || q <= 0) return { text: '', warn: false };
    const warn = single !== null && !isNaN(single) && single > 0 && pr > single;
    const unit = draft?.item.unit || 'pcs';
    return {
      text: warn ? `This is more than the price for 1 (${fmt(single as number)}).`
                 : `So ${plain(q)} ${unit} = ${fmt(q * pr)}`,
      warn,
    };
  }

  function renderPacks(): void {
    if (!draft) return;
    const unit = draft.item.unit || 'pieces';
    packsEl.innerHTML = draft.packs.length
      ? draft.packs.map((p, j) => {
          const e = eachText(p);
          return `
          <div class="pl-pack" data-j="${j}" style="margin-bottom:10px;padding:10px;border:1px solid var(--border);border-radius:6px;background:var(--bg)">
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:.9rem">
              <span>Buy</span>
              <input class="pl-q" data-j="${j}" type="text" inputmode="decimal" value="${escAttr(p.qty)}"
                aria-label="Buy this many or more" style="${BOX}width:60px" />
              <span>${escHtml(unit)} or more:</span>
              <input class="pl-p" data-j="${j}" type="text" inputmode="decimal" value="${escAttr(p.price)}"
                aria-label="Price of each one" style="${BOX}width:92px" />
              <span>each</span>
            </div>
            <div style="display:flex;justify-content:space-between;align-items:center;margin-top:6px">
              <span class="pl-each" style="font-size:.78rem;color:${e.warn ? '#D97706' : 'var(--muted)'}">${escHtml(e.text)}</span>
              <button type="button" class="pl-remove" data-j="${j}"
                style="background:none;border:none;cursor:pointer;color:#DC2626;font-size:.82rem;text-decoration:underline;padding:0">Remove</button>
            </div>
          </div>`;
        }).join('')
      : `<div style="font-size:.85rem;color:var(--muted);margin-bottom:8px">No quantity prices for this item.</div>`;
  }

  function refreshEach(): void {
    if (!draft) return;
    packsEl.querySelectorAll<HTMLElement>('.pl-pack').forEach(box => {
      const p = draft!.packs[Number(box.dataset['j'])]; if (!p) return;
      const e = eachText(p);
      const eachEl = box.querySelector<HTMLElement>('.pl-each')!;
      eachEl.textContent = e.text;
      eachEl.style.color = e.warn ? '#D97706' : 'var(--muted)';
    });
  }

  priceIn.addEventListener('input', () => { if (draft) { draft.price = priceIn.value; errEl.hidden = true; refreshEach(); } });

  packsEl.addEventListener('input', e => {
    const t = e.target as HTMLInputElement;
    const p = draft?.packs[Number(t.dataset['j'])]; if (!p) return;
    if (t.classList.contains('pl-q')) p.qty = t.value; else if (t.classList.contains('pl-p')) p.price = t.value;
    errEl.hidden = true;
    refreshEach();
  });

  packsEl.addEventListener('click', e => {
    const t = (e.target as HTMLElement).closest<HTMLElement>('.pl-remove');
    if (!t || !draft) return;
    draft.packs.splice(Number(t.dataset['j']), 1);
    errEl.hidden = true;
    renderPacks();
  });

  $('#pl-p-add').addEventListener('click', () => {
    if (!draft) return;
    draft.packs.push({ qty: '', price: '' });
    renderPacks();
    packsEl.querySelector<HTMLInputElement>(`.pl-q[data-j="${draft.packs.length - 1}"]`)?.focus();
  });

  $('#pl-p-close').addEventListener('click',  () => { if (okToLeave()) closePanel(); });
  $('#pl-p-cancel').addEventListener('click', () => { if (okToLeave()) closePanel(); });

  $('#pl-form').addEventListener('submit', async e => {
    e.preventDefault();
    if (!draft || busy) return;
    const err = draftError(draft);
    if (err) { errEl.textContent = err; errEl.hidden = false; return; }
    if (signature(draft) === draft.orig) { closePanel(); showMsg('Nothing was changed.', 'success'); return; }

    busy = true; saveBtn.disabled = true; saveBtn.textContent = 'Saving…';
    const name = draft.item.item_name;
    try {
      await rpc<number>('item_price_save', {
        ...ctx(),
        p_rows: [{ item_code: draft.item.item_code, price: num(draft.price), breaks: draftPacks(draft) }],
      });
      draft = null;
      panel.hidden = true;
      await load();
      showMsg(`Saved the price of ${name}.`, 'success');
    } catch (ex) {
      errEl.textContent = `Not saved: ${ex instanceof Error ? ex.message : ex}`;
      errEl.hidden = false;
    } finally {
      busy = false; saveBtn.disabled = false; saveBtn.textContent = 'Save';
    }
  });

  // ── search / group ─────────────────────────────────────────────────────────

  let searchTimer: ReturnType<typeof setTimeout>;
  searchEl.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => { term = searchEl.value.trim(); void load(); }, 300);
  });
  groupEl.addEventListener('change', () => { group = groupEl.value; void load(); });

  // ── bulk change (saves at once, after a confirmation) ──────────────────────

  $('#pl-print-btn').addEventListener('click', () => { showBar(bulkBar, false); showBar(printBar, printBar.hidden); });
  el.querySelector('#pl-bulk-btn')?.addEventListener('click', () => { showBar(printBar, false); showBar(bulkBar, !!bulkBar?.hidden); });

  el.querySelector('#pl-apply')?.addEventListener('click', async () => {
    if (busy) return;
    if (!okToLeave()) return;
    const pct   = num($<HTMLInputElement>('#pl-pct').value);
    const step  = Number($<HTMLSelectElement>('#pl-round').value) || 0.01;
    const packs = $<HTMLInputElement>('#pl-pct-packs').checked;
    if (pct === null || isNaN(pct) || pct === 0) { showMsg('Type the percentage first, for example 5 or -3.', 'error'); return; }
    if (pct <= -100) { showMsg('The change cannot be -100% or lower.', 'error'); return; }

    const bump = (v: number): number => {
      if (!v) return v;
      // toFixed first: 105 * 1.05 is 110.25000000000001 in binary arithmetic.
      const raised = Number((v * (1 + pct / 100)).toFixed(6));
      return Number((Math.round(raised / step) * step).toFixed(2));
    };

    busy = true;
    try {
      const all = await fetchGrid(null);   // every item in the current search and group, not only the 200 on screen
      const changes = all.map(r => {
        const price  = bump(Number(r.price));
        const breaks = (r.breaks ?? []).map(b => ({ qty: Number(b.qty), price: packs ? bump(Number(b.price)) : Number(b.price) }));
        const same = price === Number(r.price) && breaks.every((b, k) => b.price === Number(r.breaks![k]!.price));
        return same ? null : { item_code: r.item_code, price, breaks };
      }).filter((c): c is { item_code: string; price: number; breaks: Pack[] } => c !== null);

      if (!changes.length) { showMsg('No price would change. Items with no price are left alone.', 'error'); return; }
      const scope = [group ? groupEl.selectedOptions[0]?.textContent ?? '' : '', term ? `matching "${term}"` : ''].filter(Boolean).join(', ');
      const sign = pct > 0 ? 'Raise' : 'Lower';
      if (!confirm(`${sign} the price of ${changes.length} item${changes.length === 1 ? '' : 's'}${scope ? ` (${scope})` : ''} by ${plain(Math.abs(pct))}%?\n\nThe new prices are saved straight away.`)) return;

      const n = await rpc<number>('item_price_save', { ...ctx(), p_rows: changes });
      closePanel();
      await load();
      showBar(bulkBar, false);
      $<HTMLInputElement>('#pl-pct').value = '';
      showMsg(`Done. ${Number(n) || 0} price${Number(n) === 1 ? '' : 's'} changed on ${changes.length} item${changes.length === 1 ? '' : 's'}.`, 'success');
    } catch (ex) {
      showMsg(`Nothing was changed: ${ex instanceof Error ? ex.message : ex}`, 'error');
    } finally {
      busy = false;
    }
  });

  // ── print / excel (saved prices, whole search and group, no row limit) ─────

  async function rowsForOutput(): Promise<GridRow[] | null> {
    try {
      const data = await fetchGrid(null);
      if (!data.length) { showMsg('There are no items to show.', 'error'); return null; }
      return data;
    } catch (err) {
      showMsg(`Could not load the price list: ${err instanceof Error ? err.message : err}`, 'error');
      return null;
    }
  }

  $('#pl-print').addEventListener('click', async () => {
    // Open the window first, inside the click, or the browser blocks it as a pop-up.
    const w = window.open('', '_blank', 'width=900,height=1000');
    if (!w) { showMsg('Please allow pop-ups for this site to print the price list.', 'error'); return; }
    w.document.write('<p style="font-family:Arial;padding:24px">Preparing price list…</p>');

    const data = await rowsForOutput();
    if (!data) { w.close(); return; }

    const showHs  = $<HTMLInputElement>('#pl-opt-hs').checked;
    const hide0   = $<HTMLInputElement>('#pl-opt-hide0').checked;
    const vatNote = $<HTMLSelectElement>('#pl-opt-vat').value;
    const list    = hide0 ? data.filter(r => Number(r.price) > 0 || (r.breaks ?? []).length > 0) : data;
    if (!list.length) { w.close(); showMsg('No item has a price yet.', 'error'); return; }

    const pcols = showHs ? 7 : 6;
    let lastGroup: string | null = null;
    let sn = 0;
    const bodyHtml = list.map(r => {
      const g = r.item_group_name ?? '';
      let head = '';
      if (g !== lastGroup) {
        lastGroup = g;
        head = `<tr class="grp"><td colspan="${pcols}">${escHtml(g || 'Other items')}</td></tr>`;
      }
      const packs = (r.breaks ?? []).map(b =>
        `<div>${escHtml(plain(b.qty))} ${escHtml(r.unit ?? '')} or more: <strong>${fmt(Number(b.price))}</strong>
                <span class="each">each</span></div>`).join('');
      return `${head}
        <tr>
          <td class="c">${++sn}</td>
          <td><span class="code">${escHtml(r.item_code)}</span> ${escHtml(r.item_name)}</td>
          ${showHs ? `<td>${escHtml(r.hs_code ?? '')}</td>` : ''}
          <td>${escHtml(r.unit ?? '')}</td>
          <td class="r"><strong>${Number(r.price) > 0 ? fmt(Number(r.price)) : ''}</strong></td>
          <td class="r">${Number(r.price) > 0 ? fmt(withVat(r, vatPct)) + (r.taxable === false ? ' *' : '') : ''}</td>
          <td>${packs}</td>
        </tr>`;
    }).join('');

    const today = todayIso();
    const filterNote = [group ? groupEl.selectedOptions[0]?.textContent ?? '' : '', term ? `matching "${term}"` : '']
      .filter(Boolean).join(', ');
    const companyMeta = [company.address, company.phone ? `Ph: ${company.phone}` : '', company.pan_no ? `PAN/VAT No: ${company.pan_no}` : '']
      .filter(Boolean).map(v => escHtml(String(v))).join(' &nbsp;|&nbsp; ');

    const html = `<!doctype html><html><head><meta charset="utf-8"><title>Price List ${escHtml(today)}</title>
<style>
  * { box-sizing: border-box; }
  body { font-family: Arial, Helvetica, sans-serif; color:#111; margin:0; padding:28px; font-size:12.5px; }
  .header { text-align:center; margin-bottom:14px; border-bottom:2px solid #111; padding-bottom:10px; }
  .company-name { font-size:21px; font-weight:700; }
  .company-meta { font-size:11.5px; color:#444; margin-top:2px; }
  .doc-title { font-size:15px; font-weight:700; letter-spacing:1.5px; margin-top:8px; }
  .sub { display:flex; justify-content:space-between; font-size:11.5px; color:#444; margin-bottom:6px; }
  table { width:100%; border-collapse:collapse; }
  thead { display: table-header-group; }
  tr { page-break-inside: avoid; }
  th, td { border:1px solid #ccc; padding:5px 8px; vertical-align:top; }
  th { background:#f3f4f6; text-align:left; font-size:10.5px; text-transform:uppercase; letter-spacing:.3px; }
  .grp td { background:#e5e7eb; font-weight:700; font-size:12px; }
  .c { text-align:center; } .r { text-align:right; }
  .code { font-family: "Courier New", monospace; font-weight:700; margin-right:4px; }
  .each { color:#555; font-size:11px; }
  .note { margin-top:12px; font-size:11.5px; color:#444; }
  @page { margin: 12mm; }
</style></head>
<body>
  <div class="header">
    <div class="company-name">${escHtml(company.company_name || '')}</div>
    <div class="company-meta">${companyMeta}</div>
    <div class="doc-title">PRICE LIST</div>
  </div>
  <div class="sub">
    <span>${escHtml(filterNote)}</span>
    <span>Date: ${escHtml(today)} (${escHtml(toBS(today))} BS)</span>
  </div>
  <table>
    <thead><tr>
      <th style="width:36px">S.N.</th><th>Item</th>
      ${showHs ? `<th style="width:82px">HS Code</th>` : ''}
      <th style="width:52px">Unit</th>
      <th style="width:90px;text-align:right">Price<br/>before VAT</th>
      <th style="width:90px;text-align:right">Price<br/>incl. VAT</th>
      <th style="width:250px">Quantity prices</th>
    </tr></thead>
    <tbody>${bodyHtml}</tbody>
  </table>
  <div class="note">${escHtml(vatNote)} ${sn} item${sn === 1 ? '' : 's'}.${list.some(r => r.taxable === false) ? ' * No VAT item (exempt).' : ''}</div>
</body></html>`;

    w.document.open();
    w.document.write(html);
    w.document.close();
    w.focus();
    setTimeout(() => w.print(), 300);
  });

  $('#pl-excel').addEventListener('click', async () => {
    const data = await rowsForOutput();
    if (!data) return;
    const maxPacks = data.reduce((m, r) => Math.max(m, (r.breaks ?? []).length), 0);
    const header: (string | number | null)[] = ['Item Code', 'Item Name', 'Group', 'Unit', 'HS Code', 'Price for 1 (before VAT)', `Price for 1 (incl. VAT ${vatPct}%)`, 'No VAT item'];
    for (let k = 1; k <= maxPacks; k++) header.push(`Level ${k}: Qty or more`, `Level ${k}: Price each`);
    const aoa: (string | number | null)[][] = [header];
    for (const r of data) {
      const line: (string | number | null)[] = [
        r.item_code, r.item_name, r.item_group_name ?? '', r.unit ?? '', r.hs_code ?? '', Number(r.price), withVat(r, vatPct), r.taxable === false ? 'Yes' : '',
      ];
      for (const b of r.breaks ?? []) line.push(Number(b.qty), Number(b.price));
      aoa.push(line);
    }
    try {
      const { exportAoaToXlsx } = await import('../lib/excel-export');
      const widths = [14, 34, 18, 8, 12, 14, 16, 10];
      for (let k = 0; k < maxPacks; k++) widths.push(20, 20);
      exportAoaToXlsx(`Price-List-${todayIso()}.xlsx`, 'Price List', aoa, [], widths);
    } catch (err) {
      showMsg(`Excel export failed: ${err instanceof Error ? err.message : err}`, 'error');
    }
  });

  // ── helpers ────────────────────────────────────────────────────────────────

  let msgTimer: ReturnType<typeof setTimeout>;
  function showMsg(text: string, type: 'success' | 'error'): void {
    const msg = $<HTMLElement>('#pl-msg');
    msg.textContent = text;
    msg.style.background = type === 'success' ? '#ECFDF5' : '#FEF2F2';
    msg.style.color      = type === 'success' ? '#059669' : '#DC2626';
    msg.style.border     = `1px solid ${type === 'success' ? '#A7F3D0' : '#FECACA'}`;
    msg.hidden = false;
    clearTimeout(msgTimer);
    msgTimer = setTimeout(() => { msg.hidden = true; }, type === 'error' ? 7000 : 4000);
  }

  // ── start ──────────────────────────────────────────────────────────────────

  // Groups and the list load at the same time; neither waits for the other.
  const groupsJob = rpc<{ code: string; name: string }[]>('item_group_list', {
    ...ctx(), p_include_inactive: false, p_term: null,
  }).then(groups => {
    groupEl.insertAdjacentHTML('beforeend',
      (groups ?? []).map(g => `<option value="${escAttr(g.code)}">${escHtml(g.name)}</option>`).join(''));
  }).catch(() => { /* the group filter is a convenience; the list still works without it */ });

  // Company VAT rate (for the incl. VAT column) and print header, loaded alongside.
  const companyJob = rpc<CompanyInfo>('get_company_config', ctx()).then(c => {
    company = c ?? {};
    if (c && c.vat_pct !== undefined && c.vat_pct !== null) vatPct = Number(c.vat_pct) || 0;
  }).catch(() => { /* keeps 13% and a blank print header */ });

  await Promise.all([groupsJob, companyJob, load()]);
  if (rows.length) renderList();   // redraw once the company VAT rate is known
}
