/**
 * services/vat-report.ts — IRD VAT register reports (Bikri Khata / Kharid
 * Khata / Sales & Purchase Return Registers). Backed by the generic
 * `bill_vat_register` RPC — one row per bill, item/qty/unit populated only
 * when the bill has exactly one line (see the DB function for why: VAT is
 * only tracked at bill-header level today, so per-line proration was
 * deliberately not attempted).
 */

import { rpc } from '../lib/rpc';
import { ctx } from '../lib/session';
import type { BillType } from './bill';

export interface VatRegisterRow {
  bill_id:          number;
  bill_date:        string;
  bill_date_nep:    string | null;
  bill_no:          string;
  party_name:       string | null;
  party_pan:        string | null;
  item_desc:        string | null;
  qty:              number | null;
  unit:             string | null;
  total_amount:     number;
  exempt_amount:    number;
  taxable_amount:   number;
  vat_amount:       number;
}

export function billVatRegister(billType: BillType, from?: string, to?: string): Promise<VatRegisterRow[]> {
  return rpc('bill_vat_register', {
    ...ctx(), p_bill_type: billType, p_from: from ?? null, p_to: to ?? null,
  });
}
