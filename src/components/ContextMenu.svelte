<script lang="ts">
  import { onMount } from 'svelte';
  import { contextMenuPosition, type ContextAction, type ContextPoint } from '../ui/context-menu';

  let { point, label, actions, onClose }: {
    point: ContextPoint;
    label: string;
    actions: ContextAction[];
    onClose: () => void;
  } = $props();

  let dialog!: HTMLDialogElement;
  let closed = false;
  let dismissPointer: number | null = null;

  function close() {
    if (closed)
      return;

    closed = true;
    dialog.close();
    onClose();
  }

  function place() {
    const bounds = dialog.getBoundingClientRect();
    const position = contextMenuPosition(point, bounds.width, bounds.height,
      window.innerWidth, window.innerHeight);

    dialog.style.left = `${position.left}px`;
    dialog.style.top = `${position.top}px`;
  }

  function outsidePointerDown(event: PointerEvent) {
    if (closed || dialog.contains(event.target as Node))
      return;

    // Let a real secondary click reach the editor or track underneath. A
    // modal backdrop would swallow it before the contextmenu handler ran.
    if (event.button === 2) {
      close();
      return;
    }

    // An ordinary outside click only dismisses the menu, as before. Capture
    // the pointer so it cannot add a note or activate a button underneath.
    event.preventDefault();
    event.stopPropagation();
    dismissPointer = event.pointerId;
    dialog.setPointerCapture(event.pointerId);
  }

  function finishDismiss(event: PointerEvent) {
    if (dismissPointer !== event.pointerId)
      return;

    dismissPointer = null;
    event.preventDefault();
    event.stopPropagation();
    close();
  }

  function nextContext(event: MouseEvent) {
    if (closed)
      return;

    // Also cover context-menu events that arrive without a pointer press.
    // Never open the browser's own menu over our popup.
    if (dialog.contains(event.target as Node))
      event.preventDefault();

    close();
  }

  onMount(() => {
    dialog.show();
    place();
    dialog.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
    window.addEventListener('resize', place);
    window.addEventListener('pointerdown', outsidePointerDown, true);
    window.addEventListener('pointerup', finishDismiss, true);
    window.addEventListener('pointercancel', finishDismiss, true);
    window.addEventListener('contextmenu', nextContext, true);

    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('pointerdown', outsidePointerDown, true);
      window.removeEventListener('pointerup', finishDismiss, true);
      window.removeEventListener('pointercancel', finishDismiss, true);
      window.removeEventListener('contextmenu', nextContext, true);
    };
  });

  function run(action: ContextAction) {
    if (action.disabled)
      return;

    close();
    action.run();
  }

  function keyboard(event: KeyboardEvent) {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }

    const shortcut = event.ctrlKey || event.metaKey
      ? `Ctrl+${event.key.toUpperCase()}`
      : ['Delete', 'Backspace'].includes(event.key) ? 'Del' : '';
    const action = shortcut && !event.altKey && !event.shiftKey
      ? actions.find(action => action.shortcut === shortcut && !action.disabled)
      : undefined;

    if (action) {
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) run(action);
      return;
    }

    if (!['ArrowDown', 'ArrowUp', 'Home', 'End', 'Tab'].includes(event.key))
      return;

    const buttons = Array.from(dialog.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'));
    if (!buttons.length) {
      if (event.key === 'Tab') {
        event.preventDefault();
        close();
      }
      return;
    }

    const index = buttons.findIndex(button => button === document.activeElement);
    const forward = event.key === 'ArrowDown' || (event.key === 'Tab' && !event.shiftKey);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
      : (index + (forward ? 1 : -1) + buttons.length) % buttons.length;

    event.preventDefault();
    buttons[next].focus();
  }
</script>

<dialog class="context-menu" aria-label={label} bind:this={dialog} onclose={close}
  onkeydown={keyboard}>
  <div class="context-items">
    <h3>{label}</h3>
    {#each actions as action (action.label)}
      <button disabled={action.disabled} class:destructive={action.destructive} onclick={() => run(action)}>
        <span>{action.label}</span>
        {#if action.shortcut}<kbd>{action.shortcut}</kbd>{/if}
      </button>
    {/each}
  </div>
</dialog>

<style>
  .context-menu {
    position: fixed;
    z-index: 1000;
    margin: 0;
    width: max-content;
    min-width: min(220px, calc(100vw - 16px));
    max-width: calc(100vw - 16px);
    max-height: calc(100dvh - 16px);
    padding: 0;
    overflow: auto;
    background: var(--panel);
    color: var(--text);
    border: 1px solid var(--control-line);
    border-radius: 4px;
    box-shadow: 0 8px 24px #0005;
  }
  .context-items { display: flex; flex-direction: column; padding: 5px; }
  h3 { font-size: 11px; color: var(--secondary-text); margin: 3px 6px 6px; font-weight: 500; }
  .context-items button {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 18px;
    text-align: left;
    background: transparent;
    box-shadow: none;
    border: 1px solid transparent;
    padding: 7px 8px;
    min-height: 30px;
    font-weight: 400;
  }
  .context-items button:not(:disabled):hover { background: var(--hover); }
  .context-items button:focus-visible { outline: 1px solid var(--focus); outline-offset: -2px; }
  .context-items button.destructive { color: var(--error); }
  kbd { font: inherit; font-size: 11px; color: var(--secondary-text); white-space: nowrap; }
</style>
