import clsx from 'clsx';
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Virtuoso } from 'react-virtuoso';
import { useOverlayScrollbars } from 'overlayscrollbars-react';
import 'overlayscrollbars/overlayscrollbars.css';
import { LuImage, LuLocateFixed } from 'react-icons/lu';

import { BookDoc } from '@/libs/document';
import { Insets } from '@/types/misc';
import { useReaderStore } from '@/store/readerStore';
import { useThemeStore } from '@/store/themeStore';
import { useTranslation } from '@/hooks/useTranslation';
import { eventDispatcher } from '@/utils/event';
import ModalPortal from '@/components/ModalPortal';
import EmptyState from '../EmptyState';
import ImageViewer from '../ImageViewer';
import {
  BookImageItem,
  extractBookImages,
  getCachedBookImages,
  getCachedBookImageUrl,
  loadBookImageDataUrl,
  loadBookImageUrl,
} from '../../utils/bookImages';

const ZERO_INSETS: Insets = { top: 0, right: 0, bottom: 0, left: 0 };
const DEFAULT_COLUMNS = 2;
const MIN_COLUMNS = 2;
const MAX_COLUMNS = 4;
const MIN_TILE_WIDTH = 104;
const ROW_HORIZONTAL_PADDING = 20;
const LOAD_DELAY_MS = 80;

export const getImageColumns = (containerWidth: number): number => {
  if (containerWidth <= 0) return DEFAULT_COLUMNS;
  const fit = Math.floor((containerWidth - ROW_HORIZONTAL_PADDING) / MIN_TILE_WIDTH);
  return Math.min(MAX_COLUMNS, Math.max(MIN_COLUMNS, fit));
};

const chunkItems = <T,>(items: T[], size: number): T[][] => {
  const rows: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    rows.push(items.slice(i, i + size));
  }
  return rows;
};

interface BookImageTileProps {
  bookKey: string;
  item: BookImageItem;
  index: number;
  onOpen: (index: number) => void;
  onJump: (item: BookImageItem) => void;
}

const BookImageTile: React.FC<BookImageTileProps> = ({ bookKey, item, index, onOpen, onJump }) => {
  const _ = useTranslation();
  const [url, setUrl] = useState<string | null>(() => getCachedBookImageUrl(bookKey, item.id));
  const [failed, setFailed] = useState(false);
  const reloadedRef = useRef(false);

  useEffect(() => {
    reloadedRef.current = false;
    setFailed(false);
    setUrl(getCachedBookImageUrl(bookKey, item.id));
  }, [bookKey, item.id]);

  useEffect(() => {
    if (url || failed) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      loadBookImageUrl(bookKey, item).then((loaded) => {
        if (cancelled) return;
        if (loaded) {
          setUrl(loaded);
        } else {
          setFailed(true);
        }
      });
    }, LOAD_DELAY_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [bookKey, item, url, failed]);

  const label = item.alt || item.sectionLabel || `#${index + 1}`;

  return (
    <div className='group relative flex min-w-0 flex-col gap-1 rounded-lg p-1 transition-colors sm:hover:bg-base-300/60'>
      <button
        type='button'
        onClick={() => onOpen(index)}
        aria-label={item.alt || _('Image {{number}}', { number: index + 1 })}
        title={label}
        className={clsx(
          'bg-base-100 border-base-300 eink:border-base-content relative flex aspect-square w-full cursor-pointer items-center justify-center overflow-hidden rounded-md border',
        )}
      >
        {url ? (
          <img
            src={url}
            alt={item.alt}
            draggable={false}
            loading='lazy'
            className='h-full w-full object-contain'
            onError={() => {
              if (reloadedRef.current) {
                setFailed(true);
                return;
              }
              reloadedRef.current = true;
              setUrl(null);
            }}
          />
        ) : failed ? (
          <LuImage className='text-base-content/30 h-7 w-7' aria-hidden='true' />
        ) : (
          <div className='bg-base-300/40 h-full w-full animate-pulse' />
        )}
      </button>
      <div className='flex min-w-0 items-center justify-between gap-1 px-0.5'>
        <span className='text-base-content/60 min-w-0 flex-1 truncate text-xs' title={label}>
          {item.sectionLabel || item.alt || `#${index + 1}`}
        </span>
        <button
          type='button'
          onClick={(e) => {
            e.stopPropagation();
            onJump(item);
          }}
          title={_('Go to Location')}
          aria-label={_('Go to Location')}
          className='text-base-content/55 hover:text-base-content hover:bg-base-300/80 eink-bordered flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded transition-colors'
        >
          <LuLocateFixed className='h-3.5 w-3.5' aria-hidden='true' />
        </button>
      </div>
    </div>
  );
};

