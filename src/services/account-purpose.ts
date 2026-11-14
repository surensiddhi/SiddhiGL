/**
 * account-purpose.ts — Account Purpose master (CRUD).
 * RPCs: ap_list, ap_save, ap_set_active — mirrors department.ts exactly.
 * No delete — deactivate only.
 *
 * This is the self-service half of the account-dropdown-filtering feature:
 * admins manage the list of purpose tags here (e.g. FREIGHT_EXPENSE) without
 * needing a code change. Account Master then renders one checkbox per active
 * row here on its edit panel. Wiring a *new* dropdown elsewhere to filter by
 * a given purpose code is still a one-line code change (see lookup.ts's
 * `accounts_by_purpose` entry) — that part is a screen-behavior decision,
 * not data, and isn't meant to be self-service.
 */

import { rpc } from '../lib/rpc';
import { ctx } from '../lib/session';

export interface AccountPurpose {
  code:   string;
  name:   string;
  active: boolean;
}

export const apList = () =>
  rpc<AccountPurpose[]>('ap_list', { ...ctx(), p_include_inactive: true });

export const apSave = (code: string, name: string, active: boolean) =>
  rpc('ap_save', { ...ctx(), p_code: code, p_name: name, p_active: active });

export const apSetActive = (code: string, active: boolean) =>
  rpc('ap_set_active', { ...ctx(), p_code: code, p_active: active });
