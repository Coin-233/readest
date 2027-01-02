import React, { useEffect, useRef, useState } from 'react';
import { PiSpinner } from 'react-icons/pi';
import { useEnv } from '@/context/EnvContext';
import { useTranslation } from '@/hooks/useTranslation';
import { useCustomTTSStore } from '@/store/customTTSStore';
import {
  isAliyunDashScopeService,
  isAliyunNlsService,
  isElevenLabsService,
  isFishService,
  isMiMoService,
  isTencentCloudService,
  OpenAICompatibleSpeechProvider,
  speechEndpoint,
} from '@/services/tts/providers/openaiCompatible';
import {
  ALIYUN_DASHSCOPE_DEFAULT_BASE_URL,
  ALIYUN_DASHSCOPE_DEFAULT_MODEL,
  ALIYUN_DASHSCOPE_INTL_BASE_URL,
  ALIYUN_DASHSCOPE_MODEL_PRESETS,
  ALIYUN_DASHSCOPE_US_BASE_URL,
  ALIYUN_NLS_BASE_URL_PRESETS,
  ALIYUN_NLS_DEFAULT_BASE_URL,
  formatAliyunNlsCredentials,
  isAliyunCosyVoiceModel,
  parseAliyunNlsCredentials,
} from '@/services/tts/providers/aliyunTTS';
import {
  formatTencentCredentials,
  parseTencentCredentials,
  TENCENT_TTS_DEFAULT_BASE_URL,
  TENCENT_TTS_DEFAULT_MODEL,
  TENCENT_TTS_INTL_BASE_URL,
  TENCENT_TTS_REGIONS,
} from '@/services/tts/providers/tencentCloud';
import {
  getPlayerRate,
  playAudio,
  primeVoicePreview,
  suspendReadingForPreview,
} from '@/services/tts/voicePreview';
import type { CustomTTSService } from '@/types/customTTS';
import {
  BoxedList,
  SettingLabel,
  SettingsRow,
  SettingsSelect,
  SettingsSwitchRow,
} from './primitives';
import RequestOptionsFields, { useRequestOptions } from './RequestOptions';
import SubPageHeader from './SubPageHeader';
import TencentVoicePicker from './TencentVoicePicker';

const BASE_URL_PRESETS = [
  'https://api.openai.com/v1',
  'https://api.siliconflow.cn/v1',
  'http://127.0.0.1:8880/v1',
  TENCENT_TTS_DEFAULT_BASE_URL,
  ALIYUN_DASHSCOPE_DEFAULT_BASE_URL,
  ALIYUN_NLS_DEFAULT_BASE_URL,
];

const TENCENT_BASE_URL_PRESETS = [
  TENCENT_TTS_DEFAULT_BASE_URL,
  TENCENT_TTS_INTL_BASE_URL,
  'https://tts.ap-guangzhou.tencentcloudapi.com',
  'https://tts.ap-shanghai.tencentcloudapi.com',
  'https://tts.ap-beijing.tencentcloudapi.com',
];

const ALIYUN_DASHSCOPE_BASE_URL_PRESETS = [
  ALIYUN_DASHSCOPE_DEFAULT_BASE_URL,
  ALIYUN_DASHSCOPE_INTL_BASE_URL,
  ALIYUN_DASHSCOPE_US_BASE_URL,
];

const MODEL_PRESETS = ['gpt-4o-mini-tts', 'tts-1', 'tts-1-hd', 'kokoro'];

type ServiceKind = 'openai' | 'tencent' | 'aliyun-dashscope' | 'aliyun-nls';
type Draft = Omit<CustomTTSService, 'id' | 'addedAt' | 'updatedAt'>;

const Field: React.FC<{ id: string; label: string; children: React.ReactNode }> = ({
  id,
  label,
  children,
}) => (
  <div className='flex flex-col gap-2 py-3 pe-4'>
    <SettingLabel as='label' htmlFor={id}>
      {label}
    </SettingLabel>
    {children}
  </div>
);

