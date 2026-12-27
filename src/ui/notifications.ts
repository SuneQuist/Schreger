/** Transient, non-blocking messages. They never enter project history. */
export type NoticeTone = 'hint' | 'warning' | 'error' | 'storage';

export interface Notice {
  id: number;
  text: string;
  tone: NoticeTone;
  durationMs: number;
}

// Storage problems may need a backup or recovery action; leave those visible
// until dismissed instead of concealing the warning after a few seconds.
export const NOTICE_DURATION = {
  hint: 3200,
  warning: 4500,
  error: 6500,
  storage: 0
} as const;

export function makeNotice(id: number, text: string, tone: NoticeTone = 'hint'): Notice | null {
  const trimmed = text.trim();
  if (!trimmed) return null;

  return {
    id,
    text: trimmed,
    tone,
    durationMs: NOTICE_DURATION[tone]
  };
}


/** Separate timer scheduling from UI rendering, so stale notices cannot close newer ones. */
export interface NoticeClock {
  setTimeout(callback: () => void, delay: number): number;
  clearTimeout(id: number): void;
}

export function scheduleNoticeDismiss(notice: Notice, onDismiss: (id: number) => void, clock: NoticeClock): () => void {
  if (!notice.durationMs) return () => {};

  const timer = clock.setTimeout(() => onDismiss(notice.id), notice.durationMs);
  return () => clock.clearTimeout(timer);
}

// A repeated failed action should not keep restarting a notification timer.
// Always let a new storage problem through, even after explicit dismissal.
export function quietNotices() {
  let previous = '';
  let last = -Infinity;
  return (text: string, tone: NoticeTone, now: number) => {
    if (tone === 'hint') return false;
    if (tone === 'storage') return true;
    const key = tone + text.trim();
    if (key === previous && now - last < 12000) return false;
    previous = key;
    last = now;
    return true;
  };
}
