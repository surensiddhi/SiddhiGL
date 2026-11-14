/**
 * import-configs/bills.ts — CSV import for Sales Bill (SB) and Purchase
 * Bill (PB). Shared config builder, same as bill-form.ts/bill-list.ts
 * share one implementation for both bill types.
 *
 * The one thing that makes bills different from every other import here:
 * a single bill has multiple lines, so one CSV row is NOT one record.
 * Rows are grouped by the `import_ref` column — every row sharing the same
 * import_ref becomes one bill with one line per row. Header fields
 * (bill_date, party, payment mode, etc.) are read from the first row of
 * each group; only the line-level columns are expected to vary row to row.
 *
 * Controlled references, validated but never auto-created:
 *   - item_code must exist in Item Master (if given)
 *   - account_no must be a real posting-level account (if given directly,
 *     or derived from the item's own sales/purchase account when omitted)
 *   - party_type/party_code must be an existing party (required for Credit)
 *   - bank_account_no must be a postable account (required for Bank/Digital)
 *   - cost_centre_code must exist in Cost Centre (if given)
 *
 * No GL-side special-casing here: bill_save() on the server does all the
 * posting logic (VAT, control account, item_trans for QTY items) exactly
 * as it does for a bill entered by hand through the UI — this import is
 * just a bulk front door to the same RPC.
 */

import { rpc } from '../lib/rpc';
import { ctx } from '../lib/session';
import { billSave, type BillLinePayload, type BillSavePayload } from '../services/bill';
import type { ImportConfig, ImportRecord } from '../lib/import-wizard';
import { fetchAccounts, fetchAccountTypes, isPostableAccount, parseBool, parseNum, req, type AccountRow, type AccTypeRow } from './shared';

interface ItemRow {
  item_code:           string;
  item_name:           string;
  taxable:             boolean;
  sales_account_no:    string | null;
  purchase_account_no: string | null;
  tracking_mode:       'NONE' | 'QTY';
}

interface PartyRow {
  party_type: string;
  party_code: string;
  party_name: string;
}

interface BillsCtx {
  accounts: Map<string, AccountRow>;
  types:    Map<string, AccTypeRow>;
  items:    Map<string, ItemRow>;
  parties:  Set<string>; // `${party_type}|${party_code}`
  ccs:      Set<string>;
}

async function loadBillsContext(): Promise<BillsCtx> {
  const [accounts, types, itemsRaw, partiesRaw, ccRaw] = await Promise.all([
    fetchAccounts(),
    fetchAccountTypes(),
    rpc<ItemRow[]>('item_list', { ...ctx(), p_include_inactive: false }),
    rpc<PartyRow[]>('list_parties', { ...ctx(), p_party_type: null, p_status: 'active', p_term: null }),
    rpc<{ code: string }[]>('cc_list', { ...ctx(), p_include_inactive: false }),
  ]);
  return {
    accounts, types,
    items:   new Map((itemsRaw ?? []).map(it => [it.item_code, it])),
    parties: new Set((partiesRaw ?? []).map(p => `${p.party_type}|${p.party_code}`)),
    ccs:     new Set((ccRaw ?? []).map(c => c.code)),
  };
}

function groupRows(rows: Record<string, string>[]): Map<string, Record<string, string>[]> {
  const groups = new Map<string, Record<string, string>[]>();
  rows.forEach((row, i) => {
    const ref = req(row['import_ref']) || `__ungrouped_${i}`;
    if (!groups.has(ref)) groups.set(ref, []);
    groups.get(ref)!.push(row);
  });
  return groups;
}

function buildLine(
  row: Record<string, string>, billType: 'SB' | 'PB', ctx: BillsCtx, lineNo: number
): { ok: boolean; error?: string; line?: BillLinePayload } {
  const itemCode = req(row['item_code']) || null;
  let item: ItemRow | undefined;
  if (itemCode) {
    item = ctx.items.get(itemCode);
    if (!item) return { ok: false, error: `line ${lineNo}: item_code '${itemCode}' does not exist` };
  }

  let accountNo = req(row['account_no']) || null;
  if (!accountNo && item) {
    accountNo = (billType === 'SB' ? item.sales_account_no : item.purchase_account_no) ?? null;
  }
  if (!accountNo) {
    return { ok: false, error: `line ${lineNo}: no account_no given and item has no default ${billType === 'SB' ? 'sales' : 'purchase'} account` };
  }
  const acctCheck = isPostableAccount(accountNo, ctx.accounts, ctx.types);
  if (!acctCheck.ok) return { ok: false, error: `line ${lineNo}: ${acctCheck.reason}` };

  const description = req(row['description']) || item?.item_name || '';
  if (!description) return { ok: false, error: `line ${lineNo}: description is required (or pick an item_code)` };

  const qty = parseNum(row['qty'], 1);
  const rate = parseNum(row['rate'], 0);
  const amount = row['amount']?.trim() ? parseNum(row['amount']) : +(qty * rate).toFixed(2);
  const taxable = row['taxable']?.trim() ? parseBool(row['taxable']) : (item?.taxable ?? false);

  const line: BillLinePayload = {
    item_code:        itemCode,
    description,
    qty,
    rate,
    amount,
    taxable,
    account_no:       accountNo,
    cost_centre_code: req(row['cost_centre_code']) || null,
    batch_no:         req(row['batch_no']) || null,
    expiry_date:      req(row['expiry_date']) || null,
  };
  if (line.cost_centre_code && !ctx.ccs.has(line.cost_centre_code)) {
    return { ok: false, error: `line ${lineNo}: cost_centre_code '${line.cost_centre_code}' does not exist` };
  }
  return { ok: true, line };
}

