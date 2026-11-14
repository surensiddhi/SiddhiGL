/**
 * services/import-shipment.ts — Import Goods Module (LC → Freight → Pragyapan
 * Patra → landed-cost posting). Backed by import_shipment / import_shipment_line
 * / import_shipment_pp_line / import_shipment_freight_line + import_shipment_save /
 * import_landing_post RPCs. See those functions for the full allocation and FX
 * gain/loss logic — this file just shapes payloads.
 *
 * Lifecycle: draft (freely editable) -> landed (posted, locked) -> voided
 * (not yet implemented — void would need a reversing voucher, same as
 * bill_void; out of scope for this first pass).
 *
 * lc_status is a separate, purely informational field (Issued/Shipped/
 * Received/Settled/Closed) tracking the LC's real-world lifecycle — it has
 * no effect on the draft/landed/voided workflow lock above.
 */

import { rpc } from '../lib/rpc';
import { ctx } from '../lib/session';

export const LC_TYPES = [
  { value: 'SITE',         label: 'Site' },
  { value: 'USANCE',       label: 'Usance' },
  { value: 'REVOLVING',    label: 'Revolving' },
  { value: 'CONFIRMED',    label: 'Confirmed' },
  { value: 'TRANSFERABLE', label: 'Transferable' },
  { value: 'BACK_TO_BACK', label: 'Back to Back' },
  { value: 'ADV_PAYMENT',  label: 'Advance Payment' },
  { value: 'TT',           label: 'TT' },
] as const;

export type LcType = typeof LC_TYPES[number]['value'];

/** LC types that aren't really an LC — no issuing bank / LC no / expiry. */
export const NON_LC_TYPES: LcType[] = ['TT', 'ADV_PAYMENT'];

export const LC_STATUSES = ['ISSUED', 'SHIPPED', 'RECEIVED', 'SETTLED', 'CLOSED'] as const;
export type LcStatus = typeof LC_STATUSES[number];

export interface ImportShipmentLinePayload {
  item_code:         string;
  description?:      string | null;
  qty:                number;
  invoice_rate_fc:    number;
  batch_no?:          string | null;
  expiry_date?:       string | null;
}

export interface ImportShipmentPpLinePayload {
  pp_no?:                    string | null;
  pp_date?:                  string | null;
  customs_office?:           string | null;
  assessable_value_npr?:     number | null;
  customs_duty_pct?:         number | null;
  customs_duty_amount?:      number | null;
  import_vat_amount?:        number | null;
}

export interface ImportShipmentFreightLinePayload {
  description?:       string | null;
  account_no?:         string | null;
  amount?:              number | null;
  invoice_no?:          string | null;
  invoice_date?:        string | null;
  capitalize?:          boolean;
  /** Mandatory: who gets credited. 'PARTY' credits the party's own control account (e.g. a
   *  Forwarding Agent) — never a bare control account. 'CASH_BANK' credits a chosen Bank/Cash
   *  account directly, for a charge already paid with no vendor relationship. */
  payment_mode:         'PARTY' | 'CASH_BANK';
  /** Required when payment_mode = 'PARTY'. */
  party_type?:          string | null;
  party_code?:          string | null;
  /** Required when payment_mode = 'CASH_BANK'. */
  cash_bank_account_no?: string | null;
}

export interface ImportShipmentSavePayload {
  id?:                       number | null;   // null/undefined = create new
  lc_no?:                    string | null;
  lc_date?:                  string | null;
  issuing_bank?:             string | null;
  supplier_name?:            string | null;
  supplier_country?:         string | null;
  currency:                  string;
  lc_amount_fc?:             number | null;
  fx_rate_booked:            number;
  incoterm?:                 string | null;
  goods_description?:       string | null;
  lc_expiry_date?:           string | null;

  lc_type?:                  LcType | null;
  lc_status?:                LcStatus;
  usance_days?:               number | null;
  usance_maturity_date?:      string | null;
  confirming_bank?:           string | null;

