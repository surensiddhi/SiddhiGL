/**
 * import-configs/chart-of-accounts.ts — CSV import for Account Master.
 *
 * account_type handling (the controlled reference): the importer never
 * creates an account type. `account_types` is itself a tree (parent_code +
 * tran_level, same table the Account Type screen edits) — group/header
 * nodes exist alongside postable leaves, and acc_type codes are NOT human
 * -guessable labels like "CASH"/"DEBTOR" (that was wrong in an earlier
 * version of this file — those read as acc_group names, not real acc_type
 * codes). Every row's acc_type is checked against the live list and must
 * be posting-level (tran_level = true), exactly what Account Master's own
 * form enforces. The wizard's "Download Account Types" reference button
 * (below) is the only reliable way to know valid codes — the template's
 * own sample rows deliberately leave acc_type blank rather than guess.
 *
 * account_no handling: optional, not required. Confirmed straight from the
 * DB (`next_account_no`, both the 1-arg and tenant-aware 3-arg overloads):
 *   v_type_key := rpad(p_acc_type, 5, '0')
 *   return v_type_key || lpad(next_seq, 2, '0')     -- next_seq starts at 1, caps at 99/type
 * i.e. acc_type right-padded with '0' to 5 characters, then a 2-digit
 * sequence — exactly the rule described, and it already lives server-side.
 * Blank account_no here calls that same RPC (so it's identical to what
 * "+ New Account" produces by hand); given account_no is used as-is, for
 * migrating in numbers from an existing chart of accounts. Rows save one
 * at a time in order, so two blank rows under the same acc_type each land
 * on the next available sequence correctly.
 *
 * Excel text formatting: acc_type and account_no are marked as textColumns
 * (see import-wizard.ts) so Excel opens them as text, not numbers — a
 * numeric-looking code (e.g. an all-digit acc_type) otherwise gets
 * reformatted/resorted by Excel and loses its intended character order.
 */

import { rpc } from '../lib/rpc';
import { ctx } from '../lib/session';
import type { ImportConfig, ImportRecord } from '../lib/import-wizard';
import { fetchAccountTypes, parseBool, parseNum, req, type AccTypeRow } from './shared';

interface CoaRow {
  p_account_no:      string;         // '' means "auto-generate at save time"
  p_name:             string;
  p_acc_type:         string;
  p_party_type:       string | null;
  p_open_balance:     number | null;
  p_open_date:        string | null;
  p_requires_party:   boolean;
  p_ask_description:  boolean;
  p_active:           boolean;
}

export const chartOfAccountsImportConfig: ImportConfig<CoaRow> = {
  entityName: 'Chart of Accounts',
  templateColumns: [
    'account_no', 'name', 'acc_type', 'requires_party', 'party_type',
    'open_balance', 'open_date', 'ask_description', 'active',
  ],
  sampleRows: [
    ['', 'Cash in Hand', '', 'FALSE', '', '5000', '2082-04-01', 'FALSE', 'TRUE'],
    ['', 'Accounts Receivable', '', 'TRUE', 'C', '0', '', 'FALSE', 'TRUE'],
  ],
  helpNote: 'acc_type is required and must be a posting-level (leaf) code from the "Download Account Types" reference below — don\'t guess a code, the real ones aren\'t plain labels like "CASH". Leave account_no blank to auto-number it (same rpad(acc_type,5,\'0\')+seq scheme "+ New Account" uses), or fill it in to preserve numbers from an existing chart of accounts.',
  textColumns: ['account_no', 'acc_type'],

  reference: {
    label: 'Account Types',
    textColumns: ['acc_type'],
    fetch: async () => {
      const types = await fetchAccountTypes();
      const postable = [...types.values()]
        .filter(t => t.tran_level)
        .sort((a, b) => a.acc_type.localeCompare(b.acc_type));
      return {
        columns: ['acc_type', 'acc_type_desc', 'acc_class', 'bal_type', 'active'],
        rows: postable.map(t => [t.acc_type, t.acc_type_desc, t.acc_class, t.bal_type, String(t.active)]),
      };
    },
  },

  loadContext: async () => {
    const types = await fetchAccountTypes();
    return { types };
  },

  buildRecords: (rows, { types }: { types: Map<string, AccTypeRow> }): ImportRecord<CoaRow>[] => {
    return rows.map((row, i) => {
      const accountNo = req(row['account_no']);
      const label = accountNo || `Row ${i + 2} (auto-numbered)`;
      const name = req(row['name']);
      const accType = req(row['acc_type']);

      if (!name || !accType) {
        return { label, ok: false, error: 'name and acc_type are required (account_no may be left blank to auto-generate)' };
      }

      const type = types.get(accType);
      if (!type) {
        return { label, ok: false, error: `acc_type '${accType}' does not exist — create it under Account Type first` };
      }
      if (!type.tran_level) {
        return { label, ok: false, error: `acc_type '${accType}' is a group/header type, not posting-level — pick a leaf type` };
      }
      if (!type.active) {
        return { label, ok: false, error: `acc_type '${accType}' is inactive` };
      }

      const requiresParty = parseBool(row['requires_party']);
      const partyType = req(row['party_type']) || null;
      if (requiresParty && !partyType) {
        return { label, ok: false, error: 'requires_party is TRUE but party_type is blank' };
      }

      const data: CoaRow = {
        p_account_no:      accountNo,
        p_name:             name,
        p_acc_type:         accType,
        p_party_type:       partyType,
        p_open_balance:     row['open_balance']?.trim() ? parseNum(row['open_balance']) : null,
        p_open_date:        req(row['open_date']) || null,
        p_requires_party:   requiresParty,
        p_ask_description:  parseBool(row['ask_description']),
        p_active:           parseBool(row['active'], true),
      };

      return {
        label, ok: true, data,
        detail: `${accountNo || '(auto-numbered)'} — ${accType} — ${name}${data.p_open_balance ? `, opening ${data.p_open_balance}` : ''}`,
      };
    });
  },

  saveRecord: async (data) => {
    let accountNo = data.p_account_no;
    if (!accountNo) {
      accountNo = await rpc<string>('next_account_no', { ...ctx(), p_acc_type: data.p_acc_type });
    }
    await rpc('save_account', { ...ctx(), ...data, p_account_no: accountNo });
  },
};
