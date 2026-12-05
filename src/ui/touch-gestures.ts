import { MAX_ZOOM, roundedZoom } from '../core/timeline';

export interface TouchPoint {
  clientX: number;
  clientY: number;
}

export interface TouchPair {
  center: TouchPoint;
  distance: number;
}

export function touchPair(first: TouchPoint, second: TouchPoint): TouchPair {
  return {
    center: {
      clientX: (first.clientX + second.clientX) / 2,
      clientY: (first.clientY + second.clientY) / 2
    },
    distance: Math.max(1, Math.hypot(first.clientX - second.clientX, first.clientY - second.clientY))
  };
}

export function pinchZoom(initialZoom: number, initialDistance: number, distance: number, minimum: number): number {
  return Math.max(minimum, Math.min(MAX_ZOOM, roundedZoom(initialZoom * distance / Math.max(1, initialDistance))));
}

// Keep the content beneath the initial midpoint beneath the moving midpoint.
// This also handles two-finger panning when the scale is unchanged.
export function pinchScroll(scroll: number, initialPoint: number, point: number,
  ratio: number, origin: number, maximum: number): number {
  const content = scroll + initialPoint - origin;
  const next = origin + Math.max(0, content) * ratio - point;

  return Math.max(0, Math.min(maximum, next));
}

const HOLD_EVENT = 'schreger-touch-hold';
const HOLD_MS = 480;
const MOVE_LIMIT = 8;

interface Contact {
  start: TouchPoint;
  point: TouchPoint;
  target: Element;
  path: Element[];
}

interface TouchCallbacks {
  panEnabled: () => boolean;
  onStart: (pair: TouchPair, single: boolean) => void;
  onMove: (pair: TouchPair) => void;
  onEnd: () => void;
}

// A Svelte action for surfaces that have a contextual long-press action.
export function touchHold(node: Element, handler: (point: TouchPoint) => void) {
  let callback = handler;

  function held(event: Event) {
    event.stopPropagation();
    callback((event as CustomEvent<TouchPoint>).detail);
  }

  node.setAttribute('data-touch-hold', '');
  node.addEventListener(HOLD_EVENT, held);

  return {
    update(next: typeof handler) { callback = next; },
    destroy() {
      node.removeAttribute('data-touch-hold');
      node.removeEventListener(HOLD_EVENT, held);
    }
  };
}