  bl_no?:                    string | null;
  awb_no?:                   string | null;
  shipment_date?:            string | null;
  port_of_loading?:          string | null;
  port_of_discharge?:        string | null;
  vessel_flight?:            string | null;
  package_count?:            number | null;

  customs_bank_account_no?:  string | null;

  bank_account_no?:          string | null;
  narration?:                string | null;

  lines:                     ImportShipmentLinePayload[];
  pp_lines:                  ImportShipmentPpLinePayload[];
  freight_lines:              ImportShipmentFreightLinePayload[];
}

export interface ImportShipment {
  id:                       number;
  tenant_id:                string;
  shipment_no:              string;
  status:                   'draft' | 'landed' | 'voided';
  fy:                       string | null;
  lc_no:                    string | null;
  lc_date:                  string | null;
  issuing_bank:             string | null;
  supplier_name:            string | null;
  supplier_country:         string | null;
  currency:                 string;
  lc_amount_fc:             number;
  fx_rate_booked:           number;
  incoterm:                 string | null;
  goods_description:        string | null;
  lc_expiry_date:           string | null;
  lc_type:                  LcType | null;
  lc_status:                LcStatus;
  usance_days:               number | null;
  usance_maturity_date:      string | null;
  confirming_bank:           string | null;
  bl_no:                    string | null;
  awb_no:                   string | null;
  shipment_date:            string | null;
  port_of_loading:          string | null;
  port_of_discharge:        string | null;
  vessel_flight:            string | null;
  package_count:            number | null;
  customs_bank_account_no:  string | null;
  bank_account_no:          string | null;
  fx_rate_settled:          number | null;
  fx_gain_loss:             number | null;
  narration:                string | null;
  tran_head_id:             number | null;
  created_by:               string | null;
  landed_at:                string | null;
  landed_by:                string | null;
}

export interface ImportShipmentLine {
  id:                  number;
  head_id:             number;
  line_no:             number;
  item_code:           string;
  description:         string | null;
  qty:                  number;
  invoice_rate_fc:      number;
  invoice_amount_fc:    number;
  invoice_amount_npr:   number;
  allocated_freight:    number;
  allocated_duty:       number;
  landed_rate:          number;
  landed_amount:        number;
  batch_no:             string | null;
  expiry_date:          string | null;
}

export interface ImportShipmentPpLine {
  id:                        number;
  head_id:                   number;
  line_no:                   number;
  pp_no:                     string | null;
  pp_date:                   string | null;
  customs_office:            string | null;
  assessable_value_npr:      number;
  customs_duty_pct:          number;
  customs_duty_amount:       number;
  import_vat_amount:         number;
}

export interface ImportShipmentFreightLine {
  id:                  number;
  head_id:             number;
  line_no:             number;
  description:         string | null;
  account_no:          string | null;
  amount:              number;
  invoice_no:          string | null;
  invoice_date:        string | null;
  capitalize:          boolean;
  payment_mode:        'PARTY' | 'CASH_BANK';
  party_type:          string | null;
  party_code:          string | null;
  cash_bank_account_no: string | null;
}

export async function importShipmentSave(p: ImportShipmentSavePayload): Promise<{ id: number; shipment_no: string }> {
  const rows = await rpc<{ id: number; shipment_no: string }[]>('import_shipment_save', {
    ...ctx(),
    p_id: p.id ?? null,
    p_lc_no: p.lc_no ?? null, p_lc_date: p.lc_date ?? null, p_issuing_bank: p.issuing_bank ?? null,
    p_supplier_name: p.supplier_name ?? null, p_supplier_country: p.supplier_country ?? null,
    p_currency: p.currency, p_lc_amount_fc: p.lc_amount_fc ?? 0, p_fx_rate_booked: p.fx_rate_booked,
    p_incoterm: p.incoterm ?? null, p_goods_description: p.goods_description ?? null, p_lc_expiry_date: p.lc_expiry_date ?? null,
    p_lc_type: p.lc_type ?? null, p_lc_status: p.lc_status ?? 'ISSUED',
    p_usance_days: p.usance_days ?? null, p_usance_maturity_date: p.usance_maturity_date ?? null,
    p_confirming_bank: p.confirming_bank ?? null,
    p_bl_no: p.bl_no ?? null, p_awb_no: p.awb_no ?? null, p_shipment_date: p.shipment_date ?? null,
    p_port_of_loading: p.port_of_loading ?? null, p_port_of_discharge: p.port_of_discharge ?? null,
    p_vessel_flight: p.vessel_flight ?? null, p_package_count: p.package_count ?? null,
    // Forwarder Name (free text) was replaced by a mandatory Payable Party / Bank-Cash choice
    // per freight line — the column stays in the schema (older records still have it) but
    // nothing populates it now.
    p_forwarder_name: null,
    p_customs_bank_account_no: p.customs_bank_account_no ?? null,
    p_bank_account_no: p.bank_account_no ?? null, p_narration: p.narration ?? null,
    p_lines: p.lines,
    p_pp_lines: p.pp_lines,
    p_freight_lines: p.freight_lines,
  });
  const row = rows?.[0];
  if (!row) throw new Error('Save failed — no row returned');
  return row;
}

