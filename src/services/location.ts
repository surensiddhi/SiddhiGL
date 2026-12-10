/**
 * location.ts — Locations (godown / outlet), Stock Transfer, Outlet Count.
 * Thin wrappers only: every rule lives in the database functions
 * (sql/migrations/2026-12-10_01_locations.sql).
 */

import { rpc } from '../lib/rpc';
import { ctx } from '../lib/session';

export interface LocationType {
  code:           string;
  name:           string;
  can_purchase:   boolean;
  can_sell:       boolean;
  count_to_bill:  boolean;
  allow_negative: boolean;
  active:         boolean;
  sort_order:     number;
  location_count: number;
}

export interface LocationRow {
  code:                    string;
  name:                    string;
  type_code:               string;
  type_name:               string;
  branch_code:             string | null;
  address:                 string | null;
  is_default:              boolean;
  active:                  boolean;
  count_payment_mode:      'Cash' | 'Credit';
  count_cash_account_no:   string | null;
  count_cash_account_name: string | null;
  count_party_type:        string | null;
  count_party_code:        string | null;
  count_party_name:        string | null;
  can_purchase:            boolean;
  can_sell:                boolean;
  count_to_bill:           boolean;
  allow_negative:          boolean;
}

export interface LocStockRow {
  item_code: string;
  item_name: string;
  unit:      string | null;
  qty:       number;
  sell_rate: number;
}

export interface TransferRow {
  id: number; trf_no: string; trf_date: string;
  from_location: string; from_name: string; to_location: string; to_name: string;
  line_count: number; total_qty: number; status: string; remarks: string | null; created_by: string | null;
}

export interface TransferLine {
  line_no: number; item_code: string; item_name: string; unit: string | null;
  qty: number; batch_no: string | null; expiry_date: string | null;
}

export interface CountRow {
  id: number; count_no: string; count_date: string; location_code: string; location_name: string;
  status: 'billed' | 'no_sale' | 'voided'; bill_head_id: number | null; bill_no: string | null;
  total_amount: number; item_count: number; sold_qty: number; remarks: string | null; created_by: string | null;
}

export interface CountLine {
  line_no: number; item_code: string; item_name: string; unit: string | null;
  system_qty: number; counted_qty: number; sold_qty: number; rate: number; amount: number;
}

// ── Types and locations ─────────────────────────────────────────────────────
export const locationTypeList = (includeInactive = true) =>
  rpc<LocationType[]>('location_type_list', { ...ctx(), p_include_inactive: includeInactive });

export const locationTypeSave = (t: Omit<LocationType, 'location_count'>, isNew: boolean) =>
  rpc('location_type_save', {
    ...ctx(), p_code: t.code, p_name: t.name, p_can_purchase: t.can_purchase, p_can_sell: t.can_sell,
    p_count_to_bill: t.count_to_bill, p_allow_negative: t.allow_negative, p_active: t.active,
    p_sort_order: t.sort_order, p_is_new: isNew,
  });

export const locationList = (includeInactive = true) =>
  rpc<LocationRow[]>('location_list', { ...ctx(), p_include_inactive: includeInactive });

export interface LocationInput {
  code: string; name: string; type_code: string; branch_code: string | null; address: string | null;
  is_default: boolean; active: boolean; count_payment_mode: 'Cash' | 'Credit';
  count_cash_account_no: string | null; count_party_type: string | null; count_party_code: string | null;
}

export const locationSave = (l: LocationInput, isNew: boolean) =>
  rpc('location_save', {
    ...ctx(), p_code: l.code, p_name: l.name, p_type_code: l.type_code, p_branch_code: l.branch_code,
    p_address: l.address, p_is_default: l.is_default, p_active: l.active,
    p_count_payment_mode: l.count_payment_mode, p_count_cash_account_no: l.count_cash_account_no,
    p_count_party_type: l.count_party_type, p_count_party_code: l.count_party_code, p_is_new: isNew,
  });

export const locationStock = (location: string, asOf: string | null, itemCode: string | null = null) =>
  rpc<LocStockRow[]>('location_stock', {
    ...ctx(), p_location: location, p_as_of: asOf, p_term: null, p_item_code: itemCode,
  });

// ── Stock Transfer ──────────────────────────────────────────────────────────
export interface TransferInput {
  trf_date: string; from_location: string; to_location: string; remarks: string | null;
  lines: { item_code: string; qty: number; batch_no: string | null }[];
}

export async function transferSave(t: TransferInput): Promise<{ id: number; trf_no: string }> {
  const { p_tenant, p_caller } = ctx();
  const res = await rpc<{ id: number; trf_no: string }[]>('stock_transfer_save', {
    payload: { tenant: p_tenant, caller: p_caller, ...t },
  });
  return res[0]!;
}

export const transferList = (from: string | null, to: string | null) =>
  rpc<TransferRow[]>('stock_transfer_list', { ...ctx(), p_from: from, p_to: to });

export const transferLines = (id: number) =>
  rpc<TransferLine[]>('stock_transfer_lines_get', { ...ctx(), p_id: id });

export const transferVoid = (id: number) =>
  rpc('stock_transfer_void', { ...ctx(), p_id: id });

// ── Outlet Count to Bill ────────────────────────────────────────────────────
export interface CountInput {
  location_code: string; count_date: string; count_date_nep: string | null; remarks: string | null;
  lines: { item_code: string; counted_qty: number }[];
}

export interface CountResult {
  id: number; count_no: string; bill_head_id: number | null; bill_no: string | null; total_amount: number;
}

export async function countSave(c: CountInput): Promise<CountResult> {
  const { p_tenant, p_caller } = ctx();
  const res = await rpc<CountResult[]>('stock_count_save', {
    payload: { tenant: p_tenant, caller: p_caller, ...c },
  });
  return res[0]!;
}

export const countList = (from: string | null, to: string | null, location: string | null) =>
  rpc<CountRow[]>('stock_count_list', { ...ctx(), p_from: from, p_to: to, p_location: location });

export const countLines = (id: number) =>
  rpc<CountLine[]>('stock_count_lines_get', { ...ctx(), p_id: id });

export const countVoid = (id: number) =>
  rpc('stock_count_void', { ...ctx(), p_id: id });
