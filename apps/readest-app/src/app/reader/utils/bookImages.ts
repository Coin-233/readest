import { BookDoc, CFI, SectionItem, TOCItem, convertBlobUrlToDataUrl } from '@/libs/document';
import { getImageMimeType } from '@/utils/image';

export interface LoadedImageSource {
  url: string;
  ownObjectUrl: boolean;
}

export interface BookImageItem {
  id: string;
  sectionIndex: number;
  imageIndexInSection: number;
  sectionLabel?: string;
  alt: string;
  cfi: string | null;
  loadSource: () => Promise<LoadedImageSource | null>;
}

interface MobiBookLike {
  loadRecindex?: (recindex: string) => Promise<string>;
  loadResource?: (uri: string) => Promise<string>;
  loadResourceBlob?: (uri: string) => Promise<[Blob, Element | null]>;
}

interface ComicSectionLike extends SectionItem {
  load?: () => Promise<string> | string;
}

const IMAGE_EXT_MIME: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.avif': 'image/avif',
  '.jxl': 'image/jxl',
};

const COMIC_IMAGE_EXTS = Object.keys(IMAGE_EXT_MIME);
const YIELD_EVERY_SECTIONS = 8;
const MAX_CACHED_IMAGE_URLS = 200;

const extractedImagesCache = new WeakMap<BookDoc, BookImageItem[]>();
const urlCache = new Map<string, LoadedImageSource>();
const pendingUrlLoads = new Map<string, Promise<string | null>>();

const isImageExcluded = (el: Element): boolean =>
  el.getAttribute('zy-enlarge-src') === 'none' || el.hasAttribute('zy-footnote');

const isDirectImageUrl = (src: string): boolean => /^(?:data:|blob:|https?:\/\/)/i.test(src);

const isComicImageFilename = (name: string): boolean => {
  const lower = name.toLowerCase();
  return COMIC_IMAGE_EXTS.some((ext) => lower.endsWith(ext));
};

