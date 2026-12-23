// @vitest-environment happy-dom
import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import LibraryHeader from '@/app/library/components/LibraryHeader';
import {
  addLibrarySearchHistory,
  loadLibrarySearchHistory,
} from '@/app/library/utils/searchHistory';
import type { LibrarySearchTarget } from '@/types/book';
import { eventDispatcher } from '@/utils/event';

const envStub: { appService: { isAndroidApp?: boolean } | null } = { appService: null };
vi.mock('@/context/EnvContext', () => ({ useEnv: () => envStub }));
const acquireBackKeyInterception = vi.fn();
const releaseBackKeyInterception = vi.fn();
vi.mock('@/store/deviceStore', () => ({
  useDeviceControlStore: (
    select: (s: {
      acquireBackKeyInterception: () => void;
      releaseBackKeyInterception: () => void;
    }) => unknown,
  ) => select({ acquireBackKeyInterception, releaseBackKeyInterception }),
}));
vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string, values?: Record<string, string>) =>
    Object.entries(values ?? {}).reduce(
      (text, [name, value]) => text.replace(`{{${name}}}`, value),
      key,
    ),
}));
vi.mock('@/store/themeStore', () => ({
  useThemeStore: () => ({ safeAreaInsets: { top: 0, right: 0, bottom: 0, left: 0 } }),
}));
vi.mock('@/store/libraryStore', () => ({
  useLibraryStore: (select: (s: { currentBookshelf: [] }) => unknown) =>
    select({ currentBookshelf: [] }),
}));
vi.mock('@/hooks/useTrafficLight', () => ({
  useTrafficLight: () => ({ isTrafficLightVisible: false }),
}));
vi.mock('@/hooks/useResponsiveSize', () => ({ useResponsiveSize: (size: number) => size }));
vi.mock('@/hooks/useShortcuts', () => ({ default: () => {} }));
vi.mock('@/components/WindowButtons', () => ({ default: () => null }));
vi.mock('@/app/library/components/SettingsMenu', () => ({ default: () => null }));
vi.mock('@/app/library/components/ImportMenu', () => ({ default: () => null }));
vi.mock('@/app/library/components/ViewMenu', () => ({ default: () => null }));

const apply = vi.fn();
const noop = () => {};
const Header = ({ target = 'books' }: { target?: LibrarySearchTarget }) => {
  const [query, setQuery] = useState('');
  const [searchTarget, setSearchTarget] = useState(target);
  return (
    <LibraryHeader
      isSelectMode={false}
      isSelectAll={false}
      onPullLibrary={noop}
      onImportBooksFromFiles={noop}
      onOpenCatalogManager={noop}
      onOpenFeeds={noop}
      onToggleSelectMode={noop}
      onSelectAll={noop}
      onDeselectAll={noop}
      searchQuery={query}
      searchTarget={searchTarget}
      searchConfig={{ scope: 'book', mode: 'contains', matchCase: false, matchDiacritics: false }}
      onSearchConfigChange={noop}
      onSearchQueryChange={setQuery}
      onSearchQueryApply={(term) => {
        apply(term);
        setQuery(term);
      }}
      onSearchTargetChange={setSearchTarget}
    />
  );
};

beforeEach(() => {
  localStorage.clear();
  apply.mockReset();
  envStub.appService = null;
  acquireBackKeyInterception.mockReset();
  releaseBackKeyInterception.mockReset();
});
afterEach(cleanup);

