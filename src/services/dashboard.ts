/**
 * services/dashboard.ts — Role-based dashboard KPI cards.
 * Backed by dashboard_summary(), which decides server-side which cards a
 * role gets to see (same pattern as every other permission check in this
 * app) — the frontend just renders whatever rows come back, in order.
 */

import { rpc } from '../lib/rpc';
import { ctx } from '../lib/session';

export interface DashboardCard {
  card_key:   string;
  card_label: string;
  card_value: number;
  value_type: 'count' | 'currency';
  card_hint:  string | null;
}

export function dashboardSummary(): Promise<DashboardCard[]> {
  return rpc('dashboard_summary', ctx());
}
