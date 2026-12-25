// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { FontLayoutPanel } from '@/app/reader/components/footerbar/FontLayoutPanel';
import { useSettingsStore } from '@/store/settingsStore';
import type { ViewSettings } from '@/types/book';

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string) => key,
}));

const defaultViewSettings: Partial<ViewSettings> = {
  defaultFontSize: 16,
  lineHeight: 1.4,
  marginTopPx: 44,
  marginBottomPx: 44,
  marginLeftPx: 16,
  marginRightPx: 16,
  gapPercent: 5,
};

const envConfig = {};
const useEnvMock = vi.fn();
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => useEnvMock(),
}));

const saveViewSettingsMock = vi.fn();
const saveViewSettingsBatchMock = vi.fn();
vi.mock('@/helpers/settings', () => ({
  saveViewSettings: (...args: unknown[]) => saveViewSettingsMock(...args),
  saveViewSettingsBatch: (...args: unknown[]) => saveViewSettingsBatchMock(...args),
}));

const setHoveredBookKeyMock = vi.fn();
let bookKeys: string[] = ['book-1', 'book-2'];
let viewSettingsByBook: Record<string, Partial<ViewSettings>> = {};
let rendererSetAttributeByBook: Record<string, ReturnType<typeof vi.fn>> = {};

const readerState = () => ({
  viewStates: {},
  bookKeys,
  getView: (key: string) =>
    rendererSetAttributeByBook[key]
      ? { renderer: { setAttribute: rendererSetAttributeByBook[key] } }
      : null,
  getViewSettings: (key: string) => viewSettingsByBook[key],
  setHoveredBookKey: setHoveredBookKeyMock,
});

vi.mock('@/store/readerStore', () => {
  const hook = (select?: (s: ReturnType<typeof readerState>) => unknown) =>
    select ? select(readerState()) : readerState();
  hook.getState = () => readerState();
  return { useReaderStore: hook };
});

beforeEach(() => {
  bookKeys = ['book-1', 'book-2'];
  viewSettingsByBook = {
    'book-1': {
      isGlobal: true,
      defaultFontSize: 22,
      lineHeight: 2.0,
      marginTopPx: 70,
      marginBottomPx: 35,
      marginLeftPx: 35,
      marginRightPx: 35,
      gapPercent: 8,
      scrolled: false,
    },
    'book-2': {
      isGlobal: true,
      defaultFontSize: 22,
      lineHeight: 2.0,
      scrolled: true,
    },
  };
  rendererSetAttributeByBook = {
    'book-1': vi.fn(),
    'book-2': vi.fn(),
  };
  useEnvMock.mockReturnValue({
    envConfig,
    appService: {
      isAndroidApp: false,
      getDefaultViewSettings: () => defaultViewSettings,
    },
  });
  saveViewSettingsMock.mockReset();
  saveViewSettingsBatchMock.mockReset();
  setHoveredBookKeyMock.mockReset();
});

afterEach(() => {
  cleanup();
  useSettingsStore.setState({
    requestedPanel: null,
    settingsDialogBookKey: '',
    isSettingsDialogOpen: false,
  });
});

describe('FontLayoutPanel More Settings', () => {
  it('deep-links to the Font panel and dismisses the footer bar', () => {
    render(
      <FontLayoutPanel
        bookKey='book-1'
        actionTab='font'
        bottomOffset='64px'
        marginIconSize={20}
        forceMobileLayout={false}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'More Settings' }));

    const state = useSettingsStore.getState();
    expect(state.requestedPanel).toBe('Font');
    expect(state.settingsDialogBookKey).toBe('book-1');
    expect(state.isSettingsDialogOpen).toBe(true);
    // The footer bar is tied to hoveredBookKey; leaving it set would strand the
    // bar behind the dialog, which is why the header button used to clear it.
    expect(setHoveredBookKeyMock).toHaveBeenCalledWith('');
  });

  it('closes the desktop popover when opening More Settings', () => {
    const setIsDropdownOpen = vi.fn();
    render(
      <FontLayoutPanel
        bookKey='book-1'
        variant='popover'
        marginIconSize={20}
        setIsDropdownOpen={setIsDropdownOpen}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'More Settings' }));

    const state = useSettingsStore.getState();
    expect(setIsDropdownOpen).toHaveBeenCalledWith(false);
    expect(setHoveredBookKeyMock).toHaveBeenCalledWith('');
    expect(state.requestedPanel).toBe('Font');
    expect(state.settingsDialogBookKey).toBe('book-1');
    expect(state.isSettingsDialogOpen).toBe(true);
  });
});

