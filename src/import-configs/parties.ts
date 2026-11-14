/**
 * import-configs/parties.ts — CSV import for Party Master.
 *
 * Two controlled references here, same rule as Chart of Accounts: never
 * create the thing the CSV points at, only validate against what already
 * exists.
 *   - party_type must be one of the tenant's live party types (lk_party_types).
 *   - control_account_no must be one of the posting-level control accounts
 *     the app itself offers in the Control Account dropdown (lk_control_accounts) —
 *     that RPC already filters to postable accounts server-side.
 */

import { rpc } from '../lib/rpc';
import { ctx } from '../lib/session';
import { lookupData } from '../services/lookup';
import type { ImportConfig, ImportRecord } from '../lib/import-wizard';
import { parseBool, req } from './shared';

interface PartyRow {
  p_party_type:          string;
  p_party_code:          string;
  p_party_name:          string;
  p_control_account_no:  string;
  p_address:             string | null;
  p_mobile:              string | null;
  p_email:               string | null;
  p_tax_number:          string | null;
  p_tax_type:            string | null;
  p_active:              boolean;
  p_due_days:            number | null;
  p_orig_code:           string;
}

interface PartiesCtx {
  partyTypes: Set<string>;
  ctrlAccts:  Set<string>;
}

export const partiesImportConfig: ImportConfig<PartyRow> = {
  entityName: 'Parties',
  templateColumns: [
    'party_type', 'party_code', 'party_name', 'control_account_no',
    'address', 'mobile', 'email', 'tax_number', 'tax_type', 'due_days', 'active',
  ],
  sampleRows: [
    ['C', 'CUST-001', 'Himalaya Traders', '1002', 'Kathmandu', '9800000000', '', '', '', '30', 'TRUE'],
    ['D', 'SUPP-001', 'Everest Distributors', '2001', 'Pokhara', '9800000001', '', 'PAN123456', 'PAN', '', 'TRUE'],
  ],
  helpNote: 'party_type and control_account_no must already exist (party types under Company Settings, accounts under Chart of Accounts) — this import will not create either.',

  loadContext: async (): Promise<PartiesCtx> => {
    const [ctrlRaw, typesResult] = await Promise.all([
      rpc<{ value: string; label: string }[]>('lk_control_accounts', { ...ctx(), p_term: null }),
      lookupData('party_types'),
    ]);
    return {
      ctrlAccts:  new Set((ctrlRaw ?? []).map(a => a.value)),
      partyTypes: new Set(typesResult.rows.map(r => r.value)),
    };
  },

  buildRecords: (rows, { partyTypes, ctrlAccts }: PartiesCtx): ImportRecord<PartyRow>[] => {
    return rows.map((row, i) => {
      const partyCode = req(row['party_code']);
      const label = partyCode || `Row ${i + 2}`;
      const partyType = req(row['party_type']);
      const partyName = req(row['party_name']);
      const ctrlAcct = req(row['control_account_no']);

      if (!partyType || !partyCode || !partyName || !ctrlAcct) {
        return { label, ok: false, error: 'party_type, party_code, party_name and control_account_no are all required' };
      }
      if (!partyTypes.has(partyType)) {
        return { label, ok: false, error: `party_type '${partyType}' does not exist for this tenant` };
      }
      if (!ctrlAccts.has(ctrlAcct)) {
        return { label, ok: false, error: `control_account_no '${ctrlAcct}' is not a valid posting-level control account` };
      }

      const dueDaysRaw = req(row['due_days']);
      const dueDays = dueDaysRaw ? Number(dueDaysRaw) : null;
      if (dueDaysRaw && !Number.isFinite(dueDays)) {
        return { label, ok: false, error: `due_days '${dueDaysRaw}' is not a number` };
      }

      const data: PartyRow = {
        p_party_type:          partyType,
        p_party_code:          partyCode,
        p_party_name:          partyName,
        p_control_account_no:  ctrlAcct,
        p_address:             req(row['address']) || null,
        p_mobile:              req(row['mobile']) || null,
        p_email:               req(row['email']) || null,
        p_tax_number:          req(row['tax_number']) || null,
        p_tax_type:            req(row['tax_type']) || null,
        p_active:              parseBool(row['active'], true),
        p_due_days:            dueDays,
        p_orig_code:           partyCode,
      };

      return { label, ok: true, data, detail: `${partyType} — ${partyName}, control acct ${ctrlAcct}` };
    });
  },

  saveRecord: async (data) => {
    await rpc('save_party', { ...ctx(), ...data });
  },
};
