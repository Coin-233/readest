import clsx from 'clsx';
import React, { useCallback } from 'react';
import { TbBoxMargin } from 'react-icons/tb';
import { RxLineHeight } from 'react-icons/rx';
import { PiGear } from 'react-icons/pi';
import { MdRestartAlt } from 'react-icons/md';
import { useEnv } from '@/context/EnvContext';
import { useReaderStore } from '@/store/readerStore';
import { useBookViewState } from '@/app/reader/hooks/useBookViewState';
import { useSettingsStore } from '@/store/settingsStore';
import { useTranslation } from '@/hooks/useTranslation';
import { saveViewSettings, saveViewSettingsBatch } from '@/helpers/settings';
import { DEFAULT_BOOK_FONT, DEFAULT_BOOK_LAYOUT, DEFAULT_BOOK_STYLE } from '@/services/constants';
import type { ViewSettings } from '@/types/book';
import Slider from '@/components/Slider';
import { ANDROID_BOTTOM_INSET } from './utils';

const FONT_SIZE_LIMITS = {
  MIN: 8,
  MAX: 30,
  DEFAULT: 16,
} as const;

const LINE_HEIGHT_LIMITS = {
  MIN: 8,
  MAX: 24,
  DEFAULT: 16,
  MULTIPLIER: 10,
} as const;

const MARGIN_CONSTANTS = {
  MAX_MARGIN_PX: 88,
  MAX_GAP_PERCENT: 10,
  MARGIN_RATIO: 50,
} as const;

interface FontLayoutPanelProps {
  bookKey: string;
  actionTab?: string;
  bottomOffset?: string;
  marginIconSize: number;
  forceMobileLayout?: boolean;
  // Keeps the panel clear of iPhone Duo's side status strip (#6307).
  insetStyle?: React.CSSProperties;
  variant?: 'mobile' | 'popover';
  setIsDropdownOpen?: (isOpen: boolean) => void;
}

