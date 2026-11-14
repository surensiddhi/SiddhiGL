// SiddhiGL Mobile — Today report and Day Close.
//
// Online: the whole shop's figures for the day come from mob.today_summary
// (managers and admins only). Offline: only this phone's own entries are known,
// so the same figures are worked out from the phone's outbox and marked "this phone only".

import { db } from './db.js';
import { call } from './api.js';
import { getDevice } from './auth.js';
import { session } from '../stores/session.svelte.js';

const r2 = (n) => Math.round(Number(n || 0) * 100) / 100;

// Same rules as mob._day_figures on the server
function figuresFrom(entries, date) {
  const types = {};
  let cash_in = 0, cash_out = 0, digital_in = 0;
  const items = new Map();
  for (const e of entries) {
    const total = r2(e.server_total ?? e.total ?? e.amount);
    const mode = e.payment_mode || 'NONE';
    const t = (types[e.entry_type] ??= { count: 0, total: 0, by_mode: {} });
    t.count++;
    t.total = r2(t.total + total);
    t.by_mode[mode] = r2((t.by_mode[mode] ?? 0) + total);
    if (['SALE', 'RECEIPT'].includes(e.entry_type) && mode === 'CASH') cash_in += total;
    if (['EXPENSE', 'PAYMENT'].includes(e.entry_type) && mode === 'CASH') cash_out += total;
    if (['SALE', 'RECEIPT'].includes(e.entry_type) && mode === 'DIGITAL') digital_in += total;
    if (e.entry_type === 'SALE') {
      for (const l of e.lines ?? []) {
        if (!l.item_code) continue;
        const it = items.get(l.item_code) ?? { item_code: l.item_code, item_name: l.item_name, qty: 0, amount: 0 };
        it.qty += Number(l.qty);
        it.amount = r2(it.amount + Number(l.qty) * Number(l.price_incl_vat));
        items.set(l.item_code, it);
      }
    }
  }
  return {
    date, types,
    cash_in: r2(cash_in), cash_out: r2(cash_out), digital_in: r2(digital_in),
    waiting: entries.filter(e => e.status !== 'SENT' || !e.server_status || e.server_status === 'SUBMITTED').length,
    price_flags: entries.filter(e => e.price_flag).length,
    top_items: [...items.values()].sort((a, b) => b.amount - a.amount).slice(0, 10),
    by_user: [],
    close: null,
    opening_suggested: 0
  };
}

async function localDay(date) {
  const mine = (await db.outbox.toArray())
    .filter(e => e.entry_date === date && e.server_status !== 'REJECTED' && e.status !== 'FAILED');
  return { ...figuresFrom(mine, date), localOnly: true };
}

// { ...figures, localOnly?: true, offlineReason?: string }
export async function loadDay(date) {
  if (!session.token || !navigator.onLine) {
    return { ...(await localDay(date)), offlineReason: 'No internet: showing this phone\'s entries only.' };
  }
  const dev = await getDevice();
  try {
    return await call('mob_today_summary', { p_device_id: dev.device_id, p_date: date });
  } catch (err) {
    if (err.code === 'OFFLINE') {
      return { ...(await localDay(date)), offlineReason: 'No internet: showing this phone\'s entries only.' };
    }
    throw err;
  }
}

// Needs internet: the server works out the app's figures itself and saves the close.
export async function saveDayClose(close) {
  if (!session.token) throw new Error('Day Close needs internet. Unlock with internet on and try again.');
  const dev = await getDevice();
  return call('mob_day_close_save', { p_device_id: dev.device_id, p_close: close });
}
