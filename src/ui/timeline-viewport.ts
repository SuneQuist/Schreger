import { anchorScroll, followScroll, stepZoom, DEFAULT_ZOOM } from '../core/timeline';
import { restoredScroll, type WorkspaceView } from './workspace-views';
import { attachTouchGestures, pinchScroll, pinchZoom, type TouchPair } from './touch-gestures';

export interface ViewportOptions {
  zoom: number;
  minimum: number;
  onZoom: (zoom: number) => void;

  // Linear editors supply pixels per tick; scores use their rendered marker.
  scale: number;
  origin?: number;
  pinnedLeft?: number;
  markerTick: number | null;
  markerSelector?: string;
  fallbackSelector?: string;
  resetVersion: number;
  vertical?: boolean;
  panEnabled?: boolean;
  followEnabled?: boolean;
  memory?: WorkspaceView;
  // When entering a different piano roll, keep the current *pitch register*
  // even when that track has an older remembered horizontal/vertical position.
  verticalRestoreTop?: (viewportHeight: number) => number;
}

interface ZoomAnchor {
  scrollLeft: number;
  pointerX: number;
  scrollTop: number;
  pointerY: number;
  scale: number;
}

// Shared Svelte action for the arrangement, simplified editors and score.
// All scrolling is presentation-only; it never changes musical timing.
export function timelineViewport(node: HTMLElement, initial: ViewportOptions) {
  let options = initial;
  let anchor: ZoomAnchor | null = null;
  let frame: number | null = null;
  let lastScrollLeft = node.scrollLeft;
  let lastScrollTop = node.scrollTop;
  // A fixed-width linear viewport can follow the common in-bounds case
  // without reading layout or touching scrollLeft on every audio tick.
  let visibleWidth = 0;
  let maxLeft = 0;
  const observer = typeof ResizeObserver === 'undefined' ? undefined :
    new ResizeObserver(() => { visibleWidth = 0; });
  observer?.observe(node);
  let restore = initial.memory?.position;
  if (restore && initial.verticalRestoreTop)
    restore = { ...restore, top: initial.verticalRestoreTop(node.clientHeight) };
  let reveal = !restore;
  let rewind = false;
  let pan: { pointer: number; x: number; y: number; left: number; top: number } | null = null;
  let suppressPanClick = false;

  interface PinchSession {
    initial: TouchPair;
    current: TouchPair;
    single: boolean;
    zoom: number;
    scale: number;
    left: number;
    top: number;
  }

  let pinch: PinchSession | null = null;
  let pendingPinch: PinchSession | null = null;

  function rememberAnchor(
    pointerX: number, scrollLeft = node.scrollLeft,
    pointerY = node.clientHeight / 2, scrollTop = node.scrollTop
  ) {
    if (options.scale <= 0)
      return;

    anchor = { scrollLeft, pointerX, scrollTop, pointerY, scale: options.scale };
  }

  function markerPosition(): { x: number; y?: number } | null {
    if (options.markerTick === null)
      return null;

    if (!options.markerSelector)
      return { x: (options.origin ?? 0) + options.markerTick * options.scale };

    const marker = node.querySelector(options.markerSelector) ??
      (options.fallbackSelector ? node.querySelector(options.fallbackSelector) : null);

    if (!marker)
      return null;

    const bounds = node.getBoundingClientRect();
    const markerBounds = marker.getBoundingClientRect();

    return {
      x: node.scrollLeft + markerBounds.left - bounds.left - node.clientLeft,
      y: options.vertical ? node.scrollTop + markerBounds.top - bounds.top - node.clientTop : undefined
    };
  }

  function flush() {
    frame = null;

    visibleWidth = node.clientWidth;
    const maxScroll = maxLeft = Math.max(0, node.scrollWidth - visibleWidth);

    if (rewind) {
      restore = undefined;
      node.scrollLeft = 0;

      if (options.vertical)
        node.scrollTop = 0;

      anchor = null;
      pendingPinch = null;
      pinch = null;
      rewind = false;
    } else if (restore) {
      const position = restoredScroll(restore, options.scale, Boolean(options.vertical));
      node.scrollLeft = position.left;
      node.scrollTop = position.top;
      restore = undefined;
      anchor = null;
      reveal = false;
    } else if (pendingPinch) {
      const gesture = pendingPinch;
      const bounds = node.getBoundingClientRect();
      const origin = options.origin ?? 0;
      const inset = options.pinnedLeft ?? 0;
      const ratio = gesture.scale > 0 ? options.scale / gesture.scale : 1;
      const initialX = gesture.initial.center.clientX - bounds.left - node.clientLeft;
      const currentX = gesture.current.center.clientX - bounds.left - node.clientLeft;
      const initialY = gesture.initial.center.clientY - bounds.top - node.clientTop;
      const currentY = gesture.current.center.clientY - bounds.top - node.clientTop;

      if (gesture.single) {
        // A one-finger pan must also work when it starts over a pinned label.
        node.scrollLeft = gesture.left + initialX - currentX;
        node.scrollTop = gesture.top + initialY - currentY;
      } else {
        node.scrollLeft = pinchScroll(gesture.left, Math.max(inset, initialX), Math.max(inset, currentX), ratio, origin, maxScroll);
        node.scrollTop = pinchScroll(gesture.top, initialY, currentY, options.vertical ? ratio : 1, 0,
          Math.max(0, node.scrollHeight - node.clientHeight));
      }

      pendingPinch = null;
      anchor = null;
    } else if (anchor) {
      node.scrollLeft = anchorScroll(
        anchor.scrollLeft,
        anchor.pointerX,
        anchor.scale,
        options.scale,
        options.origin ?? 0,
        maxScroll
      );

      if (options.vertical) {
        node.scrollTop = anchorScroll(
          anchor.scrollTop,
          anchor.pointerY,
          anchor.scale,
          options.scale,
          0,
          Math.max(0, node.scrollHeight - node.clientHeight)
        );
      }

      anchor = null;
    }

    if (reveal && options.followEnabled !== false && !options.panEnabled && !pan && !pinch && !pendingPinch) {
      const marker = markerPosition();

      if (marker !== null) {
        const current = node.scrollLeft;
        const target = followScroll(marker.x, current, visibleWidth, maxScroll, options.pinnedLeft);
        if (target !== current) node.scrollLeft = target;

        if (options.vertical && marker.y !== undefined) {
          const top = node.scrollTop;
          const next = followScroll(marker.y, top, node.clientHeight,
            Math.max(0, node.scrollHeight - node.clientHeight));
          if (next !== top) node.scrollTop = next;
        }
      }

      reveal = false;
    }

    lastScrollLeft = node.scrollLeft;
    lastScrollTop = node.scrollTop;
    rememberPosition();
  }

  function rememberPosition() {
    if (options.memory && !restore && options.scale > 0) {
      options.memory.position = { left: node.scrollLeft, top: node.scrollTop, scale: options.scale };
      options.memory.following = options.followEnabled;
    }
  }

  function schedule() {
    if (frame === null)
      frame = requestAnimationFrame(flush);
  }

  function horizontalCenter(): number {
    const inset = Math.min(node.clientWidth, options.pinnedLeft ?? 0);

    return inset + (node.clientWidth - inset) / 2;
  }

  function changeZoom(zoom: number, pointerX: number, pointerY = node.clientHeight / 2) {
    if (zoom === options.zoom)
      return;

    rememberAnchor(pointerX, node.scrollLeft, pointerY);
    options.onZoom(zoom);
  }

  function wheel(event: WheelEvent) {
    if (!event.ctrlKey && !event.metaKey)
      return;

    // Prevent browser-level page zoom only while over a musical viewport.
    event.preventDefault();

    if (!event.deltaY)
      return;

    const bounds = node.getBoundingClientRect();
    const inset = Math.min(node.clientWidth, options.pinnedLeft ?? 0);
    const pointerX = Math.max(inset, Math.min(node.clientWidth, event.clientX - bounds.left - node.clientLeft));
    const zoom = stepZoom(options.zoom, -event.deltaY, options.minimum);

    const pointerY = Math.max(0, Math.min(node.clientHeight, event.clientY - bounds.top - node.clientTop));

    changeZoom(zoom, pointerX, pointerY);
  }

  function keydown(event: KeyboardEvent) {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey)
      return;

    const target = event.target instanceof Element ? event.target : null;

    if (target?.closest('input, textarea, select, [contenteditable=true]'))
      return;

    const key = event.key;
    const plus = key === '+' || key === '=' || event.code === 'NumpadAdd';
    const minus = key === '-' || event.code === 'NumpadSubtract';

    if (!plus && !minus && key !== '0')
      return;

    event.preventDefault();

    const zoom = key === '0'
      ? DEFAULT_ZOOM
      : stepZoom(options.zoom, plus ? 1 : -1, options.minimum);

    changeZoom(zoom, horizontalCenter());
  }

  function browse(event: Event) {
    const left = (event as CustomEvent<number>).detail;
    anchor = null;
    reveal = false;
    pendingPinch = null;
    node.scrollLeft = left;
    lastScrollLeft = node.scrollLeft;
    rememberPosition();
  }

  function scrolled() {
    lastScrollLeft = node.scrollLeft;
    lastScrollTop = node.scrollTop;
    rememberPosition();
  }

  function beginPan(event: PointerEvent) {
    suppressPanClick = false;

    if (event.pointerType === 'touch')
      return;

    const middleMouse = options.vertical && event.button === 1;
    const explicitPan = options.panEnabled && event.button === 0;

    if (!middleMouse && !explicitPan)
      return;

    event.preventDefault();
    event.stopImmediatePropagation();
    reveal = false;
    suppressPanClick = true;

    pan = {
      pointer: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      left: node.scrollLeft,
      top: node.scrollTop
    };

    node.setPointerCapture(event.pointerId);
    node.classList.add('paper-panning');
  }

  function movePan(event: PointerEvent) {
    if (!pan || pan.pointer !== event.pointerId)
      return;

    event.preventDefault();
    event.stopImmediatePropagation();
    reveal = false;
    node.scrollLeft = pan.left - (event.clientX - pan.x);
    node.scrollTop = pan.top - (event.clientY - pan.y);
  }

  function finishPan(event: PointerEvent) {
    if (!pan || pan.pointer !== event.pointerId)
      return;

    if (event.type !== 'lostpointercapture') {
      event.preventDefault();
      event.stopImmediatePropagation();
    }

    pan = null;
    reveal = false;
    node.classList.remove('paper-panning');

    if (node.hasPointerCapture(event.pointerId))
      node.releasePointerCapture(event.pointerId);
  }

  function cancelPanClick(event: MouseEvent) {
    if (suppressPanClick && event.detail !== 0) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  }

  const detachTouch = attachTouchGestures(node, {
    panEnabled: () => Boolean(options.panEnabled),
    onStart: (pair, single) => {
      // Apply the last pending movement before rebasing a new contact count.
      if (pendingPinch) {
        if (frame !== null)
          cancelAnimationFrame(frame);

        reveal = false;
        flush();
      }

      pinch = {
        initial: pair, current: pair, single, zoom: options.zoom, scale: options.scale,
        left: node.scrollLeft, top: node.scrollTop
      };
      reveal = false;
      anchor = null;
    },
    onMove: pair => {
      if (!pinch)
        return;

      pinch = { ...pinch, current: pair };
      pendingPinch = pinch;
      reveal = false;

      if (!pinch.single) {
        const zoom = pinchZoom(pinch.zoom, pinch.initial.distance, pair.distance, options.minimum);

        if (zoom !== options.zoom)
          options.onZoom(zoom);
      }

      schedule();
    },
    onEnd: () => {
      pinch = null;
      reveal = false;
    }
  });

  node.addEventListener('wheel', wheel, { passive: false });
  node.addEventListener('keydown', keydown);
  node.addEventListener('scroll', scrolled);
  node.addEventListener('timeline-browse', browse);
  node.addEventListener('pointerdown', beginPan, true);
  node.addEventListener('pointermove', movePan, true);
  node.addEventListener('pointerup', finishPan, true);
  node.addEventListener('pointercancel', finishPan, true);
  node.addEventListener('lostpointercapture', finishPan, true);

  node.addEventListener('click', cancelPanClick, true);
  node.addEventListener('dblclick', cancelPanClick, true);

  schedule();

  return {
    update(next: ViewportOptions) {
      if (next.resetVersion !== options.resetVersion) {
        rewind = true;
        reveal = true;
      } else if (next.markerTick !== options.markerTick && !next.panEnabled) {
        reveal = true;
      }

      if (next.scale !== options.scale && !anchor && !rewind && !pinch && !pendingPinch)
        rememberAnchor(horizontalCenter(), lastScrollLeft, node.clientHeight / 2, lastScrollTop);

      // A score page can be replaced while its marker is still at the same tick.
      if (next.fallbackSelector !== options.fallbackSelector && next.markerTick !== null && !next.panEnabled)
        reveal = true;

      // Browsing in Pan mode must not snap back to a stationary marker
      // when returning to Edit. A subsequent playback tick resumes following.
      if (next.followEnabled === true && options.followEnabled === false)
        reveal = true;

      if ((next.panEnabled || next.followEnabled === false) && !rewind)
        reveal = false;

      options = next;
      if (options.memory)
        options.memory.following = options.followEnabled;

      if (reveal && observer && visibleWidth && !anchor && !rewind && !restore && !pendingPinch &&
          !next.vertical && !next.markerSelector && next.markerTick !== null) {
        const marker = (next.origin ?? 0) + next.markerTick * next.scale;
        // Recalculate the real extent at the right edge, even if a longer
        // arrangement or a zoom change arrived at the same time as playback.
        if (marker <= lastScrollLeft + visibleWidth - 48 &&
            followScroll(marker, lastScrollLeft, visibleWidth, maxLeft, next.pinnedLeft) === lastScrollLeft)
          reveal = false;
      }
      if (anchor || reveal || rewind || pendingPinch)
        schedule();
    },
    destroy() {
      // Scroll events retain the position even when a keyed parent removes the node.
      // Detached elements report zero geometry, so do not overwrite that snapshot.
      if (node.isConnected !== false)
        rememberPosition();
      observer?.disconnect();
      detachTouch();
      node.removeEventListener('click', cancelPanClick, true);
      node.removeEventListener('dblclick', cancelPanClick, true);
      node.removeEventListener('wheel', wheel);
      node.removeEventListener('keydown', keydown);
      node.removeEventListener('scroll', scrolled);
      node.removeEventListener('timeline-browse', browse);
      node.removeEventListener('pointerdown', beginPan, true);
      node.removeEventListener('pointermove', movePan, true);
      node.removeEventListener('pointerup', finishPan, true);
      node.removeEventListener('pointercancel', finishPan, true);
      node.removeEventListener('lostpointercapture', finishPan, true);

      if (pan) {
        node.classList.remove('paper-panning');
        pan = null;
      }

      if (frame !== null)
        cancelAnimationFrame(frame);
    }
  };
}

// Cancel a pending zoom anchor before applying an explicit browse position.
export function browseTimeline(node: HTMLElement, scrollLeft: number) {
  node.dispatchEvent(new CustomEvent('timeline-browse', { detail: scrollLeft }));
}
