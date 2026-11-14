/** Shared TypeScript interfaces for SiddhiGL */

export interface VoucherHead {
  head_id?:     number;
  tran_type:    string;
  tran_date:    string; // YYYY-MM-DD (English ISO)
  narration?:   string;
  ref_no?:      string;
  cost_centre?: string;
}

export interface VoucherLine {
  line_id?:     number;
  account_no:   string;
  dr_amount:    number;
  cr_amount:    number;
  narration?:   string;
  party_type?:  string;
  party_code?:  string;
  cost_centre?: string;
}

export interface Account {
  account_no:      string;
  name:            string;
  acc_type:        string;
  parent_no?:      string;
  active:          boolean;
  requires_party?: boolean;
  opening_dr?:     number;
  opening_cr?:     number;
}

export interface AccountType {
  acc_type:     string;
  acc_type_desc: string;
  acc_class:    string;
  acc_group?:   string;
  tran_level:   boolean;
  active:       boolean;
}

export interface Party {
  party_code:         string;
  party_name:         string;
  party_type:         string;
  control_account_no: string;
  active:             boolean;
  address?:           string;
  phone?:             string;
  email?:             string;
  pan_no?:            string;
  due_days?:          number | null;
}

export interface CostCentre {
  code:   string;
  name:   string;
  active: boolean;
}

export interface LookupRow {
  value: string;
  label: string;
  row:   Record<string, unknown>;
}

export interface LookupResult {
  columns:     string[];
  valueColumn: string;
  labelColumn: string;
  clientCache: boolean;
  rows:        LookupRow[];
}

export interface MenuItem {
  menu_id:   number;
  parent_id: number | null;
  label:     string;
  view_key:  string | null;
  icon?:     string;
  sort_order: number;
  min_role:  number;
}

export interface CompanyConfig {
  company_name:      string;
  address?:          string;
  pan_no?:           string;
  phone?:            string;
  email?:            string;
  fiscal_year_start: string;
  business_type:     'service' | 'trading';
  age_b1?:           number;
  age_b2?:           number;
  age_b3?:           number;
  age_b4?:           number;
  lock_date?:        string;
  vat_pct?:                    number;
  vat_payable_account_no?:     string;
  vat_receivable_account_no?:  string;
  default_sales_due_days?:     number;
  default_purchase_due_days?:  number;
  fx_gain_loss_account_no?:    string;
  track_stock?:                boolean;
  sales_discount_account_no?:  string;    // VIP discount posts here (Income class, shown as a minus line)
  prices_include_vat?:         boolean;   // sales prices are what the customer pays; VAT is taken out, not added
  rate_edit_tolerance_pct?:    number | null;   // Sales Bill rate edit limit ±%; null = off (no approval needed)
  vip_level2_adj_pct?:         number | null;   // level 2 VIP % = item VIP % + this; null = no VIP on level 2
  simple_mode?:                boolean;   // mobile: small non-VAT shop, free-text items, no item list
  simple_sales_account_no?:    string | null;   // Simple mode sales post here on approval
  setup_progress?:             Record<string, unknown>;
  setup_completed_at?:         string | null;
}