describe('library search history dropdown', () => {
  it('opens on focus, filters while typing, and immediately applies a selected search', () => {
    addLibrarySearchHistory('Dune', 'books');
    addLibrarySearchHistory('Earthsea', 'books');
    render(<Header />);
    const input = screen.getByRole('textbox');
    expect(screen.queryByRole('region', { name: 'Search history' })).toBeNull();
    fireEvent.focus(input);
    expect(screen.getByRole('button', { name: 'Dune' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Earthsea' })).toBeTruthy();
    fireEvent.change(input, { target: { value: 'Du' } });
    expect(screen.queryByRole('button', { name: 'Earthsea' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Dune' }));
    expect(apply).toHaveBeenCalledWith('Dune');
    expect(screen.queryByRole('region', { name: 'Search history' })).toBeNull();
    expect((input as HTMLInputElement).value).toBe('Dune');
  });

  it('removes one item, persists it, and clears all remaining history', () => {
    addLibrarySearchHistory('Dune', 'books');
    addLibrarySearchHistory('Earthsea', 'books');
    render(<Header />);
    fireEvent.focus(screen.getByRole('textbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Remove Dune from search history' }));
    expect(loadLibrarySearchHistory('books')).toEqual(['Earthsea']);
    expect(screen.queryByRole('button', { name: 'Dune' })).toBeNull();
    expect(apply).toHaveBeenCalledWith('');
    fireEvent.click(screen.getByRole('button', { name: 'Clear search history' }));
    expect(loadLibrarySearchHistory('books')).toEqual([]);
    expect(screen.queryByRole('region', { name: 'Search history' })).toBeNull();
  });

  it.each([
    'remove',
    'clear',
  ] as const)('applies pending book input before history %s', (action) => {
    addLibrarySearchHistory('Dune', 'books');
    apply.mockImplementationOnce((term: string) => addLibrarySearchHistory(term, 'books'));
    render(<Header />);
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Dune' } });
    fireEvent.click(
      screen.getByRole('button', {
        name: action === 'remove' ? 'Remove Dune from search history' : 'Clear search history',
      }),
    );
    expect(apply).toHaveBeenCalledWith('Dune');
    expect(loadLibrarySearchHistory('books')).toEqual([]);
  });

  it('saves an explicitly submitted book query and refreshes history recency', () => {
    render(<Header />);
    const input = screen.getByRole('textbox');
    fireEvent.change(input, { target: { value: 'Dune' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(loadLibrarySearchHistory('books')).toEqual(['Dune']);
    addLibrarySearchHistory('Earthsea', 'books');
    fireEvent.click(input);
    fireEvent.click(screen.getByRole('button', { name: 'Dune' }));
    expect(loadLibrarySearchHistory('books')).toEqual(['Dune', 'Earthsea']);
  });

  it('dismisses on Escape and outside presses and supports keyboard selection', () => {
    addLibrarySearchHistory('Dune', 'books');
    render(<Header />);
    const input = screen.getByRole('textbox');
    fireEvent.focus(input);
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.queryByRole('region', { name: 'Search history' })).toBeNull();
    fireEvent.click(input);
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole('region', { name: 'Search history' })).toBeNull();
    fireEvent.click(input);
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Dune' }));
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(document.activeElement).toBe(input);
    expect(screen.queryByRole('region', { name: 'Search history' })).toBeNull();
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(apply).toHaveBeenCalledWith('');
  });

  it('keeps book and full-text histories separate and reads the legacy full-text history', () => {
    addLibrarySearchHistory('Dune', 'books');
    addLibrarySearchHistory('spice');
    render(<Header target='text' />);
    fireEvent.focus(screen.getByRole('textbox'));
    expect(screen.getByRole('button', { name: 'spice' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Dune' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Clear search history' }));
    expect(loadLibrarySearchHistory()).toEqual([]);
    expect(loadLibrarySearchHistory('books')).toEqual(['Dune']);
  });

  it('shows the fielded-search syntax under book history only (#7370)', () => {
    addLibrarySearchHistory('Dune', 'books');
    addLibrarySearchHistory('spice');
    render(<Header />);
    fireEvent.focus(screen.getByRole('textbox'));
    const history = screen.getByRole('region', { name: 'Search history' });
    expect(history.textContent).toContain(
      'Search by field: author:tolkien or tag:"science fiction"',
    );
    cleanup();
    render(<Header target='text' />);
    fireEvent.focus(screen.getByRole('textbox'));
    expect(screen.getByRole('region', { name: 'Search history' }).textContent).not.toContain(
      'Search by field',
    );
  });

  it('consumes system Back to blur search focus and close history before bookshelf back navigation', () => {
    envStub.appService = { isAndroidApp: true };
    addLibrarySearchHistory('Dune', 'books');

    // Simulate an enclosing group/folder Back listener registered before focusing search.
    const parentBack = vi.fn(() => true);
    eventDispatcher.onSync('native-key-down', parentBack);

    try {
      render(<Header />);
      const input = screen.getByRole('textbox');
      act(() => {
        input.focus();
      });
      expect(document.activeElement).toBe(input);
      expect(screen.getByRole('region', { name: 'Search history' })).toBeTruthy();
      expect(acquireBackKeyInterception).toHaveBeenCalledTimes(1);

      let consumed = false;
      act(() => {
        consumed = eventDispatcher.dispatchSync('native-key-down', { keyName: 'Back' });
      });

      expect(consumed).toBe(true);
      expect(parentBack).not.toHaveBeenCalled();
      expect(document.activeElement).not.toBe(input);
      expect(screen.queryByRole('region', { name: 'Search history' })).toBeNull();
      expect(releaseBackKeyInterception).toHaveBeenCalledTimes(1);

      // A second Back press should now fall through to the bookshelf back handler.
      act(() => {
        consumed = eventDispatcher.dispatchSync('native-key-down', { keyName: 'Back' });
      });
      expect(consumed).toBe(true);
      expect(parentBack).toHaveBeenCalledTimes(1);
    } finally {
      eventDispatcher.offSync('native-key-down', parentBack);
    }
  });

  it('also blurs focused search input on Back even when history is empty', () => {
    envStub.appService = { isAndroidApp: true };
    const parentBack = vi.fn(() => true);
    eventDispatcher.onSync('native-key-down', parentBack);

    try {
      render(<Header />);
      const input = screen.getByRole('textbox');
      act(() => {
        input.focus();
      });
      expect(document.activeElement).toBe(input);
      expect(screen.queryByRole('region', { name: 'Search history' })).toBeNull();

      act(() => {
        eventDispatcher.dispatchSync('native-key-down', { keyName: 'Back' });
      });

      expect(parentBack).not.toHaveBeenCalled();
      expect(document.activeElement).not.toBe(input);
    } finally {
      eventDispatcher.offSync('native-key-down', parentBack);
    }
  });
});
