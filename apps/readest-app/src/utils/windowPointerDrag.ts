/**
 * Pointer-driven window move and resize for runtimes or input types whose
 * native drag does not work: the Linux CEF build (`needsPointerWindowControls`),
 * and touch/pen input on Windows where Win32's `WM_NCLBUTTONDOWN(HTCAPTION)`
 * only tracks the mouse button. The window is moved/resized through the window
 * plugin on every move, coalesced to one call per animation frame. Coordinates
 * are physical pixels; pointer positions come in CSS pixels (`screenX`/`screenY`)
 * and are scaled.
 */
import {
  getCurrentWindow,
  PhysicalPosition,
  PhysicalSize,
  type Window,
} from '@tauri-apps/api/window';

export type ResizeEdge = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';

export interface Frame {
  x: number;
  y: number;
  width: number;
  height: number;
}

export const MIN_WINDOW_SIZE = { width: 400, height: 300 };

/** New window frame for dragging `edge` by `delta`; moving edges stay under the pointer down to `min`. */
export const computeResizedFrame = (
  edge: ResizeEdge,
  start: Frame,
  delta: { dx: number; dy: number },
  min: { width: number; height: number },
): Frame => {
  let { x, y, width, height } = start;
  if (edge.includes('e')) {
    width = Math.max(min.width, start.width + delta.dx);
  }
  if (edge.includes('s')) {
    height = Math.max(min.height, start.height + delta.dy);
  }
  if (edge.includes('w')) {
    width = Math.max(min.width, start.width - delta.dx);
    x = start.x + start.width - width;
  }
  if (edge.includes('n')) {
    height = Math.max(min.height, start.height - delta.dy);
    y = start.y + start.height - height;
  }
  return { x, y, width, height };
};

export type DragStartEvent = MouseEvent | PointerEvent;

export interface PointerWindowMoveOptions {
  /** CSS px the pointer must move before an unmaximized window starts moving. */
  moveThreshold?: number;
  /** Element to capture the touch/pen pointer on so fast drags stay tracked outside the bar. */
  captureElement?: Element | null;
  /** Called once the gesture crosses the drag threshold and starts moving/restoring. */
  onDragStart?: () => void;
  /** Called if the pointer is released without ever crossing the drag threshold. */
  onTapWithoutDrag?: () => void;
}

const isNonMousePointerEvent = (event: DragStartEvent): event is PointerEvent =>
  'pointerId' in event && event.pointerType !== 'mouse';

const trackPointer = (
  startEvent: DragStartEvent,
  onDelta: (delta: { dx: number; dy: number }) => void,
  options?: {
    captureElement?: Element | null;
    initialDelta?: { dx: number; dy: number };
    onEnd?: (cancelled: boolean) => void;
  },
) => {
  const origin = { x: startEvent.screenX, y: startEvent.screenY };
  let frame: number | null = null;
  let latest = options?.initialDelta ?? { dx: 0, dy: 0 };

  const schedule = (dx: number, dy: number) => {
    latest = { dx, dy };
    if (frame === null) {
      frame = requestAnimationFrame(() => {
        frame = null;
        onDelta(latest);
      });
    }
  };

  if (isNonMousePointerEvent(startEvent)) {
    const pointerId = startEvent.pointerId;
    const captureEl =
      options?.captureElement ?? (startEvent.target instanceof Element ? startEvent.target : null);
    try {
      captureEl?.setPointerCapture?.(pointerId);
    } catch {
      // Capture may fail in synthetic test environments or detached elements.
    }

    const onMove = (e: PointerEvent) => {
      if (e.pointerId !== pointerId) return;
      schedule(e.screenX - origin.x, e.screenY - origin.y);
    };
    const finish = (cancelled: boolean) => {
      window.removeEventListener('pointermove', onMove, true);
      window.removeEventListener('pointerup', onUp, true);
      window.removeEventListener('pointercancel', onCancel, true);
      try {
        if (captureEl?.hasPointerCapture?.(pointerId)) {
          captureEl.releasePointerCapture(pointerId);
        }
      } catch {
        // Ignore if capture was already released.
      }
      if (frame !== null) {
        cancelAnimationFrame(frame);
        frame = null;
        if (!cancelled) onDelta(latest);
      }
      options?.onEnd?.(cancelled);
    };
    const onUp = (e: PointerEvent) => {
      if (e.pointerId !== pointerId) return;
      latest = { dx: e.screenX - origin.x, dy: e.screenY - origin.y };
      finish(false);
    };
    const onCancel = (e: PointerEvent) => {
      if (e.pointerId !== pointerId) return;
      finish(true);
    };
    window.addEventListener('pointermove', onMove, true);
    window.addEventListener('pointerup', onUp, true);
    window.addEventListener('pointercancel', onCancel, true);
    if (latest.dx !== 0 || latest.dy !== 0) {
      onDelta(latest);
    }
    return;
  }

  const onMove = (e: MouseEvent) => {
    schedule(e.screenX - origin.x, e.screenY - origin.y);
  };
  const onUp = () => {
    window.removeEventListener('mousemove', onMove, true);
    window.removeEventListener('mouseup', onUp, true);
    if (frame !== null) {
      // A quick drag can end before its only frame runs; apply it anyway.
      cancelAnimationFrame(frame);
      frame = null;
      onDelta(latest);
    }
    options?.onEnd?.(false);
  };
  window.addEventListener('mousemove', onMove, true);
  window.addEventListener('mouseup', onUp, true);
};

