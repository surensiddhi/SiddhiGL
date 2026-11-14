/**
 * import-configs/opening-balance.ts — bulk-set opening balances on EXISTING
 * accounts. Deliberately separate from the Chart of Accounts import: that
 * one creates accounts (usually at zero balance during structure setup);
 * this one is the later pass where the real opening trial balance gets
 * keyed in, often from an accountant's spreadsheet, against accounts that
 * already exist.
 *
 * There's no partial-update RPC — save_account replaces the whole row — so
 * this loads every existing account first and re-saves each one with only
 * open_balance/open_date changed, everything else carried over untouched.
 * A row whose account_no doesn't already exist is rejected, not created:
 * that's what the Chart of Accounts import is for.
 *
 * Note on balancing: this import does not enforce that the batch nets to
 * zero, because a real migration is often done in several partial batches
 * (assets today, liabilities tomorrow). Re-run the Trial Balance after each
 * batch — a nonzero difference row means something is off.
 */

import { rpc } from '../lib/rpc';
import { ctx } from '../lib/session';
import type { ImportConfig, ImportRecord } from '../lib/import-wizard';
import { fetchAccounts, parseNum, req, type AccountRow } from './shared';

interface OpeningBalRow {
  p_account_no:       string;
  p_name:             string;
  p_acc_type:         string;
  p_party_type:       string | null;
  p_open_balance:     number;
  p_open_date:        string | null;
  p_requires_party:   boolean;
  p_ask_description:  boolean;
  p_active:           boolean;
}

export const openingBalanceImportConfig: ImportConfig<OpeningBalRow> = {
  entityName: 'Opening Balances',
  templateColumns: ['account_no', 'open_balance', 'open_date'],
  sampleRows: [
    ['1001', '5000', '2082-04-01'],
    ['2001', '-12000', '2082-04-01'],
  ],
  helpNote: 'account_no must already exist (create it via the Chart of Accounts import or Account Master first). This only updates the opening balance/date on existing accounts.',

  loadContext: async () => {
    const accounts = await fetchAccounts();
    return { accounts };
  },

  buildRecords: (rows, { accounts }: { accounts: Map<string, AccountRow> }): ImportRecord<OpeningBalRow>[] => {
    return rows.map((row, i) => {
      const accountNo = req(row['account_no']);
      const label = accountNo || `Row ${i + 2}`;

      if (!accountNo) return { label, ok: false, error: 'account_no is required' };

      const acc = accounts.get(accountNo);
      if (!acc) return { label, ok: false, error: `account '${accountNo}' does not exist — import it via Chart of Accounts first` };

      const balRaw = req(row['open_balance']);
      if (!balRaw) return { label, ok: false, error: 'open_balance is required (use 0 explicitly if there is none)' };
      const balance = parseNum(balRaw, NaN);
      if (Number.isNaN(balance)) return { label, ok: false, error: `open_balance '${balRaw}' is not a number` };

      const openDate = req(row['open_date']) || acc.open_date || null;

      const data: OpeningBalRow = {
        p_account_no:      acc.account_no,
        p_name:            acc.name,
        p_acc_type:        acc.acc_type,
        p_party_type:      acc.party_type ?? null,
        p_open_balance:    balance,
        p_open_date:       openDate,
        p_requires_party:  acc.requires_party ?? false,
        p_ask_description: acc.ask_description ?? false,
        p_active:          acc.active,
      };

      return { label, ok: true, data, detail: `${acc.name} — opening balance set to ${balance}` };
    });
  },

  saveRecord: async (data) => {
    await rpc('save_account', { ...ctx(), ...data });
  },
};
