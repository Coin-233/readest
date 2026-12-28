// @vitest-environment node
import crypto from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { fetchMock } = vi.hoisted(() => ({ fetchMock: vi.fn() }));
vi.mock('@/services/ai/utils/httpFetch', () => ({ getAIFetch: () => fetchMock }));

import {
  customVoiceId,
  OpenAICompatibleSpeechProvider,
} from '@/services/tts/providers/openaiCompatible';
import {
  addTencentVoiceIds,
  formatTencentCredentials,
  isTencentCloudService,
  parseSelectedTencentVoiceIds,
  parseTencentCredentials,
  resetTencentSubtitleCache,
  signTencentCloudRequest,
  splitTencentText,
  TENCENT_TTS_VOICES,
  toggleTencentVoiceId,
} from '@/services/tts/providers/tencentCloud';
import {
  SpeechSynthesisFatalError,
  SpeechSynthesisPermanentError,
} from '@/services/tts/providers/types';
import type { CustomTTSService } from '@/types/customTTS';

const tencentService = (overrides: Partial<CustomTTSService> = {}): CustomTTSService => ({
  id: 'tc1',
  name: 'Tencent Cloud TTS',
  baseUrl: 'https://tts.tencentcloudapi.com',
  apiKey: 'AKIDtest123:SecretKey456',
  model: 'default',
  responseFormat: 'mp3',
  addedAt: 1,
  updatedAt: 1,
  ...overrides,
});

const toBase64 = (bytes: Uint8Array | number[]) => Buffer.from(bytes).toString('base64');

const tencentOk = (
  audioBytes: Uint8Array | number[] = [0xff, 0xfb, 0x90, 0x00],
  subtitles: { Text: string; BeginTime: number; EndTime: number }[] = [],
) =>
  Response.json({
    Response: {
      Audio: toBase64(audioBytes),
      SessionId: 'sess-1',
      RequestId: 'req-1',
      Subtitles: subtitles,
    },
  });

const makeWav = (pcmData: number[], byteRate = 32000): Uint8Array => {
  // 16kHz mono 16-bit PCM fmt chunk (16 bytes)
  const fmt = [
    1,
    0, // PCM
    1,
    0, // mono
    0x80,
    0x3e,
    0,
    0, // 16000 Hz
    byteRate & 0xff,
    (byteRate >> 8) & 0xff,
    (byteRate >> 16) & 0xff,
    byteRate >>> 24,
    2,
    0, // block align
    16,
    0, // bits per sample
  ];
  const riffSize = 4 + 8 + fmt.length + 8 + pcmData.length;
  const out = new Uint8Array(8 + riffSize);
  const view = new DataView(out.buffer);
  out.set(Buffer.from('RIFF'), 0);
  view.setUint32(4, riffSize, true);
  out.set(Buffer.from('WAVE'), 8);
  out.set(Buffer.from('fmt '), 12);
  view.setUint32(16, fmt.length, true);
  out.set(fmt, 20);
  out.set(Buffer.from('data'), 36);
  view.setUint32(40, pcmData.length, true);
  out.set(pcmData, 44);
  return out;
};

