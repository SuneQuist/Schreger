<script lang="ts">
  import { onMount } from 'svelte';
  import { searchCommands } from '../ui/commands';

  let { onClose }: { onClose: () => void } = $props();

  let dialog: HTMLDialogElement;
  let searchInput: HTMLInputElement;
  let query = $state('');
  let groups = $derived(searchCommands(query));
  let resultCount = $derived(groups.reduce((count, group) => count + group.commands.length, 0));

  onMount(() => {
    dialog.showModal();
    searchInput.focus();
  });
</script>

<dialog
  class="command-reference"
  aria-labelledby="command-reference-title"
  bind:this={dialog}
  onclose={onClose}
>
  <div class="command-reference-header">
    <div class="panel-heading">
      <h2 id="command-reference-title">Commands and shortcuts</h2>
      <button onclick={() => dialog.close()}>Close</button>
    </div>

    <div class="command-reference-search">
      <input
        bind:this={searchInput}
        bind:value={query}
        type="search"
        aria-label="Search commands and shortcuts"
        placeholder="Search by command, key or workspace…"
      />
      <span class="command-result-count" aria-live="polite">{resultCount} commands</span>
    </div>

    <p>Ctrl also accepts Cmd (⌘) for command shortcuts on macOS. Focus the relevant editor for local controls.</p>
  </div>

  <div class="command-reference-list">
    {#each groups as group (group.title)}
      <section class="command-group">
        <h3>{group.title}</h3>
        <p>{group.context}</p>

        <dl>
          {#each group.commands as command (command.action)}
            <div class="command-row">
              <dt>
                {#each command.keys as key, index}
                  {#if index > 0}<span class="command-key-join">+</span>{/if}
                  <kbd>{key}</kbd>
                {/each}
              </dt>
              <dd>
                <span>{command.action}</span>
                {#if command.detail}<small>{command.detail}</small>{/if}
              </dd>
            </div>
          {/each}
        </dl>
      </section>
    {:else}
      <p class="command-empty">No matching commands.</p>
    {/each}
  </div>

  <div class="command-reference-footer">
    <span>Reference only · Opening this window does not change your project.</span>
    <span><kbd>Esc</kbd> Close</span>
  </div>
</dialog>

<style>
  .command-reference {
    width: min(760px, calc(100vw - 32px));
    max-height: min(780px, calc(100dvh - 32px));
    padding: 0;
    overflow: hidden;
    color: var(--text);
    background: var(--panel);
    border: 1px solid var(--control-line);
    border-radius: 3px;
  }

  .command-reference[open] {
    display: flex;
    flex-direction: column;
  }

  .command-reference::backdrop {
    background: #0008;
  }

  .command-reference-header {
    padding: 14px 18px 10px;
    border-bottom: 1px solid var(--line);
  }

  .command-reference-header h2 {
    margin: 0;
    font-size: 16px;
  }

  .command-reference-header p,
  .command-group > p {
    color: var(--secondary-text);
    font-size: 12px;
    font-weight: 400;
    line-height: 1.5;
    margin: 6px 0 0;
  }

  .command-reference-search {
    display: flex;
    align-items: center;
    gap: 12px;
    margin-top: 12px;
  }

  .command-reference-search input {
    flex: 1;
    width: 100%;
    min-width: 0;
  }

  .command-result-count {
    flex: none;
    color: var(--muted);
    font-size: 12px;
    font-variant-numeric: tabular-nums;
  }

  .command-reference-list {
    min-height: 0;
    overflow-y: auto;
    overscroll-behavior: contain;
    padding: 0 18px 18px;
  }

  .command-group {
    padding-top: 18px;
  }

  .command-group h3 {
    font-size: 13px;
    color: var(--accent);
    margin: 0;
  }

  .command-group dl {
    margin: 8px 0 0;
    border-top: 1px solid var(--line);
  }

  .command-row {
    display: grid;
    grid-template-columns: minmax(0, 40%) minmax(0, 1fr);
    align-items: start;
    gap: 12px;
    padding: 8px 0;
    border-bottom: 1px solid var(--line);
  }

  .command-row dt {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px;
    margin: 0;
  }

  kbd {
    font: inherit;
    font-size: 12px;
    color: var(--text);
    background: var(--control);
    border: 1px solid var(--control-line);
    border-radius: 3px;
    padding: 3px 6px;
    overflow-wrap: anywhere;
  }

  .command-key-join {
    color: var(--muted);
    font-size: 11px;
  }

  .command-row dd {
    margin: 0;
    line-height: 1.5;
  }

  .command-row small {
    display: block;
    margin-top: 2px;
    color: var(--secondary-text);
    font-size: 11px;
    font-weight: 400;
  }

  .command-empty {
    color: var(--muted);
    padding: 24px 0;
  }

  .command-reference-footer {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 10px 18px;
    border-top: 1px solid var(--line);
    color: var(--muted);
    font-size: 11px;
    font-weight: 400;
  }

  .command-reference-footer span:last-child {
    white-space: nowrap;
  }

  @media (max-width: 480px) {
    .command-row {
      grid-template-columns: 1fr;
      gap: 5px;
    }

    .command-reference-header,
    .command-reference-list,
    .command-reference-footer {
      padding-left: 12px;
      padding-right: 12px;
    }
  }
</style>
