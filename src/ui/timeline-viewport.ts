import { anchorScroll, followScroll, stepZoom, DEFAULT_ZOOM } from '../core/timeline';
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
  let reveal = true;
  let rewind = false;
  let pan: { pointer: number; x: number; y: number; left: number; top: number } | null = null;

  interface PinchSession {
    initial: TouchPair;
    current: TouchPair;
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

    const maxScroll = Math.max(0, node.scrollWidth - node.clientWidth);

    if (rewind) {
      node.scrollLeft = 0;

      if (options.vertical)
        node.scrollTop = 0;

      anchor = null;
      pendingPinch = null;
      pinch = null;
      rewind = false;
    } else if (pendingPinch) {
      const gesture = pendingPinch;
      const bounds = node.getBoundingClientRect();
      const origin = options.origin ?? 0;
      const inset = options.pinnedLeft ?? 0;
      const ratio = gesture.scale > 0 ? options.scale / gesture.scale : 1;
      const initialX = Math.max(inset, gesture.initial.center.clientX - bounds.left - node.clientLeft);
      const currentX = Math.max(inset, gesture.current.center.clientX - bounds.left - node.clientLeft);
      const initialY = gesture.initial.center.clientY - bounds.top - node.clientTop;
      const currentY = gesture.current.center.clientY - bounds.top - node.clientTop;

      node.scrollLeft = pinchScroll(gesture.left, initialX, currentX, ratio, origin, maxScroll);
      node.scrollTop = pinchScroll(gesture.top, initialY, currentY, options.vertical ? ratio : 1, 0,
        Math.max(0, node.scrollHeight - node.clientHeight));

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

    if (reveal && !pinch && !pendingPinch) {
      const marker = markerPosition();

      if (marker !== null) {
        node.scrollLeft = followScroll(
          marker.x, node.scrollLeft, node.clientWidth, maxScroll, options.pinnedLeft
        );

        if (options.vertical && marker.y !== undefined) {
          node.scrollTop = followScroll(
            marker.y, node.scrollTop, node.clientHeight,
            Math.max(0, node.scrollHeight - node.clientHeight)
          );
        }
      }

      reveal = false;
    }

    lastScrollLeft = node.scrollLeft;
    lastScrollTop = node.scrollTop;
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

  function scrolled() {
    lastScrollLeft = node.scrollLeft;
    lastScrollTop = node.scrollTop;
  }

  function beginPan(event: PointerEvent) {
    if (!options.vertical || event.button !== 1)
      return;

    event.preventDefault();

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

    node.scrollLeft = pan.left - (event.clientX - pan.x);
    node.scrollTop = pan.top - (event.clientY - pan.y);
  }

  function finishPan(event: PointerEvent) {
    if (!pan || pan.pointer !== event.pointerId)
      return;

    pan = null;
    node.classList.remove('paper-panning');

    if (node.hasPointerCapture(event.pointerId))
      node.releasePointerCapture(event.pointerId);
  }

  const detachTouch = attachTouchGestures(node, {
    onStart: pair => {
      pinch = {
        initial: pair, current: pair, zoom: options.zoom, scale: options.scale,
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

      const zoom = pinchZoom(pinch.zoom, pinch.initial.distance, pair.distance, options.minimum);

      if (zoom !== options.zoom)
        options.onZoom(zoom);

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
  node.addEventListener('pointerdown', beginPan);
  node.addEventListener('pointermove', movePan);
  node.addEventListener('pointerup', finishPan);
  node.addEventListener('pointercancel', finishPan);
  node.addEventListener('lostpointercapture', finishPan);

  schedule();

  return {
    update(next: ViewportOptions) {
      if (next.resetVersion !== options.resetVersion) {
        rewind = true;
        reveal = true;
      } else if (next.markerTick !== options.markerTick) {
        reveal = true;
      }

      if (next.scale !== options.scale && !anchor && !rewind && !pinch && !pendingPinch)
        rememberAnchor(horizontalCenter(), lastScrollLeft, node.clientHeight / 2, lastScrollTop);

      // A score page can be replaced while its marker is still at the same tick.
      if (next.fallbackSelector !== options.fallbackSelector && next.markerTick !== null)
        reveal = true;

      options = next;

      if (anchor || reveal || rewind || pendingPinch)
        schedule();
    },
    destroy() {
      detachTouch();
      node.removeEventListener('wheel', wheel);
      node.removeEventListener('keydown', keydown);
      node.removeEventListener('scroll', scrolled);
      node.removeEventListener('pointerdown', beginPan);
      node.removeEventListener('pointermove', movePan);
      node.removeEventListener('pointerup', finishPan);
      node.removeEventListener('pointercancel', finishPan);
      node.removeEventListener('lostpointercapture', finishPan);

      if (pan) {
        node.classList.remove('paper-panning');
        pan = null;
      }

      if (frame !== null)
        cancelAnimationFrame(frame);
    }
  };
}
