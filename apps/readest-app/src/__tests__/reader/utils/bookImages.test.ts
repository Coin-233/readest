// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BookDoc, SectionItem } from '@/libs/document';
import {
  clearBookImageUrlCache,
  extractBookImages,
  getCachedBookImages,
  loadBookImageUrl,
} from '@/app/reader/utils/bookImages';

const parseHtml = (html: string) => new DOMParser().parseFromString(html, 'text/html');

afterEach(() => {
  clearBookImageUrlCache();
  vi.restoreAllMocks();
});

describe('extractBookImages', () => {
  it('collects EPUB <img> and <svg><image> in reading order, deduplicates, and attaches chapter labels', async () => {
    const blobs = new Map<string, Blob>([
      ['OEBPS/images/fig1.png', new Blob(['png-bytes'], { type: 'image/png' })],
      ['OEBPS/images/cover.jpg', new Blob(['jpg-bytes'], { type: 'image/jpeg' })],
    ]);

    const sections: Partial<SectionItem>[] = [
      {
        id: 'OEBPS/ch1.xhtml',
        cfi: '/6/2',
        resolveHref: (href: string) => href.replace(/^\.\.\//, 'OEBPS/'),
        createDocument: async () =>
          parseHtml(`
            <div>
              <img src="../images/fig1.png" alt="Figure 1" />
              <img src="../images/ignored.png" zy-enlarge-src="none" />
              <img src="../images/footnote.png" zy-footnote="1" />
            </div>
          `),
      },
      {
        id: 'OEBPS/ch2.xhtml',
        cfi: '/6/4',
        resolveHref: (href: string) => href.replace(/^\.\.\//, 'OEBPS/'),
        createDocument: async () =>
          parseHtml(`
            <div>
              <img src="../images/fig1.png" alt="Duplicate should be skipped" />
              <svg><title>Full-page plate</title><image href="../images/cover.jpg" /></svg>
            </div>
          `),
      },
    ];

    const bookDoc = {
      sections,
      toc: [
        { id: 1, index: 0, label: 'Chapter 1', href: 'OEBPS/ch1.xhtml' },
        { id: 2, index: 1, label: 'Chapter 2', href: 'OEBPS/ch2.xhtml' },
      ],
      loadBlob: async (href: string) => blobs.get(href)!,
    } as unknown as BookDoc;

    const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock-1');
    const revokeObjectURL = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});

    const images = await extractBookImages(bookDoc);
    expect(images).toHaveLength(2);
    expect(images[0]).toMatchObject({
      sectionIndex: 0,
      sectionLabel: 'Chapter 1',
      alt: 'Figure 1',
    });
    expect(images[0]!.cfi).toContain('/6/2');
    expect(images[1]).toMatchObject({
      sectionIndex: 1,
      sectionLabel: 'Chapter 2',
      alt: 'Full-page plate',
    });

    // Cached on BookDoc after completion
    expect(getCachedBookImages(bookDoc)).toBe(images);

    // Lazy URL load creates and caches an object URL, and clearing revokes it
    const url = await loadBookImageUrl('book-1', images[0]!);
    expect(url).toBe('blob:mock-1');
    expect(createObjectURL).toHaveBeenCalledTimes(1);

    clearBookImageUrlCache('book-1');
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:mock-1');
  });

  it('extracts comic (CBZ) sections directly without createDocument', async () => {
    const loadBlob = vi.fn(async () => new Blob(['img'], { type: 'image/webp' }));
    const bookDoc = {
      sections: [
        { id: 'vol1/001.webp', size: 100 },
        { id: 'vol1/002.jpg', size: 200 },
      ],
      loadBlob,
    } as unknown as BookDoc;

    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:comic-1');

    const images = await extractBookImages(bookDoc);
    expect(images).toHaveLength(2);
    expect(images[0]).toMatchObject({ sectionIndex: 0, alt: '001.webp', cfi: null });
    expect(images[1]).toMatchObject({ sectionIndex: 1, alt: '002.jpg', cfi: null });
    expect(loadBlob).not.toHaveBeenCalled();

    const url = await loadBookImageUrl('cbz-1', images[0]!);
    expect(url).toBe('blob:comic-1');
    expect(loadBlob).toHaveBeenCalledWith('vol1/001.webp');
  });

  it('supports MOBI recindex and KF8 kindle:embed resources without revoking shared URLs', async () => {
    const loadRecindex = vi.fn(async (id: string) => `blob:mobi-${id}`);
    const loadResource = vi.fn(async (uri: string) => `blob:kf8-${uri}`);
    const revokeObjectURL = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});

    const bookDoc = {
      sections: [
        {
          id: '0',
          createDocument: async () =>
            parseHtml(
              '<img recindex="00001" alt="Mobi illustration" /><img src="kindle:embed:0002" alt="KF8 diagram" />',
            ),
        },
      ],
      loadRecindex,
      loadResource,
    } as unknown as BookDoc;

    const images = await extractBookImages(bookDoc);
    expect(images).toHaveLength(2);
    expect(await loadBookImageUrl('mobi-1', images[0]!)).toBe('blob:mobi-00001');
    expect(await loadBookImageUrl('mobi-1', images[1]!)).toBe('blob:kf8-kindle:embed:0002');

    // Owned by foliate's MOBI/KF8 caches, so clearing our cache must not revoke them.
    clearBookImageUrlCache('mobi-1');
    expect(revokeObjectURL).not.toHaveBeenCalled();
  });

  it('skips PDF text-layer documents and skips empty data:, placeholders', async () => {
    const createDocument = vi.fn();
    const pdfDoc = {
      sections: [{ id: '0', createDocument }],
      getPageThumbnail: vi.fn(),
    } as unknown as BookDoc;

    expect(await extractBookImages(pdfDoc)).toEqual([]);
    expect(createDocument).not.toHaveBeenCalled();

    const fb2Doc = {
      sections: [
        {
          id: '0',
          createDocument: async () =>
            parseHtml('<img src="data:," /><img src="data:image/png;base64,AAAA" alt="OK" />'),
        },
      ],
    } as unknown as BookDoc;

    const fb2Images = await extractBookImages(fb2Doc);
    expect(fb2Images).toHaveLength(1);
    expect(fb2Images[0]!.alt).toBe('OK');
  });

  it('stops cleanly when aborted and does not cache partial results', async () => {
    const controller = new AbortController();
    const secondSection = vi.fn(async () => parseHtml('<img src="data:image/png;base64,BBBB" />'));
    const bookDoc = {
      sections: [
        {
          id: '0',
          createDocument: async () => {
            controller.abort();
            return parseHtml('<img src="data:image/png;base64,AAAA" />');
          },
        },
        {
          id: '1',
          createDocument: secondSection,
        },
      ],
    } as unknown as BookDoc;

    await extractBookImages(bookDoc, { signal: controller.signal });
    expect(secondSection).not.toHaveBeenCalled();
    expect(getCachedBookImages(bookDoc)).toBeNull();
  });
});