describe('Tencent Cloud TTS provider', () => {
  let services: CustomTTSService[];
  let provider: OpenAICompatibleSpeechProvider;

  beforeEach(() => {
    fetchMock.mockReset();
    resetTencentSubtitleCache();
    services = [tencentService()];
    provider = new OpenAICompatibleSpeechProvider(
      () => services,
      async () => true,
    );
  });

  it('recognizes Tencent Cloud TTS hosts', () => {
    expect(isTencentCloudService({ baseUrl: 'https://tts.tencentcloudapi.com' })).toBe(true);
    expect(isTencentCloudService({ baseUrl: 'https://tts.intl.tencentcloudapi.com/' })).toBe(true);
    expect(isTencentCloudService({ baseUrl: 'https://tts.ap-guangzhou.tencentcloudapi.com' })).toBe(
      true,
    );
    expect(isTencentCloudService({ baseUrl: 'https://api.openai.com/v1' })).toBe(false);
    expect(isTencentCloudService({ baseUrl: 'not-a-url' })).toBe(false);
  });

  it('parses and formats SecretId:SecretKey credentials cleanly', () => {
    expect(parseTencentCredentials('AKID123:SEC456')).toEqual({
      secretId: 'AKID123',
      secretKey: 'SEC456',
    });
    expect(parseTencentCredentials(' AKID123 : SEC:WITH:COLON ')).toEqual({
      secretId: 'AKID123',
      secretKey: 'SEC:WITH:COLON',
    });
    expect(parseTencentCredentials('')).toEqual({ secretId: '', secretKey: '' });
    expect(formatTencentCredentials('AKID123', 'SEC456')).toBe('AKID123:SEC456');
    expect(formatTencentCredentials('', '')).toBe('');
  });

  it('computes a valid TC3-HMAC-SHA256 Authorization header matching node:crypto', async () => {
    const payload = JSON.stringify({ Text: '你好', VoiceType: 101001 });
    const timestamp = 1700000000;
    const headers = await signTencentCloudRequest({
      secretId: 'AKIDEXAMPLE',
      secretKey: 'SECRETEXAMPLE',
      host: 'tts.tencentcloudapi.com',
      payload,
      region: 'ap-guangzhou',
      timestamp,
    });

    const utcDate = '2023-11-14';
    const hashedPayload = crypto.createHash('sha256').update(payload).digest('hex');
    const canonicalRequest = [
      'POST',
      '/',
      '',
      'content-type:application/json; charset=utf-8\nhost:tts.tencentcloudapi.com\nx-tc-action:texttovoice\n',
      'content-type;host;x-tc-action',
      hashedPayload,
    ].join('\n');
    const hashedCanonical = crypto.createHash('sha256').update(canonicalRequest).digest('hex');
    const scope = `${utcDate}/tts/tc3_request`;
    const stringToSign = `TC3-HMAC-SHA256\n${timestamp}\n${scope}\n${hashedCanonical}`;
    const kDate = crypto.createHmac('sha256', 'TC3SECRETEXAMPLE').update(utcDate).digest();
    const kService = crypto.createHmac('sha256', kDate).update('tts').digest();
    const kSigning = crypto.createHmac('sha256', kService).update('tc3_request').digest();
    const expectedSig = crypto.createHmac('sha256', kSigning).update(stringToSign).digest('hex');

    expect(headers['Authorization']).toBe(
      `TC3-HMAC-SHA256 Credential=AKIDEXAMPLE/${scope}, SignedHeaders=content-type;host;x-tc-action, Signature=${expectedSig}`,
    );
    expect(headers['X-TC-Action']).toBe('TextToVoice');
    expect(headers['X-TC-Version']).toBe('2019-08-23');
    expect(headers['X-TC-Timestamp']).toBe('1700000000');
    expect(headers['X-TC-Region']).toBe('ap-guangzhou');
  });

  it('lists built-in Tencent voices with genders and parses custom VoiceType entries', async () => {
    const builtIn = await provider.getAllVoices();
    expect(builtIn.length).toBe(TENCENT_TTS_VOICES.length);
    expect(builtIn[0]).toMatchObject({
      id: 'tc1:101001',
      lang: 'zh-CN',
      gender: 'female',
      literalName: true,
    });
    expect(fetchMock).not.toHaveBeenCalled();

    services = [
      tencentService({ voices: '101001, 501000=智斌阅读, 402000:云晓芙, 999999:自克隆' }),
    ];
    const custom = await provider.getAllVoices();
    expect(custom).toEqual([
      expect.objectContaining({
        id: 'tc1:101001',
        name: TENCENT_TTS_VOICES[0]!.label,
        lang: 'zh-CN',
        gender: 'female',
      }),
      expect.objectContaining({
        id: 'tc1:501000',
        name: '智斌阅读',
        lang: 'mul',
        gender: 'male',
      }),
      expect.objectContaining({
        id: 'tc1:402000',
        name: '云晓芙',
        lang: 'mul',
        gender: 'female',
      }),
      expect.objectContaining({
        id: 'tc1:999999',
        name: '自克隆 (999999)',
        lang: 'mul',
      }),
    ]);
  });

  it('toggles and batches Tencent voice selections while preserving custom labels', () => {
    expect(Array.from(parseSelectedTencentVoiceIds('101001, 501000=我的智斌, 999999'))).toEqual([
      '101001',
      '501000',
      '999999',
    ]);
    expect(toggleTencentVoiceId('', '402000')).toBe('402000');
    expect(toggleTencentVoiceId('101001, 501000=我的智斌', '402000')).toBe(
      '101001, 501000=我的智斌, 402000',
    );
    expect(toggleTencentVoiceId('101001, 501000=我的智斌, 402000', '501000')).toBe(
      '101001, 402000',
    );
    expect(addTencentVoiceIds('101001, 501000=我的智斌', ['501000', '402000', '402001'])).toBe(
      '101001, 501000=我的智斌, 402000, 402001',
    );
    // Ensure catalog has unique VoiceType IDs and covers Supernatural 2.0, LLM, and Premium voices
    const uniqueIds = new Set(TENCENT_TTS_VOICES.map((v) => v.name));
    expect(uniqueIds.size).toBe(TENCENT_TTS_VOICES.length);
    expect(uniqueIds.has('402000')).toBe(true);
    expect(uniqueIds.has('601000')).toBe(true);
  });

  it('synthesizes audio and converts Tencent subtitles into 100ns word boundaries', async () => {
    services = [tencentService({ model: 'ap-shanghai' })];
    fetchMock.mockResolvedValueOnce(
      tencentOk(
        [1, 2, 3, 4],
        [
          { Text: '你', BeginTime: 100, EndTime: 250 },
          { Text: '好', BeginTime: 250, EndTime: 420 },
        ],
      ),
    );

    const result = await provider.synthesize(
      { lang: 'zh-CN', text: '你好', voice: customVoiceId('tc1', '101001'), pitch: 1 },
      new AbortController().signal,
    );

    expect(new Uint8Array(result.audio)).toEqual(new Uint8Array([1, 2, 3, 4]));
    expect(result.boundaries).toEqual([
      { text: '你', offset: 1_000_000, duration: 1_500_000 },
      { text: '好', offset: 2_500_000, duration: 1_700_000 },
    ]);

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('https://tts.tencentcloudapi.com/');
    expect(init.method).toBe('POST');
    expect(init.headers['X-TC-Action']).toBe('TextToVoice');
    expect(init.headers['X-TC-Region']).toBe('ap-shanghai');
    expect(init.headers.Authorization).toMatch(/^TC3-HMAC-SHA256 Credential=AKIDtest123\//);
    expect(JSON.parse(init.body)).toMatchObject({
      Text: '你好',
      VoiceType: 101001,
      PrimaryLanguage: 1,
      ModelType: 1,
      SampleRate: 16000,
      Codec: 'mp3',
      EnableSubtitle: true,
    });
  });

  it('sets PrimaryLanguage=2 for English requests and omits X-TC-Region when model is default', async () => {
    fetchMock.mockResolvedValueOnce(tencentOk([9, 8]));
    await provider.synthesize(
      { lang: 'en-US', text: 'Hello world', voice: 'tc1:101050', pitch: 1 },
      new AbortController().signal,
    );
    const [, init] = fetchMock.mock.calls[0]!;
    expect(init.headers['X-TC-Region']).toBeUndefined();
    expect(JSON.parse(init.body).PrimaryLanguage).toBe(2);
  });

  it('falls back to EnableSubtitle=false when a voice rejects subtitles and remembers it', async () => {
    fetchMock
      .mockResolvedValueOnce(
        Response.json({
          Response: {
            Error: {
              Code: 'InvalidParameterValue.EnableSubtitle',
              Message: 'Voice does not support subtitle',
            },
          },
        }),
      )
      .mockResolvedValueOnce(tencentOk([5, 6]))
      .mockResolvedValueOnce(tencentOk([7, 8]));

    const first = await provider.synthesize(
      { lang: 'zh', text: '第一句', voice: 'tc1:502001', pitch: 1 },
      new AbortController().signal,
    );
    expect(new Uint8Array(first.audio)).toEqual(new Uint8Array([5, 6]));
    expect(JSON.parse(fetchMock.mock.calls[0]![1].body).EnableSubtitle).toBe(true);
    expect(JSON.parse(fetchMock.mock.calls[1]![1].body).EnableSubtitle).toBe(false);

    // Next sentence with the same voice skips the doomed EnableSubtitle=true request.
    await provider.synthesize(
      { lang: 'zh', text: '第二句', voice: 'tc1:502001', pitch: 1 },
      new AbortController().signal,
    );
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(JSON.parse(fetchMock.mock.calls[2]![1].body).EnableSubtitle).toBe(false);
  });

  it('splits overly long sentences and concatenates WAV chunks with shifted subtitle timings', async () => {
    services = [tencentService({ responseFormat: 'wav' })];
    const longChinese = '这是一段用于测试腾讯云语音合成长句自动切分功能的中文句子，'.repeat(8);
    const chunks = splitTencentText(longChinese);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.join('')).toBe(longChinese);

    // 320 bytes @ 32000 B/s = 10ms per WAV chunk
    const wav1 = makeWav(new Array(320).fill(1));
    const wav2 = makeWav(new Array(320).fill(2));
    fetchMock
      .mockResolvedValueOnce(tencentOk(wav1, [{ Text: '一', BeginTime: 2, EndTime: 6 }]))
      .mockResolvedValueOnce(tencentOk(wav2, [{ Text: '二', BeginTime: 1, EndTime: 5 }]));

    const result = await provider.synthesize(
      { lang: 'zh-CN', text: longChinese, voice: 'tc1:101001', pitch: 1 },
      new AbortController().signal,
    );

    expect(fetchMock).toHaveBeenCalledTimes(chunks.length);
    const out = new Uint8Array(result.audio);
    expect(Buffer.from(out.subarray(0, 4)).toString()).toBe('RIFF');
    // Combined data payload is 640 bytes (320 + 320) after 44-byte WAV header
    expect(out.length).toBe(44 + 640);
    expect(result.boundaries).toEqual([
      { text: '一', offset: 20_000, duration: 40_000 },
      { text: '二', offset: 110_000, duration: 40_000 },
    ]);
  });

  it('classifies Tencent Cloud API errors into fatal, transient, and permanent', async () => {
    services = [tencentService({ apiKey: 'ONLY_ID_NO_KEY' })];
    await expect(
      provider.synthesize(
        { lang: 'zh', text: '测试', voice: 'tc1:101001', pitch: 1 },
        new AbortController().signal,
      ),
    ).rejects.toBeInstanceOf(SpeechSynthesisFatalError);

    services = [tencentService()];
    fetchMock.mockResolvedValueOnce(
      Response.json({
        Response: {
          Error: { Code: 'AuthFailure.SignatureFailure', Message: 'Bad key' },
        },
      }),
    );
    await expect(
      provider.synthesize(
        { lang: 'zh', text: '测试', voice: 'tc1:101001', pitch: 1 },
        new AbortController().signal,
      ),
    ).rejects.toBeInstanceOf(SpeechSynthesisFatalError);

    fetchMock.mockResolvedValueOnce(
      Response.json({
        Response: {
          Error: { Code: 'LimitExceeded.AccessLimit', Message: 'Too many requests' },
        },
      }),
    );
    const transient = await provider
      .synthesize(
        { lang: 'zh', text: '测试', voice: 'tc1:101001', pitch: 1 },
        new AbortController().signal,
      )
      .catch((e) => e);
    expect(transient).toBeInstanceOf(Error);
    expect(transient).not.toBeInstanceOf(SpeechSynthesisFatalError);
    expect(transient).not.toBeInstanceOf(SpeechSynthesisPermanentError);

    fetchMock.mockResolvedValueOnce(
      Response.json({
        Response: {
          Error: { Code: 'InvalidParameterValue.Text', Message: 'Invalid text' },
        },
      }),
    );
    await expect(
      provider.synthesize(
        { lang: 'zh', text: '测试', voice: 'tc1:101001', pitch: 1 },
        new AbortController().signal,
      ),
    ).rejects.toBeInstanceOf(SpeechSynthesisPermanentError);
  });
});
