<script>
  // Price List: every quantity level of an item, prices incl. VAT.
  // Works offline: reads the items and prices the phone got at the last sync.
  // Hidden in Simple mode (no item list there).
  import { onMount } from 'svelte';
  import { db, getMeta } from '../lib/db.js';
  import { money } from '../lib/entries.js';
  import Icon from '../components/Icon.svelte';

  let { onBack } = $props();

  let items = $state([]);
  let byItem = $state(new Map());     // item_code -> [levels], level 1 first
  let q = $state('');
  let open = $state(null);            // item_code shown in full
  let lastSync = $state(null);
  let input;

  onMount(async () => {
    const prices = await db.prices.toArray();
    const m = new Map();
    for (const p of prices) {
      if (!m.has(p.item_code)) m.set(p.item_code, []);
      m.get(p.item_code).push(p);
    }
    for (const list of m.values()) list.sort((a, b) => a.level_no - b.level_no);
    byItem = m;
    items = (await db.items.toArray()).sort((a, b) => a.item_name.localeCompare(b.item_name));
    lastSync = await getMeta('last_sync');
    input?.focus();
  });

  // Search from 2 letters: every word must match the name or the code
  const shown = $derived.by(() => {
    const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length || q.trim().length < 2) return items.slice(0, 40);
    return items.filter(i => {
      const hay = (i.item_name + ' ' + i.item_code).toLowerCase();
      return words.every(w => hay.includes(w));
    }).slice(0, 50);
  });

  const range = (l) => {
    const from = Number(l.qty_from);
    if (l.qty_to == null) return `${from}+`;
    const to = Number(l.qty_to);
    return from === to ? `${from}` : `${from} – ${to}`;
  };

  const vipPrice = (it, l) =>
    Math.round(Number(l.price_incl_vat) * (1 - Number(it.vip_disc_pct) / 100) * 100) / 100;

  const syncText = $derived(lastSync
    ? 'Prices as of ' + new Date(lastSync).toLocaleString('en-GB',
        { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
    : 'Prices not updated yet');
</script>

<main class="screen">
  <header class="topbar">
    <button class="icon-btn" type="button" onclick={onBack} aria-label="Back"><Icon name="back" size={24} /></button>
    <h2>Price List</h2>
    <span style="width:44px"></span>
  </header>

  <input class="search" bind:this={input} bind:value={q} type="search" autocomplete="off"
         placeholder="Item name or code" />
  <p class="muted small sync">{syncText} · prices incl. VAT</p>

  <ul>
    {#each shown as it (it.item_code)}
      {@const levels = byItem.get(it.item_code) ?? []}
      <li>
        <button class="head" type="button" onclick={() => (open = open === it.item_code ? null : it.item_code)}>
          <span class="name">{it.item_name}</span>
          <span class="first">{levels.length ? 'Rs ' + money(levels[0].price_incl_vat) : 'No price'}</span>
          <span class="sub muted small">
            {it.item_code}{it.unit ? ' · ' + it.unit : ''}{it.hs_code ? ' · HS ' + it.hs_code : ''}
            {#if !it.taxable} · <strong>no VAT</strong>{/if}
            {#if levels.length > 1} · {levels.length} price levels{/if}
          </span>
        </button>

        {#if open === it.item_code && levels.length}
          <table>
            <thead><tr><th>Qty</th><th>Price</th>{#if Number(it.vip_disc_pct) > 0}<th>VIP</th>{/if}</tr></thead>
            <tbody>
              {#each levels as l (l.level_no)}
                <tr>
                  <td>{range(l)}</td>
                  <td>Rs {money(l.price_incl_vat)}</td>
                  {#if Number(it.vip_disc_pct) > 0}
                    <td>{l.level_no === 1 ? 'Rs ' + money(vipPrice(it, l)) : '—'}</td>
                  {/if}
                </tr>
              {/each}
            </tbody>
          </table>
          {#if Number(it.vip_disc_pct) > 0}
            <p class="muted small vipnote">VIP {Number(it.vip_disc_pct)}% on the first level only.</p>
          {/if}
        {/if}
      </li>
    {:else}
      <li class="none">{items.length ? 'Nothing found' : 'No items yet. Go Home and tap the bar to update.'}</li>
    {/each}
  </ul>
</main>

<style>
  .search { width: 100%; }
  .sync { margin: 6px 2px 10px; }
  ul { list-style: none; padding: 0; margin: 0; display: flex; flex-direction: column; gap: 8px; }
  li { background: var(--card); border: 1px solid var(--line); border-radius: 14px; padding: 10px 12px; }
  .head {
    width: 100%; padding: 0; border: 0; background: none; text-align: left;
    display: grid; grid-template-columns: 1fr auto; gap: 2px 10px; align-items: center;
  }
  .name { font-weight: 600; font-size: 15px; }
  .first { font-weight: 800; white-space: nowrap; }
  .sub { grid-column: 1 / -1; }
  table { width: 100%; border-collapse: collapse; margin-top: 10px; font-size: 15px; }
  th { text-align: left; font-size: 12px; color: var(--ink-2); font-weight: 600; padding: 4px 0; }
  td { padding: 8px 0; border-top: 1px solid var(--line); }
  th:not(:first-child), td:not(:first-child) { text-align: right; }
  .vipnote { margin: 6px 0 0; }
  .none { color: var(--ink-2); text-align: center; padding: 24px; }
</style>
