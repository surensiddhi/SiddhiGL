/**
 * import-configs/opening-stock.ts — CSV import for Opening Stock.
 *
 * One row per item (or per batch of an item). The opening date is NOT a
 * column: every line gets the date in the "Opening date" box on the Opening
 * Stock screen, passed in here. That keeps a date out of Excel, which rewrites
 * dates when a file is saved as CSV.
 *
 * Same rule as every other import: nothing the file points at is created.
 *   - item_code must already exist in Item Master, be active, and be
 *     quantity tracked.
 *   - An item (or item + batch) that already has opening stock is skipped,
 *     never overwritten: the screen's Remove is the only way to change a line.
 *
 * expiry_date, when given, must be an English date written YYYY-MM-DD.
 */

import { rpc } from '../lib/rpc';
import { ctx } from '../lib/session';
import type { ImportConfig, ImportRecord } from '../lib/import-wizard';
import { req } from './shared';

interface OpenStockRow {
  p_item_code:   string;
  p_open_date:   string;
  p_qty:         number;
  p_rate:        number;
  p_batch_no:    string | null;
  p_expiry_date: string | null;
}

interface OpenStockCtx {
  items:    Map<string, { name: string; tracking: string; active: boolean }>;
  existing: Set<string>;   // "ITEMCODE|batch" already entered
}

const keyOf = (code: string, batch: string | null) => `${code}|${batch ?? ''}`;

/** True for a real calendar date written YYYY-MM-DD. */
function isIsoDate(v: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

/** Plain positive/zero number check that does not treat "" or "abc" as 0. */
function strictNum(v: string): number {
  return v !== '' && /^-?\d+(\.\d+)?$/.test(v) ? Number(v) : NaN;
}

export function openingStockImportConfig(openDate: string): ImportConfig<OpenStockRow> {
  return {
    entityName: 'Opening Stock',
    templateColumns: ['item_code', 'qty', 'rate', 'batch_no', 'expiry_date'],
    sampleRows: [
      ['ITM-001', '120', '85.50', '', ''],
      ['ITM-002', '40', '310', 'B-2301', '2027-03-31'],
    ],
    // Codes and batch numbers can look like numbers or dates — keep them as text in Excel.
    textColumns: ['item_code', 'batch_no', 'expiry_date'],
    helpNote: `Every line gets the opening date ${openDate}, from the Opening date box on the screen. ` +
      'item_code must already exist in Item Master and be quantity tracked. rate is what one unit cost, not the selling price. ' +
      'Leave batch_no and expiry_date empty unless the goods expire; write expiry_date as YYYY-MM-DD. ' +
      'An item that already has opening stock is skipped.',

    loadContext: async (): Promise<OpenStockCtx> => {
      const [itemsRaw, openRaw] = await Promise.all([
        rpc<{ item_code: string; item_name: string; tracking_mode: string; active: boolean }[]>(
          'item_list', { ...ctx(), p_include_inactive: true }),
        rpc<{ item_code: string; batch_no: string | null }[]>('open_stock_list', { ...ctx() }),
      ]);
      return {
        items: new Map((itemsRaw ?? []).map(i => [i.item_code, { name: i.item_name, tracking: i.tracking_mode, active: i.active }])),
        existing: new Set((openRaw ?? []).map(o => keyOf(o.item_code, o.batch_no))),
      };
    },

    buildRecords: (rows, { items, existing }: OpenStockCtx): ImportRecord<OpenStockRow>[] => {
      const seen = new Set<string>();
      return rows.map((row, i) => {
        const itemCode = req(row['item_code']);
        const batch = req(row['batch_no']) || null;
        const label = itemCode ? `${itemCode}${batch ? ` / ${batch}` : ''}` : `Row ${i + 2}`;

        if (!itemCode) return { label, ok: false, error: 'item_code is required' };

        const item = items.get(itemCode);
        if (!item) return { label, ok: false, error: `item '${itemCode}' does not exist — add it in Item Master first` };
        if (!item.active) return { label, ok: false, error: `item '${itemCode}' is inactive` };
        if (item.tracking !== 'QTY') {
          return { label, ok: false, error: `item '${itemCode}' is not quantity tracked — change its Tracking in Item Master first` };
        }

        const qty = strictNum(req(row['qty']));
        if (Number.isNaN(qty) || qty <= 0) return { label, ok: false, error: `qty must be a number greater than zero, got '${row['qty'] ?? ''}'` };

        const rate = strictNum(req(row['rate']));
        if (Number.isNaN(rate) || rate < 0) return { label, ok: false, error: `rate must be a number, zero or more, got '${row['rate'] ?? ''}'` };

        const expiry = req(row['expiry_date']) || null;
        if (expiry && !isIsoDate(expiry)) {
          return { label, ok: false, error: `expiry_date must be written YYYY-MM-DD (for example 2027-03-31), got '${expiry}'` };
        }

        const key = keyOf(itemCode, batch);
        if (existing.has(key)) return { label, ok: false, error: 'opening stock is already entered for this item' + (batch ? ' and batch' : '') + ' — remove it on the screen to change it' };
        if (seen.has(key)) return { label, ok: false, error: 'this item' + (batch ? ' and batch' : '') + ' is in the file twice' };
        seen.add(key);

        const data: OpenStockRow = {
          p_item_code:   itemCode,
          p_open_date:   openDate,
          p_qty:         qty,
          p_rate:        rate,
          p_batch_no:    batch,
          p_expiry_date: expiry,
        };
        const value = Math.round(qty * rate * 100) / 100;
        return { label, ok: true, data, detail: `${item.name} — ${qty} × ${rate} = ${value}${expiry ? `, expires ${expiry}` : ''}` };
      });
    },

    saveRecord: async (data) => {
      await rpc('open_stock_save', { ...ctx(), ...data });
    },
  };
}
