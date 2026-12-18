// @vitest-environment happy-dom
import type { ReactNode } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BookDoc } from '@/libs/document';
import { clearBookImageUrlCache } from '@/app/reader/utils/bookImages';

const h = vi.hoisted(() => ({
  goTo: vi.fn(),
  dispatch: vi.fn(),
}));

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string, params?: Record<string, unknown>) =>
    params ? key.replace(/\{\{(\w+)\}\}/g, (_, k) => String(params[k] ?? '')) : key,
}));

vi.mock('@/store/readerStore', () => ({
  useReaderStore: () => ({
    getView: () => ({ goTo: h.goTo }),
  }),
}));

vi.mock('@/store/themeStore', () => ({
  useThemeStore: () => ({ safeAreaInsets: { top: 0, right: 0, bottom: 0, left: 0 } }),
}));

vi.mock('@/utils/event', () => ({
  eventDispatcher: { dispatch: h.dispatch },
}));

vi.mock('overlayscrollbars-react', () => ({
  useOverlayScrollbars: () => [vi.fn(), () => null],
}));

vi.mock('react-virtuoso', () => ({
  Virtuoso: ({
    data,
    itemContent,
  }: {
    data: unknown[];
    itemContent: (index: number, item: unknown) => ReactNode;
  }) => (
    <div>
      {data.map((row, index) => (
        <div key={index}>{itemContent(index, row)}</div>
      ))}
    </div>
  ),
}));

vi.mock('@/components/ModalPortal', () => ({
  default: ({ children }: { children: ReactNode }) => (
    <div data-testid='modal-portal'>{children}</div>
  ),
}));

vi.mock('@/app/reader/components/ImageViewer', () => ({
  default: ({
    src,
    previousSrc,
    nextSrc,
    caption,
    onClose,
    onPrevious,
    onNext,
  }: {
    src: string | null;
    previousSrc?: string | null;
    nextSrc?: string | null;
    caption?: string;
    onClose: () => void;
    onPrevious?: () => void;
    onNext?: () => void;
  }) => (
    <div data-testid='image-viewer'>
      <span data-testid='viewer-src'>{src}</span>
      <span data-testid='viewer-prev-src'>{previousSrc ?? ''}</span>
      <span data-testid='viewer-next-src'>{nextSrc ?? ''}</span>
      <span data-testid='viewer-caption'>{caption}</span>
      {onPrevious && (
        <button type='button' onClick={onPrevious}>
          prev
        </button>
      )}
      {onNext && (
        <button type='button' onClick={onNext}>
          next
        </button>
      )}
      <button type='button' onClick={onClose}>
        close
      </button>
    </div>
  ),
}));

import ImageView from '@/app/reader/components/sidebar/ImageView';

const makeDoc = (html: string) => new DOMParser().parseFromString(html, 'text/html');

describe('Sidebar ImageView', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearBookImageUrlCache();
  });

  afterEach(() => {
    cleanup();
    clearBookImageUrlCache();
  });

  it('shows empty state when the book has no images', async () => {
    const bookDoc = {
      sections: [{ id: 'ch1', createDocument: async () => makeDoc('<p>Text only</p>') }],
    } as unknown as BookDoc;

    render(<ImageView bookKey='book-empty' bookDoc={bookDoc} />);

    expect(await screen.findByText('No Images')).toBeTruthy();
  });

  it('renders book images, opens ImageViewer with gallery navigation, and jumps to image location', async () => {
    const bookDoc = {
      toc: [{ id: 1, index: 0, label: 'Chapter 1', href: 'ch1.xhtml' }],
      sections: [
        {
          id: 'ch1.xhtml',
          cfi: '/6/2',
          createDocument: async () =>
            makeDoc(
              '<img src="data:image/png;base64,AAAA" alt="First pic" /><img src="data:image/png;base64,BBBB" alt="Second pic" />',
            ),
        },
      ],
    } as unknown as BookDoc;

    render(<ImageView bookKey='book-1' bookDoc={bookDoc} />);

    expect(await screen.findByText('2 images')).toBeTruthy();

    // Open the first image in the full-screen viewer
    fireEvent.click(screen.getByRole('button', { name: 'First pic' }));
    await waitFor(() => expect(screen.getByTestId('image-viewer')).toBeTruthy());
    expect(screen.getByTestId('viewer-src').textContent).toBe('data:image/png;base64,AAAA');
    await waitFor(() =>
      expect(screen.getByTestId('viewer-next-src').textContent).toBe('data:image/png;base64,BBBB'),
    );
    expect(screen.getByTestId('viewer-prev-src').textContent).toBe('');
    expect(screen.getByTestId('viewer-caption').textContent).toBe('1 / 2 · First pic');
    expect(screen.queryByRole('button', { name: 'prev' })).toBeNull();

    // Navigate to the next image
    fireEvent.click(screen.getByRole('button', { name: 'next' }));
    await waitFor(() =>
      expect(screen.getByTestId('viewer-src').textContent).toBe('data:image/png;base64,BBBB'),
    );
    await waitFor(() =>
      expect(screen.getByTestId('viewer-prev-src').textContent).toBe('data:image/png;base64,AAAA'),
    );
    expect(screen.getByTestId('viewer-next-src').textContent).toBe('');
    expect(screen.getByTestId('viewer-caption').textContent).toBe('2 / 2 · Second pic');
    expect(screen.queryByRole('button', { name: 'next' })).toBeNull();

    // Close viewer
    fireEvent.click(screen.getByRole('button', { name: 'close' }));
    expect(screen.queryByTestId('image-viewer')).toBeNull();

    // Jump to the second image's location in the book
    const jumpButtons = screen.getAllByRole('button', { name: 'Go to Location' });
    fireEvent.click(jumpButtons[1]!);
    expect(h.dispatch).toHaveBeenCalledWith(
      'navigate',
      expect.objectContaining({ bookKey: 'book-1', index: 0 }),
    );
    expect(h.goTo).toHaveBeenCalledWith(expect.stringContaining('/6/2'), { focus: true });
  });
});