interface CustomTTSServiceEditorProps {
  service?: CustomTTSService;
  onBack: () => void;
}

const CustomTTSServiceEditor: React.FC<CustomTTSServiceEditorProps> = ({ service, onBack }) => {
  const _ = useTranslation();
  const { envConfig } = useEnv();
  const [draft, setDraft] = useState<Draft>(
    service ?? { name: '', baseUrl: BASE_URL_PRESETS[0]!, model: MODEL_PRESETS[0]! },
  );
  const [testing, setTesting] = useState(false);
  const [error, setError] = useState('');
  const [voiceCount, setVoiceCount] = useState<number | null>(null);
  const requestOptions = useRequestOptions(service);
  const testRef = useRef<AbortController | null>(null);

  // A slow service can answer after the page is left.
  useEffect(() => () => testRef.current?.abort(), []);

  const isTencent = isTencentCloudService(draft);
  const isAliyunDashScope = isAliyunDashScopeService(draft);
  const isAliyunNls = isAliyunNlsService(draft);
  const serviceKind: ServiceKind = isTencent
    ? 'tencent'
    : isAliyunDashScope
      ? 'aliyun-dashscope'
      : isAliyunNls
        ? 'aliyun-nls'
        : 'openai';

  const tencentCreds = isTencent
    ? parseTencentCredentials(draft.apiKey)
    : { secretId: '', secretKey: '' };
  const nlsCreds = isAliyunNls
    ? parseAliyunNlsCredentials(draft.apiKey)
    : { accessKeyId: '', accessKeySecret: '' };

  const canSave = isTencent
    ? !!draft.name.trim() &&
      !!draft.baseUrl.trim() &&
      !!tencentCreds.secretId &&
      !!tencentCreds.secretKey
    : isAliyunDashScope
      ? !!draft.name.trim() &&
        !!draft.baseUrl.trim() &&
        !!draft.model.trim() &&
        !!draft.apiKey?.trim()
      : isAliyunNls
        ? !!draft.name.trim() &&
          !!draft.baseUrl.trim() &&
          !!draft.model.trim() &&
          !!nlsCreds.accessKeyId &&
          !!nlsCreds.accessKeySecret
        : !!draft.name.trim() && !!draft.baseUrl.trim() && !!draft.model.trim();

  const update = (patch: Partial<Draft>) => {
    setDraft((d) => ({ ...d, ...patch }));
    setError('');
    setVoiceCount(null);
  };

  const handleProviderChange = (next: ServiceKind) => {
    const autoNames = new Set([
      '',
      _('Tencent Cloud TTS'),
      _('Alibaba Cloud DashScope'),
      _('Alibaba Cloud NLS'),
    ]);
    const preserveCustomName = !autoNames.has(draft.name.trim());

    if (next === 'tencent') {
      update({
        name: preserveCustomName ? draft.name : _('Tencent Cloud TTS'),
        baseUrl: TENCENT_TTS_DEFAULT_BASE_URL,
        model: TENCENT_TTS_DEFAULT_MODEL,
        instructions: undefined,
        responseFormat: draft.responseFormat === 'wav' ? 'wav' : 'mp3',
        apiKey: isTencent ? draft.apiKey : '',
      });
    } else if (next === 'aliyun-dashscope') {
      update({
        name: preserveCustomName ? draft.name : _('Alibaba Cloud DashScope'),
        baseUrl: ALIYUN_DASHSCOPE_DEFAULT_BASE_URL,
        model: ALIYUN_DASHSCOPE_DEFAULT_MODEL,
        responseFormat: draft.responseFormat === 'wav' ? 'wav' : 'mp3',
        apiKey: isAliyunDashScope ? draft.apiKey : '',
      });
    } else if (next === 'aliyun-nls') {
      update({
        name: preserveCustomName ? draft.name : _('Alibaba Cloud NLS'),
        baseUrl: ALIYUN_NLS_DEFAULT_BASE_URL,
        model: isAliyunNls ? draft.model : '',
        instructions: undefined,
        responseFormat: draft.responseFormat === 'wav' ? 'wav' : 'mp3',
        apiKey: isAliyunNls ? draft.apiKey : '',
      });
    } else {
      update({
        name: preserveCustomName ? draft.name : '',
        baseUrl: BASE_URL_PRESETS[0]!,
        model: MODEL_PRESETS[0]!,
        apiKey: serviceKind === 'openai' ? draft.apiKey : '',
      });
    }
  };

  const cleanedBase = (): Draft => ({
    ...draft,
    name: draft.name.trim(),
    baseUrl: draft.baseUrl.trim(),
    model: isTencent ? draft.model.trim() || TENCENT_TTS_DEFAULT_MODEL : draft.model.trim(),
    instructions:
      isTencent || isAliyunNls || (isAliyunDashScope && isAliyunCosyVoiceModel(draft.model))
        ? undefined
        : draft.instructions?.trim() || undefined,
    responseFormat:
      isTencent || isAliyunNls || (isAliyunDashScope && isAliyunCosyVoiceModel(draft.model))
        ? draft.responseFormat === 'wav'
          ? 'wav'
          : 'mp3'
        : draft.responseFormat,
    // A cleared list stays '' rather than undefined, so it syncs.
    voices: draft.voices?.trim(),
  });

  // Null when an advanced field can't be used; it says why itself.
  const cleaned = (): Draft | null => {
    const options = requestOptions.read();
    return (
      options && {
        ...cleanedBase(),
        ...options,
      }
    );
  };

  // Lists the service's voices and speaks a short sample with the first one,
  // straight from this device. Reading stops once there is a sample to play.
  const handleTest = async () => {
    const values = cleaned();
    if (!values) return;
    testRef.current?.abort();
    const { signal } = (testRef.current = new AbortController());
    primeVoicePreview();
    setTesting(true);
    setError('');
    setVoiceCount(null);
    const test: CustomTTSService = { ...values, id: 'test', addedAt: 0, updatedAt: 0 };
    try {
      const provider = new OpenAICompatibleSpeechProvider(
        () => [test],
        async () => true,
      );
      const voices = await provider.getAllVoices();
      const firstVoice = voices[0]!;
      const testLang =
        firstVoice.lang && firstVoice.lang !== 'mul'
          ? firstVoice.lang
          : isTencent || isAliyunDashScope || isAliyunNls
            ? 'zh-CN'
            : 'en';
      const { audio } = await provider.synthesize(
        {
          lang: testLang,
          text: _('Hello! This is how this voice sounds.'),
          voice: firstVoice.id,
          pitch: 1,
        },
        signal,
      );
      await suspendReadingForPreview();
      if (signal.aborted) return;
      await playAudio(audio, getPlayerRate(), signal, () => {
        setVoiceCount(voices.length);
        setTesting(false);
      });
    } catch (err) {
      if (signal.aborted) return;
      // The URL it tried, so a wrong base URL is easy to spot.
      const message = err instanceof Error ? err.message : String(err);
      const shown = message === 'PLAYBACK_FAILED' ? _("Couldn't play this voice") : message;
      setError(`${shown}\n${speechEndpoint(test)}`);
    } finally {
      if (!signal.aborted) setTesting(false);
    }
  };

  const handleSave = () => {
    const values = cleaned();
    if (!values) return;
    const store = useCustomTTSStore.getState();
    if (service) store.updateService(service.id, values);
    else store.addService(values);
    void store.saveCustomTTSServices(envConfig);
    onBack();
  };

  const handleDelete = () => {
    if (!service) return;
    const store = useCustomTTSStore.getState();
    store.removeService(service.id);
    void store.saveCustomTTSServices(envConfig);
    onBack();
  };

  const inputClass = 'input input-sm eink-bordered w-full';
  const regionValue = TENCENT_TTS_REGIONS.includes(
    draft.model as (typeof TENCENT_TTS_REGIONS)[number],
  )
    ? draft.model
    : TENCENT_TTS_DEFAULT_MODEL;
  const isDashScopeCosy = isAliyunDashScope && isAliyunCosyVoiceModel(draft.model);
  const baseUrlPresets = isTencent
    ? TENCENT_BASE_URL_PRESETS
    : isAliyunDashScope
      ? ALIYUN_DASHSCOPE_BASE_URL_PRESETS
      : isAliyunNls
        ? ALIYUN_NLS_BASE_URL_PRESETS
        : BASE_URL_PRESETS;
  const showInstructions =
    !isFishService(draft) &&
    !isElevenLabsService(draft) &&
    !isTencent &&
    !isAliyunNls &&
    !isDashScopeCosy;
  const showFormat =
    !isMiMoService(draft) &&
    !isFishService(draft) &&
    !isElevenLabsService(draft) &&
    (!isAliyunDashScope || isDashScopeCosy);
  const mp3WavOnly = isTencent || isAliyunNls || isDashScopeCosy;

  return (
    <div className='my-4 w-full space-y-6'>
      <SubPageHeader
        parentLabel={_('Custom TTS Services')}
        currentLabel={service ? service.name : _('Add TTS Service')}
        description={_(
          'Use your own API key with an OpenAI-compatible speech service. Requests go directly from this device to the service.',
        )}
        onBack={onBack}
      />

      <BoxedList>
        <SettingsRow label={_('Service Type')}>
          <SettingsSelect
            value={serviceKind}
            onChange={(e) => handleProviderChange(e.target.value as ServiceKind)}
            ariaLabel={_('Service Type')}
            options={[
              { value: 'openai', label: _('OpenAI-Compatible') },
              { value: 'tencent', label: _('Tencent Cloud TTS') },
              { value: 'aliyun-dashscope', label: _('Alibaba Cloud DashScope') },
              { value: 'aliyun-nls', label: _('Alibaba Cloud NLS') },
            ]}
          />
        </SettingsRow>
        <Field id='tts-name' label={_('Name')}>
          <input
            id='tts-name'
            type='text'
            className={inputClass}
            value={draft.name}
            onChange={(e) => update({ name: e.target.value })}
            placeholder={
              isTencent
                ? _('Tencent Cloud TTS')
                : isAliyunDashScope
                  ? _('Alibaba Cloud DashScope')
                  : isAliyunNls
                    ? _('Alibaba Cloud NLS')
                    : 'OpenAI'
            }
          />
        </Field>
        <Field id='tts-base-url' label={_('Base URL')}>
          <input
            id='tts-base-url'
            type='text'
            dir='ltr'
            className={`${inputClass} rtl:text-right`}
            value={draft.baseUrl}
            onChange={(e) => update({ baseUrl: e.target.value })}
            list='custom-tts-base-urls'
            placeholder={baseUrlPresets[0]}
          />
          <datalist id='custom-tts-base-urls'>
            {baseUrlPresets.map((url) => (
              <option key={url} value={url} />
            ))}
          </datalist>
        </Field>
        {isTencent ? (
          <>
            <Field id='tts-secret-id' label='SecretId'>
              <input
                id='tts-secret-id'
                type='text'
                dir='ltr'
                className={`${inputClass} rtl:text-right`}
                value={tencentCreds.secretId}
                onChange={(e) =>
                  update({
                    apiKey: formatTencentCredentials(e.target.value, tencentCreds.secretKey),
                  })
                }
                placeholder='AKID...'
                autoComplete='off'
              />
            </Field>
            <Field id='tts-secret-key' label='SecretKey'>
              <input
                id='tts-secret-key'
                type='password'
                dir='ltr'
                className={`${inputClass} rtl:text-right`}
                value={tencentCreds.secretKey}
                onChange={(e) =>
                  update({
                    apiKey: formatTencentCredentials(tencentCreds.secretId, e.target.value),
                  })
                }
                placeholder='SecretKey'
                autoComplete='off'
              />
            </Field>
            <SettingsRow label={_('Region')}>
              <SettingsSelect
                value={regionValue}
                onChange={(e) => update({ model: e.target.value })}
                ariaLabel={_('Region')}
                options={TENCENT_TTS_REGIONS.map((region) => ({
                  value: region,
                  label: region === TENCENT_TTS_DEFAULT_MODEL ? _('Automatic') : region,
                }))}
              />
            </SettingsRow>
          </>
        ) : isAliyunNls ? (
          <>
            <Field id='tts-appkey' label='AppKey'>
              <input
                id='tts-appkey'
                type='text'
                dir='ltr'
                className={`${inputClass} rtl:text-right`}
                value={draft.model}
                onChange={(e) => update({ model: e.target.value })}
                placeholder='AppKey'
                autoComplete='off'
              />
            </Field>
            <Field id='tts-access-key-id' label='AccessKey ID'>
              <input
                id='tts-access-key-id'
                type='text'
                dir='ltr'
                className={`${inputClass} rtl:text-right`}
                value={nlsCreds.accessKeyId}
                onChange={(e) =>
                  update({
                    apiKey: formatAliyunNlsCredentials(e.target.value, nlsCreds.accessKeySecret),
                  })
                }
                placeholder='LTAI...'
                autoComplete='off'
              />
            </Field>
            <Field id='tts-access-key-secret' label='AccessKey Secret'>
              <input
                id='tts-access-key-secret'
                type='password'
                dir='ltr'
                className={`${inputClass} rtl:text-right`}
                value={nlsCreds.accessKeySecret}
                onChange={(e) =>
                  update({
                    apiKey: formatAliyunNlsCredentials(nlsCreds.accessKeyId, e.target.value),
                  })
                }
                placeholder='AccessKey Secret'
                autoComplete='off'
              />
            </Field>
          </>
        ) : (
          <>
            <Field id='tts-api-key' label={_('API Key')}>
              <input
                id='tts-api-key'
                type='password'
                className={inputClass}
                value={draft.apiKey ?? ''}
                // A cleared key stays '' rather than undefined: it syncs, so
                // other devices drop it too.
                onChange={(e) => update({ apiKey: e.target.value })}
                placeholder={isAliyunDashScope ? 'sk-...' : _('Optional for local servers')}
                autoComplete='off'
              />
            </Field>
            <Field id='tts-model' label={_('Model')}>
              <input
                id='tts-model'
                type='text'
                className={inputClass}
                value={draft.model}
                onChange={(e) => update({ model: e.target.value })}
                list='custom-tts-models'
                placeholder={isAliyunDashScope ? ALIYUN_DASHSCOPE_DEFAULT_MODEL : MODEL_PRESETS[0]}
              />
              <datalist id='custom-tts-models'>
                {(isAliyunDashScope ? ALIYUN_DASHSCOPE_MODEL_PRESETS : MODEL_PRESETS).map(
                  (model) => (
                    <option key={model} value={model} />
                  ),
                )}
              </datalist>
            </Field>
          </>
        )}
        <Field id='tts-voices' label={_('Voices')}>
          {isTencent && (
            <TencentVoicePicker
              voices={draft.voices ?? ''}
              onChange={(nextVoices) => update({ voices: nextVoices })}
              canPreview={
                !!tencentCreds.secretId && !!tencentCreds.secretKey && !!draft.baseUrl.trim()
              }
              serviceForPreview={{ ...cleanedBase(), id: 'preview', addedAt: 0, updatedAt: 0 }}
            />
          )}
          <input
            id='tts-voices'
            type='text'
            className={inputClass}
            value={draft.voices ?? ''}
            onChange={(e) => update({ voices: e.target.value })}
            placeholder={
              isTencent
                ? _('Leave blank for built-in voices, or enter VoiceType IDs (e.g. 101001, 501000)')
                : isAliyunDashScope
                  ? isDashScopeCosy
                    ? 'longxiaochun, longxiaoxia, longshu'
                    : 'Cherry, Serena, Ethan'
                  : isAliyunNls
                    ? 'xiaoyun, ruoxi, emily'
                    : 'Kore, Puck, Zephyr'
            }
          />
        </Field>
        {showInstructions && (
          <Field id='tts-instructions' label={_('Instructions')}>
            <textarea
              id='tts-instructions'
              className='textarea textarea-sm eink-bordered w-full'
              rows={3}
              value={draft.instructions ?? ''}
              onChange={(e) => update({ instructions: e.target.value })}
              placeholder={_('Optional, for models that accept a speaking style')}
            />
          </Field>
        )}
        {showFormat && (
          <SettingsRow label={_('Format')}>
            <SettingsSelect
              value={
                mp3WavOnly
                  ? draft.responseFormat === 'wav'
                    ? 'wav'
                    : 'mp3'
                  : (draft.responseFormat ?? 'mp3')
              }
              onChange={(e) =>
                update({ responseFormat: e.target.value as CustomTTSService['responseFormat'] })
              }
              ariaLabel={_('Format')}
              options={
                mp3WavOnly
                  ? [
                      { value: 'mp3', label: 'MP3' },
                      { value: 'wav', label: 'WAV' },
                    ]
                  : [
                      { value: 'mp3', label: 'MP3' },
                      { value: 'wav', label: 'WAV' },
                      { value: 'none', label: _('Default') },
                    ]
              }
            />
          </SettingsRow>
        )}
        <SettingsRow
          label={_('Text per Request')}
          description={
            draft.requestText === 'paragraph' &&
            !isFishService(draft) &&
            !isElevenLabsService(draft) &&
            _('Highlights by paragraph')
          }
        >
          <SettingsSelect
            value={draft.requestText ?? 'sentence'}
            onChange={(e) =>
              update({ requestText: e.target.value as CustomTTSService['requestText'] })
            }
            ariaLabel={_('Text per Request')}
            options={[
              { value: 'sentence', label: _('Sentence') },
              { value: 'paragraph', label: _('Paragraph') },
            ]}
          />
        </SettingsRow>
        <SettingsSwitchRow
          label={_('Enabled')}
          checked={!draft.disabled}
          onChange={() => update({ disabled: !draft.disabled || undefined })}
        />
      </BoxedList>

      <RequestOptionsFields
        idPrefix='tts'
        options={requestOptions}
        onEdit={() => update({})}
        headersPlaceholder='X-Header-Name: value'
        bodyPlaceholder={'{\n  "voice": null,\n  "voice_id": "{{voice}}"\n}'}
        bodyHint={_('{{placeholder}} becomes the ID of the selected voice', {
          placeholder: '{{voice}}',
        })}
      />

      <div className='flex flex-col gap-3 px-4'>
        {error && <p className='text-error whitespace-pre-line break-words text-sm'>{error}</p>}
        {voiceCount !== null && (
          <p className='text-base-content/70 text-sm'>
            {_('{{count}} voices available', { count: voiceCount })}
          </p>
        )}
        <div className='flex justify-end gap-2'>
          <button
            type='button'
            className='btn btn-ghost btn-sm eink-bordered'
            onClick={handleTest}
            disabled={!canSave || testing}
          >
            {testing ? <PiSpinner className='size-4 animate-spin' /> : _('Test')}
          </button>
          <button
            type='button'
            className='btn btn-contrast btn-sm'
            onClick={handleSave}
            disabled={!canSave}
          >
            {_('Save')}
          </button>
        </div>
      </div>

      {service && (
        <BoxedList>
          <button
            type='button'
            className='text-error w-full py-3 text-start'
            onClick={handleDelete}
          >
            {_('Delete TTS Service')}
          </button>
        </BoxedList>
      )}
    </div>
  );
};

export default CustomTTSServiceEditor;
