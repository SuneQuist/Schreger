<script lang="ts">
  import { tick } from 'svelte';
  import { patchId, type Patch } from '../core/project';
  import { searchInstruments, type InstrumentOption } from '../core/catalog';

  let { id, label, value, options, disabled = false, onChange }: {
    id: string;
    label: string;
    value: Patch;
    options: InstrumentOption[];
    disabled?: boolean;
    onChange: (instrument: Patch) => void;
  } = $props();

  let query = $state('');
  let open = $state(false);
  let activeIndex = $state(0);
  let list = $state<HTMLDivElement>();

  let matches = $derived(searchInstruments(options, query));
  let selectedId = $derived(patchId(value));
  let available = $derived(options.some(option => option.id === selectedId));
  let active = $derived(matches[activeIndex]);

  function show() {
    if (disabled || open)
      return;

    query = '';
    activeIndex = 0;
    open = true;
  }

  function close() {
    open = false;
    query = '';
    activeIndex = 0;
  }

  function search(text: string) {
    query = text;
    activeIndex = 0;
    open = true;

    if (list)
      list.scrollTop = 0;
  }

  function choose(option: InstrumentOption) {
    if (disabled)
      return;

    onChange(option.instrument);
    close();
  }

  async function moveActive(direction: number) {
    if (!open) {
      show();
    } else if (matches.length) {
      activeIndex = Math.max(0, Math.min(matches.length - 1, activeIndex + direction));
    }

    await tick();
    list?.querySelector('[data-active="true"]')?.scrollIntoView({ block: 'nearest' });
  }

  function keydown(event: KeyboardEvent) {
    if (disabled)
      return;

    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      void moveActive(event.key === 'ArrowDown' ? 1 : -1);
    } else if (event.key === 'Enter' && open) {
      event.preventDefault();

      if (active)
        choose(active);
    } else if (event.key === 'Escape' && open) {
      event.preventDefault();
      event.stopPropagation();
      close();
    }
  }

  $effect(() => {
    if (disabled)
      close();
  });
</script>

<div class="instrument-picker">
  <div class="instrument-picker-input">
    <input
      {id}
      type="text"
      role="combobox"
      aria-label={label}
      aria-autocomplete="list"
      aria-expanded={open}
      aria-controls={open ? `${id}-options` : undefined}
      aria-activedescendant={open && active ? `${id}-option-${activeIndex}` : undefined}
      autocomplete="off"
      spellcheck={false}
      {disabled}
      value={open ? query : value.name + (available ? '' : ' (unavailable)')}
      placeholder={open ? `Search instruments…` : label}
      onfocus={show}
      onclick={show}
      onblur={close}
      oninput={(event) => search(event.currentTarget.value)}
      onkeydown={keydown}
    />
    <svg class="picker-chevron" viewBox="0 0 12 12" width="12" height="12" aria-hidden="true" focusable="false">
      <path d="M2.5 4.5 6 8 9.5 4.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
    </svg>
  </div>

  {#if open}
    <div class="instrument-picker-results">
      <small>{matches.length} {matches.length === 1 ? 'instrument' : 'instruments'}</small>
      <div id={`${id}-options`} role="listbox" aria-label={label} bind:this={list}>
        {#each matches as option, index (option.id)}
          <button
            type="button"
            role="option"
            tabindex="-1"
            id={`${id}-option-${index}`}
            aria-selected={option.id === selectedId}
            data-active={index === activeIndex}
            onpointerdown={(event) => event.preventDefault()}
            onclick={() => choose(option)}
          >
            <span>{option.instrument.isDrum ? 'Drums · ' : ''}{option.instrument.name}</span>
            <small>{option.bankName} · {option.instrument.bankMSB}:{option.instrument.bankLSB}:{option.instrument.program}</small>
          </button>
        {/each}
      </div>
      {#if !matches.length}
        <p>No matching instruments.</p>
      {/if}
    </div>
  {/if}
</div>