export function importShipmentList(from?: string, to?: string, status?: string): Promise<ImportShipment[]> {
  return rpc('import_shipment_list', { ...ctx(), p_from: from ?? null, p_to: to ?? null, p_status: status ?? null });
}

export interface ImportShipmentVatRegisterRow {
  shipment_id:            number;
  shipment_no:            string;
  pp_no:                  string | null;
  pp_date:                string | null;
  supplier_name:          string | null;
  goods_description:      string | null;
  assessable_value_npr:   number;
  customs_duty_amount:    number;
  import_vat_amount:      number;
  freight_total:          number;
  total:                  number;
}

/** One row per landed shipment with duty/VAT/freight pre-aggregated from the line tables — used by Kharid Khata. */
export function importShipmentVatRegister(from?: string, to?: string): Promise<ImportShipmentVatRegisterRow[]> {
  return rpc('import_shipment_vat_register', { ...ctx(), p_from: from ?? null, p_to: to ?? null });
}

export async function importShipmentGet(id: number): Promise<ImportShipment | null> {
  const rows = await rpc<ImportShipment[]>('import_shipment_get', { ...ctx(), p_id: id });
  return rows?.[0] ?? null;
}

export function importShipmentLinesGet(headId: number): Promise<ImportShipmentLine[]> {
  return rpc('import_shipment_lines_get', { ...ctx(), p_head_id: headId });
}

export function importShipmentPpLinesGet(headId: number): Promise<ImportShipmentPpLine[]> {
  return rpc('import_shipment_pp_lines_get', { ...ctx(), p_head_id: headId });
}

export function importShipmentFreightLinesGet(headId: number): Promise<ImportShipmentFreightLine[]> {
  return rpc('import_shipment_freight_lines_get', { ...ctx(), p_head_id: headId });
}

export function importShipmentDelete(id: number): Promise<void> {
  return rpc('import_shipment_delete', { ...ctx(), p_id: id });
}

/** Post the consolidated landing voucher, given the settled FX rate. */
export function importLandingPost(id: number, fxRateSettled: number): Promise<{ tran_head_id: number; voucher_no: string }[]> {
  return rpc('import_landing_post', { ...ctx(), p_id: id, p_fx_rate_settled: fxRateSettled });
}

export interface ImportLandingPreviewRow {
  line_no:      number;
  account_no:   string;
  account_name: string | null;
  /** Set only for a credit line routed to a Payable Party — the party's own name (and code),
   *  distinct from the generic control-account title in account_name. */
  party_name:   string | null;
  description:  string;
  debit:        number;
  credit:       number;
}

/**
 * Read-only "dry run" of Land & Post — computes the exact same debit/credit
 * lines the real post would create (same duty/freight allocation, same FX
 * gain/loss), but writes nothing. Call this first and show the user the
 * result before calling importLandingPost for real.
 */
export function importLandingPreview(id: number, fxRateSettled: number): Promise<ImportLandingPreviewRow[]> {
  return rpc('import_landing_preview', { ...ctx(), p_id: id, p_fx_rate_settled: fxRateSettled });
}
