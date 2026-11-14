/**
 * import-configs/items.ts — CSV import for Item Master.
 *
 * Two controlled references, same rule as everywhere else in this wizard:
 *   - sales_account_no / purchase_account_no, if given, must be real,
 *     active, posting-level accounts (same check as Chart of Accounts).
 *   - item_group_code, if given, must already exist under Item Group —
 *     this import will not create item groups.
 *   - hs_code, if given, must already exist and be active under HS Code —
 *     this import will not create HS codes. Blank = local goods.
 *
 * hs_code and re-imports: item_save writes whatever HS code it is sent, so a
 * CSV made from the OLD template (no hs_code column at all) would blank the
 * HS code of every item it updates. To prevent that, when the column is
 * missing from the file an existing item keeps the HS code it already has.
 * A column that is present but empty still means "no HS code".
 */

import { rpc } from '../lib/rpc';
import { ctx } from '../lib/session';
import type { ImportConfig, ImportRecord } from '../lib/import-wizard';
import { fetchAccounts, fetchAccountTypes, isPostableAccount, parseBool, parseNum, req, type AccountRow, type AccTypeRow } from './shared';

interface ItemRow {
  p_item_code:            string;
  p_item_name:            string;
  p_unit:                 string | null;
  p_sales_account_no:     string | null;
  p_purchase_account_no:  string | null;
  p_default_rate:         number;
  p_taxable:              boolean;
  p_active:               boolean;
  p_tracking_mode:        'NONE' | 'QTY';
  p_item_group_code:      string | null;
  p_orig_code:            string;
  p_hs_code:              string | null;
}

interface ItemsCtx {
  accounts: Map<string, AccountRow>;
  types:    Map<string, AccTypeRow>;
  groups:   Set<string>;
  hsCodes:  Map<string, boolean>;        // code -> active
  itemHs:   Map<string, string | null>;  // existing item_code -> its current hs_code
}

export const itemsImportConfig: ImportConfig<ItemRow> = {
  entityName: 'Inventory Items',
  templateColumns: [
    'item_code', 'item_name', 'unit', 'sales_account_no', 'purchase_account_no',
    'default_rate', 'taxable', 'tracking_mode', 'item_group_code', 'active', 'hs_code',
  ],
  sampleRows: [
    ['ITM-001', 'Paracetamol 500mg', 'Box', '4001', '5001', '120', 'TRUE', 'QTY', 'MEDICINES', 'TRUE', '30049099'],
    ['ITM-002', 'Consulting Service', '', '4002', '', '2500', 'FALSE', 'NONE', '', 'TRUE', ''],
  ],
  // HS codes can start with zero (e.g. 0902) — keep them as text in Excel.
  textColumns: ['hs_code'],
  helpNote: 'sales_account_no/purchase_account_no must already exist as posting-level accounts, item_group_code must already exist under Item Group, and hs_code must already exist under HS Code — none of these is created by this import. Leave hs_code blank for local goods.',

  loadContext: async (): Promise<ItemsCtx> => {
    const [accounts, types, groupsRaw, hsRaw, itemsRaw] = await Promise.all([
      fetchAccounts(),
      fetchAccountTypes(),
      rpc<{ code: string }[]>('item_group_list', { ...ctx(), p_include_inactive: false }),
      rpc<{ code: string; active: boolean }[]>('hs_code_list', { ...ctx(), p_include_inactive: true }),
      rpc<{ item_code: string; hs_code: string | null }[]>('item_list', { ...ctx(), p_include_inactive: true }),
    ]);
    return {
      accounts, types,
      groups:  new Set((groupsRaw ?? []).map(g => g.code)),
      hsCodes: new Map((hsRaw ?? []).map(h => [h.code, h.active])),
      itemHs:  new Map((itemsRaw ?? []).map(i => [i.item_code, i.hs_code])),
    };
  },

  buildRecords: (rows, { accounts, types, groups, hsCodes, itemHs }: ItemsCtx): ImportRecord<ItemRow>[] => {
    return rows.map((row, i) => {
      const itemCode = req(row['item_code']);
      const label = itemCode || `Row ${i + 2}`;
      const itemName = req(row['item_name']);

      if (!itemCode || !itemName) return { label, ok: false, error: 'item_code and item_name are required' };

      const salesAcct = req(row['sales_account_no']) || null;
      if (salesAcct) {
        const check = isPostableAccount(salesAcct, accounts, types);
        if (!check.ok) return { label, ok: false, error: `sales_account_no: ${check.reason}` };
      }
      const purchAcct = req(row['purchase_account_no']) || null;
      if (purchAcct) {
        const check = isPostableAccount(purchAcct, accounts, types);
        if (!check.ok) return { label, ok: false, error: `purchase_account_no: ${check.reason}` };
      }

      const groupCode = req(row['item_group_code']) || null;
      if (groupCode && !groups.has(groupCode)) {
        return { label, ok: false, error: `item_group_code '${groupCode}' does not exist — create it under Item Group first` };
      }

      const trackingRaw = req(row['tracking_mode']).toUpperCase() || 'QTY';
      if (trackingRaw !== 'QTY' && trackingRaw !== 'NONE') {
        return { label, ok: false, error: `tracking_mode must be 'QTY' or 'NONE', got '${row['tracking_mode']}'` };
      }

      // HS code. Column missing from the file -> keep what the item already has.
      // Column present -> clean it ("8517.13.00" -> "85171300") and validate.
      let hsCode: string | null;
      if (row['hs_code'] === undefined) {
        hsCode = itemHs.get(itemCode) ?? null;
      } else {
        hsCode = req(row['hs_code']).replace(/[.\s]/g, '') || null;
        if (hsCode) {
          if (!/^[0-9]{4,8}$/.test(hsCode)) {
            return { label, ok: false, error: `hs_code must be 4 to 8 digits, got '${row['hs_code']}'` };
          }
          if (!hsCodes.has(hsCode)) {
            return { label, ok: false, error: `hs_code '${hsCode}' does not exist — add it under HS Code first` };
          }
          if (hsCodes.get(hsCode) === false && itemHs.get(itemCode) !== hsCode) {
            return { label, ok: false, error: `hs_code '${hsCode}' is inactive — activate it under HS Code first` };
          }
        }
      }

      const data: ItemRow = {
        p_item_code:            itemCode,
        p_item_name:            itemName,
        p_unit:                 req(row['unit']) || null,
        p_sales_account_no:     salesAcct,
        p_purchase_account_no:  purchAcct,
        p_default_rate:         parseNum(row['default_rate']),
        p_taxable:              parseBool(row['taxable']),
        p_active:               parseBool(row['active'], true),
        p_tracking_mode:        trackingRaw as 'NONE' | 'QTY',
        p_item_group_code:      groupCode,
        p_orig_code:            itemCode,
        p_hs_code:              hsCode,
      };

      return { label, ok: true, data, detail: `${itemName} — ${trackingRaw}${groupCode ? `, group ${groupCode}` : ''}${hsCode ? `, HS ${hsCode}` : ''}` };
    });
  },

  saveRecord: async (data) => {
    await rpc('item_save', { ...ctx(), ...data });
  },
};
