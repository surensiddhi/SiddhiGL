/** config.ts — mirrors Configservice.js */

import { rpc } from '../lib/rpc';
import { ctx } from '../lib/session';
import type { CompanyConfig } from '../types';

export const getCompanyConfig = () =>
  rpc<CompanyConfig>('get_company_config', { ...ctx() });

export const saveCompanyConfig = (c: CompanyConfig) =>
  rpc('save_company_config', {
    ...ctx(),
    p_company_name:      c.company_name,
    p_address:            c.address ?? null,
    p_pan_no:             c.pan_no ?? null,
    p_phone:              c.phone ?? null,
    p_email:              c.email ?? null,
    p_fiscal_year_start:  c.fiscal_year_start,
    p_business_type:      c.business_type,
    p_age_b1:             c.age_b1 ?? null,
    p_age_b2:             c.age_b2 ?? null,
    p_age_b3:             c.age_b3 ?? null,
    p_age_b4:             c.age_b4 ?? null,
    p_lock_date:          c.lock_date ?? null,
    p_vat_pct:                   c.vat_pct ?? null,
    p_vat_payable_account_no:    c.vat_payable_account_no ?? null,
    p_vat_receivable_account_no: c.vat_receivable_account_no ?? null,
    p_default_sales_due_days:    c.default_sales_due_days ?? null,
    p_default_purchase_due_days: c.default_purchase_due_days ?? null,
    p_fx_gain_loss_account_no:   c.fx_gain_loss_account_no ?? null,
    p_track_stock:               c.track_stock ?? null,
  });

/** Its own small call (admin only) so the long save_company_config signature stays as it is. */
export const savePricesIncludeVat = (value: boolean) =>
  rpc<boolean>('save_prices_include_vat', { ...ctx(), p_value: value });

/** Its own small call (admin only): where VIP discounts on sales bills are posted. null clears it. */
export const saveSalesDiscountAccount = (accountNo: string | null) =>
  rpc<string | null>('save_sales_discount_account', { ...ctx(), p_account_no: accountNo });

/** Its own small call (admin only): rate edit tolerance % and level 2 VIP adjustment %. null = off. */
export const saveBillingControls = (rateTolerance: number | null, vipLevel2Adj: number | null) =>
  rpc<{ rate_edit_tolerance_pct: number | null; vip_level2_adj_pct: number | null }>('save_billing_controls',
    { ...ctx(), p_rate_tolerance: rateTolerance, p_vip_level2_adj: vipLevel2Adj });

/** Its own small call (admin only): Simple mode (mobile, no item list, non-VAT) and its Sales account. */
export const saveSimpleMode = (simple: boolean, salesAccountNo: string | null) =>
  rpc<{ simple_mode: boolean; simple_sales_account_no: string | null }>('save_simple_mode',
    { ...ctx(), p_simple: simple, p_sales_account_no: salesAccountNo });

export const tradingSetupStatus = () =>
  rpc('trading_setup_status', { ...ctx() });

export const setupTradingAccounts = () =>
  rpc('setup_trading_accounts', { ...ctx() });

export interface ClearSampleDataResult {
  removed_parties: number;
  removed_items:    number;
  message:          string;
}

/**
 * Removes the sample Item/Parties seeded by the tenant-setup script's
 * starter Chart-of-Accounts (the ones with is_sample=true) — but only the
 * ones not yet referenced by a real transaction. Anything still in use
 * (e.g. a practice Bill posted against the sample customer) is left alone
 * and named in the returned message so it can be voided/deleted first.
 */
export async function clearSampleData(): Promise<ClearSampleDataResult> {
  const rows = await rpc<ClearSampleDataResult[]>('clear_sample_data', { ...ctx() });
  const row = rows?.[0];
  if (!row) throw new Error('Clear Sample Data failed — no result returned');
  return row;
}