describe('FontLayoutPanel scope and reset', () => {
  it('switches between global and per-book scope via viewSettings.isGlobal', () => {
    render(<FontLayoutPanel bookKey='book-1' variant='popover' marginIconSize={20} />);

    const globalBtn = screen.getByRole('button', { name: 'Apply to All Books' });
    const bookBtn = screen.getByRole('button', { name: 'Apply to This Book' });
    expect(globalBtn.getAttribute('aria-pressed')).toBe('true');
    expect(bookBtn.getAttribute('aria-pressed')).toBe('false');

    fireEvent.click(bookBtn);
    expect(saveViewSettingsMock).toHaveBeenCalledWith(
      envConfig,
      'book-1',
      'isGlobal',
      false,
      true,
      false,
    );
  });

  it('passes active per-book scope when adjusting font size, margin, and line spacing', () => {
    viewSettingsByBook['book-1'] = {
      ...viewSettingsByBook['book-1'],
      isGlobal: false,
    };

    render(<FontLayoutPanel bookKey='book-1' variant='popover' marginIconSize={20} />);

    fireEvent.change(screen.getByRole('slider', { name: 'Font Size' }), {
      target: { value: '50' },
    });
    expect(saveViewSettingsMock).toHaveBeenCalledWith(
      envConfig,
      'book-1',
      'defaultFontSize',
      19,
      false,
      true,
      false,
    );

    fireEvent.change(screen.getByRole('slider', { name: 'Line Spacing' }), {
      target: { value: '50' },
    });
    expect(saveViewSettingsMock).toHaveBeenCalledWith(
      envConfig,
      'book-1',
      'lineHeight',
      1.6,
      false,
      true,
      false,
    );

    fireEvent.change(screen.getByRole('slider', { name: 'Page Margin' }), {
      target: { value: '50' },
    });
    expect(saveViewSettingsBatchMock).toHaveBeenCalledWith(
      envConfig,
      'book-1',
      {
        marginTopPx: 44,
        marginBottomPx: 22,
        marginLeftPx: 22,
        marginRightPx: 22,
        gapPercent: 5,
      },
      false,
      false,
      false,
    );
    expect(rendererSetAttributeByBook['book-1']).toHaveBeenCalledWith('gap', '5%');
    expect(rendererSetAttributeByBook['book-2']).not.toHaveBeenCalled();
  });

  it('resets font size, margins, and line spacing to defaults within the active scope', () => {
    viewSettingsByBook['book-1'] = {
      ...viewSettingsByBook['book-1'],
      isGlobal: true,
      marginPx: 60,
    };

    render(<FontLayoutPanel bookKey='book-1' variant='popover' marginIconSize={20} />);

    fireEvent.click(screen.getByRole('button', { name: 'Reset to Default' }));

    expect(saveViewSettingsBatchMock).toHaveBeenCalledWith(
      envConfig,
      'book-1',
      {
        defaultFontSize: 16,
        lineHeight: 1.4,
        marginPx: undefined,
        marginTopPx: 44,
        marginBottomPx: 44,
        marginLeftPx: 16,
        marginRightPx: 16,
        gapPercent: 5,
      },
      false,
      true,
      true,
    );
    expect(rendererSetAttributeByBook['book-1']).toHaveBeenCalledWith('gap', '5%');
    expect(rendererSetAttributeByBook['book-2']).toHaveBeenCalledWith('gap', '5%');
    expect(rendererSetAttributeByBook['book-2']).toHaveBeenCalledWith('flow', 'scrolled');
  });
});