// Pan mode owns the first contact. In Edit mode, one pointer reaches the
// editing handlers until a second contact cancels the draft and starts navigation.
export function attachTouchGestures(node: HTMLElement, callbacks: TouchCallbacks) {
  const contacts = new Map<number, Contact>();
  let holdTimer: ReturnType<typeof setTimeout> | undefined;
  let navigating = false;
  let consumed = false;
  let suppressClick = false;
  let cancellingDraft = false;

  function clearHold() {
    if (holdTimer !== undefined)
      clearTimeout(holdTimer);

    holdTimer = undefined;
  }

  function navigationPair(): TouchPair | null {
    const [first, second] = contacts.values();

    if (contacts.size === 2 && first && second)
      return touchPair(first.point, second.point);

    if (contacts.size === 1 && first && callbacks.panEnabled())
      return { center: first.point, distance: 1 };

    return null;
  }

  function restartNavigation() {
    if (navigating) {
      navigating = false;
      callbacks.onEnd();
    }

    const currentPair = navigationPair();

    if (currentPair) {
      navigating = true;
      callbacks.onStart(currentPair, contacts.size === 1);
    }
  }

  function cancelDraft(pointer: number, contact: Contact) {
    // The editor may have captured the pointer on an ancestor of the hit
    // element. Cancellation must reach that actual editing surface.
    let target: Element = contact.target;

    for (const ancestor of contact.path) {
      if (ancestor === node)
        break;
      if (ancestor.hasPointerCapture(pointer)) {
        target = ancestor;
        break;
      }
    }

    cancellingDraft = true;
    try {
      target.dispatchEvent(new PointerEvent('pointercancel', {
        bubbles: true, pointerId: pointer, pointerType: 'touch', isPrimary: true
      }));
    } finally {
      cancellingDraft = false;
    }
  }

  function own(event: Event) {
    event.preventDefault();
    event.stopImmediatePropagation();
  }

  function down(event: PointerEvent) {
    if (event.pointerType !== 'touch') {
      if (!contacts.size)
        suppressClick = false;

      return;
    }

    if (!(event.target instanceof Element))
      return;

    const point = { clientX: event.clientX, clientY: event.clientY };

    if (!contacts.size) {
      consumed = false;
      suppressClick = false;
    }

    const path = event.composedPath().filter((element): element is Element => element instanceof Element);

    contacts.set(event.pointerId, { start: point, point, target: event.target, path });

    if (contacts.size === 1) {
      // In Pan mode, never send the initial contact to an editing surface.
      // This also avoids a long press accidentally opening note actions.
      if (callbacks.panEnabled()) {
        consumed = true;
        suppressClick = true;
        restartNavigation();
        node.setPointerCapture(event.pointerId);
        own(event);
        return;
      }

      const surface = event.target.closest('[data-touch-hold]');

      if (surface && node.contains(surface)) {
        holdTimer = setTimeout(() => {
          const contact = contacts.get(event.pointerId);

          if (!contact || contacts.size !== 1 || consumed)
            return;

          consumed = true;
          suppressClick = true;
          cancelDraft(event.pointerId, contact);
          node.setPointerCapture(event.pointerId);
          surface.dispatchEvent(new CustomEvent<TouchPoint>(HOLD_EVENT, { bubbles: true, detail: contact.start }));
        }, HOLD_MS);
      }

      return;
    }

    clearHold();

    if (!consumed) {
      consumed = true;
      suppressClick = true;

      for (const [pointer, contact] of contacts) {
        if (pointer !== event.pointerId)
          cancelDraft(pointer, contact);
      }
    }

    restartNavigation();

    for (const pointer of contacts.keys())
      node.setPointerCapture(pointer);

    own(event);
  }

  function move(event: PointerEvent) {
    if (event.pointerType !== 'touch')
      return;

    const contact = contacts.get(event.pointerId);

    if (!contact)
      return;

    contact.point = { clientX: event.clientX, clientY: event.clientY };

    if (Math.hypot(contact.point.clientX - contact.start.clientX, contact.point.clientY - contact.start.clientY) > MOVE_LIMIT)
      clearHold();

    if (!consumed)
      return;

    const currentPair = navigationPair();

    if (navigating && currentPair)
      callbacks.onMove(currentPair);

    own(event);
  }

  function finish(event: PointerEvent) {
    if (cancellingDraft || event.pointerType !== 'touch' || !contacts.has(event.pointerId))
      return;

    clearHold();
    contacts.delete(event.pointerId);

    if (consumed)
      restartNavigation();

    if (consumed)
      own(event);

    if (node.hasPointerCapture(event.pointerId))
      node.releasePointerCapture(event.pointerId);
  }

  function lostCapture(event: PointerEvent) {
    // Capture moving from the editor to the viewport is intentional. Only
    // losing the viewport's own capture ends a consumed gesture.
    if (event.target === node && consumed)
      finish(event);
  }

  function click(event: MouseEvent) {
    // Prevent the compatibility click after a long hold or multi-touch pan.
    if (suppressClick && event.detail !== 0)
      own(event);
  }

  function contextmenu(event: MouseEvent) {
    if (contacts.size || suppressClick)
      own(event);
  }

  node.addEventListener('pointerdown', down, true);
  node.addEventListener('pointermove', move, true);
  node.addEventListener('pointerup', finish, true);
  node.addEventListener('pointercancel', finish, true);
  node.addEventListener('lostpointercapture', lostCapture, true);
  node.addEventListener('click', click, true);
  node.addEventListener('dblclick', click, true);
  node.addEventListener('contextmenu', contextmenu, true);

  return () => {
    clearHold();
    node.removeEventListener('pointerdown', down, true);
    node.removeEventListener('pointermove', move, true);
    node.removeEventListener('pointerup', finish, true);
    node.removeEventListener('pointercancel', finish, true);
    node.removeEventListener('lostpointercapture', lostCapture, true);
    node.removeEventListener('click', click, true);
    node.removeEventListener('dblclick', click, true);
    node.removeEventListener('contextmenu', contextmenu, true);
    contacts.clear();
  };
}