function buildBillRecords(billType: 'SB' | 'PB', rows: Record<string, string>[], bctx: BillsCtx): ImportRecord<BillSavePayload>[] {
  const groups = groupRows(rows);
  const records: ImportRecord<BillSavePayload>[] = [];

  for (const [ref, groupRows_] of groups) {
    const label = ref.startsWith('__ungrouped_') ? `Row ${Number(ref.split('_').pop()) + 2}` : ref;

    if (ref.startsWith('__ungrouped_')) {
      records.push({ label, ok: false, error: 'import_ref is required to group this row into a bill' });
      continue;
    }

    const head = groupRows_[0]!;
    const billDate = req(head['bill_date']);
    const paymentMode = req(head['payment_mode']) as BillSavePayload['payment_mode'];
    const partyType = req(head['party_type']) || null;
    const partyCode = req(head['party_code']) || null;
    const bankAcct = req(head['bank_account_no']) || null;

    if (!billDate || !/^\d{4}-\d{2}-\d{2}$/.test(billDate)) {
      records.push({ label, ok: false, error: `bill_date '${billDate}' must be YYYY-MM-DD` });
      continue;
    }
    if (!['Cash', 'Bank', 'Digital', 'Credit'].includes(paymentMode)) {
      records.push({ label, ok: false, error: `payment_mode must be Cash/Bank/Digital/Credit, got '${head['payment_mode']}'` });
      continue;
    }
    if ((paymentMode === 'Bank' || paymentMode === 'Digital')) {
      if (!bankAcct) { records.push({ label, ok: false, error: `payment_mode '${paymentMode}' requires bank_account_no` }); continue; }
      const check = isPostableAccount(bankAcct, bctx.accounts, bctx.types);
      if (!check.ok) { records.push({ label, ok: false, error: `bank_account_no: ${check.reason}` }); continue; }
    }
    if (paymentMode === 'Credit') {
      if (!partyType || !partyCode) { records.push({ label, ok: false, error: `payment_mode 'Credit' requires party_type and party_code` }); continue; }
      if (!bctx.parties.has(`${partyType}|${partyCode}`)) {
        records.push({ label, ok: false, error: `party '${partyType}|${partyCode}' does not exist` });
        continue;
      }
    }

    const lines: BillLinePayload[] = [];
    let lineErr: string | null = null;
    groupRows_.forEach((row, idx) => {
      if (lineErr) return;
      const res = buildLine(row, billType, bctx, idx + 1);
      if (!res.ok) { lineErr = res.error!; return; }
      lines.push(res.line!);
    });
    if (lineErr) { records.push({ label, ok: false, error: lineErr }); continue; }
    if (!lines.length) { records.push({ label, ok: false, error: 'no lines found for this bill' }); continue; }

    const payload: BillSavePayload = {
      bill_type:  billType,
      bill_date:  billDate,
      party_type: partyType,
      party_code: partyCode,
      payment_mode: paymentMode,
      bank_account_no: bankAcct,
      due_date: req(head['due_date']) || null,
      narration: req(head['narration']) || undefined,
      footer_note: req(head['footer_note']) || undefined,
      lines,
    };

    const total = lines.reduce((s, l) => s + l.amount, 0);
    records.push({ label, ok: true, data: payload, detail: `${lines.length} line(s), total ${total.toFixed(2)}, ${paymentMode}` });
  }

  return records;
}

const TEMPLATE_COLUMNS = [
  'import_ref', 'bill_date', 'party_type', 'party_code', 'payment_mode', 'bank_account_no',
  'due_date', 'narration', 'footer_note', 'item_code', 'description', 'qty', 'rate',
  'amount', 'taxable', 'account_no', 'cost_centre_code', 'batch_no', 'expiry_date',
];

function buildBillConfig(billType: 'SB' | 'PB'): ImportConfig<BillSavePayload> {
  const sample: string[][] = billType === 'SB'
    ? [
        ['INV-1001', '2082-04-05', 'C', 'CUST-001', 'Credit', '', '2082-05-05', 'Opening stock sale', '', 'ITM-001', '', '10', '150', '', 'TRUE', '', '', '', ''],
        ['INV-1001', '2082-04-05', 'C', 'CUST-001', 'Credit', '', '2082-05-05', 'Opening stock sale', '', 'ITM-002', '', '1', '2500', '', 'FALSE', '', '', '', ''],
      ]
    : [
        ['PUR-2001', '2082-04-02', '', '', 'Bank', '1001', '', 'Opening stock purchase', '', 'ITM-001', '', '50', '90', '', 'TRUE', '', '', 'B-24A', '2083-04-01'],
      ];

  return {
    entityName: billType === 'SB' ? 'Sales Bills' : 'Purchase Bills',
    templateColumns: TEMPLATE_COLUMNS,
    sampleRows: sample,
    helpNote: 'Every row sharing the same import_ref becomes one bill (one row per line item). Fill bill-level columns (bill_date, party, payment_mode...) the same on every row of a bill — the first row is used.',
    loadContext: loadBillsContext,
    buildRecords: (rows, bctx: BillsCtx) => buildBillRecords(billType, rows, bctx),
    saveRecord: async (data) => { await billSave(data); },
  };
}

export const salesBillImportConfig    = buildBillConfig('SB');
export const purchaseBillImportConfig = buildBillConfig('PB');