const ImageView: React.FC<{
  bookKey: string;
  bookDoc: BookDoc;
}> = ({ bookKey, bookDoc }) => {
  const _ = useTranslation();
  const { getView } = useReaderStore();
  const { safeAreaInsets } = useThemeStore();

  const [images, setImages] = useState<BookImageItem[]>(() => getCachedBookImages(bookDoc) ?? []);
  const [isLoading, setIsLoading] = useState<boolean>(() => !getCachedBookImages(bookDoc));
  const [containerHeight, setContainerHeight] = useState(400);
  const [containerWidth, setContainerWidth] = useState<number>();

  const [viewerIndex, setViewerIndex] = useState<number | null>(null);
  const [viewerSrc, setViewerSrc] = useState<string | null>(null);
  const [viewerPrevSrc, setViewerPrevSrc] = useState<string | null>(null);
  const [viewerNextSrc, setViewerNextSrc] = useState<string | null>(null);
  const viewerSelectionRef = useRef(0);
  const viewerDataUrlCacheRef = useRef<Map<string, string>>(new Map());

  const rememberViewerDataUrl = useCallback((imageId: string, dataUrl: string) => {
    const cache = viewerDataUrlCacheRef.current;
    cache.delete(imageId);
    cache.set(imageId, dataUrl);
    if (cache.size > 10) {
      const oldestKey = cache.keys().next().value;
      if (oldestKey !== undefined) {
        cache.delete(oldestKey);
      }
    }
  }, []);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const osRootRef = useRef<HTMLDivElement | null>(null);
  const [scroller, setScroller] = useState<HTMLElement | null>(null);

  const [initialize, osInstance] = useOverlayScrollbars({
    defer: true,
    options: { scrollbars: { autoHide: 'scroll' } },
    events: {
      initialized(instance) {
        const { viewport } = instance.elements();
        viewport.style.overflowX = 'var(--os-viewport-overflow-x)';
        viewport.style.overflowY = 'var(--os-viewport-overflow-y)';
      },
    },
  });

  useEffect(() => {
    const root = osRootRef.current;
    if (scroller && root) {
      initialize({ target: root, elements: { viewport: scroller } });
    }
    return () => osInstance()?.destroy();
  }, [scroller, initialize, osInstance]);

  const handleScrollerRef = useCallback((el: HTMLElement | Window | null) => {
    setScroller(el instanceof HTMLElement ? el : null);
  }, []);

  useLayoutEffect(() => {
    const updateSize = () => {
      if (!containerRef.current) return;
      const rect = containerRef.current.getBoundingClientRect();
      setContainerWidth(rect.width);
      const parentContainer = containerRef.current.closest('.scroll-container');
      if (parentContainer) {
        const parentRect = parentContainer.getBoundingClientRect();
        const availableHeight = parentRect.height - (rect.top - parentRect.top);
        setContainerHeight(Math.max(200, availableHeight));
      }
    };
    updateSize();
    window.addEventListener('resize', updateSize);
    let resizeObserver: ResizeObserver | null = null;
    if (containerRef.current) {
      const parentContainer = containerRef.current.closest('.scroll-container');
      if (parentContainer) {
        resizeObserver = new ResizeObserver(updateSize);
        resizeObserver.observe(parentContainer);
      }
    }
    return () => {
      window.removeEventListener('resize', updateSize);
      resizeObserver?.disconnect();
    };
  }, []);

  useEffect(() => {
    viewerSelectionRef.current += 1;
    viewerDataUrlCacheRef.current.clear();
    setViewerIndex(null);
    setViewerSrc(null);
    setViewerPrevSrc(null);
    setViewerNextSrc(null);

    const cached = getCachedBookImages(bookDoc);
    if (cached) {
      setImages(cached);
      setIsLoading(false);
      return;
    }

    const controller = new AbortController();
    setImages([]);
    setIsLoading(true);

    extractBookImages(bookDoc, {
      signal: controller.signal,
      onUpdate: (partial) => {
        if (!controller.signal.aborted) {
          setImages(partial);
        }
      },
    })
      .then((result) => {
        if (!controller.signal.aborted) {
          setImages(result);
          setIsLoading(false);
        }
      })
      .catch((error) => {
        if (!controller.signal.aborted) {
          console.error('Failed to extract book images:', error);
          setIsLoading(false);
        }
      });

    return () => controller.abort();
  }, [bookDoc, bookKey]);

  const columns = getImageColumns(containerWidth ?? 0);
  const rows = useMemo(() => chunkItems(images, columns), [images, columns]);

  const openViewerAt = useCallback(
    async (index: number) => {
      const item = images[index];
      if (!item) return;
      const selectionId = ++viewerSelectionRef.current;
      const prevItem = index > 0 ? images[index - 1] : undefined;
      const nextItem = index < images.length - 1 ? images[index + 1] : undefined;
      const cachedCurrent = viewerDataUrlCacheRef.current.get(item.id);

      setViewerIndex(index);
      if (cachedCurrent) {
        setViewerSrc(cachedCurrent);
        setViewerPrevSrc(
          prevItem ? (viewerDataUrlCacheRef.current.get(prevItem.id) ?? null) : null,
        );
        setViewerNextSrc(
          nextItem ? (viewerDataUrlCacheRef.current.get(nextItem.id) ?? null) : null,
        );
        return;
      }

      const dataUrl = await loadBookImageDataUrl(bookKey, item);
      if (selectionId !== viewerSelectionRef.current) return;
      if (dataUrl) {
        rememberViewerDataUrl(item.id, dataUrl);
        setViewerSrc(dataUrl);
        setViewerPrevSrc(
          prevItem ? (viewerDataUrlCacheRef.current.get(prevItem.id) ?? null) : null,
        );
        setViewerNextSrc(
          nextItem ? (viewerDataUrlCacheRef.current.get(nextItem.id) ?? null) : null,
        );
      } else {
        setViewerIndex(null);
      }
    },
    [bookKey, images, rememberViewerDataUrl],
  );

  const handleCloseViewer = useCallback(() => {
    viewerSelectionRef.current += 1;
    viewerDataUrlCacheRef.current.clear();
    setViewerIndex(null);
    setViewerSrc(null);
    setViewerPrevSrc(null);
    setViewerNextSrc(null);
  }, []);

  useEffect(() => {
    if (viewerIndex === null || !viewerSrc) {
      setViewerPrevSrc(null);
      setViewerNextSrc(null);
      return;
    }

    let cancelled = false;
    const prevItem = viewerIndex > 0 ? images[viewerIndex - 1] : undefined;
    const nextItem = viewerIndex < images.length - 1 ? images[viewerIndex + 1] : undefined;

    const preload = async (
      item: BookImageItem | undefined,
      setter: React.Dispatch<React.SetStateAction<string | null>>,
    ) => {
      if (!item) {
        setter(null);
        return;
      }
      const cached = viewerDataUrlCacheRef.current.get(item.id);
      if (cached) {
        setter(cached);
        return;
      }
      const dataUrl = await loadBookImageDataUrl(bookKey, item);
      if (cancelled) return;
      if (dataUrl) {
        rememberViewerDataUrl(item.id, dataUrl);
        setter(dataUrl);
      } else {
        setter(null);
      }
    };

    void preload(prevItem, setViewerPrevSrc);
    void preload(nextItem, setViewerNextSrc);

    return () => {
      cancelled = true;
    };
  }, [bookKey, images, viewerIndex, viewerSrc, rememberViewerDataUrl]);

  const handlePrevious = useCallback(() => {
    if (viewerIndex !== null && viewerIndex > 0) {
      void openViewerAt(viewerIndex - 1);
    }
  }, [viewerIndex, openViewerAt]);

  const handleNext = useCallback(() => {
    if (viewerIndex !== null && viewerIndex < images.length - 1) {
      void openViewerAt(viewerIndex + 1);
    }
  }, [viewerIndex, images.length, openViewerAt]);

  const handleJumpToImage = useCallback(
    (item: BookImageItem) => {
      const target = item.cfi ?? item.sectionIndex;
      eventDispatcher.dispatch('navigate', {
        bookKey,
        cfi: item.cfi ?? undefined,
        index: item.sectionIndex,
      });
      getView(bookKey)?.goTo(target, { focus: true });
    },
    [bookKey, getView],
  );

  const activeViewerItem = viewerIndex !== null ? images[viewerIndex] : null;
  const viewerCaption = useMemo(() => {
    if (viewerIndex === null || !activeViewerItem) return '';
    const counter = `${viewerIndex + 1} / ${images.length}`;
    const detail = activeViewerItem.alt || activeViewerItem.sectionLabel;
    return detail ? `${counter} · ${detail}` : counter;
  }, [viewerIndex, activeViewerItem, images.length]);

  const headerHeight = images.length > 0 ? 32 : 0;
  const listHeight = Math.max(160, containerHeight - headerHeight);

  return (
    <div ref={containerRef} className='book-images-view flex flex-col'>
      {images.length > 0 && (
        <div className='text-base-content/60 flex h-8 shrink-0 items-center justify-between px-3 text-xs'>
          <span>{_('{{count}} images', { count: images.length })}</span>
          {isLoading && (
            <span
              className='loading loading-spinner loading-xs text-base-content/50'
              aria-label={_('Loading')}
            />
          )}
        </div>
      )}

      {images.length === 0 && isLoading ? (
        <div
          className='flex items-center justify-center overflow-hidden'
          style={{ height: containerHeight }}
        >
          <span
            className='loading loading-spinner loading-md text-base-content/50'
            aria-label={_('Loading')}
          />
        </div>
      ) : images.length === 0 ? (
        <div
          className='flex items-center justify-center overflow-hidden'
          style={{ height: containerHeight }}
        >
          <EmptyState Icon={LuImage} label={_('No Images')} />
        </div>
      ) : (
        <div ref={osRootRef} data-overlayscrollbars-initialize='' style={{ height: listHeight }}>
          {containerWidth !== undefined && (
            <Virtuoso
              scrollerRef={handleScrollerRef}
              style={{ height: listHeight }}
              data={rows}
              overscan={400}
              itemContent={(rowIndex, row) => (
                <div
                  className='grid gap-1.5 px-2 pb-1.5'
                  style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}
                >
                  {row.map((item, colIndex) => (
                    <BookImageTile
                      key={item.id}
                      bookKey={bookKey}
                      item={item}
                      index={rowIndex * columns + colIndex}
                      onOpen={openViewerAt}
                      onJump={handleJumpToImage}
                    />
                  ))}
                </div>
              )}
            />
          )}
        </div>
      )}

      {viewerSrc && viewerIndex !== null && (
        <ModalPortal showOverlay={false}>
          <ImageViewer
            gridInsets={safeAreaInsets ?? ZERO_INSETS}
            src={viewerSrc}
            previousSrc={viewerPrevSrc}
            nextSrc={viewerNextSrc}
            caption={viewerCaption}
            onClose={handleCloseViewer}
            onPrevious={viewerIndex > 0 ? handlePrevious : undefined}
            onNext={viewerIndex < images.length - 1 ? handleNext : undefined}
          />
        </ModalPortal>
      )}
    </div>
  );
};

export default ImageView;
