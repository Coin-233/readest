import clsx from 'clsx';
import React, { useState, useRef, useEffect, useLayoutEffect, useCallback } from 'react';
import { IoChevronBack, IoChevronForward } from 'react-icons/io5';
import { useTranslation } from '@/hooks/useTranslation';
import { useKeyDownActions } from '@/hooks/useKeyDownActions';
import { useEnv } from '@/context/EnvContext';
import { useThemeStore } from '@/store/themeStore';
import { Insets } from '@/types/misc';
import { eventDispatcher } from '@/utils/event';
import { canShareText } from '@/utils/share';
import { dataUrlToBytes, imageExtensionFromMime } from '@/utils/image';
import { mountDarkMonochromeFilter } from '@/utils/imageBackground';
import {
  isLightColor,
  probeImageInk,
  resolveImagePlate,
  type ImageInk,
  type ImageRenderStyle,
} from '@/app/reader/utils/imageRenderStyle';
import type { PinnedImageData } from './PinnedImage';
import ZoomControls from './ZoomControls';
import { ImageMenu } from './ImageContextMenu';

interface ImageViewerProps {
  gridInsets: Insets;
  src: string | null;
  // Adjacent images for continuous horizontal swipe transitions on touch devices.
  previousSrc?: string | null;
  nextSrc?: string | null;
  previousRenderStyle?: ImageRenderStyle | null;
  nextRenderStyle?: ImageRenderStyle | null;
  // The image's description (its `alt` text), shown over the zoomed image when
  // the book provides one (#5232).
  caption?: string;
  // How the book page drew this image (its `filter` and the plate it filled the
  // transparent area with). The raw bitmap on the viewer's dimmed backdrop is
  // not what the page shows: an ornament whose white background is transparency
  // renders as dark ink on a dark backdrop and vanishes. The viewer copies it
  // without Transparent Image Background's filter (#8109). Absent for images the
  // reader does not lay out itself (a book cover, a dictionary illustration).
  renderStyle?: ImageRenderStyle | null;
  onClose: () => void;
  onPrevious?: () => void;
  onNext?: () => void;
  onPin?: (image: PinnedImageData) => void;
}

const MIN_SCALE = 0.5;
const MAX_SCALE = 8;
const ZOOM_STEP = 1.2;
const WHEEL_SENSITIVITY = 0.001;
// Double-click magnification used when 1:1 is not a zoom in (see
// `doubleClickScale`), which is what double-click always did before.
const FALLBACK_DOUBLE_CLICK_SCALE = 2;
// How long after the last scale change (and past the 0.05s discrete-zoom
// transition) a settled zoom is committed into the layout size.
const COMMIT_ZOOM_DELAY_MS = 100;
// Committed layout cap in device pixels on the long side: enough for full
// detail on any book illustration, while a huge scan can't balloon the layer
// backing store and OOM the iOS WebContent process (cf. #5118).
const MAX_COMMIT_RASTER_DIM = 4096;
const SWIPE_LOCK_PX = 10;
const SWIPE_X_MIN_PX = 50;
const SWIPE_X_FLICK_PX = 25;
const SWIPE_X_FLICK_VELOCITY = 0.35; // px/ms
const SWIPE_Y_DISMISS_PX = 100;
const SWIPE_Y_FLICK_PX = 40;
const SWIPE_Y_FLICK_VELOCITY = 0.45; // px/ms
const DOUBLE_TAP_DELAY_MS = 300;
const DOUBLE_TAP_MAX_DIST_PX = 30;
const CLICK_SUPPRESS_AFTER_GESTURE_MS = 300;
const SLIDE_GAP_PX = 24;
const SWIPE_SETTLE_TRANSITION = 'transform 0.24s cubic-bezier(0.22, 1, 0.36, 1)';
const SWIPE_FALLBACK_RESET_MS = 320;

const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

const parseTranslateX = (transform: string): number | null => {
  if (!transform || transform === 'none') return null;
  const matrix2d = /^matrix\(([^)]+)\)$/.exec(transform);
  if (matrix2d) {
    const parts = matrix2d[1]!.split(',').map((v) => Number.parseFloat(v.trim()));
    return Number.isFinite(parts[4]) ? parts[4]! : null;
  }
  const matrix3d = /^matrix3d\(([^)]+)\)$/.exec(transform);
  if (matrix3d) {
    const parts = matrix3d[1]!.split(',').map((v) => Number.parseFloat(v.trim()));
    return Number.isFinite(parts[12]) ? parts[12]! : null;
  }
  return null;
};

const buildAdjacentImageStyle = (
  style?: ImageRenderStyle | null,
): React.CSSProperties | undefined => {
  if (!style) return undefined;
  const filter = style.filter?.replace(/url\([^)]*readest-white-transparent[^)]*\)/, '').trim();
  const plate = isLightColor(style.plate) === true ? style.plate : null;
  if ((!filter || filter === 'none') && !plate) return undefined;
  return {
    ...(filter && filter !== 'none' ? { filter } : {}),
    ...(plate ? { backgroundColor: plate } : {}),
  };
};

type TouchGestureMode = 'none' | 'pending' | 'swipe-x' | 'swipe-y' | 'pan' | 'pinch';

interface PendingSwipeTransition {
  direction: 'next' | 'prev';
  fromSrc: string | null;
  releaseOffsetX: number;
  pitch: number;
}

