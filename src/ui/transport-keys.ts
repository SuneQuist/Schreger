import { transportShortcut } from '../core/timeline';

export interface TransportKeyOptions {
  isBlocked: () => boolean;
  onToggle: () => void;
  onReset: () => void;
}

const TEXT_INPUT_TYPES = new Set(['text', 'search', 'email', 'tel', 'url', 'password']);

export function isTextEntry(target: EventTarget | null): boolean {
  if (!(target instanceof Element))
    return false;

  if (target instanceof HTMLElement && target.isContentEditable)
    return true;

  if (target.closest('textarea'))
    return true;

  const input = target.closest('input');

  if (!input || input.readOnly)
    return false;

  // Choosing an instrument closes its search but leaves the input focused.
  // In that state Space belongs to the transport, not the inactive search.
  if (input.type !== 'search' && input.matches('[role="combobox"][aria-expanded="false"]'))
    return false;

  return TEXT_INPUT_TYPES.has(input.type);
}

export function attachTransportKeys(window: Window, options: TransportKeyOptions): () => void {
  function keydown(event: KeyboardEvent) {
    if (event.defaultPrevented || event.isComposing || event.altKey || options.isBlocked())
      return;

    const code = event.code || (event.key === ' ' ? 'Space' : '');
    const command = transportShortcut(code, event.ctrlKey || event.metaKey, isTextEntry(event.target));

    if (!command)
      return;

    // Own Space before native controls can activate. Enter remains available
    // for keyboard button activation, and text inputs can still accept spaces.
    event.preventDefault();
    event.stopPropagation();

    if (event.repeat)
      return;

    if (command === 'reset')
      options.onReset();
    else
      options.onToggle();
  }

  window.addEventListener('keydown', keydown, true);

  return () => window.removeEventListener('keydown', keydown, true);
}
