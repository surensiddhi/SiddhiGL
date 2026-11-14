/**
 * department.ts — Department master (CRUD).
 * RPCs: dept_list, dept_save, dept_set_active — mirrors cost-centre.ts exactly.
 * No delete — deactivate only.
 */

import { rpc } from '../lib/rpc';
import { ctx } from '../lib/session';

export interface Department {
  code:   string;
  name:   string;
  active: boolean;
}

export const deptList = () =>
  rpc<Department[]>('dept_list', { ...ctx(), p_include_inactive: true });

export const deptSave = (code: string, name: string, active: boolean) =>
  rpc('dept_save', { ...ctx(), p_code: code, p_name: name, p_active: active });

export const deptSetActive = (code: string, active: boolean) =>
  rpc('dept_set_active', { ...ctx(), p_code: code, p_active: active });