const ImageViewer: React.FC<ImageViewerProps> = ({
  src,
  previousSrc,
  nextSrc,
  previousRenderStyle,
  nextRenderStyle,
  caption,
  renderStyle,
  onClose,
  onPrevious,
  onNext,
  onPin,
  gridInsets,
}) => {
  const _ = useTranslation();
  const { appService } = useEnv();
  const isIPhoneDuo = useThemeStore((s) => s.isIPhoneDuo);
  const themeCode = useThemeStore((s) => s.themeCode);
  // On Android the button saves straight to the photo gallery (the share sheet
  // can't save to a file there); elsewhere it shares where supported, else
  // exports. The affordance reflects the actual action.
  const saveToGallery = appService?.isAndroidApp ?? false;
  const canShare = !saveToGallery && canShareText(appService);
  const [scale, setScale] = useState(1);
  // `scale` is relative to the fit-to-screen size, which says nothing about how
  // much of the image's own resolution is on screen: fitting a 1600px
  // illustration into an 800-device-pixel box paints it at half its detail.
  // `pixelPerfectScale` is the `scale` at which one image pixel covers exactly
  // one device pixel, so the zoom badge can report true resolution instead of a
  // fit-relative number that meant something different on every device (#5362).
  const [pixelPerfectScale, setPixelPerfectScale] = useState<number | null>(null);
  // The image's fit-to-screen size in CSS px, and the zoom factor committed
  // into its layout size. iOS WebKit rasterizes the image at its layout size
  // and only stretches that raster for `transform: scale`, so zooming in
  // showed a fit-to-screen resolution image no matter how much detail the
  // source had (#5633); Chromium re-rasterizes at the transformed scale, which
  // is why the same code was sharp on Android. Settled zoom is therefore
  // committed into the layout size (fit × renderScale) so WebKit repaints the
  // image with enough pixels, and the transform carries only the in-flight
  // gesture (scale / renderScale).
  const [fitSize, setFitSize] = useState<{ width: number; height: number } | null>(null);
  const [renderScale, setRenderScale] = useState(1);
  const [position, setPosition] = useState({ x: 0, y: 0 });
  const [swipeOffset, setSwipeOffset] = useState({ x: 0, y: 0 });
  const [suppressTrackTransition, setSuppressTrackTransition] = useState(false);
  const [menuPosition, setMenuPosition] = useState<{ x: number; y: number } | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [isWheelZooming, setIsWheelZooming] = useState(false);
  const [showZoomLabel, setShowZoomLabel] = useState(true);
  // Chrome drawn over the artwork — the top-right controls and the caption —
  // never times out on its own, so tapping the image is what gets it off the
  // image (#5232, #6154).
  const [showChrome, setShowChrome] = useState(true);
  const scaleRef = useRef(scale);
  scaleRef.current = scale;
  const positionRef = useRef(position);
  positionRef.current = position;
  const swipeOffsetRef = useRef(swipeOffset);
  swipeOffsetRef.current = swipeOffset;
  const dragStart = useRef({ x: 0, y: 0 });
  const wasDragging = useRef(false);
  const lastGestureEndTimeRef = useRef(0);
  const lastTapRef = useRef<{ time: number; x: number; y: number } | null>(null);
  const touchGestureRef = useRef<{
    mode: TouchGestureMode;
    startX: number;
    startY: number;
    startTime: number;
    lastSampleX: number;
    lastSampleTime: number;
    recentVelocityX: number | null;
    edgeCarryoverActive: boolean;
    lockedPanY: number;
    pinchStartDistance: number;
    pinchStartScale: number;
    pinchStartPos: { x: number; y: number };
    pinchStartMid: { x: number; y: number };
  }>({
    mode: 'none',
    startX: 0,
    startY: 0,
    startTime: 0,
    lastSampleX: 0,
    lastSampleTime: 0,
    recentVelocityX: null,
    edgeCarryoverActive: false,
    lockedPanY: 0,
    pinchStartDistance: 0,
    pinchStartScale: 1,
    pinchStartPos: { x: 0, y: 0 },
    pinchStartMid: { x: 0, y: 0 },
  });
  const containerRef = useRef<HTMLDivElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const imageRef = useRef<HTMLImageElement>(null);
  const zoomLabelTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const wheelZoomEndTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const swipeFallbackTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flipRafRef = useRef<number | null>(null);
  const flipInnerRafRef = useRef<number | null>(null);
  const pendingSwipeTransitionRef = useRef<PendingSwipeTransition | null>(null);
  // Suppresses the transform transition for the render that commits a zoom
  // into the layout size: that render swaps layout size and transform in the
  // same frame, and animating the transform part would wobble the image.
  const commitJustApplied = useRef(false);

  // Escape (desktop) and Android Back key → close the viewer.
  useKeyDownActions({ onCancel: onClose });

  const measureFit = useCallback(() => {
    const img = imageRef.current;
    // Computed from the container rect instead of `offsetWidth` because once a
    // zoom is committed the laid-out size is no longer the fit size. Replicates
    // the pre-measure CSS fit (`width/height: auto` capped by `maxWidth/
    // maxHeight: 100%`): shrink to the container, never upscale.
    const containerRect = containerRef.current?.getBoundingClientRect();
    if (!img?.naturalWidth || !img.naturalHeight) return;
    if (!containerRect?.width || !containerRect.height) return;
    const fitRatio = Math.min(
      1,
      containerRect.width / img.naturalWidth,
      containerRect.height / img.naturalHeight,
    );
    const fitWidth = img.naturalWidth * fitRatio;
    const dpr = window.devicePixelRatio || 1;
    setFitSize({ width: fitWidth, height: img.naturalHeight * fitRatio });
    setPixelPerfectScale(img.naturalWidth / (fitWidth * dpr));
  }, []);

  // The page's filter, copied below, names its definition by id.
  useEffect(() => mountDarkMonochromeFilter(document, themeCode.fg), [themeCode.fg]);

  const cancelSwipeAnimations = useCallback(() => {
    if (swipeFallbackTimeoutRef.current) {
      clearTimeout(swipeFallbackTimeoutRef.current);
      swipeFallbackTimeoutRef.current = null;
    }
    if (flipRafRef.current !== null) {
      cancelAnimationFrame(flipRafRef.current);
      flipRafRef.current = null;
    }
    if (flipInnerRafRef.current !== null) {
      cancelAnimationFrame(flipInnerRafRef.current);
      flipInnerRafRef.current = null;
    }
  }, []);

  // A cached image can already be decoded before the load event would fire, and
  // rotating the device or resizing the window changes the fit size. Reset zoom
  // and pan when switching to another image so the next image opens cleanly.
  // When the switch came from a horizontal swipe, preserve the incoming image's
  // on-screen position for one frame (FLIP) and let it glide smoothly to 0.
  useIsomorphicLayoutEffect(() => {
    setScale(1);
    scaleRef.current = 1;
    setPosition({ x: 0, y: 0 });
    positionRef.current = { x: 0, y: 0 };
    setPixelPerfectScale(null);
    setFitSize(null);
    setRenderScale(1);
    measureFit();

    const pending = pendingSwipeTransitionRef.current;
    if (pending && pending.fromSrc !== src) {
      pendingSwipeTransitionRef.current = null;
      cancelSwipeAnimations();

      const computedX = trackRef.current
        ? parseTranslateX(window.getComputedStyle(trackRef.current).transform)
        : null;
      const liveX = computedX ?? pending.releaseOffsetX;
      const rawFlipX = pending.direction === 'next' ? liveX + pending.pitch : liveX - pending.pitch;
      const flipOffsetX =
        pending.direction === 'next'
          ? Math.max(0, Math.min(pending.pitch, rawFlipX))
          : Math.min(0, Math.max(-pending.pitch, rawFlipX));

      if (Math.abs(flipOffsetX) > 2) {
        setSuppressTrackTransition(true);
        swipeOffsetRef.current = { x: flipOffsetX, y: 0 };
        setSwipeOffset({ x: flipOffsetX, y: 0 });
        flipRafRef.current = requestAnimationFrame(() => {
          flipRafRef.current = null;
          flipInnerRafRef.current = requestAnimationFrame(() => {
            flipInnerRafRef.current = null;
            setSuppressTrackTransition(false);
            swipeOffsetRef.current = { x: 0, y: 0 };
            setSwipeOffset({ x: 0, y: 0 });
          });
        });
      } else {
        setSuppressTrackTransition(true);
        swipeOffsetRef.current = { x: 0, y: 0 };
        setSwipeOffset({ x: 0, y: 0 });
        flipRafRef.current = requestAnimationFrame(() => {
          flipRafRef.current = null;
          setSuppressTrackTransition(false);
        });
      }
      return;
    }

    cancelSwipeAnimations();
    pendingSwipeTransitionRef.current = null;
    setSuppressTrackTransition(false);
    swipeOffsetRef.current = { x: 0, y: 0 };
    setSwipeOffset({ x: 0, y: 0 });
  }, [src, measureFit, cancelSwipeAnimations]);

  // Android's navigation buttons move some time after a rotation (#9231).
  useEffect(() => {
    window.addEventListener('resize', measureFit);
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measureFit) : null;
    if (containerRef.current) observer?.observe(containerRef.current);
    return () => {
      window.removeEventListener('resize', measureFit);
      observer?.disconnect();
    };
  }, [measureFit]);

  // Commit a settled zoom into the layout size (see the `fitSize` note). The
  // commit is clamped to 1:1 with the image's resolution — beyond that the
  // transform magnifies, as extra raster pixels would add memory but no
  // detail — and to the raster budget for huge images.
  useEffect(() => {
    if (isDragging || isWheelZooming || !fitSize || !pixelPerfectScale) return;
    const dpr = window.devicePixelRatio || 1;
    const budgetScale = MAX_COMMIT_RASTER_DIM / (Math.max(fitSize.width, fitSize.height) * dpr);
    const target = Math.min(
      Math.max(scale, 1),
      Math.max(1, Math.min(pixelPerfectScale, budgetScale)),
    );
    if (target === renderScale) return;
    const timer = setTimeout(() => {
      commitJustApplied.current = true;
      setRenderScale(target);
    }, COMMIT_ZOOM_DELAY_MS);
    return () => clearTimeout(timer);
  }, [scale, isDragging, isWheelZooming, fitSize, pixelPerfectScale, renderScale]);

  // Clear after the committing render: the next transform-changing render
  // recomputes the transition with the flag down, restoring the smoothing.
  useEffect(() => {
    commitJustApplied.current = false;
  }, [renderScale]);

  // Percentage of the image's own resolution: 100% means one image pixel per
  // device pixel, so it reads the same on every device and matches what an
  // external image viewer shows for the extracted file.
  const zoomPercent = Math.round((scale / (pixelPerfectScale ?? 1)) * 100);
  // A large illustration in a small window can need more than MAX_SCALE just to
  // reach its own resolution; never cap zoom below 1:1.
  const maxScale = pixelPerfectScale ? Math.max(MAX_SCALE, pixelPerfectScale * 2) : MAX_SCALE;
  // Jump straight to 1:1, unless the image is small enough that fitting already
  // oversamples it (`pixelPerfectScale` < 1), where 1:1 would zoom *out*.
  const doubleClickScale =
    pixelPerfectScale && pixelPerfectScale > 1 ? pixelPerfectScale : FALLBACK_DOUBLE_CLICK_SCALE;

  // A macOS trackpad pinch arrives as a rapid stream of ctrl+wheel events.
  // Flag the gesture as active so the transform transition is suppressed while
  // it streams (see the transition note below), then clear it shortly after the
  // last event since wheel has no explicit gesture-end.
  const markWheelZooming = () => {
    setIsWheelZooming(true);
    if (wheelZoomEndTimeoutRef.current) {
      clearTimeout(wheelZoomEndTimeoutRef.current);
    }
    wheelZoomEndTimeoutRef.current = setTimeout(() => {
      setIsWheelZooming(false);
    }, 200);
  };

  const hideZoomLabelAfterDelay = () => {
    if (zoomLabelTimeoutRef.current) {
      clearTimeout(zoomLabelTimeoutRef.current);
    }
    setShowZoomLabel(true);
    zoomLabelTimeoutRef.current = setTimeout(() => {
      setShowZoomLabel(false);
    }, 2000);
  };

  const handleZoomIn = () => {
    const newScale = Math.min(scale * ZOOM_STEP, maxScale);
    setScale(newScale);
    hideZoomLabelAfterDelay();
  };

  const handleZoomOut = () => {
    const newScale = Math.max(scale / ZOOM_STEP, MIN_SCALE);
    if (newScale <= 1) {
      setPosition({ x: 0, y: 0 });
    }
    setScale(newScale);
    hideZoomLabelAfterDelay();
  };

  const handleResetZoom = () => {
    setScale(1);
    setPosition({ x: 0, y: 0 });
    hideZoomLabelAfterDelay();
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    e.stopPropagation();

    // The viewer takes focus when it opens, so Escape starts here, and the
    // line above keeps it from useKeyDownActions' window listener. Closing
    // here also keeps Escape from a dialog underneath, such as book details
    // under the cover viewer.
    if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
      return;
    }

    // Arrow key navigation
    if (e.key === 'ArrowLeft' && onPrevious) {
      e.preventDefault();
      handlePreviousImage();
      return;
    }

    if (e.key === 'ArrowRight' && onNext) {
      e.preventDefault();
      handleNextImage();
      return;
    }

    const isCtrlOrCmd = e.ctrlKey || e.metaKey;

    if (isCtrlOrCmd) {
      e.preventDefault();

      if (e.key === '=' || e.key === '+') {
        handleZoomIn();
      } else if (e.key === '-' || e.key === '_') {
        handleZoomOut();
      } else if (e.key === '0') {
        handleResetZoom();
      }
    }
  };

  const handlePreviousImage = () => {
    if (onPrevious) {
      onPrevious();
      hideZoomLabelAfterDelay();
    }
  };

  const handleNextImage = () => {
    if (onNext) {
      onNext();
      hideZoomLabelAfterDelay();
    }
  };

  const getZoomedOffset = (
    anchorX: number,
    anchorY: number,
    currentScale: number,
    nextScale: number,
    currentPos: { x: number; y: number },
  ) => {
    const scaleChange = nextScale / currentScale;
    return {
      x: anchorX - (anchorX - currentPos.x) * scaleChange,
      y: anchorY - (anchorY - currentPos.y) * scaleChange,
    };
  };

  // Grab Focus of modal and set up initial zoom label timeout
  useEffect(() => {
    containerRef.current?.focus();
    setTimeout(() => {
      hideZoomLabelAfterDelay();
    }, 0);

    return () => {
      if (zoomLabelTimeoutRef.current) {
        clearTimeout(zoomLabelTimeoutRef.current);
      }
      if (wheelZoomEndTimeoutRef.current) {
        clearTimeout(wheelZoomEndTimeoutRef.current);
      }
      cancelSwipeAnimations();
    };
  }, [cancelSwipeAnimations]);

  const handleWheel = (e: React.WheelEvent) => {
    // Only zoom when Ctrl/Cmd is pressed for consistency with browser behavior
    const isCtrlOrCmd = e.ctrlKey || e.metaKey;

    if (!isCtrlOrCmd) {
      // Allow default behavior (no zoom without modifier)
      return;
    }

    e.preventDefault();

    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return;

    markWheelZooming();

    const delta = e.deltaY;
    const newScale = Math.min(
      Math.max(scale * Math.exp(-delta * WHEEL_SENSITIVITY), MIN_SCALE),
      maxScale,
    );

    if (newScale <= 1) {
      setPosition({ x: 0, y: 0 });
      setScale(newScale);
      hideZoomLabelAfterDelay();
      return;
    }

    // Mouse position relative to the container element
    const mouseX = e.clientX - rect.left - rect.width / 2;
    const mouseY = e.clientY - rect.top - rect.height / 2;

    setPosition((prevPos) => {
      return getZoomedOffset(mouseX, mouseY, scale, newScale, prevPos);
    });

    setScale(newScale);
    hideZoomLabelAfterDelay();
  };

  const handleImageMouseDown = (e: React.MouseEvent) => {
    if (isDragging || scale <= 1) return;
    e.stopPropagation();
    e.preventDefault();

    setIsDragging(true);
    wasDragging.current = false;
    dragStart.current = { x: e.clientX - position.x, y: e.clientY - position.y };
  };

  // Track the drag on `window` (not the moving <img>) so the pan keeps
  // following the pointer even when it crosses the image boundary. Binding the
  // move/up handlers to the image meant the cursor leaving the lagging image
  // aborted and restarted the drag, which flickered on desktop (#4451). This
  // mirrors the touch path, which tracks on the full-screen container.
  useEffect(() => {
    if (!isDragging) return;

    const handleMouseMove = (e: MouseEvent) => {
      wasDragging.current = true;
      setPosition({ x: e.clientX - dragStart.current.x, y: e.clientY - dragStart.current.y });
    };
    const handleMouseUp = () => {
      setIsDragging(false);
    };

    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);
    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
    };
  }, [isDragging]);

  const getPanBounds = useCallback(
    (targetScale: number): { maxX: number; maxY: number } | null => {
      if (targetScale <= 1) return { maxX: 0, maxY: 0 };
      const rect = containerRef.current?.getBoundingClientRect();
      if (!fitSize || !rect?.width || !rect.height) return null;
      return {
        maxX: Math.max(0, (fitSize.width * targetScale - rect.width) / 2),
        maxY: Math.max(0, (fitSize.height * targetScale - rect.height) / 2),
      };
    },
    [fitSize],
  );

  const clampPosition = useCallback(
    (pos: { x: number; y: number }, targetScale: number) => {
      if (targetScale <= 1) return { x: 0, y: 0 };
      const bounds = getPanBounds(targetScale);
      if (!bounds) return pos;
      return {
        x: Math.min(bounds.maxX, Math.max(-bounds.maxX, pos.x)),
        y: Math.min(bounds.maxY, Math.max(-bounds.maxY, pos.y)),
      };
    },
    [getPanBounds],
  );

  const toggleDoubleTapZoom = (clientX: number, clientY: number) => {
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return;

    if (scaleRef.current <= 1) {
      const anchorX = clientX - rect.left - rect.width / 2;
      const anchorY = clientY - rect.top - rect.height / 2;
      const newScale = doubleClickScale;
      const nextPos = clampPosition(
        getZoomedOffset(anchorX, anchorY, scaleRef.current, newScale, positionRef.current),
        newScale,
      );
      positionRef.current = nextPos;
      scaleRef.current = newScale;
      setPosition(nextPos);
      setScale(newScale);
      hideZoomLabelAfterDelay();
    } else {
      handleReset();
    }
  };

  const isTouchOnInteractiveChrome = (target: EventTarget | null): boolean =>
    target instanceof Element &&
    !!target.closest('button, .image-caption, [role="menu"], [data-testid="zoom-controls"]');

  const initPinchGesture = (touches: React.TouchList) => {
    const touch1 = touches[0];
    const touch2 = touches[1];
    const rect = containerRef.current?.getBoundingClientRect();
    if (!touch1 || !touch2 || !rect) return;
    const distance = Math.hypot(touch1.clientX - touch2.clientX, touch1.clientY - touch2.clientY);
    if (distance <= 0) return;

    const midX = (touch1.clientX + touch2.clientX) / 2 - rect.left - rect.width / 2;
    const midY = (touch1.clientY + touch2.clientY) / 2 - rect.top - rect.height / 2;
    const now = Date.now();
    touchGestureRef.current = {
      mode: 'pinch',
      startX: midX,
      startY: midY,
      startTime: now,
      lastSampleX: midX,
      lastSampleTime: now,
      recentVelocityX: null,
      edgeCarryoverActive: false,
      lockedPanY: positionRef.current.y,
      pinchStartDistance: distance,
      pinchStartScale: scaleRef.current,
      pinchStartPos: { ...positionRef.current },
      pinchStartMid: { x: midX, y: midY },
    };
    cancelSwipeAnimations();
    pendingSwipeTransitionRef.current = null;
    setSuppressTrackTransition(false);
    swipeOffsetRef.current = { x: 0, y: 0 };
    setSwipeOffset({ x: 0, y: 0 });
    setIsDragging(true);
    wasDragging.current = true;
    hideZoomLabelAfterDelay();
  };

  const onTouchStart = (e: React.TouchEvent) => {
    if (isTouchOnInteractiveChrome(e.target)) return;
    const touches = e.touches;

    cancelSwipeAnimations();
    pendingSwipeTransitionRef.current = null;
    setSuppressTrackTransition(false);
    if (swipeOffsetRef.current.x !== 0 || swipeOffsetRef.current.y !== 0) {
      swipeOffsetRef.current = { x: 0, y: 0 };
      setSwipeOffset({ x: 0, y: 0 });
    }

    if (touches.length === 2) {
      initPinchGesture(touches);
      return;
    }

    if (touches.length === 1) {
      const touch = touches[0];
      if (!touch) return;
      const now = Date.now();
      wasDragging.current = false;
      touchGestureRef.current.startX = touch.clientX;
      touchGestureRef.current.startY = touch.clientY;
      touchGestureRef.current.startTime = now;
      touchGestureRef.current.lastSampleX = touch.clientX;
      touchGestureRef.current.lastSampleTime = now;
      touchGestureRef.current.recentVelocityX = null;
      touchGestureRef.current.edgeCarryoverActive = false;
      touchGestureRef.current.lockedPanY = positionRef.current.y;

      if (scaleRef.current > 1) {
        touchGestureRef.current.mode = 'pan';
        dragStart.current = {
          x: touch.clientX - positionRef.current.x,
          y: touch.clientY - positionRef.current.y,
        };
        setIsDragging(true);
      } else {
        touchGestureRef.current.mode = 'pending';
      }
    }
  };

  const onTouchMove = (e: React.TouchEvent) => {
    const touches = e.touches;
    const gesture = touchGestureRef.current;

    if (touches.length === 2) {
      if (gesture.mode !== 'pinch' || gesture.pinchStartDistance <= 0) {
        initPinchGesture(touches);
        return;
      }
      const rect = containerRef.current?.getBoundingClientRect();
      const touch1 = touches[0];
      const touch2 = touches[1];
      if (!rect || !touch1 || !touch2) return;

      const currentDistance = Math.hypot(
        touch1.clientX - touch2.clientX,
        touch1.clientY - touch2.clientY,
      );
      if (currentDistance <= 0) return;

      const newScale = Math.min(
        Math.max(
          gesture.pinchStartScale * (currentDistance / gesture.pinchStartDistance),
          MIN_SCALE,
        ),
        maxScale,
      );

      const midX = (touch1.clientX + touch2.clientX) / 2 - rect.left - rect.width / 2;
      const midY = (touch1.clientY + touch2.clientY) / 2 - rect.top - rect.height / 2;

      if (newScale <= 1) {
        positionRef.current = { x: 0, y: 0 };
        scaleRef.current = newScale;
        setPosition({ x: 0, y: 0 });
        setScale(newScale);
        hideZoomLabelAfterDelay();
        return;
      }

      const anchored = getZoomedOffset(
        gesture.pinchStartMid.x,
        gesture.pinchStartMid.y,
        gesture.pinchStartScale,
        newScale,
        gesture.pinchStartPos,
      );
      const nextPos = clampPosition(
        {
          x: anchored.x + (midX - gesture.pinchStartMid.x),
          y: anchored.y + (midY - gesture.pinchStartMid.y),
        },
        newScale,
      );
      positionRef.current = nextPos;
      scaleRef.current = newScale;
      setPosition(nextPos);
      setScale(newScale);
      hideZoomLabelAfterDelay();
      return;
    }

    if (touches.length !== 1) return;
    const touch = touches[0];
    if (!touch) return;

    const now = Date.now();
    const dt = now - gesture.lastSampleTime;
    if (dt >= 16) {
      gesture.recentVelocityX = (touch.clientX - gesture.lastSampleX) / dt;
      gesture.lastSampleX = touch.clientX;
      gesture.lastSampleTime = now;
    }

    if (gesture.mode === 'pan' && scaleRef.current > 1) {
      const dx = touch.clientX - gesture.startX;
      const dy = touch.clientY - gesture.startY;
      if (Math.hypot(dx, dy) > 4) {
        wasDragging.current = true;
      }
      const rawX = touch.clientX - dragStart.current.x;
      const rawY = touch.clientY - dragStart.current.y;
      const bounds = getPanBounds(scaleRef.current);

      if (bounds) {
        const clampedX = Math.min(bounds.maxX, Math.max(-bounds.maxX, rawX));
        const overscrollX = rawX - clampedX;
        const canCarryover = (overscrollX < 0 && !!onNext) || (overscrollX > 0 && !!onPrevious);

        if (canCarryover) {
          if (
            !gesture.edgeCarryoverActive &&
            Math.abs(overscrollX) > SWIPE_LOCK_PX &&
            Math.abs(dx) >= Math.abs(dy)
          ) {
            gesture.edgeCarryoverActive = true;
            gesture.lockedPanY = positionRef.current.y;
          }

          if (gesture.edgeCarryoverActive) {
            const effectiveOffsetX =
              overscrollX > 0
                ? Math.max(0, overscrollX - SWIPE_LOCK_PX)
                : Math.min(0, overscrollX + SWIPE_LOCK_PX);
            if (effectiveOffsetX === 0) {
              gesture.edgeCarryoverActive = false;
            }
            const clampedPos = { x: clampedX, y: gesture.lockedPanY };
            positionRef.current = clampedPos;
            setPosition(clampedPos);
            swipeOffsetRef.current = { x: effectiveOffsetX, y: 0 };
            setSwipeOffset({ x: effectiveOffsetX, y: 0 });
            return;
          }
        } else if (gesture.edgeCarryoverActive) {
          gesture.edgeCarryoverActive = false;
          swipeOffsetRef.current = { x: 0, y: 0 };
          setSwipeOffset({ x: 0, y: 0 });
        }
      }

      const nextPos = clampPosition({ x: rawX, y: rawY }, scaleRef.current);
      positionRef.current = nextPos;
      setPosition(nextPos);
      return;
    }

    const dx = touch.clientX - gesture.startX;
    const dy = touch.clientY - gesture.startY;

    if (gesture.mode === 'pending') {
      if (Math.hypot(dx, dy) < SWIPE_LOCK_PX) return;
      if (Math.abs(dx) >= Math.abs(dy)) {
        gesture.mode = 'swipe-x';
        wasDragging.current = true;
        setIsDragging(true);
      } else if (dy > 0) {
        gesture.mode = 'swipe-y';
        wasDragging.current = true;
        setIsDragging(true);
      } else {
        gesture.mode = 'none';
        return;
      }
    }

    if (gesture.mode === 'swipe-x') {
      const canNavigate = (dx < 0 && !!onNext) || (dx > 0 && !!onPrevious);
      const offsetX = canNavigate ? dx : Math.max(-80, Math.min(80, dx * 0.25));
      swipeOffsetRef.current = { x: offsetX, y: 0 };
      setSwipeOffset({ x: offsetX, y: 0 });
    } else if (gesture.mode === 'swipe-y') {
      const offsetY = Math.max(0, dy);
      swipeOffsetRef.current = { x: 0, y: offsetY };
      setSwipeOffset({ x: 0, y: offsetY });
    }
  };

  const resetTouchState = () => {
    touchGestureRef.current.mode = 'none';
    touchGestureRef.current.edgeCarryoverActive = false;
    setIsDragging(false);
    swipeOffsetRef.current = { x: 0, y: 0 };
    setSwipeOffset({ x: 0, y: 0 });
  };

  const finishHorizontalSwipe = (offsetX: number, elapsed: number) => {
    const gesture = touchGestureRef.current;
    const absOffset = Math.abs(offsetX);
    const containerWidth = containerRef.current?.getBoundingClientRect().width || window.innerWidth;
    const distanceThreshold = Math.min(80, Math.max(SWIPE_X_MIN_PX, containerWidth * 0.2));
    const avgVelocity = absOffset / elapsed;
    const recentVelocity = gesture.recentVelocityX;
    const flickTowardDirection =
      recentVelocity !== null
        ? (offsetX < 0 && recentVelocity <= -SWIPE_X_FLICK_VELOCITY) ||
          (offsetX > 0 && recentVelocity >= SWIPE_X_FLICK_VELOCITY)
        : avgVelocity >= SWIPE_X_FLICK_VELOCITY;
    const triggered =
      absOffset >= distanceThreshold || (absOffset >= SWIPE_X_FLICK_PX && flickTowardDirection);

    const direction: 'next' | 'prev' | null =
      triggered && offsetX < 0 && onNext
        ? 'next'
        : triggered && offsetX > 0 && onPrevious
          ? 'prev'
          : null;

    gesture.mode = 'none';
    gesture.edgeCarryoverActive = false;
    setIsDragging(false);

    if (!direction) {
      swipeOffsetRef.current = { x: 0, y: 0 };
      setSwipeOffset({ x: 0, y: 0 });
      return;
    }

    const hasAdjacentSlide = direction === 'next' ? !!nextSrc : !!previousSrc;
    const slidePitch = containerWidth + SLIDE_GAP_PX;

    if (hasAdjacentSlide) {
      pendingSwipeTransitionRef.current = {
        direction,
        fromSrc: src,
        releaseOffsetX: offsetX,
        pitch: slidePitch,
      };
      const targetOffsetX = direction === 'next' ? -slidePitch : slidePitch;
      swipeOffsetRef.current = { x: targetOffsetX, y: 0 };
      setSwipeOffset({ x: targetOffsetX, y: 0 });
      cancelSwipeAnimations();
      swipeFallbackTimeoutRef.current = setTimeout(() => {
        swipeFallbackTimeoutRef.current = null;
        if (pendingSwipeTransitionRef.current?.fromSrc === src) {
          pendingSwipeTransitionRef.current = null;
          swipeOffsetRef.current = { x: 0, y: 0 };
          setSwipeOffset({ x: 0, y: 0 });
        }
      }, SWIPE_FALLBACK_RESET_MS);
    } else {
      swipeOffsetRef.current = { x: 0, y: 0 };
      setSwipeOffset({ x: 0, y: 0 });
    }

    if (direction === 'next') {
      handleNextImage();
    } else {
      handlePreviousImage();
    }
  };

  const onTouchEnd = (e: React.TouchEvent) => {
    const touches = e.touches;
    const gesture = touchGestureRef.current;

    if (touches.length === 1) {
      const touch = touches[0];
      if (!touch) return;
      gesture.edgeCarryoverActive = false;
      if (swipeOffsetRef.current.x !== 0 || swipeOffsetRef.current.y !== 0) {
        swipeOffsetRef.current = { x: 0, y: 0 };
        setSwipeOffset({ x: 0, y: 0 });
      }
      if (scaleRef.current > 1) {
        gesture.mode = 'pan';
        gesture.startX = touch.clientX;
        gesture.startY = touch.clientY;
        dragStart.current = {
          x: touch.clientX - positionRef.current.x,
          y: touch.clientY - positionRef.current.y,
        };
      } else {
        gesture.mode = 'none';
      }
      return;
    }

    if (touches.length > 0) return;

    const changed = e.changedTouches[0];
    const mode = gesture.mode;
    const elapsed = Math.max(1, Date.now() - gesture.startTime);

    if (wasDragging.current) {
      lastGestureEndTimeRef.current = Date.now();
    }

    if (mode === 'swipe-x' && changed) {
      const offsetX =
        swipeOffsetRef.current.x !== 0
          ? swipeOffsetRef.current.x
          : changed.clientX - gesture.startX;
      finishHorizontalSwipe(offsetX, elapsed);
      return;
    }

    if (mode === 'pan' && swipeOffsetRef.current.x !== 0) {
      finishHorizontalSwipe(swipeOffsetRef.current.x, elapsed);
      return;
    }

    if (mode === 'swipe-y' && changed) {
      const dy = changed.clientY - gesture.startY;
      const velocity = dy / elapsed;
      const triggered =
        dy >= SWIPE_Y_DISMISS_PX || (dy >= SWIPE_Y_FLICK_PX && velocity >= SWIPE_Y_FLICK_VELOCITY);

      resetTouchState();
      if (triggered) {
        onClose();
      }
      return;
    }

    if (mode === 'pinch') {
      resetTouchState();
      if (scaleRef.current < 1) {
        handleReset();
      }
      return;
    }

    if (
      (mode === 'pending' || mode === 'pan') &&
      !wasDragging.current &&
      changed &&
      e.target === imageRef.current
    ) {
      const now = Date.now();
      const prev = lastTapRef.current;
      if (
        prev &&
        now - prev.time <= DOUBLE_TAP_DELAY_MS &&
        Math.hypot(changed.clientX - prev.x, changed.clientY - prev.y) <= DOUBLE_TAP_MAX_DIST_PX
      ) {
        lastTapRef.current = null;
        lastGestureEndTimeRef.current = now;
        wasDragging.current = true;
        resetTouchState();
        toggleDoubleTapZoom(changed.clientX, changed.clientY);
        return;
      }
      lastTapRef.current = { time: now, x: changed.clientX, y: changed.clientY };
    }

    resetTouchState();
  };

  const onTouchCancel = () => {
    if (wasDragging.current) {
      lastGestureEndTimeRef.current = Date.now();
    }
    resetTouchState();
    if (scaleRef.current < 1) {
      handleReset();
    }
  };

  const handleReset = () => {
    scaleRef.current = 1;
    positionRef.current = { x: 0, y: 0 };
    setScale(1);
    setPosition({ x: 0, y: 0 });
    hideZoomLabelAfterDelay();
  };

  // Save the currently viewed image to the device. `appService.saveFile`
  // routes to the native/web Share sheet where available and falls back to a
  // save dialog / browser download otherwise.
  const handleSaveImage = async (e: React.MouseEvent<HTMLButtonElement>) => {
    if (!src || !appService) return;
    // Anchor the macOS / iPad share popover to the button rect (mirrors the
    // annotation export flow); ignored on platforms that don't use it.
    const rect = e.currentTarget.getBoundingClientRect();
    const sharePosition = {
      x: rect.left + rect.width / 2,
      y: rect.top,
      preferredEdge: 'bottom' as const,
    };
    try {
      const { bytes, mimeType } = dataUrlToBytes(decodeURIComponent(src));
      const filename = `image.${imageExtensionFromMime(mimeType)}`;
      if (saveToGallery) {
        const saved = await appService.saveImageToGallery(
          filename,
          bytes.buffer as ArrayBuffer,
          mimeType,
        );
        if (saved) {
          eventDispatcher.dispatch('toast', { type: 'info', message: _('Image saved to gallery') });
          return;
        }
        // Some Android builds (e.g. HarmonyOS) reject the MediaStore insert;
        // fall back to saving the image as a file via the save dialog.
        const savedFile = await appService.saveFile(filename, bytes.buffer as ArrayBuffer, {
          mimeType,
        });
        eventDispatcher.dispatch('toast', {
          type: savedFile ? 'info' : 'error',
          message: savedFile ? _('Image saved successfully') : _('Failed to save the image'),
        });
        return;
      }
      const saved = await appService.saveFile(filename, bytes.buffer as ArrayBuffer, {
        share: true,
        mimeType,
        sharePosition,
      });
      // The Share sheet provides its own feedback; only confirm the export path.
      if (!canShare) {
        eventDispatcher.dispatch('toast', {
          type: saved ? 'info' : 'error',
          message: saved ? _('Image saved successfully') : _('Failed to save the image'),
        });
      }
    } catch (error) {
      console.error('Failed to save image:', error);
      eventDispatcher.dispatch('toast', {
        type: 'error',
        message: _('Failed to save the image'),
      });
    }
  };

  const onDoubleClick = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();

    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return;

    if (scale === 1) {
      const mouseX = e.clientX - rect.left - rect.width / 2;
      const mouseY = e.clientY - rect.top - rect.height / 2;
      const newScale = doubleClickScale;

      setPosition((prevPos) => {
        return getZoomedOffset(mouseX, mouseY, scale, newScale, prevPos);
      });
      setScale(newScale);
      hideZoomLabelAfterDelay();
    } else {
      handleReset();
    }
  };

  const shouldSuppressClickAfterGesture = () => {
    if (wasDragging.current) {
      wasDragging.current = false;
      return true;
    }
    return Date.now() - lastGestureEndTimeRef.current < CLICK_SUPPRESS_AFTER_GESTURE_MS;
  };

  const handleContainerClick = () => {
    if (shouldSuppressClickAfterGesture()) {
      return;
    }
    onClose();
  };

  const handleImageClick = (e: React.MouseEvent) => {
    // Stop propagation to prevent closing when clicking on the image
    e.stopPropagation();

    // Don't toggle label if user was dragging or just completed a touch gesture
    if (shouldSuppressClickAfterGesture()) {
      return;
    }

    // Driven off a single next value so one tap always clears everything: the
    // zoom badge and the arrows hide themselves 2s after a zoom, and toggling
    // them independently would bring those back instead.
    const next = !showChrome;
    setShowChrome(next);
    setShowZoomLabel(next);
  };

  const cursorStyle = scale > 1 ? (isDragging ? 'grabbing' : 'grab') : 'default';

  // The plate behind the image, so its transparent areas show what the page put
  // there instead of the viewer's dimmed backdrop — which is dark in both
  // themes, so a transparent line drawing disappears on it either way.
  //
  // The page's own fill is the best answer when we have it, but it cannot be
  // depended on: a section carries the theme it loaded under, so a drawing
  // whose plate comes from the book's night CSS loses it as soon as the reader
  // switches theme, and the section reloads without it. The image's own pixels
  // do not have that problem (see `resolveImagePlate`).
  const [ink, setInk] = useState<ImageInk | null>(null);
  // A cleared white background lets the page show through; on the dimmed
  // backdrop it breaks a drawing into specks (#8109). Keep the rest of the
  // page's filter (dark-mode invert).
  const imageFilter = renderStyle?.filter
    ?.replace(/url\([^)]*readest-white-transparent[^)]*\)/, '')
    .trim();
  const pagePlate = renderStyle?.plate ?? null;
  // A page fill is only trustworthy when it is actually paper: the reader
  // rewrites a book's light backgrounds to the theme color in dark mode, so the
  // page can hand over `#1e1e1e` for a drawing it is propping up with a white
  // shadow. Read the pixels unless the fill is light on its own.
  const pagePlateIsPaper = isLightColor(pagePlate) === true;
  // `undefined` means there is no page to match (a book cover, a dictionary
  // illustration); `null` means the reader could not find the image on the page.
  const fromPage = renderStyle !== undefined;
  useEffect(() => {
    setInk(null);
    if (!src || !fromPage || pagePlateIsPaper) return;
    let cancelled = false;
    probeImageInk(decodeURIComponent(src)).then((result) => {
      if (!cancelled) setInk(result);
    });
    return () => {
      cancelled = true;
    };
  }, [src, fromPage, pagePlateIsPaper]);

  const plate = resolveImagePlate({ pagePlate, filter: imageFilter, ink });
  // Reproduce what the page painted: its filter (less the white transparency),
  // and the plate it filled the image's transparent area with. Without them a
  // line drawing whose white background is alpha renders as dark ink on the
  // dimmed backdrop (see `ImageRenderStyle`).
  const pageStyle = {
    ...(imageFilter && imageFilter !== 'none' ? { filter: imageFilter } : {}),
    ...(plate ? { backgroundColor: plate } : {}),
  };

  if (!src) return null;

  const handlePin = () => {
    const { naturalWidth, naturalHeight } = imageRef.current!;
    onPin?.({
      src: decodeURIComponent(src),
      alt: caption ?? '',
      ratio: naturalWidth / naturalHeight || 1,
      style: pageStyle,
    });
  };

  // Desktop right-click gets the same image menu as an image in the book.
  const handleContextMenu = (e: React.MouseEvent) => {
    if (appService?.isMobile) return;
    e.preventDefault();
    setMenuPosition({ x: e.clientX, y: e.clientY });
  };

  const dismissScale = swipeOffset.y > 0 ? Math.max(0.8, 1 - swipeOffset.y / 600) : 1;
  const overlayOpacity = swipeOffset.y > 0 ? Math.max(0.15, 1 - swipeOffset.y / 400) : 1;
  const prevSlideImgStyle = buildAdjacentImageStyle(previousRenderStyle);
  const nextSlideImgStyle = buildAdjacentImageStyle(nextRenderStyle);
  const hideAdjacentForDismiss = swipeOffset.y > 0;

  return (
    <>
      {/* `no-context-menu` suppresses the WebView's native long-press image
        callout (via the `.no-context-menu img` rule). On Android it otherwise
        collides with the pinch/pan handlers below and freezes the app. */}
      <div
        ref={containerRef}
        data-capture-blocking-overlay='true'
        tabIndex={-1}
        role='button'
        aria-label={_('Image viewer')}
        className='image-viewer no-context-menu fixed inset-0 z-50 flex touch-none items-center justify-center outline-hidden'
        onKeyDown={handleKeyDown}
        onWheel={handleWheel}
        onTouchMove={onTouchMove}
        onTouchStart={onTouchStart}
        onTouchEnd={onTouchEnd}
        onTouchCancel={onTouchCancel}
      >
        <div
          role='button'
          tabIndex={0}
          className='image-viewer-overlay not-eink:bg-black/50 eink:bg-base-100 not-eink:backdrop-blur-md absolute inset-0'
          style={
            overlayOpacity < 1
              ? {
                  opacity: overlayOpacity,
                  transition: isDragging ? 'none' : 'opacity 0.2s ease-out',
                }
              : undefined
          }
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              onClose();
            }
          }}
        />
        {showChrome && (
          <ZoomControls
            gridInsets={gridInsets}
            canShare={canShare}
            onClose={onClose}
            onSave={handleSaveImage}
            onPin={onPin && handlePin}
            onZoomIn={handleZoomIn}
            onZoomOut={handleZoomOut}
            onReset={handleReset}
          />
        )}

        {onPrevious && showZoomLabel && (
          <button
            onClick={(e) => {
              e.stopPropagation();
              handlePreviousImage();
            }}
            className='eink-bordered absolute left-4 top-1/2 z-10 flex h-12 w-12 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full bg-black/50 text-white transition-all duration-300 hover:bg-black/70'
            aria-label={_('Previous Image')}
            title={_('Previous Image')}
            // Clears the Duo status-bar strip, reported as a left inset (#6307).
            style={isIPhoneDuo ? { left: `${gridInsets.left + 16}px` } : undefined}
          >
            <IoChevronBack className='h-8 w-8' />
          </button>
        )}

        {onNext && showZoomLabel && (
          <button
            onClick={(e) => {
              e.stopPropagation();
              handleNextImage();
            }}
            className='eink-bordered absolute right-4 top-1/2 z-10 flex h-12 w-12 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full bg-black/50 text-white transition-all duration-300 hover:bg-black/70'
            aria-label={_('Next Image')}
            title={_('Next Image')}
            // Clears the Duo status-bar strip, reported as a right inset (#6307).
            style={isIPhoneDuo ? { right: `${gridInsets.right + 16}px` } : undefined}
          >
            <IoChevronForward className='h-8 w-8' />
          </button>
        )}

        <div
          role='none'
          className='relative h-full w-full overflow-hidden'
          onClick={handleContainerClick}
        >
          <div
            ref={trackRef}
            data-testid='image-viewer-track'
            className='relative flex h-full w-full items-center justify-center'
            style={{
              transform:
                swipeOffset.x !== 0 || swipeOffset.y !== 0
                  ? `translate3d(${swipeOffset.x}px, ${swipeOffset.y}px, 0) scale(${dismissScale})`
                  : undefined,
              transition: isDragging || suppressTrackTransition ? 'none' : SWIPE_SETTLE_TRANSITION,
              willChange: 'transform',
            }}
          >
            <div
              className={clsx(
                'relative flex h-full w-full shrink-0 items-center justify-center overflow-hidden',
              )}
            >
              <img
                role='none'
                src={decodeURIComponent(src)}
                ref={imageRef}
                alt={caption || _('Zoomed')}
                className='transform-gpu select-none object-contain'
                draggable={false}
                width={0}
                height={0}
                sizes='100vw'
                onLoad={measureFit}
                onClick={handleImageClick}
                onMouseDown={handleImageMouseDown}
                onDoubleClick={onDoubleClick}
                onContextMenu={handleContextMenu}
                style={{
                  ...pageStyle,
                  // Once measured, the layout size is explicit so committed zoom can
                  // grow it past the container (`flexShrink` keeps the centering
                  // flexbox from clamping it back to the container size).
                  ...(fitSize
                    ? {
                        width: `${fitSize.width * renderScale}px`,
                        height: `${fitSize.height * renderScale}px`,
                        maxWidth: 'none',
                        maxHeight: 'none',
                      }
                    : { width: 'auto', height: 'auto', maxWidth: '100%', maxHeight: '100%' }),
                  flexShrink: 0,
                  transform: `scale(${scale / renderScale}) translate(${(position.x * renderScale) / scale}px, ${(position.y * renderScale) / scale}px)`,
                  // No transition during continuous gestures: the 0.05s ease made the
                  // image lag behind a moving pointer, which flickered on desktop
                  // (#4451). The same lag flickered a trackpad pinch (a rapid
                  // ctrl+wheel stream) on macOS (#4742). Keep the smoothing only for
                  // discrete zoom (buttons, double-click, keyboard) and suppress it
                  // for the render that commits a zoom into the layout size.
                  transition:
                    isDragging || isWheelZooming || commitJustApplied.current
                      ? 'none'
                      : 'transform 0.05s ease-out',
                  // Promote to a GPU layer so transform changes don't repaint the
                  // page (the `transform-gpu` class is overridden by this inline
                  // transform, so its hint is lost).
                  willChange: 'transform',
                  cursor: cursorStyle,
                }}
              />
            </div>

            {previousSrc && onPrevious && (
              <div
                aria-hidden='true'
                data-testid='image-viewer-prev-slide'
                className='pointer-events-none absolute inset-0 flex items-center justify-center overflow-hidden'
                style={{
                  transform: `translate3d(calc(-100% - ${SLIDE_GAP_PX}px), 0, 0)`,
                  visibility: hideAdjacentForDismiss ? 'hidden' : undefined,
                }}
              >
                <img
                  src={decodeURIComponent(previousSrc)}
                  alt=''
                  draggable={false}
                  className='max-h-full max-w-full select-none object-contain'
                  style={prevSlideImgStyle}
                />
              </div>
            )}

            {nextSrc && onNext && (
              <div
                aria-hidden='true'
                data-testid='image-viewer-next-slide'
                className='pointer-events-none absolute inset-0 flex items-center justify-center overflow-hidden'
                style={{
                  transform: `translate3d(calc(100% + ${SLIDE_GAP_PX}px), 0, 0)`,
                  visibility: hideAdjacentForDismiss ? 'hidden' : undefined,
                }}
              >
                <img
                  src={decodeURIComponent(nextSrc)}
                  alt=''
                  draggable={false}
                  className='max-h-full max-w-full select-none object-contain'
                  style={nextSlideImgStyle}
                />
              </div>
            )}
          </div>
        </div>

        {/* Sibling of the click-to-close container above, so reading (or
          scrolling) the description never dismisses the viewer. */}
        {caption && showChrome && (
          <div
            // The description comes from the book, whose language need not match
            // the UI's, so let the text pick its own direction.
            dir='auto'
            className='image-caption eink-bordered not-eink:text-white not-eink:bg-black/50 absolute bottom-4 left-1/2 z-10 max-h-[30%] w-[calc(100%-2rem)] max-w-2xl -translate-x-1/2 touch-pan-y overflow-y-auto rounded-lg px-4 py-2 text-center text-sm'
            style={{ marginBottom: `${gridInsets.bottom}px` }}
          >
            {caption}
          </div>
        )}

        {showZoomLabel && (
          <div
            aria-label={_('Zoom level')}
            className='zoom-level-label eink-bordered not-eink:text-white not-eink:bg-black/50 pointer-events-none absolute left-1/2 top-12 -translate-x-1/2 rounded-full px-3 py-1 text-sm transition-opacity duration-300'
          >
            {zoomPercent}%
          </div>
        )}
      </div>
      {/* Outside the viewer, so its clicks never reach the click-to-close
        container. */}
      {menuPosition && (
        <ImageMenu
          getImage={() => fetch(decodeURIComponent(src)).then((res) => res.blob())}
          position={menuPosition}
          onClose={() => setMenuPosition(null)}
        />
      )}
    </>
  );
};

export default ImageViewer;
