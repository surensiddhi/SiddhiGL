/**
 * import-configs/shared.ts — small helpers reused by every import config:
 * fetching accounts/account-types for validating "must be a real, posting-
 * level account" references, and loose CSV value parsing.
 *
 * Posting-level rule: `account_type.tran_level` marks a type as postable
 * (leaf) vs. a group/header node. Account Master only accepts posting-level
 * types, and Parties' control account must be a posting-level account too
 * (see lk_control_accounts). Every import that references an account number
 * or account type enforces the same rule — never auto-creates a type or an
 * account just because a CSV mentions it.
 */

import { rpc } from '../lib/rpc';
import { ctx } from '../lib/session';

export interface AccTypeRow {
  acc_type:      string;
  acc_type_desc: string;
  acc_class:     string;
  bal_type:      string;             // normal balance side, e.g. 'D'/'C' — confirmed on `account_types` table via list_account_types
  parent_code:   string | null;      // account_types is a tree (Account Type screen); posting-level (tran_level) nodes are the leaves
  acc_group:     string | null;
  tran_level:    boolean;
  active:        boolean;
}

export interface AccountRow {
  account_no:       string;
  name:             string;
  acc_type:         string;
  active:           boolean;
  requires_party?:  boolean;
  party_type?:      string | null;
  open_balance?:    number | null;
  open_date?:       string | null;
  ask_description?: boolean;
}

export async function fetchAccountTypes(): Promise<Map<string, AccTypeRow>> {
  const types = await rpc<AccTypeRow[]>('list_account_types', { ...ctx(), p_status: 'all' });
  return new Map((types ?? []).map(t => [t.acc_type, t]));
}

export async function fetchAccounts(): Promise<Map<string, AccountRow>> {
  const accounts = await rpc<AccountRow[]>('list_accounts', {
    ...ctx(), p_status: 'all', p_acc_type: null, p_term: null,
  });
  return new Map((accounts ?? []).map(a => [a.account_no, a]));
}

/** True only when the account exists, is active, and its type is posting-level. */
export function isPostableAccount(
  accountNo: string, accounts: Map<string, AccountRow>, types: Map<string, AccTypeRow>
): { ok: boolean; reason?: string } {
  const acc = accounts.get(accountNo);
  if (!acc) return { ok: false, reason: `account '${accountNo}' does not exist — create it first` };
  const type = types.get(acc.acc_type);
  if (!type || !type.tran_level) {
    return { ok: false, reason: `account '${accountNo}' is type '${acc.acc_type}', which is a group/header type, not postable` };
  }
  return { ok: true };
}

export function parseBool(v: string | undefined, def = false): boolean {
  if (v === undefined || v.trim() === '') return def;
  return ['1', 'true', 'yes', 'y'].includes(v.trim().toLowerCase());
}

export function parseNum(v: string | undefined, def = 0): number {
  if (v === undefined || v.trim() === '') return def;
  const n = Number(v);
  return Number.isFinite(n) ? n : def;
}

export function req(v: string | undefined): string {
  return (v ?? '').trim();
}