/** Counts move and resize presses, so a restore that finishes late can tell a newer press began. */
let gestures = 0;

/**
 * Tracks whether the pointer went up (and how far it moved) while the window
 * state was being read; tracking must not start after release, or the next
 * unrelated pointer move would drag the window from the stale origin.
 */
const watchRelease = (startEvent: DragStartEvent) => {
  let released = false;
  let cancelled = false;
  let latestDelta = { dx: 0, dy: 0 };

  if (isNonMousePointerEvent(startEvent)) {
    const pointerId = startEvent.pointerId;
    const onMove = (e: PointerEvent) => {
      if (e.pointerId !== pointerId) return;
      latestDelta = { dx: e.screenX - startEvent.screenX, dy: e.screenY - startEvent.screenY };
    };
    const onUp = (e: PointerEvent) => {
      if (e.pointerId !== pointerId) return;
      released = true;
    };
    const onCancel = (e: PointerEvent) => {
      if (e.pointerId !== pointerId) return;
      released = true;
      cancelled = true;
    };
    window.addEventListener('pointermove', onMove, true);
    window.addEventListener('pointerup', onUp, true);
    window.addEventListener('pointercancel', onCancel, true);
    return () => {
      window.removeEventListener('pointermove', onMove, true);
      window.removeEventListener('pointerup', onUp, true);
      window.removeEventListener('pointercancel', onCancel, true);
      return { released, cancelled, latestDelta };
    };
  }

  const onUp = () => {
    released = true;
  };
  window.addEventListener('mouseup', onUp, true);
  return () => {
    window.removeEventListener('mouseup', onUp, true);
    return { released, cancelled, latestDelta };
  };
};

/**
 * How far (CSS px) the top bar of a maximized or fullscreen window has to be
 * dragged before the window restores, so a click never changes its state.
 */
const RESTORE_DRAG_THRESHOLD = 8;

/**
 * Leaves fullscreen and maximized, then waits (up to 30 frames) for the window
 * manager to apply the restored size, which it does asynchronously.
 */
const restoreWindow = async (win: Window, fullscreen: boolean, before: PhysicalSize) => {
  if (fullscreen) await win.setFullscreen(false);
  await win.unmaximize();
  for (let i = 0; i < 30; i++) {
    await new Promise(requestAnimationFrame);
    const [maximized, size] = await Promise.all([win.isMaximized(), win.outerSize()]);
    if (!maximized && (size.width !== before.width || size.height !== before.height)) return size;
  }
  return win.outerSize();
};

/**
 * Restores a maximized or fullscreen window once its top bar is dragged, as
 * window managers do for native title bars: the press point stays under the
 * pointer at the same share of the window's width, then the window follows it.
 */
