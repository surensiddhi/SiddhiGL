<script>
  // Today: the shop's sales, money in and out, and cash for one day.
  // Managers and admins (tile roles in mob.menu). Offline: this phone only.
  import { onMount } from 'svelte';
  import { getMeta } from '../lib/db.js';
  import { loadDay } from '../lib/day.js';
  import { today, money } from '../lib/entries.js';
  import Icon from '../components/Icon.svelte';

  let { onBack, onDayClose } = $props();

  let date = $state(today());
  let d = $state(null);
  let simple = $state(false);
  let loading = $state(true);
  let error = $state('');

  const yesterday = () => {
    const t = new Date(today() + 'T00:00:00');
    t.setDate(t.getDate() - 1);
    return new Date(t.getTime() - t.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  };

  const MODES = [['CASH', 'Cash'], ['BANK', 'Bank'], ['DIGITAL', 'Digital'], ['CREDIT', 'Credit']];
  const type = (k) => d?.types?.[k] ?? { count: 0, total: 0, by_mode: {} };
  const netCash = $derived(d ? Number(d.cash_in) - Number(d.cash_out) : 0);

  async function load() {
    loading = true;
    error = '';
    try {
      d = await loadDay(date);
    } catch (e) {
      error = e.message;
      d = null;
    } finally {
      loading = false;
    }
  }

  function pick(v) { date = v; load(); }

  onMount(async () => {
    simple = !!(await getMeta('company'))?.simple_mode;
    load();
  });

  const time = (t) => new Date(t).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
</script>

<main class="screen">
  <header class="topbar">
    <button class="icon-btn" type="button" onclick={onBack} aria-label="Back"><Icon name="back" size={24} /></button>
    <h2>Today</h2>
    <button class="icon-btn" type="button" onclick={load} aria-label="Refresh"><Icon name="sync" size={20} /></button>
  </header>

  <div class="days">
    <button type="button" class="chip" class:on={date === today()} onclick={() => pick(today())}>Today</button>
    <button type="button" class="chip" class:on={date === yesterday()} onclick={() => pick(yesterday())}>Yesterday</button>
    <input type="date" value={date} max={today()} onchange={(e) => e.currentTarget.value && pick(e.currentTarget.value)} aria-label="Date" />
  </div>

  {#if d?.offlineReason}<p class="msg warn">{d.offlineReason}</p>{/if}
  {#if error}<p class="msg error">{error}</p>{/if}
  {#if loading && !d}<p class="empty">Loading...</p>{/if}

  {#if d}
    <section class="card big">
      <div class="muted small">Sales incl. VAT · {type('SALE').count} bill{type('SALE').count === 1 ? '' : 's'}</div>
      <div class="amount">Rs {money(type('SALE').total)}</div>
      <div class="modes">
        {#each MODES as [k, label] (k)}
          {#if type('SALE').by_mode[k]}
            <span class="mode"><span class="muted">{label}</span> {money(type('SALE').by_mode[k])}</span>
          {/if}
        {/each}
      </div>
    </section>

    <section class="card">
      <div class="row"><span>Receipts</span><strong>Rs {money(type('RECEIPT').total)}</strong></div>
      <div class="row"><span>Expenses</span><strong>Rs {money(type('EXPENSE').total)}</strong></div>
      <div class="row"><span>Payments</span><strong>Rs {money(type('PAYMENT').total)}</strong></div>
      {#if type('PHOTO').count}
        <div class="row muted"><span>Photo bills (to review)</span><span>{type('PHOTO').count} · Rs {money(type('PHOTO').total)}</span></div>
      {/if}
    </section>

    <section class="card">
      <div class="row"><span>Cash in</span><strong>Rs {money(d.cash_in)}</strong></div>
      <div class="row"><span>Cash out</span><strong>Rs {money(d.cash_out)}</strong></div>
      <div class="row total"><span>Cash change today</span><strong class:neg={netCash < 0}>Rs {money(netCash)}</strong></div>
      <div class="row"><span>Digital received</span><strong>Rs {money(d.digital_in)}</strong></div>
    </section>

    {#if d.waiting || d.price_flags}
      <section class="card">
        {#if d.waiting}<div class="row"><span>Waiting for review</span><strong>{d.waiting}</strong></div>{/if}
        {#if d.price_flags}<div class="row warn"><span>Price changes to approve</span><strong>{d.price_flags}</strong></div>{/if}
      </section>
    {/if}

    {#if !simple && d.top_items?.length}
      <h3>Top items</h3>
      <section class="card">
        {#each [...d.top_items].sort((a, b) => b.amount - a.amount) as it (it.item_code)}
          <div class="row item"><span>{it.item_name ?? it.item_code}<span class="muted small"> × {Number(it.qty)}</span></span><strong>{money(it.amount)}</strong></div>
        {/each}
      </section>
    {/if}

    {#if d.by_user?.length > 1}
      <h3>By person</h3>
      <section class="card">
        {#each d.by_user as u (u.username)}
          <div class="row"><span>{u.username} <span class="muted small">· {u.entries} entries</span></span><strong>{money(u.sales)}</strong></div>
        {/each}
      </section>
    {/if}

    {#if !d.localOnly}
      <section class="card close">
        {#if d.close}
          <div class="row"><span>Day closed by {d.close.closed_by} at {time(d.close.closed_at)}</span></div>
          <div class="row">
            <span>Cash difference</span>
            <strong class:neg={Number(d.close.cash_diff) < 0}>
              {Math.abs(Number(d.close.cash_diff)) < 0.005 ? 'Matched' : 'Rs ' + money(d.close.cash_diff)}
            </strong>
          </div>
        {:else}
          <div class="row muted"><span>Day not closed yet</span></div>
        {/if}
        {#if onDayClose && date === today()}
          <button class="primary" type="button" onclick={onDayClose}>{d.close ? 'Close again' : 'Close the day'}</button>
        {/if}
      </section>
    {/if}
  {/if}
</main>

<style>
  .days { display: flex; gap: 8px; align-items: center; margin-bottom: 12px; }
  .days input { height: 36px; font-size: 14px; padding: 0 8px; margin-left: auto; }
  .chip.on { background: var(--brand); color: #fff; border-color: var(--brand); }
  .card { background: var(--card); border: 1px solid var(--line); border-radius: 14px; padding: 12px 14px; margin-bottom: 10px; }
  .amount { font-size: 30px; font-weight: 800; margin: 2px 0 6px; }
  .modes { display: flex; flex-wrap: wrap; gap: 6px 14px; font-size: 14px; font-weight: 600; }
  .row { display: flex; justify-content: space-between; gap: 10px; padding: 6px 0; font-size: 15px; }
  .row.total { border-top: 1px solid var(--line); margin-top: 4px; padding-top: 10px; }
  .row.warn { color: var(--warn); }
  .row.item span { overflow: hidden; text-overflow: ellipsis; }
  .neg { color: var(--error); }
  h3 { font-size: 15px; margin: 16px 2px 8px; color: var(--ink-2); }
  .close .primary { width: 100%; }
</style>
