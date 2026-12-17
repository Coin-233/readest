/**
 * Pointer-driven window move and resize for runtimes or input types whose
 * native drag does not work: the Linux CEF build (`needsPointerWindowControls`),
 * and touch/pen input on Windows where Win32's `WM_NCLBUTTONDOWN(HTCAPTION)`
 * only tracks the mouse button.
 *
 * Mouse drags (Linux CEF) use `screenX`/`screenY` deltas coalesced per frame.
 * Touch/pen drags (Windows WebView2) use serialized viewport-relative
 * `clientX`/`clientY` deltas scaled by `window.devicePixelRatio` with a
 * post-move frame settle, avoiding two WebView2 bugs with `PointerEvent.screenX`:
 *   1. `screenX` is derived from a cached `window.screenX` that lags `SetWindowPos`
 *      by 1-2 frames, creating a feedback loop that makes the window twitch.
 *   2. On HiDPI Windows touchscreens, `PointerEvent.screenX` scaling can diverge
 *      from `win.scaleFactor()`, causing drag distance to mismatch finger travel.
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

const getCssToPhysicalScale = (fallbackScale: number): number =>
  typeof window !== 'undefined' && window.devicePixelRatio > 0
    ? window.devicePixelRatio
    : fallbackScale;

const waitNextFrame = () =>
  new Promise<void>((resolve) => {
    requestAnimationFrame(() => resolve());
  });

const trackMouse = (
  startEvent: MouseEvent,
  onDelta: (delta: { dx: number; dy: number }) => void,
  onEnd?: () => void,
) => {
  const origin = { x: startEvent.screenX, y: startEvent.screenY };
  let frame: number | null = null;
  let latest = { dx: 0, dy: 0 };

  const onMove = (e: MouseEvent) => {
    latest = { dx: e.screenX - origin.x, dy: e.screenY - origin.y };
    if (frame === null) {
      frame = requestAnimationFrame(() => {
        frame = null;
        onDelta(latest);
      });
    }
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
    onEnd?.();
  };
  window.addEventListener('mousemove', onMove, true);
  window.addEventListener('mouseup', onUp, true);
};

/** Counts move and resize presses, so a restore that finishes late can tell a newer press began. */
let gestures = 0;

/**
 * Tracks whether the pointer went up (and its latest viewport coordinates) while
 * initial window state was being read asynchronously.
 */
const watchRelease = (startEvent: DragStartEvent) => {
  let released = false;
  let cancelled = false;
  let latestClient = { x: startEvent.clientX, y: startEvent.clientY };

  if (isNonMousePointerEvent(startEvent)) {
    const pointerId = startEvent.pointerId;
    const onMove = (e: PointerEvent) => {
      if (e.pointerId !== pointerId) return;
      latestClient = { x: e.clientX, y: e.clientY };
    };
    const onUp = (e: PointerEvent) => {
      if (e.pointerId !== pointerId) return;
      latestClient = { x: e.clientX, y: e.clientY };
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
      return { released, cancelled, latestClient };
    };
  }

  const onUp = () => {
    released = true;
  };
  window.addEventListener('mouseup', onUp, true);
  return () => {
    window.removeEventListener('mouseup', onUp, true);
    return { released, cancelled, latestClient };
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
    await waitNextFrame();
    const [maximized, size] = await Promise.all([win.isMaximized(), win.outerSize()]);
    if (!maximized && (size.width !== before.width || size.height !== before.height)) return size;
  }
  return win.outerSize();
};

/**
 * Restores a maximized or fullscreen window once its top bar is dragged with
 * a mouse (Linux CEF path).
 */
const restoreMouseOnDrag = (
  win: Window,
  startEvent: MouseEvent,
  start: PhysicalPosition,
  size: PhysicalSize,
  scale: number,
  fullscreen: boolean,
  gesture: number,
  options?: PointerWindowMoveOptions,
) => {
  const grab = { x: startEvent.clientX * scale, y: startEvent.clientY * scale };
  let origin: { x: number; y: number } | null = null;
  let restoring = false;
  let latest = { dx: 0, dy: 0 };
  const follow = ({ dx, dy }: { dx: number; dy: number }) => {
    if (!origin) return;
    win.setPosition(
      new PhysicalPosition(Math.round(origin.x + dx * scale), Math.round(origin.y + dy * scale)),
    );
  };
  trackMouse(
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
    () => {
      if (!restoring) {
        options?.onTapWithoutDrag?.();
      }
    },
  );
};

/**
 * Serialized, viewport-relative touch/pen window move.
 *
 * Each step computes the finger's displacement from the grab point in CSS
 * pixels (`e.clientX - grabClient.x`), converts to physical pixels via
 * `window.devicePixelRatio`, shifts the window's known physical position,
 * re-reads `outerPosition()` (respecting OS clamping at screen edges), and
 * waits one animation frame before accepting the next `pointermove` so stale
 * pre-move coordinates are never re-applied.
 */
