import clsx from 'clsx';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { FiCheck, FiSearch } from 'react-icons/fi';
import { PiPlayFill, PiSpinner, PiStopFill } from 'react-icons/pi';
import { useTranslation } from '@/hooks/useTranslation';
import {
  addTencentVoiceIds,
  parseSelectedTencentVoiceIds,
  synthesizeTencentCloud,
  TENCENT_TTS_VOICE_CATEGORIES,
  TENCENT_TTS_VOICES,
  type TencentListedVoice,
  type TencentVoiceCategory,
  toggleTencentVoiceId,
} from '@/services/tts/providers/tencentCloud';
import type { CustomTTSService } from '@/types/customTTS';

interface TencentVoicePickerProps {
  voices: string;
  onChange: (voices: string) => void;
  canPreview: boolean;
  serviceForPreview: CustomTTSService;
}

type CategoryFilter = 'all' | TencentVoiceCategory;

const TencentVoicePicker: React.FC<TencentVoicePickerProps> = ({
  voices,
  onChange,
  canPreview,
  serviceForPreview,
}) => {
  const _ = useTranslation();
  const [category, setCategory] = useState<CategoryFilter>('all');
  const [query, setQuery] = useState('');
  const [previewingId, setPreviewingId] = useState<string | null>(null);
  const [playingId, setPlayingId] = useState<string | null>(null);
  const [previewError, setPreviewError] = useState('');

  const abortRef = useRef<AbortController | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const audioUrlRef = useRef<string | null>(null);

  const stopPreview = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.onended = null;
      audioRef.current.onerror = null;
      audioRef.current = null;
    }
    if (audioUrlRef.current) {
      URL.revokeObjectURL(audioUrlRef.current);
      audioUrlRef.current = null;
    }
    setPreviewingId(null);
    setPlayingId(null);
  };

  useEffect(() => stopPreview, []);

  const selectedIds = useMemo(() => parseSelectedTencentVoiceIds(voices), [voices]);

  const filteredVoices = useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase();
    return TENCENT_TTS_VOICES.filter((voice) => {
      if (category !== 'all' && voice.category !== category) return false;
      if (!normalizedQuery) return true;
      return (
        voice.name.includes(normalizedQuery) ||
        voice.displayName.toLowerCase().includes(normalizedQuery) ||
        voice.scene.toLowerCase().includes(normalizedQuery)
      );
    });
  }, [category, query]);

  const handleToggleVoice = (voiceId: string) => {
    onChange(toggleTencentVoiceId(voices, voiceId));
  };

  const handleSelectShown = () => {
    onChange(
      addTencentVoiceIds(
        voices,
        filteredVoices.map((v) => v.name),
      ),
    );
  };

  const handleClearSelection = () => {
    onChange('');
  };

  const handlePreview = async (voice: TencentListedVoice) => {
    if (previewingId === voice.name || playingId === voice.name) {
      stopPreview();
      return;
    }

    stopPreview();
    setPreviewError('');
    setPreviewingId(voice.name);

    const controller = new AbortController();
    abortRef.current = controller;
    const sampleLang = voice.lang === 'en-US' ? 'en-US' : 'zh-CN';
    const sampleText =
      sampleLang === 'en-US'
        ? 'Hello! This is how this voice sounds.'
        : _('Hello! This is how this voice sounds.');

    try {
      const { audio } = await synthesizeTencentCloud(
        serviceForPreview,
        voice.name,
        {
          lang: sampleLang,
          text: sampleText,
          voice: voice.name,
          pitch: 1,
        },
        controller.signal,
      );
      if (controller.signal.aborted) return;

      const isWav = new TextDecoder().decode(audio.slice(0, 4)) === 'RIFF';
      const url = URL.createObjectURL(
        new Blob([audio], { type: isWav ? 'audio/wav' : 'audio/mpeg' }),
      );
      audioUrlRef.current = url;
      const player = new Audio(url);
      audioRef.current = player;
      setPreviewingId(null);
      setPlayingId(voice.name);
      player.onended = () => stopPreview();
      player.onerror = () => stopPreview();
      await player.play();
    } catch (err) {
      if (controller.signal.aborted) return;
      stopPreview();
      setPreviewError(err instanceof Error ? err.message : String(err));
    }
  };

  const categoryLabelById = useMemo(
    () => new Map(TENCENT_TTS_VOICE_CATEGORIES.map((c) => [c.id, _(c.labelKey)])),
    [_],
  );

  return (
    <div className='border-base-300/70 bg-base-200/40 eink:border-base-content flex flex-col gap-2.5 rounded-xl border p-3'>
      <div className='flex flex-wrap items-center justify-between gap-2 text-xs'>
        <span className='text-base-content/75'>
          {selectedIds.size > 0
            ? _('{{count}} voices selected', { count: selectedIds.size })
            : _('All {{count}} built-in voices enabled by default', {
                count: TENCENT_TTS_VOICES.length,
              })}
        </span>
        <div className='flex items-center gap-1.5'>
          {filteredVoices.length > 0 && (
            <button
              type='button'
              className='btn btn-ghost btn-xs h-6 min-h-6 px-2 font-normal'
              onClick={handleSelectShown}
            >
              {_('Select Shown')}
            </button>
          )}
          {selectedIds.size > 0 && (
            <button
              type='button'
              className='btn btn-ghost btn-xs text-base-content/70 h-6 min-h-6 px-2 font-normal'
              onClick={handleClearSelection}
            >
              {_('Clear Selection')}
            </button>
          )}
        </div>
      </div>

      <div
        role='tablist'
        aria-label={_('Voice Category')}
        className='flex flex-wrap items-center gap-1.5'
      >
        <button
          type='button'
          role='tab'
          aria-selected={category === 'all'}
          className={clsx(
            'cursor-pointer rounded-lg px-2.5 py-1 text-xs transition-colors',
            category === 'all'
              ? 'bg-base-content text-base-100 font-medium'
              : 'bg-base-100 text-base-content/75 hover:text-base-content border-base-300/60 border',
          )}
          onClick={() => setCategory('all')}
        >
          {_('All')} ({TENCENT_TTS_VOICES.length})
        </button>
        {TENCENT_TTS_VOICE_CATEGORIES.map((cat) => {
          const count = TENCENT_TTS_VOICES.filter((v) => v.category === cat.id).length;
          const active = category === cat.id;
          return (
            <button
              key={cat.id}
              type='button'
              role='tab'
              aria-selected={active}
              className={clsx(
                'cursor-pointer rounded-lg px-2.5 py-1 text-xs transition-colors',
                active
                  ? 'bg-base-content text-base-100 font-medium'
                  : 'bg-base-100 text-base-content/75 hover:text-base-content border-base-300/60 border',
              )}
              onClick={() => setCategory(cat.id)}
            >
              {_(cat.labelKey)} ({count})
            </button>
          );
        })}
      </div>

      <div className='relative'>
        <FiSearch className='text-base-content/50 pointer-events-none absolute start-2.5 top-1/2 size-3.5 -translate-y-1/2' />
        <input
          type='text'
          aria-label={_('Search voices')}
          className='input input-xs eink-bordered w-full ps-8'
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={_('Search by name, style, or VoiceType ID...')}
        />
      </div>

      <div className='border-base-300/60 bg-base-100/80 max-h-60 divide-y divide-base-300/40 overflow-y-auto rounded-lg border'>
        {filteredVoices.length === 0 ? (
          <div className='text-base-content/60 px-3 py-6 text-center text-xs'>
            {_('No matching voices')}
          </div>
        ) : (
          filteredVoices.map((voice) => {
            const isSelected = selectedIds.has(voice.name);
            const isLoading = previewingId === voice.name;
            const isPlaying = playingId === voice.name;
            return (
              <div
                key={voice.name}
                className={clsx(
                  'flex items-center justify-between gap-2 px-2.5 py-1.5 text-xs transition-colors',
                  isSelected && 'bg-base-200/80',
                )}
              >
                <button
                  type='button'
                  role='checkbox'
                  aria-checked={isSelected}
                  onClick={() => handleToggleVoice(voice.name)}
                  className='flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-start'
                >
                  <span
                    aria-hidden='true'
                    className={clsx(
                      'flex size-4 shrink-0 items-center justify-center rounded border',
                      isSelected
                        ? 'border-base-content bg-base-content text-base-100'
                        : 'border-base-content/30 bg-base-100',
                    )}
                  >
                    {isSelected && <FiCheck className='size-3' />}
                  </span>
                  <span className='min-w-0 flex-1 truncate'>
                    <span className='font-medium'>{voice.displayName}</span>
                    <span className='text-base-content/65 ms-1.5'>{voice.scene}</span>
                    <span className='text-base-content/45 ms-1.5 font-mono'>{voice.name}</span>
                  </span>
                  {category === 'all' && (
                    <span className='bg-base-200 text-base-content/65 hidden shrink-0 rounded px-1.5 py-0.5 text-[10px] sm:inline'>
                      {categoryLabelById.get(voice.category)}
                    </span>
                  )}
                </button>
                <button
                  type='button'
                  aria-label={`${_('Preview')} ${voice.displayName}`}
                  title={
                    canPreview
                      ? isPlaying
                        ? _('Stop')
                        : _('Preview')
                      : _('Enter SecretId and SecretKey to preview')
                  }
                  disabled={!canPreview}
                  onClick={() => void handlePreview(voice)}
                  className='btn btn-ghost btn-xs size-6 min-h-6 shrink-0 p-0 disabled:opacity-35'
                >
                  {isLoading ? (
                    <PiSpinner className='size-3.5 animate-spin' />
                  ) : isPlaying ? (
                    <PiStopFill className='size-3.5' />
                  ) : (
                    <PiPlayFill className='size-3.5' />
                  )}
                </button>
              </div>
            );
          })
        )}
      </div>

      {previewError && (
        <p className='text-error whitespace-pre-line break-words text-xs'>{previewError}</p>
      )}
    </div>
  );
};

export default TencentVoicePicker;
