import clsx from 'clsx';
import React from 'react';
import { MdRestartAlt } from 'react-icons/md';
import { RxLineHeight } from 'react-icons/rx';
import { TbBoxMargin } from 'react-icons/tb';
import { useShallow } from 'zustand/react/shallow';

import {
  CJK_SANS_SERIF_FONTS,
  CJK_SERIF_FONTS,
  DEFAULT_BOOK_FONT,
  DEFAULT_BOOK_LAYOUT,
  DEFAULT_BOOK_STYLE,
  SANS_SERIF_FONTS,
  SERIF_FONTS,
} from '@/services/constants';
import { useEnv } from '@/context/EnvContext';
import { useReaderStore } from '@/store/readerStore';
import { useCustomFontStore } from '@/store/customFontStore';
import { useBookViewState } from '@/app/reader/hooks/useBookViewState';
import { useTranslation } from '@/hooks/useTranslation';
import { useResponsiveSize } from '@/hooks/useResponsiveSize';
import { saveViewSettings, saveViewSettingsBatch } from '@/helpers/settings';
import { filterNonFreeFonts } from '@/utils/nonFreeFonts';
import { SettingLabel, SettingsSelect } from '@/components/settings/primitives';
import Slider from '@/components/Slider';

/**
 * The font, its size, the line spacing and the page margin of a book. Shared by
 * the toolbar's Appearance menu and the phone footer's Font & Layout panel, so
 * that both offer the same settings (#5296).
 */