const mimeFromPath = (path?: string): string | null => {
  if (!path) return null;
  const clean = path.split(/[?#]/)[0]?.toLowerCase() ?? '';
  for (const [ext, mime] of Object.entries(IMAGE_EXT_MIME)) {
    if (clean.endsWith(ext)) return mime;
  }
  return null;
};

const ensureImageBlobType = async (blob: Blob, href?: string): Promise<Blob> => {
  if (blob.type && blob.type !== 'application/octet-stream') return blob;
  const extMime = mimeFromPath(href);
  if (extMime) return new Blob([blob], { type: extMime });
  try {
    const header = new Uint8Array(await blob.slice(0, 16).arrayBuffer());
    const sniffed = getImageMimeType(header);
    if (sniffed) return new Blob([blob], { type: sniffed });
  } catch {
    // Keep original blob if slicing fails.
  }
  return blob;
};

const safeDecodeUri = (value: string): string => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};

const stripHrefSuffix = (href: string): string => href.split(/[?#]/)[0] ?? href;

const buildSectionLabelMap = (bookDoc: BookDoc): Map<number, string> => {
  const sections = bookDoc.sections ?? [];
  const labelBySection = new Map<number, string>();
  const toc = bookDoc.toc;
  if (!toc?.length || !sections.length) return labelBySection;

  const indexByHref = new Map<string, number>();
  sections.forEach((section, index) => {
    const candidates = [section.href, typeof section.id === 'string' ? section.id : undefined];
    for (const candidate of candidates) {
      if (!candidate) continue;
      const clean = stripHrefSuffix(candidate);
      if (!indexByHref.has(clean)) indexByHref.set(clean, index);
      const decoded = safeDecodeUri(clean);
      if (!indexByHref.has(decoded)) indexByHref.set(decoded, index);
    }
  });

  const visit = (items: TOCItem[]) => {
    for (const item of items) {
      const label = item.label?.trim();
      if (label) {
        let sectionIndex: number | undefined;
        if (item.href) {
          const cleanHref = stripHrefSuffix(item.href);
          sectionIndex = indexByHref.get(cleanHref) ?? indexByHref.get(safeDecodeUri(cleanHref));
          if (sectionIndex === undefined && /^\d+$/.test(cleanHref)) {
            const parsed = Number(cleanHref);
            if (parsed >= 0 && parsed < sections.length) sectionIndex = parsed;
          }
        }
        if (
          sectionIndex === undefined &&
          Number.isInteger(item.index) &&
          item.index >= 0 &&
          item.index < sections.length
        ) {
          sectionIndex = item.index;
        }
        if (sectionIndex !== undefined && !labelBySection.has(sectionIndex)) {
          labelBySection.set(sectionIndex, label);
        }
      }
      if (item.subitems?.length) visit(item.subitems);
    }
  };
  visit(toc);

  // Propagate nearest preceding chapter label to continuation sections.
  let currentLabel: string | undefined;
  for (let i = 0; i < sections.length; i++) {
    const own = labelBySection.get(i);
    if (own) {
      currentLabel = own;
    } else if (currentLabel) {
      labelBySection.set(i, currentLabel);
    }
  }

  return labelBySection;
};

const computeImageCfi = (
  doc: Document,
  section: SectionItem,
  sectionIndex: number,
  el: Element,
): string | null => {
  try {
    const baseCFI = section.cfi ?? CFI.fake.fromIndex(sectionIndex);
    const range = doc.createRange();
    range.selectNodeContents(el);
    return CFI.joinIndir(baseCFI, CFI.fromRange(range));
  } catch {
    return section.cfi ?? null;
  }
};

const loadContainerBlob = async (bookDoc: BookDoc, resolvedHref: string): Promise<Blob | null> => {
  if (!bookDoc.loadBlob) return null;
  try {
    const direct = await bookDoc.loadBlob(resolvedHref);
    if (direct) return ensureImageBlobType(direct, resolvedHref);
  } catch {
    // Try decoded fallback below.
  }
  const decoded = safeDecodeUri(resolvedHref);
  if (decoded !== resolvedHref) {
    try {
      const fallback = await bookDoc.loadBlob(decoded);
      if (fallback) return ensureImageBlobType(fallback, decoded);
    } catch {
      // Ignore and let caller try section.loadHref.
    }
  }
  return null;
};

const createSrcLoader = (
  bookDoc: BookDoc,
  section: SectionItem,
  rawSrc: string,
  resolvedHref: string,
): (() => Promise<LoadedImageSource | null>) => {
  if (rawSrc.startsWith('kindle:')) {
    const mobi = bookDoc as unknown as MobiBookLike;
    return async () => {
      try {
        const url = await mobi.loadResource?.(rawSrc);
        if (url && !url.startsWith('kindle:')) {
          return { url, ownObjectUrl: false };
        }
        const blobResult = await mobi.loadResourceBlob?.(rawSrc);
        if (blobResult?.[0]) {
          const typed = await ensureImageBlobType(blobResult[0]);
          return { url: URL.createObjectURL(typed), ownObjectUrl: true };
        }
      } catch {
        // Ignore broken kindle resource.
      }
      return null;
    };
  }

  if (isDirectImageUrl(rawSrc)) {
    return async () => ({ url: rawSrc, ownObjectUrl: false });
  }

  return async () => {
    const blob = await loadContainerBlob(bookDoc, resolvedHref);
    if (blob) {
      return { url: URL.createObjectURL(blob), ownObjectUrl: true };
    }
    if (section.loadHref) {
      try {
        const url = await section.loadHref(rawSrc);
        if (url) return { url, ownObjectUrl: false };
      } catch {
        // Ignore missing resource.
      }
    }
    return null;
  };
};

const createComicLoader = (
  bookDoc: BookDoc,
  section: ComicSectionLike,
): (() => Promise<LoadedImageSource | null>) => {
  const filename = String(section.id);
  return async () => {
    const blob = await loadContainerBlob(bookDoc, filename);
    if (blob) {
      return { url: URL.createObjectURL(blob), ownObjectUrl: true };
    }
    if (section.load) {
      try {
        const pageUrl = await section.load();
        if (pageUrl) {
          const html = await (await fetch(pageUrl)).text();
          const match = /<img[^>]+src="([^"]+)"/i.exec(html);
          if (match?.[1]) return { url: match[1], ownObjectUrl: false };
        }
      } catch {
        // Ignore failed fallback load.
      }
    }
    return null;
  };
};

const yieldToMain = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

export const getCachedBookImages = (bookDoc: BookDoc): BookImageItem[] | null =>
  extractedImagesCache.get(bookDoc) ?? null;

export interface ExtractBookImagesOptions {
  signal?: AbortSignal;
  onUpdate?: (images: BookImageItem[]) => void;
}

/**
 * Scan every section of `bookDoc` in reading order and collect image metadata
 * without inflating/decoding image blobs upfront. Results are cached per
 * `BookDoc` instance once the scan completes.
 */
export const extractBookImages = async (
  bookDoc: BookDoc,
  options: ExtractBookImagesOptions = {},
): Promise<BookImageItem[]> => {
  const cached = extractedImagesCache.get(bookDoc);
  if (cached) return cached;

  const { signal, onUpdate } = options;
  const sections = bookDoc.sections ?? [];
  // PDF pages don't expose embedded <img> elements via createDocument() (only a
  // text layer); skip scanning to avoid parsing every PDF page's text layer.
  if (!sections.length || bookDoc.getPageThumbnail) {
    extractedImagesCache.set(bookDoc, []);
    return [];
  }

  const labelBySection = buildSectionLabelMap(bookDoc);
  const images: BookImageItem[] = [];
  const seenKeys = new Set<string>();
  const mobi = bookDoc as unknown as MobiBookLike;
  let lastNotifiedCount = 0;

  for (let sectionIndex = 0; sectionIndex < sections.length; sectionIndex++) {
    if (signal?.aborted) return images;

    const section = sections[sectionIndex] as ComicSectionLike | undefined;
    if (!section) continue;
    const sectionLabel = labelBySection.get(sectionIndex);

    // Comic archive (CBZ): each section represents one image file directly.
    if (
      typeof section.createDocument !== 'function' &&
      typeof section.id === 'string' &&
      isComicImageFilename(section.id)
    ) {
      const dedupKey = `cbz:${section.id}`;
      if (!seenKeys.has(dedupKey)) {
        seenKeys.add(dedupKey);
        const basename = section.id.split('/').pop() || section.id;
        images.push({
          id: `${sectionIndex}:0:${dedupKey}`,
          sectionIndex,
          imageIndexInSection: 0,
          sectionLabel: sectionLabel || basename,
          alt: basename,
          cfi: null,
          loadSource: createComicLoader(bookDoc, section),
        });
      }
      continue;
    }

    if (typeof section.createDocument !== 'function') continue;

    let doc: Document | null = null;
    try {
      doc = await section.createDocument();
    } catch {
      doc = null;
    }
    if (signal?.aborted) return images;
    if (!doc) continue;

    let imageIndexInSection = 0;
    const elements = doc.querySelectorAll('img, svg');

    for (const el of Array.from(elements)) {
      if (el.localName === 'img') {
        if (isImageExcluded(el)) continue;
        const recindex = el.getAttribute('recindex')?.trim();
        const rawSrc = el.getAttribute('src')?.trim();
        const alt = (el.getAttribute('alt') || el.getAttribute('title') || '').trim();

        if (recindex && mobi.loadRecindex) {
          const dedupKey = `mobi-recindex:${recindex}`;
          if (seenKeys.has(dedupKey)) continue;
          seenKeys.add(dedupKey);
          images.push({
            id: `${sectionIndex}:${imageIndexInSection}:${dedupKey}`,
            sectionIndex,
            imageIndexInSection,
            sectionLabel,
            alt,
            cfi: computeImageCfi(doc, section, sectionIndex, el),
            loadSource: async () => {
              try {
                const url = await mobi.loadRecindex!(recindex);
                return url ? { url, ownObjectUrl: false } : null;
              } catch {
                return null;
              }
            },
          });
          imageIndexInSection++;
          continue;
        }

        if (!rawSrc || rawSrc === 'data:,') continue;
        const cleanSrc =
          isDirectImageUrl(rawSrc) || rawSrc.startsWith('kindle:')
            ? rawSrc
            : stripHrefSuffix(rawSrc);
        const resolved =
          !isDirectImageUrl(rawSrc) && !rawSrc.startsWith('kindle:') && section.resolveHref
            ? section.resolveHref(cleanSrc)
            : cleanSrc;
        if (!resolved) continue;
        if (seenKeys.has(resolved)) continue;
        seenKeys.add(resolved);

        images.push({
          id: `${sectionIndex}:${imageIndexInSection}:${resolved}`,
          sectionIndex,
          imageIndexInSection,
          sectionLabel,
          alt,
          cfi: computeImageCfi(doc, section, sectionIndex, el),
          loadSource: createSrcLoader(bookDoc, section, rawSrc, resolved),
        });
        imageIndexInSection++;
      } else if (el.localName === 'svg') {
        const svgImages = el.querySelectorAll('image');
        const title = (el.querySelector('title')?.textContent || '').trim();
        for (const svgImage of Array.from(svgImages)) {
          if (isImageExcluded(svgImage)) continue;
          const rawHref = (
            svgImage.getAttribute('href') ||
            svgImage.getAttributeNS('http://www.w3.org/1999/xlink', 'href') ||
            svgImage.getAttribute('xlink:href') ||
            ''
          ).trim();
          if (!rawHref || rawHref === 'data:,') continue;
          const cleanHref =
            isDirectImageUrl(rawHref) || rawHref.startsWith('kindle:')
              ? rawHref
              : stripHrefSuffix(rawHref);
          const resolved =
            !isDirectImageUrl(rawHref) && !rawHref.startsWith('kindle:') && section.resolveHref
              ? section.resolveHref(cleanHref)
              : cleanHref;
          if (!resolved || seenKeys.has(resolved)) continue;
          seenKeys.add(resolved);

          images.push({
            id: `${sectionIndex}:${imageIndexInSection}:${resolved}`,
            sectionIndex,
            imageIndexInSection,
            sectionLabel,
            alt: title,
            cfi: computeImageCfi(doc, section, sectionIndex, el),
            loadSource: createSrcLoader(bookDoc, section, rawHref, resolved),
          });
          imageIndexInSection++;
        }
      }
    }

    if ((sectionIndex + 1) % YIELD_EVERY_SECTIONS === 0) {
      if (onUpdate && images.length > lastNotifiedCount) {
        lastNotifiedCount = images.length;
        onUpdate([...images]);
      }
      await yieldToMain();
    }
  }

  if (!signal?.aborted) {
    extractedImagesCache.set(bookDoc, images);
    if (onUpdate && images.length !== lastNotifiedCount) {
      onUpdate([...images]);
    }
  }

  return images;
};

const makeCacheKey = (bookKey: string, imageId: string) => `${bookKey}::${imageId}`;

const rememberUrl = (key: string, entry: LoadedImageSource) => {
  urlCache.set(key, entry);
  if (urlCache.size > MAX_CACHED_IMAGE_URLS) {
    const [oldKey, oldEntry] = urlCache.entries().next().value!;
    urlCache.delete(oldKey);
    if (oldEntry.ownObjectUrl) {
      URL.revokeObjectURL(oldEntry.url);
    }
  }
  return entry.url;
};

export const getCachedBookImageUrl = (bookKey: string, imageId: string): string | null =>
  urlCache.get(makeCacheKey(bookKey, imageId))?.url ?? null;

export const loadBookImageUrl = (bookKey: string, item: BookImageItem): Promise<string | null> => {
  const key = makeCacheKey(bookKey, item.id);
  const cached = urlCache.get(key);
  if (cached) {
    // Refresh LRU order.
    urlCache.delete(key);
    urlCache.set(key, cached);
    return Promise.resolve(cached.url);
  }
  let pending = pendingUrlLoads.get(key);
  if (!pending) {
    pending = item
      .loadSource()
      .then((entry) => (entry ? rememberUrl(key, entry) : null))
      .catch(() => null)
      .finally(() => pendingUrlLoads.delete(key));
    pendingUrlLoads.set(key, pending);
  }
  return pending;
};

/**
 * Resolve an image item to a data URL suitable for `ImageViewer` (whose save /
 * share action decodes raw bytes from the `data:` URL).
 */
export const loadBookImageDataUrl = async (
  bookKey: string,
  item: BookImageItem,
): Promise<string | null> => {
  const url = await loadBookImageUrl(bookKey, item);
  if (!url) return null;
  if (url.startsWith('data:')) return url;
  try {
    return await convertBlobUrlToDataUrl(url);
  } catch {
    return url;
  }
};

export const clearBookImageUrlCache = (bookKey?: string) => {
  const prefix = bookKey ? `${bookKey}::` : null;
  for (const [key, entry] of Array.from(urlCache.entries())) {
    if (!prefix || key.startsWith(prefix)) {
      urlCache.delete(key);
      if (entry.ownObjectUrl) {
        URL.revokeObjectURL(entry.url);
      }
    }
  }
};
