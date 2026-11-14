/** lookup.ts — mirrors Lookupservice.js */

import { rpc } from '../lib/rpc';
import { ctx } from '../lib/session';
import type { LookupResult } from '../types';

interface LookupConfig {
  fn:          string;
  clientCache: boolean;
  hasRuntime?: boolean;
  /** RPC param name the runtime filter's value is sent under. Defaults to 'p_control'
   *  (the original, and still only, use before accounts_by_purpose was added). */
  runtimeParam?: string;
  /** true if the RPC param takes an array — the filter value is split on commas
   *  ('purpose=eq.CODE_A,CODE_B') instead of sent as a single string. */
  runtimeIsArray?: boolean;
}

const LOOKUP_MAP: Record<string, LookupConfig> = {
  accounts:            { fn: 'lk_accounts',           clientCache: false },
  // Same lk_accounts RPC as `accounts`, but with a purpose tag filter applied server-side
  // (e.g. 'purpose=eq.FREIGHT_EXPENSE' or 'purpose=eq.BANK_CASH,PETTY_CASH' for more than
  // one) — narrows the dropdown to accounts tagged for a specific use (any overlap counts),
  // instead of the whole Chart of Accounts. See account-master.ts's Purpose checkbox(es)
  // for how accounts get tagged.
  accounts_by_purpose: { fn: 'lk_accounts',           clientCache: false, hasRuntime: true, runtimeParam: 'p_purpose', runtimeIsArray: true },
  control_accounts:   { fn: 'lk_control_accounts',   clientCache: true  },
  account_types:      { fn: 'lk_account_types',       clientCache: true  },
  party_types:        { fn: 'lk_party_types',         clientCache: true  },
  cost_centres:       { fn: 'lk_cost_centres',        clientCache: true  },
  departments:        { fn: 'lk_departments',          clientCache: true  },
  account_purposes:   { fn: 'lk_account_purposes',      clientCache: true  },
  users:              { fn: 'lk_users',                clientCache: true  },
  tran_types:         { fn: 'lk_tran_types',          clientCache: true  },
  parties_by_account: { fn: 'lk_parties_by_account',  clientCache: false, hasRuntime: true },
  // All active parties, unfiltered — used for the Freight Lines "Payable Party" picker
  // (e.g. a Forwarding Agent). Each row's `row.control_account_no`/`row.party_type` is read
  // straight off the lookup result so the caller doesn't need a second round trip.
  parties:            { fn: 'lk_parties',              clientCache: false },
  items:              { fn: 'lk_items',                clientCache: false },
};

/** Client-side cache for stable, small lookups (clientCache: true). */
const _clientCache: Record<string, LookupResult> = {};

/**
 * Server-search lookups (e.g. `items` with 20k+ rows) shouldn't hit the server on every
 * keystroke. Two cheap guards: don't search until the user has typed enough to narrow
 * things down, and never ask the server the same question twice in one session.
 */
const MIN_SEARCH_CHARS = 2;
const _searchCache: Record<string, LookupResult> = {};

const EMPTY_RESULT: LookupResult = {
  columns: ['value', 'label'], valueColumn: 'value', labelColumn: 'label',
  clientCache: false, rows: [],
};

/**
 * Fetch lookup data by config name.
 * - clientCache lookups are loaded once and returned from memory on repeat calls.
 * - Server-search lookups (clientCache: false) always go to the server.
 * @param configName  key in LOOKUP_MAP
 * @param term        free-text search term (server-search lookups)
 * @param runtimeFilter  e.g. 'control_account_no=eq.10005' for parties_by_account
 */
export async function lookupData(
  configName: string,
  term = '',
  runtimeFilter = ''
): Promise<LookupResult> {
  const cfg = LOOKUP_MAP[configName];
  if (!cfg) throw new Error(`Unknown lookup: "${configName}"`);

  // Return cached result for stable lookups (when no search term)
  if (cfg.clientCache && !term && _clientCache[configName]) {
    return _clientCache[configName]!;
  }

  const trimmedTerm = (term || '').trim();

  if (!cfg.clientCache) {
    // Don't round-trip the server for a single character on a big list — it matches
    // thousands of rows and isn't narrowing anything down yet.
    if (trimmedTerm && trimmedTerm.length < MIN_SEARCH_CHARS) {
      return EMPTY_RESULT;
    }
    // Same search typed again this session (e.g. re-opening a line, or typing/deleting
    // back to a term already searched) — reuse the answer instead of asking again.
    // Runtime-filtered lookups (e.g. parties for a specific control account) fold the
    // filter into the key so different filters never collide.
    const cacheKey = `${configName}:${runtimeFilter}:${trimmedTerm.toLowerCase()}`;
    if (_searchCache[cacheKey]) {
      return _searchCache[cacheKey]!;
    }
  }

  const params: Record<string, unknown> = {
    ...ctx(),
    p_term: term || null
  };

  if (cfg.hasRuntime && runtimeFilter) {
    // Parse 'col=eq.VALUE' -> value
    const parts = runtimeFilter.split('=eq.');
    const rawValue = parts.length === 2 ? decodeURIComponent(parts[1]!) : null;
    if (cfg.runtimeIsArray) {
      // 'purpose=eq.CODE_A,CODE_B' -> ['CODE_A', 'CODE_B'] for an array RPC param.
      params[cfg.runtimeParam ?? 'p_control'] = rawValue
        ? rawValue.split(',').map(s => s.trim()).filter(Boolean)
        : null;
    } else {
      params[cfg.runtimeParam ?? 'p_control'] = rawValue;
    }
  }

  const rows = await rpc<Array<{ value: string; label: string }>>(cfg.fn, params) ?? [];
  const result: LookupResult = {
    columns:     ['value', 'label'],
    valueColumn: 'value',
    labelColumn: 'label',
    clientCache: cfg.clientCache,
    rows:        rows.map(r => ({ value: r.value, label: r.label, row: r as Record<string, unknown> }))
  };

  if (cfg.clientCache && !term) {
    _clientCache[configName] = result;
  } else if (!cfg.clientCache) {
    const cacheKey = `${configName}:${runtimeFilter}:${trimmedTerm.toLowerCase()}`;
    _searchCache[cacheKey] = result;
  }

  return result;
}

/** Invalidate a cached lookup (call after saving a master record). */
export function invalidateLookupCache(configName: string): void {
  delete _clientCache[configName];
  for (const key of Object.keys(_searchCache)) {
    if (key.startsWith(`${configName}:`)) delete _searchCache[key];
  }
}

/** Invalidate all caches (e.g. on tenant switch). */
export function clearLookupCache(): void {
  for (const key of Object.keys(_clientCache)) {
    delete _clientCache[key];
  }
  for (const key of Object.keys(_searchCache)) {
    delete _searchCache[key];
  }
}