const restoreOnDrag = (
  win: Window,
  startEvent: DragStartEvent,
  start: PhysicalPosition,
  size: PhysicalSize,
  scale: number,
  fullscreen: boolean,
  gesture: number,
  initialDelta: { dx: number; dy: number },
  options?: PointerWindowMoveOptions,
) => {
  const grab = { x: startEvent.clientX * scale, y: startEvent.clientY * scale };
  let origin: { x: number; y: number } | null = null;
  let restoring = false;
  let latest = initialDelta;
  const follow = ({ dx, dy }: { dx: number; dy: number }) => {
    if (!origin) return;
    win.setPosition(
      new PhysicalPosition(Math.round(origin.x + dx * scale), Math.round(origin.y + dy * scale)),
    );
  };
  trackPointer(
    startEvent,
    (delta) => {
      latest = delta;
      if (origin) {
        follow(delta);
        return;
      }
      if (restoring || Math.hypot(delta.dx, delta.dy) < RESTORE_DRAG_THRESHOLD) return;
      restoring = true;
      options?.onDragStart?.();
      restoreWindow(win, fullscreen, size).then((restored) => {
        // The window was pressed again while the window manager was still restoring it.
        if (gesture !== gestures) return;
        origin = { x: start.x + grab.x - (grab.x / size.width) * restored.width, y: start.y };
        follow(latest);
      });
    },
    {
      captureElement: options?.captureElement,
      initialDelta,
      onEnd: (cancelled) => {
        if (!restoring && !cancelled) {
          options?.onTapWithoutDrag?.();
        }
      },
    },
  );
};

export const startPointerWindowMove = async (
  startEvent: DragStartEvent,
  options?: PointerWindowMoveOptions,
) => {
  const gesture = ++gestures;
  const stopWatching = watchRelease(startEvent);
  const win = getCurrentWindow();
  const [maximized, fullscreen, start, size, scale] = await Promise.all([
    win.isMaximized(),
    win.isFullscreen(),
    win.outerPosition(),
    win.outerSize(),
    win.scaleFactor(),
  ]);
  const { released, cancelled, latestDelta } = stopWatching();
  if (released) {
    if (!cancelled) options?.onTapWithoutDrag?.();
    return;
  }
  if (maximized || fullscreen) {
    restoreOnDrag(win, startEvent, start, size, scale, fullscreen, gesture, latestDelta, options);
    return;
  }
  const threshold = options?.moveThreshold ?? 0;
  let dragStarted = threshold <= 0;
  trackPointer(
    startEvent,
    ({ dx, dy }) => {
      if (!dragStarted) {
        if (Math.hypot(dx, dy) < threshold) return;
        dragStarted = true;
        options?.onDragStart?.();
      }
      win.setPosition(
        new PhysicalPosition(Math.round(start.x + dx * scale), Math.round(start.y + dy * scale)),
      );
    },
    {
      captureElement: options?.captureElement,
      initialDelta: latestDelta,
      onEnd: (endCancelled) => {
        if (!dragStarted && !endCancelled) {
          options?.onTapWithoutDrag?.();
        }
      },
    },
  );
};

export const startPointerWindowResize = async (startEvent: MouseEvent, edge: ResizeEdge) => {
  gestures++;
  const stopWatching = watchRelease(startEvent);
  const win = getCurrentWindow();
  if (await win.isMaximized()) {
    stopWatching();
    return;
  }
  const [position, size, scale] = await Promise.all([
    win.outerPosition(),
    win.outerSize(),
    win.scaleFactor(),
  ]);
  if (stopWatching().released) return;
  const start: Frame = { x: position.x, y: position.y, width: size.width, height: size.height };
  const min = { width: MIN_WINDOW_SIZE.width * scale, height: MIN_WINDOW_SIZE.height * scale };
  trackPointer(startEvent, ({ dx, dy }) => {
    const next = computeResizedFrame(edge, start, { dx: dx * scale, dy: dy * scale }, min);
    if (next.x !== start.x || next.y !== start.y) {
      win.setPosition(new PhysicalPosition(Math.round(next.x), Math.round(next.y)));
    }
    win.setSize(new PhysicalSize(Math.round(next.width), Math.round(next.height)));
  });
};
