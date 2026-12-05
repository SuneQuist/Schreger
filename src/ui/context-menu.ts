import { clamp } from '../core/project';

export interface ContextPoint {
  clientX: number;
  clientY: number;
}

export interface TimelineContext extends ContextPoint {
  tick: number;
}

export interface ContextAction {
  label: string;
  shortcut?: string;
  disabled?: boolean;
  destructive?: boolean;
  run: () => void;
}

// Keep the entire popup inside the window, including near the right/bottom
// edges. Anchor the popup to the pointer, not to the playback position.
export function contextMenuPosition(point: ContextPoint,
  width: number, height: number, viewportWidth: number, viewportHeight: number) {
  const margin = 8;

  return {
    left: clamp(point.clientX, margin, Math.max(margin, viewportWidth - width - margin)),
    top: clamp(point.clientY, margin, Math.max(margin, viewportHeight - height - margin))
  };
}

export function isTouchContext(event: MouseEvent): boolean {
  const capabilities = (event as MouseEvent & { sourceCapabilities?: { firesTouchEvents: boolean } }).sourceCapabilities;

  return ('pointerType' in event && event.pointerType === 'touch') || capabilities?.firesTouchEvents === true;
}
