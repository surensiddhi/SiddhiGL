/**
 * dashboard.ts — Landing / home screen.
 * Branding banner (unchanged) plus role-based KPI cards from
 * dashboard_summary() — the DB decides which cards a role sees (viewer gets
 * today's posting activity only; user adds their approval queue; manager/
 * admin add month-to-date Sales/Purchase/Returns), so this file just renders
 * whatever comes back, in order. No client-side role branching needed.
 */

import { getSession } from '../lib/session';
import { dashboardSummary, type DashboardCard } from '../services/dashboard';
import { fmt } from '../lib/ui-helpers';

export async function init(el: HTMLElement): Promise<void> {
  const s = getSession();
  const company = s?.company_name ?? s?.tenant_name ?? '';

  el.innerHTML = `
    <div style="display:flex;flex-direction:column;align-items:center;padding-top:24px">
      <div id="dash-kpis" class="kpi-grid"></div>

      <div style="
        display:flex;flex-direction:column;
        align-items:center;justify-content:center;
        min-height:30vh;text-align:center;user-select:none;
      ">
        <div style="margin-bottom:32px">
          <div style="font-size:2.8rem;font-weight:900;letter-spacing:-.03em;line-height:1">
            Siddhi<span class="brand-accent">GL</span>
          </div>
          <div style="font-size:0.85rem;color:#78716C;margin-top:8px;letter-spacing:.04em">
            Version 1.0
          </div>
        </div>

        <div style="
          border-top:1px solid #E7E5E4;
          padding-top:24px;width:260px;
          color:#A8A29E;font-size:0.8rem;line-height:2;
        ">
          ${company ? `<div style="font-weight:600;color:#57534E">${company}</div>` : ''}
          <div>Developed by <strong style="color:#57534E">Surendra Siddhi Bajracharya</strong></div>
        </div>
      </div>
    </div>
  `;

  try {
    const cards = await dashboardSummary();
    renderKpis(el, cards);
  } catch {
    // Dashboard KPIs are a nice-to-have — a failed fetch just leaves the
    // branding banner showing, no error banner needed on the home screen.
  }
}

function renderKpis(el: HTMLElement, cards: DashboardCard[]): void {
  const wrap = el.querySelector<HTMLElement>('#dash-kpis');
  if (!wrap || !cards.length) return;
  wrap.innerHTML = cards.map(c => `
    <div class="kpi-card">
      <div class="kpi-label">${c.card_label}</div>
      <div class="kpi-value">${c.value_type === 'currency' ? fmt(c.card_value) : c.card_value.toLocaleString()}</div>
      ${c.card_hint ? `<div class="kpi-hint">${c.card_hint}</div>` : ''}
    </div>
  `).join('');
}
