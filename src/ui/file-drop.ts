interface FileDropOptions {
  canDrop: () => boolean;
  onActive: (active: boolean) => void;
  onFiles: (files: File[], event: DragEvent) => void;
}

export function isFileDrag(transfer: Pick<DataTransfer, 'types' | 'files'> | null): boolean {
  return Boolean(transfer && (
    Array.from(transfer.types).includes('Files') || transfer.files.length > 0
  ));
}

// A single window-level listener handles both the workspace and the import
// dialog. Internal track drags never reach this file-only import path.
export function attachFileDrop(target: EventTarget, options: FileDropOptions): () => void {
  let depth = 0;
  let active = false;

  function setActive(next: boolean) {
    if (active === next)
      return;

    active = next;
    options.onActive(active);
  }

  function reset() {
    depth = 0;
    setActive(false);
  }

  function allowFileDrag(event: DragEvent) {
    // Prevent the browser from navigating to a file, even when import is locked.
    event.preventDefault();

    const allowed = options.canDrop();

    if (event.dataTransfer)
      event.dataTransfer.dropEffect = allowed ? 'copy' : 'none';

    setActive(allowed);
  }

  function enter(event: Event) {
    const drag = event as DragEvent;

    if (!isFileDrag(drag.dataTransfer))
      return;

    depth++;
    allowFileDrag(drag);
  }

  function over(event: Event) {
    const drag = event as DragEvent;

    if (isFileDrag(drag.dataTransfer))
      allowFileDrag(drag);
  }

  function leave() {
    // Moving between nested controls produces extra enter/leave events.
    depth = Math.max(0, depth - 1);

    if (!depth)
      reset();
  }

  function drop(event: Event) {
    const drag = event as DragEvent;

    if (!isFileDrag(drag.dataTransfer))
      return;

    event.preventDefault();
    event.stopPropagation();
    reset();

    const files = Array.from(drag.dataTransfer?.files ?? []);

    // Let the application explain why a drop was refused rather than silently
    // losing the user's file when playback or another operation is active.
    options.onFiles(files, drag);
  }

  const capture = { capture: true };

  target.addEventListener('dragenter', enter, capture);
  target.addEventListener('dragover', over, capture);
  target.addEventListener('dragleave', leave, capture);
  target.addEventListener('drop', drop, capture);
  target.addEventListener('dragend', reset, capture);
  target.addEventListener('blur', reset);

  return () => {
    target.removeEventListener('dragenter', enter, capture);
    target.removeEventListener('dragover', over, capture);
    target.removeEventListener('dragleave', leave, capture);
    target.removeEventListener('drop', drop, capture);
    target.removeEventListener('dragend', reset, capture);
    target.removeEventListener('blur', reset);
    reset();
  };
}