export const FontLayoutPanel: React.FC<FontLayoutPanelProps> = ({
  bookKey,
  actionTab,
  bottomOffset = '64px',
  marginIconSize,
  forceMobileLayout = false,
  insetStyle,
  variant = 'mobile',
  setIsDropdownOpen,
}) => {
  const _ = useTranslation();
  const { envConfig, appService } = useEnv();
  const getView = useReaderStore((s) => s.getView);
  const getViewSettings = useReaderStore((s) => s.getViewSettings);
  const setHoveredBookKey = useReaderStore((s) => s.setHoveredBookKey);
  useBookViewState(bookKey);
  const { setSettingsDialogBookKey, setSettingsDialogOpen, setRequestedPanel } = useSettingsStore();
  const viewSettings = getViewSettings(bookKey);
  const isSettingsGlobal = viewSettings?.isGlobal ?? true;

  const applyRendererGap = useCallback(
    (gapPercent: number, isGlobal: boolean) => {
      const storeBookKeys = useReaderStore.getState().bookKeys;
      const targetKeys = isGlobal && storeBookKeys.length > 0 ? storeBookKeys : [bookKey];
      for (const key of targetKeys) {
        const targetView = getView(key);
        const targetSettings = getViewSettings(key);
        targetView?.renderer.setAttribute('gap', `${gapPercent}%`);
        if (targetSettings?.scrolled) {
          targetView?.renderer.setAttribute('flow', 'scrolled');
        }
      }
    },
    [bookKey, getView, getViewSettings],
  );

  const handleSetGlobal = useCallback(
    (global: boolean) => {
      if (!bookKey) return;
      const currentIsGlobal = getViewSettings(bookKey)?.isGlobal ?? true;
      if (global !== currentIsGlobal) {
        saveViewSettings(envConfig, bookKey, 'isGlobal', global, true, false);
      }
    },
    [envConfig, bookKey, getViewSettings],
  );

  const handleFontSizeChange = useCallback(
    (value: number) => {
      const isGlobal = getViewSettings(bookKey)?.isGlobal ?? true;
      saveViewSettings(envConfig, bookKey, 'defaultFontSize', value, false, true, isGlobal);
    },
    [envConfig, bookKey, getViewSettings],
  );

  const handleMarginChange = useCallback(
    (value: number) => {
      const currentViewSettings = getViewSettings(bookKey);
      if (!currentViewSettings) return;

      const isGlobal = currentViewSettings.isGlobal ?? true;
      const { MAX_MARGIN_PX, MAX_GAP_PERCENT } = MARGIN_CONSTANTS;
      const marginPx = Math.round((value / 100) * MAX_MARGIN_PX);
      const sideMarginPx = Math.round(marginPx / 2);
      const gapPercent = Math.round((value / 100) * MAX_GAP_PERCENT);

      const updates: Partial<ViewSettings> = {
        marginTopPx: marginPx,
        marginBottomPx: sideMarginPx,
        marginLeftPx: sideMarginPx,
        marginRightPx: sideMarginPx,
        gapPercent,
      };
      if (currentViewSettings.marginPx !== undefined) {
        updates.marginPx = undefined;
      }

      saveViewSettingsBatch(envConfig, bookKey, updates, false, false, isGlobal);
      applyRendererGap(gapPercent, isGlobal);
    },
    [envConfig, bookKey, getViewSettings, applyRendererGap],
  );

  const handleLineHeightChange = useCallback(
    (value: number) => {
      const isGlobal = getViewSettings(bookKey)?.isGlobal ?? true;
      saveViewSettings(
        envConfig,
        bookKey,
        'lineHeight',
        value / LINE_HEIGHT_LIMITS.MULTIPLIER,
        false,
        true,
        isGlobal,
      );
    },
    [envConfig, bookKey, getViewSettings],
  );

  const handleReset = useCallback(() => {
    const currentViewSettings = getViewSettings(bookKey);
    if (!currentViewSettings) return;

    const isGlobal = currentViewSettings.isGlobal ?? true;
    const defaults = appService?.getDefaultViewSettings();
    const defaultFontSize = defaults?.defaultFontSize ?? DEFAULT_BOOK_FONT.defaultFontSize;
    const defaultLineHeight = defaults?.lineHeight ?? DEFAULT_BOOK_STYLE.lineHeight;
    const defaultMarginTopPx = defaults?.marginTopPx ?? DEFAULT_BOOK_LAYOUT.marginTopPx;
    const defaultMarginBottomPx = defaults?.marginBottomPx ?? DEFAULT_BOOK_LAYOUT.marginBottomPx;
    const defaultMarginLeftPx = defaults?.marginLeftPx ?? DEFAULT_BOOK_LAYOUT.marginLeftPx;
    const defaultMarginRightPx = defaults?.marginRightPx ?? DEFAULT_BOOK_LAYOUT.marginRightPx;
    const defaultGapPercent = defaults?.gapPercent ?? DEFAULT_BOOK_LAYOUT.gapPercent;

    const updates: Partial<ViewSettings> = {
      defaultFontSize,
      lineHeight: defaultLineHeight,
      marginTopPx: defaultMarginTopPx,
      marginBottomPx: defaultMarginBottomPx,
      marginLeftPx: defaultMarginLeftPx,
      marginRightPx: defaultMarginRightPx,
      gapPercent: defaultGapPercent,
    };
    if (currentViewSettings.marginPx !== undefined) {
      updates.marginPx = undefined;
    }

    saveViewSettingsBatch(envConfig, bookKey, updates, false, true, isGlobal);
    applyRendererGap(defaultGapPercent, isGlobal);
  }, [appService, envConfig, bookKey, getViewSettings, applyRendererGap]);

  const handleOpenSettings = useCallback(() => {
    setIsDropdownOpen?.(false);
    setHoveredBookKey('');
    setSettingsDialogBookKey(bookKey);
    setRequestedPanel('Font');
    setSettingsDialogOpen(true);
  }, [
    bookKey,
    setIsDropdownOpen,
    setHoveredBookKey,
    setSettingsDialogBookKey,
    setRequestedPanel,
    setSettingsDialogOpen,
  ]);

  const getMarginProgressValue = useCallback((marginPx: number, gapPercent: number) => {
    const { MAX_MARGIN_PX, MAX_GAP_PERCENT, MARGIN_RATIO } = MARGIN_CONSTANTS;
    return (marginPx / MAX_MARGIN_PX + gapPercent / MAX_GAP_PERCENT) * MARGIN_RATIO;
  }, []);

  const currentFontSize = viewSettings?.defaultFontSize ?? FONT_SIZE_LIMITS.DEFAULT;
  const currentMarginTopPx =
    viewSettings?.marginPx ?? viewSettings?.marginTopPx ?? DEFAULT_BOOK_LAYOUT.marginTopPx;
  const currentGapPercent = viewSettings?.gapPercent ?? DEFAULT_BOOK_LAYOUT.gapPercent;
  const marginProgress = Math.max(
    0,
    Math.min(100, Math.round(getMarginProgressValue(currentMarginTopPx, currentGapPercent))),
  );
  const currentLineHeight =
    viewSettings?.lineHeight ?? LINE_HEIGHT_LIMITS.DEFAULT / LINE_HEIGHT_LIMITS.MULTIPLIER;
  const lineHeightSliderValue = Math.round(currentLineHeight * LINE_HEIGHT_LIMITS.MULTIPLIER);

  const scopeSelector = (
    <div
      role='group'
      aria-label={_('Font & Layout')}
      className={clsx(
        'eink:border-base-content eink:border grid w-full grid-cols-2 gap-1 rounded-xl p-1',
        variant === 'popover' ? 'bg-base-200/80' : 'bg-base-300/50',
      )}
    >
      <button
        type='button'
        aria-pressed={isSettingsGlobal}
        disabled={!bookKey}
        onClick={() => handleSetGlobal(true)}
        className={clsx(
          'cursor-pointer rounded-lg px-2 py-1.5 text-center text-xs transition-colors',
          isSettingsGlobal
            ? 'bg-base-100 text-base-content eink:bg-base-content eink:text-base-100 font-medium shadow-xs'
            : 'text-base-content/70 hover:text-base-content',
        )}
      >
        {_('Apply to All Books')}
      </button>
      <button
        type='button'
        aria-pressed={!isSettingsGlobal}
        disabled={!bookKey}
        onClick={() => handleSetGlobal(false)}
        className={clsx(
          'cursor-pointer rounded-lg px-2 py-1.5 text-center text-xs transition-colors',
          !isSettingsGlobal
            ? 'bg-base-100 text-base-content eink:bg-base-content eink:text-base-100 font-medium shadow-xs'
            : 'text-base-content/70 hover:text-base-content',
        )}
      >
        {_('Apply to This Book')}
      </button>
    </div>
  );

  const actionButtons = (
    <div
      className={clsx(
        'flex w-full items-center justify-between',
        variant === 'mobile' ? '-mt-2' : 'pt-1',
      )}
    >
      <button
        type='button'
        className='btn btn-ghost btn-sm text-base-content/70 h-8 min-h-8 gap-1.5 px-2 font-normal'
        onClick={handleReset}
      >
        <MdRestartAlt size={16} />
        {_('Reset to Default')}
      </button>
      <button
        type='button'
        className='btn btn-ghost btn-sm text-base-content/70 h-8 min-h-8 gap-1.5 px-2 font-normal'
        onClick={handleOpenSettings}
      >
        <PiGear size={16} />
        {_('More Settings')}
      </button>
    </div>
  );

  if (variant === 'popover') {
    return (
      <div className='headerbar-font-popover dropdown-content not-eink:bg-base-100 eink:bg-base-100 not-eink:shadow-2xl eink:border-base-content border-base-300/60 z-20 mt-2 flex w-80 max-w-[calc(100vw-2rem)] flex-col gap-y-4 rounded-2xl border p-4'>
        {scopeSelector}
        <div className='flex w-full flex-col gap-y-3'>
          <div className='flex flex-col gap-y-1.5'>
            <div className='text-base-content/70 flex items-center justify-between px-1 text-xs'>
              <span>{_('Font Size')}</span>
              <span>{currentFontSize}px</span>
            </div>
            <Slider
              label={_('Font Size')}
              initialValue={currentFontSize}
              bubbleLabel={`${currentFontSize}`}
              heightPx={38}
              minLabel='A'
              maxLabel='A'
              minClassName='text-xs'
              maxClassName='text-base'
              onChange={handleFontSizeChange}
              min={FONT_SIZE_LIMITS.MIN}
              max={FONT_SIZE_LIMITS.MAX}
            />
          </div>
          <div className='flex flex-col gap-y-1.5'>
            <div className='text-base-content/70 flex items-center justify-between px-1 text-xs'>
              <span>{_('Page Margin')}</span>
              <span>{marginProgress}%</span>
            </div>
            <Slider
              label={_('Page Margin')}
              initialValue={marginProgress}
              bubbleElement={<TbBoxMargin size={marginIconSize} />}
              heightPx={38}
              minLabel={_('Small')}
              maxLabel={_('Large')}
              step={10}
              onChange={handleMarginChange}
            />
          </div>
          <div className='flex flex-col gap-y-1.5'>
            <div className='text-base-content/70 flex items-center justify-between px-1 text-xs'>
              <span>{_('Line Spacing')}</span>
              <span>{currentLineHeight.toFixed(1)}</span>
            </div>
            <Slider
              label={_('Line Spacing')}
              initialValue={lineHeightSliderValue}
              bubbleElement={<RxLineHeight size={marginIconSize} />}
              heightPx={38}
              minLabel={_('Small')}
              maxLabel={_('Large')}
              min={LINE_HEIGHT_LIMITS.MIN}
              max={LINE_HEIGHT_LIMITS.MAX}
              onChange={handleLineHeightChange}
            />
          </div>
        </div>
        {actionButtons}
      </div>
    );
  }

  const classes = clsx(
    'footerbar-font-mobile not-eink:bg-base-200 eink:bg-base-100 absolute flex w-full flex-col items-center gap-y-6 px-4 transition-all',
    'eink:border-base-content eink:border-t',
    !forceMobileLayout && 'sm:hidden',
    // Paddings stay constant in both states (the slide is transform-only) so
    // offsetHeight always reports the panel's settled height; the TTS mini
    // player measures it to stack above the expanded panel.
    'pb-4 pt-5',
    actionTab === 'font'
      ? 'pointer-events-auto translate-y-0 ease-out'
      : 'pointer-events-none invisible translate-y-full overflow-hidden ease-in',
  );

  return (
    <div
      className={classes}
      style={{
        bottom: appService?.isAndroidApp ? `calc(${ANDROID_BOTTOM_INSET} + 64px)` : bottomOffset,
        ...insetStyle,
      }}
    >
      {scopeSelector}
      <Slider
        label={_('Font Size')}
        initialValue={currentFontSize}
        bubbleLabel={`${currentFontSize}`}
        minLabel='A'
        maxLabel='A'
        minClassName='text-xs'
        maxClassName='text-base'
        onChange={handleFontSizeChange}
        min={FONT_SIZE_LIMITS.MIN}
        max={FONT_SIZE_LIMITS.MAX}
      />
      <div className='flex w-full items-center justify-between gap-x-6'>
        <Slider
          label={_('Page Margin')}
          initialValue={marginProgress}
          bubbleElement={<TbBoxMargin size={marginIconSize} />}
          minLabel={_('Small')}
          maxLabel={_('Large')}
          step={10}
          onChange={handleMarginChange}
        />
        <Slider
          label={_('Line Spacing')}
          initialValue={lineHeightSliderValue}
          bubbleElement={<RxLineHeight size={marginIconSize} />}
          minLabel={_('Small')}
          maxLabel={_('Large')}
          min={LINE_HEIGHT_LIMITS.MIN}
          max={LINE_HEIGHT_LIMITS.MAX}
          onChange={handleLineHeightChange}
        />
      </div>
      {actionButtons}
    </div>
  );
};
