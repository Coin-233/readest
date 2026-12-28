import clsx from 'clsx';
import React from 'react';
import { FiMinus, FiPlus } from 'react-icons/fi';
import { MdRestartAlt } from 'react-icons/md';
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
import { saveViewSettings, saveViewSettingsBatch } from '@/helpers/settings';
import { filterNonFreeFonts } from '@/utils/nonFreeFonts';
import { SettingLabel, SettingsSelect } from '@/components/settings/primitives';

interface StepSliderProps {
  label: string;
  value: number;
  valueLabel: string;
  min: number;
  max: number;
  step?: number;
  disabled?: boolean;
  onChange: (value: number) => void;
}

const StepSlider: React.FC<StepSliderProps> = ({
  label,
  value,
  valueLabel,
  min,
  max: rangeMax,
  step = 1,
  disabled,
  onChange,
}) => {
  const _ = useTranslation();
  // Settings allows larger values, and a larger minimum: neither may snap back to the range.
  const max = Math.max(rangeMax, value, min);

  const stepButton = (direction: -1 | 1) => {
    const isDisabled = disabled || (direction < 0 ? value <= min : value >= max);
    return (
      <button
        type='button'
        aria-label={direction < 0 ? _('Decrease') : _('Increase')}
        // `disabled` would drop the focus, and the next Space would turn the page.
        aria-disabled={isDisabled}
        className='touch-target btn btn-circle btn-sm eink-bordered shrink-0 aria-disabled:opacity-40'
        onClick={() => {
          if (isDisabled) return;
          const next = Number((value + direction * step).toFixed(1));
          onChange(Math.min(max, Math.max(min, next)));
        }}
      >
        {direction < 0 ? <FiMinus className='h-4 w-4' /> : <FiPlus className='h-4 w-4' />}
      </button>
    );
  };

  return (
    <div role='group' aria-label={label} className='flex flex-col gap-1.5'>
      <div className='flex items-center justify-between'>
        <SettingLabel>{label}</SettingLabel>
        <span dir='ltr' className='tabular-nums'>
          {valueLabel}
        </span>
      </div>
      <div className='flex items-center gap-3'>
        {stepButton(-1)}
        <input
          type='range'
          aria-label={label}
          aria-valuetext={valueLabel}
          className='range range-xs eink-bordered eink:border-solid min-w-0 flex-1'
          min={min}
          max={max}
          step={step}
          value={value}
          disabled={disabled}
          onChange={(e) => onChange(e.target.valueAsNumber)}
        />
        {stepButton(1)}
      </div>
    </div>
  );
};

/**
 * The font, its size, the line spacing and the page margin of a book. Shared by
 * the toolbar's Appearance menu and the phone footer's Font & Layout panel, so
 * that both offer the same settings (#5296).
 */
const TextSettings: React.FC<{ bookKey: string }> = ({ bookKey }) => {
  const _ = useTranslation();
  const { envConfig, appService } = useEnv();
  const getView = useReaderStore((s) => s.getView);
  const getViewSettings = useReaderStore((s) => s.getViewSettings);
  const customFonts = useCustomFontStore(useShallow((s) => s.getFontFamilies()));
  useBookViewState(bookKey);
  const viewSettings = getViewSettings(bookKey);
  if (!viewSettings) return null;

  const isSettingsGlobal = viewSettings.isGlobal ?? true;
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
      <div className='has-focus-visible:ring-base-content/15 flex items-center justify-between rounded-md has-focus-visible:ring-2'>
        <SettingLabel>{_('Font')}</SettingLabel>
        <SettingsSelect
          ariaLabel={_('Font')}
          value={selectedFont}
          options={fonts.map((font) => ({ value: font, label: _(font) }))}
          onChange={(e) => handleFontChange(e.target.value)}
        />
      </div>
      <StepSlider
        label={_('Font Size')}
        value={viewSettings.defaultFontSize}
        valueLabel={`${viewSettings.defaultFontSize} px`}
        min={viewSettings.minimumFontSize}
        max={30}
        onChange={(value) => saveViewSettings(envConfig, bookKey, 'defaultFontSize', value)}
      />
      <StepSlider
        label={_('Line Spacing')}
        value={viewSettings.lineHeight}
        valueLabel={viewSettings.lineHeight.toFixed(1)}
        min={1}
        max={3}
        step={0.1}
        disabled={viewSettings.useBookLayout}
        onChange={(value) => saveViewSettings(envConfig, bookKey, 'lineHeight', value)}
      />
      <StepSlider
        label={_('Page Margin')}
        value={viewSettings.gapPercent}
        valueLabel={`${viewSettings.gapPercent}%`}
        min={0}
        max={30}
        onChange={(value) =>
          saveViewSettings(envConfig, bookKey, 'gapPercent', value, false, false)
        }
      />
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
