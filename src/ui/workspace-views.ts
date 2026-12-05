// View state belongs to this editing session, not the composition or undo log.
export interface ScrollPosition {
  left: number;
  top: number;
  scale: number;
}

export interface WorkspaceView {
  position?: ScrollPosition;
  zoom?: number;
  page?: number;
  following?: boolean;
}

export class WorkspaceViews {
  private entries = new Map<string, WorkspaceView>();

  get(key: string, zoom?: number): WorkspaceView {
    let view = this.entries.get(key);

    if (!view) {
      view = { zoom };
      this.entries.set(key, view);
    }

    return view;
  }

  rewind() {
    for (const key of this.entries.keys())
      this.forgetPosition(key);
  }

  // Opening a section is an explicit navigation request, unlike selecting a track.
  forgetPosition(key: string) {
    const view = this.get(key);

    delete view.position;
    delete view.page;
    delete view.following;
  }
}

export function restoredScroll(position: ScrollPosition, scale: number, verticalScale: boolean) {
  const ratio = position.scale > 0 && scale > 0 ? scale / position.scale : 1;

  return {
    left: Math.max(0, position.left * ratio),
    top: Math.max(0, position.top * (verticalScale ? ratio : 1))
  };
}
