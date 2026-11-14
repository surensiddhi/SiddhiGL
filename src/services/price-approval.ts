/**
 * services/price-approval.ts — Sales Bill price approval stack (18 Oct 2026).
 *
 * A Sales Bill whose rate differs from the Price List (within the tenant's
 * rate edit tolerance) is not created. It is stored as a request; a manager
 * or admin approves or disapproves it; the person who entered it then posts
 * it, and only then is the bill created (bill number, ledger, stock).
 * All rules live in the database (bill_request_* functions).
 */

import { rpc } from '../lib/rpc';
import { ctx } from '../lib/session';
import type { BillSavePayload, BillLinePayload } from './bill';

export type RequestStatus = 'pending' | 'approved' | 'rejected' | 'posted' | 'cancelled';

export interface PriceEdit {
  line_no:   number;
  item_code: string;
  qty:       number;
  list_rate: number;
  rate:      number;     // rate actually charged (amount / qty)
  diff_pct:  number;     // minus = cheaper than the Price List
  within:    boolean;
}

export interface PriceRequestRow {
  req_id:         number;
  bill_type:      string;
  status:         RequestStatus;
  created_by:     string;
  created_at:     string;
  party_code:     string | null;
  party_name:     string | null;
  payment_mode:   string;
  gross_amount:   number;
  edits:          PriceEdit[];
  payload:        Omit<BillSavePayload, 'lines'> & { lines: BillLinePayload[] };
  decided_by:     string | null;
  decided_at:     string | null;
  decision_note:  string | null;
  posted_bill_no: string | null;
  can_decide:     boolean;
  can_post:       boolean;
}

/** Send a Sales Bill with changed rates to the approval stack. */
export async function priceRequestSubmit(payload: BillSavePayload): Promise<{ req_id: number; req_edits: PriceEdit[] }> {
  const { p_tenant, p_caller } = ctx();
  const rows = await rpc<{ req_id: number; req_edits: PriceEdit[] }[]>('bill_request_submit',
    { payload: { tenant: p_tenant, caller: p_caller, ...payload } });
  const r = rows?.[0];
  if (!r) throw new Error('The request was not saved');
  return r;
}

export function priceRequestList(status?: RequestStatus | null): Promise<PriceRequestRow[]> {
  return rpc('bill_request_list', { ...ctx(), p_status: status ?? null });
}

export function priceRequestDecide(id: number, approve: boolean, note?: string | null): Promise<string> {
  return rpc('bill_request_decide', { ...ctx(), p_id: id, p_approve: approve, p_note: note ?? null });
}

/** Creates the real bill from an approved request. Date = the posting date. */
export async function priceRequestPost(id: number, billDate: string, billDateNep: string): Promise<{ new_bill_id: number; new_bill_no: string }> {
  const rows = await rpc<{ new_bill_id: number; new_bill_no: string }[]>('bill_request_post',
    { ...ctx(), p_id: id, p_bill_date: billDate, p_bill_date_nep: billDateNep });
  const r = rows?.[0];
  if (!r) throw new Error('The bill was not created');
  return r;
}

export function priceRequestCancel(id: number): Promise<string> {
  return rpc('bill_request_cancel', { ...ctx(), p_id: id });
}
