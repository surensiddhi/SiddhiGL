/**
 * services/udf-report.ts — Catalog + execution client for User Defined Reports.
 * Backed by udf_reports / udf_report_list / udf_report_run / udf_report_params
 * / udf_report_param — see status-report.md's "UDF Reports" section for the
 * security model (tenant-safe v_* view library + locked-down sandbox role
 * for SQL-type reports; a reviewed function for anything needing real logic)
 * and the parameter substitution model (Delphi/FireDAC-style :param
 * placeholders, resolved server-side via safe quoting — never string-pasted).
 */

import { rpc } from '../lib/rpc';
import { ctx } from '../lib/session';

export interface UdfReportListRow {
  report_id:    number;
  report_title: string;
  description:  string | null;
}

export interface UdfReportParam {
  param_name:    string;
  label:         string;
  data_type:     'text' | 'date' | 'number' | 'boolean';
  required:      boolean;
  default_value: string | null;
}

export type UdfReportRow = Record<string, unknown>;

export function udfReportList(): Promise<UdfReportListRow[]> {
  return rpc('udf_report_list', ctx());
}

export function udfReportParams(reportId: number): Promise<UdfReportParam[]> {
  return rpc('udf_report_params', { ...ctx(), p_report_id: reportId });
}

export function udfReportRun(
  reportId: number,
  params: Record<string, string | boolean | null> = {}
): Promise<UdfReportRow[]> {
  return rpc('udf_report_run', { ...ctx(), p_report_id: reportId, p_params: params });
}
