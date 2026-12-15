<script lang="ts">
  import { scheduleNoticeDismiss, type Notice } from '../ui/notifications';

  let { notice, onDismiss }: {
    notice: Notice;
    onDismiss: (id: number) => void;
  } = $props();

  // A fresh notice ID starts a fresh timer. A dismissed/replaced notice
  // cancels its own timer, so it cannot hide a newer message.
  $effect(() => scheduleNoticeDismiss(notice, onDismiss, window));
</script>

<aside class="toast" class:critical={notice.tone === 'error' || notice.tone === 'storage'}
  role={notice.tone === 'error' || notice.tone === 'storage' ? 'alert' : 'status'}>
  <span class="toast-text">{notice.text}</span>
  <button class="toast-dismiss" type="button" title="Dismiss notification" aria-label="Dismiss notification"
    onclick={() => onDismiss(notice.id)}>×</button>
</aside>

<style>
  .toast {
    box-sizing: border-box;
    position: fixed;
    z-index: 120;
    top: calc(env(safe-area-inset-top, 0px) + 12px);
    right: calc(env(safe-area-inset-right, 0px) + 12px);
    width: max-content;
    max-width: min(390px, calc(100vw - 24px));
    min-width: min(190px, calc(100vw - 24px));
    display: flex;
    align-items: flex-start;
    gap: 9px;
    padding: 9px 10px 9px 13px;
    background: var(--toast-bg, #403034);
    border: 1px solid var(--toast-border, #745053);
    border-radius: 6px;
    color: var(--toast-text, #efdddb);
    box-shadow: 0 5px 16px #0003;
    font-size: 12px;
    line-height: 1.45;
    animation: toast-appear 140ms ease-out both;
  }
  .critical { border-color: var(--toast-error-border, #9b6867); }
  .toast-text {
    flex: 1;
    min-width: 0;
    overflow-wrap: anywhere;
    white-space: pre-wrap;
    max-height: 27dvh;
    overflow-y: auto;
  }
  .toast-dismiss {
    flex: 0 0 28px;
    display: grid;
    place-items: center;
    min-width: 28px;
    min-height: 28px;
    margin: -5px -5px -5px 0;
    padding: 0;
    border: 0;
    border-radius: 3px;
    background: transparent;
    color: inherit;
    opacity: .8;
    font-size: 20px;
    line-height: 1;
    cursor: pointer;
  }
  .toast-dismiss:hover, .toast-dismiss:focus-visible { opacity: 1; background: #ffffff19; }
  @keyframes toast-appear {
    from { opacity: 0; transform: translateY(-5px); }
    to { opacity: 1; transform: translateY(0); }
  }
  @media (max-width: 700px) {
    .toast {
      left: 50%;
      right: auto;
      transform: translateX(-50%);
      animation: none;
      width: max-content;
      max-width: min(390px, calc(100vw - 24px - env(safe-area-inset-left, 0px) - env(safe-area-inset-right, 0px)));
      font-size: 12px;
    }
    .toast-dismiss { flex-basis: 36px; min-height: 36px; min-width: 36px; }
  }
  @media (prefers-reduced-motion: reduce) { .toast { animation: none; } }
</style>