const runTouchPointerWindowMove = (
  win: Window,
  startEvent: PointerEvent,
  initialPos: PhysicalPosition,
  initialSize: PhysicalSize,
  fallbackScale: number,
  isMaximizedOrFullscreen: boolean,
  isFullscreen: boolean,
  gesture: number,
  initialClient: { x: number; y: number },
  options?: PointerWindowMoveOptions,
) => {
  const pointerId = startEvent.pointerId;
  const captureEl =
    options?.captureElement ?? (startEvent.target instanceof Element ? startEvent.target : null);
  try {
    captureEl?.setPointerCapture?.(pointerId);
  } catch {
    // Capture may fail in synthetic test environments or detached elements.
  }

  const grabClient = { x: startEvent.clientX, y: startEvent.clientY };
  let currentPos = { x: initialPos.x, y: initialPos.y };
  let needsRestore = isMaximizedOrFullscreen;
  const threshold = needsRestore ? RESTORE_DRAG_THRESHOLD : (options?.moveThreshold ?? 0);
  let dragStarted = !needsRestore && threshold <= 0;
  let inFlight = false;
  let ended = false;

  const cleanup = () => {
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
  };

  const applyClientPoint = (clientX: number, clientY: number) => {
    if (ended || inFlight || gesture !== gestures) return;

    const deltaCssX = clientX - grabClient.x;
    const deltaCssY = clientY - grabClient.y;

    if (!dragStarted) {
      if (Math.hypot(deltaCssX, deltaCssY) < threshold) return;
      dragStarted = true;
      options?.onDragStart?.();
    }

    const dpr = getCssToPhysicalScale(fallbackScale);

    if (needsRestore) {
      needsRestore = false;
      inFlight = true;
      const grabPhysX = grabClient.x * dpr;
      const grabPhysY = grabClient.y * dpr;
      const fingerScreenPhysX = currentPos.x + clientX * dpr;
      const fingerScreenPhysY = currentPos.y + clientY * dpr;

      void (async () => {
        try {
          const restored = await restoreWindow(win, isFullscreen, initialSize);
          if (gesture !== gestures) return;
          const shareX = initialSize.width > 0 ? grabPhysX / initialSize.width : 0.5;
          const restoredGrabPhysX = shareX * restored.width;
          grabClient.x = restoredGrabPhysX / dpr;
          const nextX = Math.round(fingerScreenPhysX - restoredGrabPhysX);
          const nextY = Math.round(fingerScreenPhysY - grabPhysY);
          await win.setPosition(new PhysicalPosition(nextX, nextY));
          currentPos = await win.outerPosition();
          await waitNextFrame();
        } finally {
          inFlight = false;
        }
      })();
      return;
    }

    const dxPhys = Math.round(deltaCssX * dpr);
    const dyPhys = Math.round(deltaCssY * dpr);
    if (dxPhys === 0 && dyPhys === 0) return;

    inFlight = true;
    const nextX = Math.round(currentPos.x + dxPhys);
    const nextY = Math.round(currentPos.y + dyPhys);

    void (async () => {
      try {
        await win.setPosition(new PhysicalPosition(nextX, nextY));
        if (gesture !== gestures) return;
        currentPos = await win.outerPosition();
        await waitNextFrame();
      } finally {
        inFlight = false;
      }
    })();
  };

  const onMove = (e: PointerEvent) => {
    if (e.pointerId !== pointerId) return;
    applyClientPoint(e.clientX, e.clientY);
  };

  const onUp = (e: PointerEvent) => {
    if (e.pointerId !== pointerId) return;
    if (!ended) {
      applyClientPoint(e.clientX, e.clientY);
    }
    ended = true;
    cleanup();
    if (!dragStarted) {
      options?.onTapWithoutDrag?.();
    }
  };

  const onCancel = (e: PointerEvent) => {
    if (e.pointerId !== pointerId) return;
    ended = true;
    cleanup();
  };

  window.addEventListener('pointermove', onMove, true);
  window.addEventListener('pointerup', onUp, true);
  window.addEventListener('pointercancel', onCancel, true);

  if (initialClient.x !== grabClient.x || initialClient.y !== grabClient.y) {
    applyClientPoint(initialClient.x, initialClient.y);
  }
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
  const { released, cancelled, latestClient } = stopWatching();
  if (released) {
    if (!cancelled) options?.onTapWithoutDrag?.();
    return;
  }

  if (isNonMousePointerEvent(startEvent)) {
    runTouchPointerWindowMove(
      win,
      startEvent,
      start,
      size,
      scale,
      maximized || fullscreen,
      fullscreen,
      gesture,
      latestClient,
      options,
    );
    return;
  }

  if (maximized || fullscreen) {
    restoreMouseOnDrag(win, startEvent, start, size, scale, fullscreen, gesture, options);
    return;
  }

  const threshold = options?.moveThreshold ?? 0;
  let dragStarted = threshold <= 0;
  trackMouse(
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
    () => {
      if (!dragStarted) {
        options?.onTapWithoutDrag?.();
      }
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
  trackMouse(startEvent, ({ dx, dy }) => {
    const next = computeResizedFrame(edge, start, { dx: dx * scale, dy: dy * scale }, min);
    if (next.x !== start.x || next.y !== start.y) {
      win.setPosition(new PhysicalPosition(Math.round(next.x), Math.round(next.y)));
    }
    win.setSize(new PhysicalSize(Math.round(next.width), Math.round(next.height)));
  });
};
