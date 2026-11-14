/**
 * setup-wizard.ts — Setup Wizard RPC wrappers.
 *
 * RPCs: setup_wizard_progress_save, setup_wizard_finish, setup_wizard_reset
 * (admin-gated server-side via user_has_rank). Company config itself —
 * including track_stock / setup_progress / setup_completed_at — is read
 * and saved through the existing getCompanyConfig()/saveCompanyConfig()
 * in services/config.ts; this file only wraps the three wizard-specific
 * RPCs added alongside it.
 */

import { rpc } from '../lib/rpc';
import { ctx } from '../lib/session';

export interface WizardProgress {
  currentStep?:     number;
  completedSteps?:  number[];
  [key: string]:    unknown;
}

export const saveWizardProgress = (progress: WizardProgress) =>
  rpc<void>('setup_wizard_progress_save', { ...ctx(), p_progress: progress });

export const finishWizard = () =>
  rpc<void>('setup_wizard_finish', { ...ctx() });

export interface WizardResetResult {
  removed_accounts:      number;
  removed_account_types: number;
  removed_item_groups:   number;
  removed_items:         number;
  removed_cost_centres:  number;
  message:               string;
}

/**
 * "Start Over" — removes whatever the wizard itself created (Chart of
 * Accounts / Account Types / Item Groups / Items / Cost Centres) that
 * nothing has posted against yet. Server refuses once setup_completed_at
 * is set, so the caller should hide/disable this after Finish.
 */
export async function resetWizard(): Promise<WizardResetResult> {
  const rows = await rpc<WizardResetResult[] | WizardResetResult>('setup_wizard_reset', { ...ctx() });
  const row = Array.isArray(rows) ? rows[0] : rows;
  if (!row) throw new Error('Start Over failed — no result returned');
  return row;
}