const TextSettings: React.FC<{ bookKey: string; fontRowClassName?: string }> = ({
  bookKey,
  fontRowClassName,
}) => {
  const _ = useTranslation();
  const { envConfig, appService } = useEnv();
  const getView = useReaderStore((s) => s.getView);
  const getViewSettings = useReaderStore((s) => s.getViewSettings);
  const customFonts = useCustomFontStore(useShallow((s) => s.getFontFamilies()));
  const iconSize = useResponsiveSize(20);
  useBookViewState(bookKey);
  const viewSettings = getViewSettings(bookKey);
  if (!viewSettings) return null;

  const isSettingsGlobal = viewSettings.isGlobal ?? true;
  const { minimumFontSize, lineHeight, gapPercent } = viewSettings;
  // The page never goes under the minimum.
  const fontSize = Math.max(viewSettings.defaultFontSize, minimumFontSize);

  const isCJK = !!getView(bookKey)?.language.isCJK;
  const isSerif = viewSettings.defaultFont === 'Serif';
  const selectedFont = isCJK
    ? viewSettings.defaultCJKFont
    : isSerif
      ? viewSettings.serifFont
      : viewSettings.sansSerifFont;
  const builtInFonts = isCJK
    ? [...CJK_SERIF_FONTS, ...CJK_SANS_SERIF_FONTS]
    : [...SERIF_FONTS.filter(filterNonFreeFonts), ...SANS_SERIF_FONTS];
  // A system font is chosen in Settings, and is listed here while it is in use.
  const fonts = [...new Set([...customFonts, ...builtInFonts, selectedFont])];

  const handleSetGlobal = (global: boolean) => {
    if (!bookKey) return;
    if (global !== isSettingsGlobal) {
      saveViewSettings(envConfig, bookKey, 'isGlobal', global, true, false);
    }
  };

  const handleFontChange = (font: string) => {
    if (isCJK) {
      saveViewSettings(envConfig, bookKey, 'defaultCJKFont', font);
      return;
    }
    // A custom font has no category of its own and takes the current one.
    const toSerif = SERIF_FONTS.includes(font) || (isSerif && !SANS_SERIF_FONTS.includes(font));
    // Not awaited: after a slow save, the category would undo a font picked meanwhile.
    saveViewSettings(envConfig, bookKey, toSerif ? 'serifFont' : 'sansSerifFont', font);
    if (toSerif !== isSerif) {
      saveViewSettings(envConfig, bookKey, 'defaultFont', toSerif ? 'Serif' : 'Sans-serif');
    }
  };

  const handleResetToDefault = () => {
    const defaults = appService?.getDefaultViewSettings?.();
    saveViewSettingsBatch(
      envConfig,
      bookKey,
      {
        defaultFont: defaults?.defaultFont ?? DEFAULT_BOOK_FONT.defaultFont,
        serifFont: defaults?.serifFont ?? DEFAULT_BOOK_FONT.serifFont,
        sansSerifFont: defaults?.sansSerifFont ?? DEFAULT_BOOK_FONT.sansSerifFont,
        defaultCJKFont: defaults?.defaultCJKFont ?? DEFAULT_BOOK_FONT.defaultCJKFont,
        defaultFontSize: defaults?.defaultFontSize ?? DEFAULT_BOOK_FONT.defaultFontSize,
        lineHeight: defaults?.lineHeight ?? DEFAULT_BOOK_STYLE.lineHeight,
        gapPercent: defaults?.gapPercent ?? DEFAULT_BOOK_LAYOUT.gapPercent,
      },
      false,
      true,
      isSettingsGlobal,
    );
  };

  return (
    <>
      <div
        role='group'
        aria-label={_('Font & Layout')}
        className='bg-base-300/50 eink:border-base-content eink:border col-span-full grid w-full grid-cols-2 gap-1 rounded-xl p-1'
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
      <div className={clsx('flex items-center justify-between', fontRowClassName)}>
        <SettingLabel>{_('Font')}</SettingLabel>
        <SettingsSelect
          ariaLabel={_('Font')}
          value={selectedFont}
          options={fonts.map((font) => ({ value: font, label: _(font) }))}
          onChange={(e) => handleFontChange(e.target.value)}
        />
      </div>
      <Slider
        stepEnds
        label={_('Font Size')}
        initialValue={fontSize}
        bubbleLabel={`${fontSize}`}
        minLabel='A'
        maxLabel='A'
        minClassName='text-xs'
        maxClassName='text-base'
        min={minimumFontSize}
        max={Math.max(30, minimumFontSize + 1)}
        onChange={(value) => saveViewSettings(envConfig, bookKey, 'defaultFontSize', value)}
      />
      {/* Side by side where the words at their ends have room, or each on its own row. */}
      <div className='flex flex-wrap gap-x-6 gap-y-4'>
        <Slider
          stepEnds
          className='min-w-36 flex-1'
          label={_('Page Margin')}
          initialValue={gapPercent}
          bubbleElement={<TbBoxMargin size={iconSize} />}
          bubbleLabel={`${gapPercent}%`}
          minLabel={_('Small')}
          maxLabel={_('Large')}
          max={10}
          onChange={(value) =>
            saveViewSettings(envConfig, bookKey, 'gapPercent', value, false, false)
          }
        />
        {/* In tenths: the slider works in whole steps. */}
        <Slider
          stepEnds
          className='min-w-36 flex-1'
          label={_('Line Spacing')}
          initialValue={Math.round(lineHeight * 10)}
          bubbleElement={<RxLineHeight size={iconSize} />}
          bubbleLabel={lineHeight.toFixed(1)}
          minLabel={_('Small')}
          maxLabel={_('Large')}
          min={8}
          max={24}
          disabled={viewSettings.useBookLayout}
          onChange={(value) => saveViewSettings(envConfig, bookKey, 'lineHeight', value / 10)}
        />
      </div>
      <div className='col-span-full flex justify-end'>
        <button
          type='button'
          className='btn btn-ghost btn-sm text-base-content/70 h-8 min-h-8 gap-1.5 px-2 font-normal'
          onClick={handleResetToDefault}
        >
          <MdRestartAlt size={16} />
          {_('Reset to Default')}
        </button>
      </div>
    </>
  );
};

export default TextSettings;
