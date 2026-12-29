<script lang="ts">
  import { tick } from 'svelte';
  import type { Family } from '../core/families';
  import { searchSettings, settingIndex, type SearchResult } from '../ui/sound-search';

  let { family, isDrum=false, onChoose }: {
    family: Family;
    isDrum?: boolean;
    onChoose: (result: SearchResult) => void;
  } = $props();

  const id = $props.id();
  const shortcut = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘ K' : 'Ctrl K';
  let field: HTMLInputElement;
  let list: HTMLDivElement;
  let query = $state('');
  let active = $state(0);
  let focused = $state(false);
  let index = $derived(settingIndex(family,isDrum));
  let results = $derived(searchSettings(index, query));
  let expanded = $derived(focused && query.trim().length > 0);

  export function focusSearch() {
    field.focus();
    field.select();
  }

  function search(text: string) {
    query = text;
    active = 0;
    if (list) list.scrollTop = 0;
  }

  function pick(result: SearchResult) {
    field.blur();
    onChoose(result);
  }

  async function keydown(event: KeyboardEvent) {
    if (event.isComposing || !expanded) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      search('');
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (results[active]) pick(results[active]);
    } else if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && results.length) {
      event.preventDefault();
      const direction = event.key === 'ArrowDown' ? 1 : -1;
      active = (active + direction + results.length) % results.length;
      await tick();
      list?.children[active]?.scrollIntoView({ block: 'nearest' });
    }
  }
</script>

<div class="finder">
  <div class="field">
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
      <circle cx="10" cy="10" r="6.5"/><path d="M15 15L21 21" stroke-linecap="round"/>
    </svg>
    <input bind:this={field} type="search" role="combobox" autocomplete="off" spellcheck="false"
      aria-label="Search Soundboard settings" placeholder="Find a setting" aria-autocomplete="list"
      aria-controls={id} aria-expanded={expanded} aria-keyshortcuts="Control+k Meta+k"
      aria-activedescendant={expanded && results[active] ? id + '-' + active : undefined}
      value={query} oninput={event => search(event.currentTarget.value)}
      onfocus={() => focused = true} onblur={() => { focused = false; search(''); }}
      onkeydown={keydown} />
    {#if !query}<kbd aria-hidden="true">{shortcut}</kbd>{/if}
  </div>
  <div class="results" role="listbox" aria-label="Matching settings" {id} bind:this={list} hidden={!expanded}>
    {#each results as result, i}
      <button type="button" role="option" id={id + '-' + i} aria-selected={active === i} tabindex="-1"
        onmousedown={event => event.preventDefault()} onclick={() => pick(result)}>
        <span>{result.label}</span>
        <small>{result.path}</small>
      </button>
    {:else}
      <div class="empty" role="presentation">No matches for this instrument. Try a panel name or a shorter word.</div>
    {/each}
  </div>
</div>

<style>
  .finder { flex: 1.65; min-width: 0; max-width: 330px; }
  .field { position: relative; }
  .field svg, kbd { position:absolute; top:50%; transform:translateY(-50%); pointer-events:none; color:#b6bfc2; }
  .field svg { width:17px; height:17px; left:10px; }
  kbd { font-size:11px; font-family:inherit; right:10px; }
  .finder .field input[type=search] { width:100%; min-width:0; height:36px; border:1px solid #474747; border-radius:4px;
    background:#242424; color:#f9f9f9; padding:0 10px 0 34px; font-size:14px; }
  input::placeholder { color:#bdbdbd; }
  .finder .field input:focus { outline:1px solid #91c8d6; outline-offset:0; }
  .results { position:absolute; z-index:12; top:calc(100% - 5px); left:50%; transform:translateX(-50%);
    width:min(440px,100%); max-height:min(398px,50dvh); overflow-y:auto; overscroll-behavior:contain;
    box-sizing:border-box; border:1px solid #575757; border-radius:5px; background:#212121;
    padding:4px; box-shadow:0 10px 32px #000b; }
  button { display:flex; flex-wrap:wrap; gap:4px 12px; align-items:center; justify-content:space-between;
    width:100%; text-align:left; color:#fff; font-size:14px; min-height:40px; padding:8px 10px;
    background:transparent; border:0; border-radius:3px; white-space:normal; overflow-wrap:anywhere; }
  button:hover { background:#333; }
  button[aria-selected=true] { background:#29424a; box-shadow:inset 3px 0 #91c8d6; }
  small { font-size:12px; color:#bbb; }
  button[aria-selected=true] small { color:#c8ecf5; }
  .empty { color:#d5d5d5; font-size:13px; padding:12px; line-height:1.55; }
  @media(max-width:740px), (pointer:coarse) {
    kbd { display:none; }
    .finder .field input[type=search] { font-size:16px; height:40px; }
    button { min-height:44px; }
  }
  @media(max-width:560px) {
    .finder { flex:0 0 40px; }
    .finder:focus-within { position:absolute; inset:0; display:flex; align-items:center; background:#191919; max-width:none; z-index:10; }
    .field { width:100%; }
    .field svg { left:12px; }
    .finder:not(:focus-within) .field input[type=search] { cursor:pointer; padding:0; color:transparent; }
    .finder:not(:focus-within) input::placeholder { color:transparent; }
    .results { top:100%; }
  }
</style>
