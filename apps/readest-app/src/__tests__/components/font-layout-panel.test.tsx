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
  defaultFont: 'Serif',
  serifFont: 'Bitter',
  sansSerifFont: 'Roboto',
  defaultCJKFont: 'LXGW WenKai GB Screen',
  defaultFontSize: 16,
  lineHeight: 1.4,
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
let viewSettingsByBook: Record<string, Partial<ViewSettings>> = {};

const readerState = () => ({
  viewStates: {},
  bookKeys: ['book-1'],
  getView: () => null,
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
  viewSettingsByBook = {
    'book-1': {
      isGlobal: true,
      defaultFont: 'Sans-serif',
      serifFont: 'Literata',
      sansSerifFont: 'Inter',
      defaultCJKFont: 'Noto Sans SC',
      defaultFontSize: 22,
      minimumFontSize: 8,
      lineHeight: 2.0,
      gapPercent: 12,
    },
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
});

describe('FontLayoutPanel scope and reset', () => {
  it('switches between global and per-book scope via viewSettings.isGlobal', () => {
    render(
      <FontLayoutPanel
        bookKey='book-1'
        actionTab='font'
        bottomOffset='64px'
        forceMobileLayout={false}
      />,
    );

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

  it('resets text settings to defaults within the active per-book or global scope', () => {
    viewSettingsByBook['book-1'] = {
      ...viewSettingsByBook['book-1'],
      isGlobal: false,
    };

    render(
      <FontLayoutPanel
        bookKey='book-1'
        actionTab='font'
        bottomOffset='64px'
        forceMobileLayout={false}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Reset to Default' }));

    expect(saveViewSettingsBatchMock).toHaveBeenCalledWith(
      envConfig,
      'book-1',
      {
        defaultFont: 'Serif',
        serifFont: 'Bitter',
        sansSerifFont: 'Roboto',
        defaultCJKFont: 'LXGW WenKai GB Screen',
        defaultFontSize: 16,
        lineHeight: 1.4,
        gapPercent: 5,
      },
      false,
      true,
      false,
    );
  });
});
