// @vitest-environment node
import crypto from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { fetchMock } = vi.hoisted(() => ({ fetchMock: vi.fn() }));
vi.mock('@/services/ai/utils/httpFetch', () => ({ getAIFetch: () => fetchMock }));

import {
  ALIYUN_COSYVOICE_VOICES,
  ALIYUN_NLS_VOICES,
  ALIYUN_QWEN_TTS_VOICES,
  buildAliyunNlsCreateTokenUrl,
  formatAliyunNlsCredentials,
  isAliyunDashScopeService,
  isAliyunNlsService,
  parseAliyunNlsCredentials,
  resetAliyunNlsTokenCache,
  resolveAliyunNlsMeta,
  splitTextByMaxChars,
} from '@/services/tts/providers/aliyunTTS';
import {
  customVoiceId,
  OpenAICompatibleSpeechProvider,
} from '@/services/tts/providers/openaiCompatible';
import {
  SpeechSynthesisFatalError,
  SpeechSynthesisPermanentError,
} from '@/services/tts/providers/types';
import type { CustomTTSService } from '@/types/customTTS';

const dashScopeService = (overrides: Partial<CustomTTSService> = {}): CustomTTSService => ({
  id: 'ds1',
  name: 'Alibaba Cloud DashScope',
  baseUrl: 'https://dashscope.aliyuncs.com',
  apiKey: 'sk-dashscope-test',
  model: 'qwen3-tts-flash',
  addedAt: 1,
  updatedAt: 1,
  ...overrides,
});

const nlsService = (overrides: Partial<CustomTTSService> = {}): CustomTTSService => ({
  id: 'nls1',
  name: 'Alibaba Cloud NLS',
  baseUrl: 'https://nls-gateway-cn-shanghai.aliyuncs.com',
  apiKey: 'LTAI123456:Secret7890',
  model: 'appkey-xyz',
  responseFormat: 'mp3',
  addedAt: 1,
  updatedAt: 1,
  ...overrides,
});

const audioResponse = (bytes: number[] = [0xff, 0xfb, 0x90, 0x00], type = 'audio/mpeg') =>
  new Response(new Uint8Array(bytes), { status: 200, headers: { 'Content-Type': type } });

describe('Alibaba Cloud TTS providers (DashScope & NLS)', () => {
  let services: CustomTTSService[];
  let provider: OpenAICompatibleSpeechProvider;

  beforeEach(() => {
    fetchMock.mockReset();
    resetAliyunNlsTokenCache();
    services = [dashScopeService(), nlsService()];
    provider = new OpenAICompatibleSpeechProvider(
      () => services,
      async () => true,
    );
  });

  it('recognizes DashScope, MaaS, and NLS gateway hostnames', () => {
    expect(isAliyunDashScopeService({ baseUrl: 'https://dashscope.aliyuncs.com' })).toBe(true);
    expect(isAliyunDashScopeService({ baseUrl: 'https://dashscope-intl.aliyuncs.com' })).toBe(true);
    expect(isAliyunDashScopeService({ baseUrl: 'https://dashscope-us.aliyuncs.com' })).toBe(true);
    expect(
      isAliyunDashScopeService({ baseUrl: 'https://ws-123.cn-beijing.maas.aliyuncs.com' }),
    ).toBe(true);
    expect(
      isAliyunDashScopeService({ baseUrl: 'https://nls-gateway-cn-shanghai.aliyuncs.com' }),
    ).toBe(false);

    expect(isAliyunNlsService({ baseUrl: 'https://nls-gateway-cn-shanghai.aliyuncs.com' })).toBe(
      true,
    );
    expect(isAliyunNlsService({ baseUrl: 'https://nls-gateway-cn-beijing.aliyuncs.com' })).toBe(
      true,
    );
    expect(isAliyunNlsService({ baseUrl: 'https://nls-gateway-ap-southeast-1.aliyuncs.com' })).toBe(
      true,
    );
    expect(isAliyunNlsService({ baseUrl: 'https://dashscope.aliyuncs.com' })).toBe(false);
  });

  it('lists built-in Qwen-TTS, CosyVoice, and NLS voices without network calls', async () => {
    services = [
      dashScopeService(),
      dashScopeService({ id: 'cosy1', model: 'cosyvoice-v2' }),
      nlsService(),
    ];
    const voices = await provider.getAllVoices();
    expect(fetchMock).not.toHaveBeenCalled();

    const qwenVoices = voices.filter((v) => v.id.startsWith('ds1:'));
    const cosyVoices = voices.filter((v) => v.id.startsWith('cosy1:'));
    const nlsVoices = voices.filter((v) => v.id.startsWith('nls1:'));

    expect(qwenVoices.length).toBe(ALIYUN_QWEN_TTS_VOICES.length);
    expect(qwenVoices[0]).toMatchObject({ id: 'ds1:Cherry', lang: 'mul', gender: 'female' });
    expect(cosyVoices.length).toBe(ALIYUN_COSYVOICE_VOICES.length);
    expect(cosyVoices[0]).toMatchObject({ id: 'cosy1:longxiaochun', lang: 'mul' });
    expect(nlsVoices.length).toBe(ALIYUN_NLS_VOICES.length);
    expect(nlsVoices[0]).toMatchObject({ id: 'nls1:xiaoyun', lang: 'zh-CN', gender: 'female' });
  });

  it('synthesizes DashScope Qwen-TTS via audio URL download and passes instructions', async () => {
    services = [
      dashScopeService({
        model: 'qwen3-tts-instruct-flash',
        instructions: 'Warm storytelling tone',
      }),
    ];
    fetchMock
      .mockResolvedValueOnce(
        Response.json({
          output: { audio: { url: 'https://oss.example.com/audio.wav' } },
        }),
      )
      .mockResolvedValueOnce(audioResponse([10, 20, 30], 'audio/wav'));

    const result = await provider.synthesize(
      { lang: 'ja-JP', text: 'こんにちは', voice: customVoiceId('ds1', 'Cherry'), pitch: 1 },
      new AbortController().signal,
    );

    expect(new Uint8Array(result.audio)).toEqual(new Uint8Array([10, 20, 30]));
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe(
      'https://dashscope.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation',
    );
    expect(init.headers).toMatchObject({ Authorization: 'Bearer sk-dashscope-test' });
    expect(JSON.parse(init.body)).toEqual({
      model: 'qwen3-tts-instruct-flash',
      input: {
        text: 'こんにちは',
        voice: 'Cherry',
        language_type: 'Japanese',
        instructions: 'Warm storytelling tone',
      },
    });
    expect(fetchMock.mock.calls[1]![0]).toBe('https://oss.example.com/audio.wav');
  });

  it('synthesizes DashScope Qwen-TTS from inline base64 audio.data and CosyVoice from SpeechSynthesizer', async () => {
    services = [dashScopeService()];
    fetchMock.mockResolvedValueOnce(
      Response.json({
        output: { audio: { data: Buffer.from([1, 2, 3]).toString('base64') } },
      }),
    );
    const base64Res = await provider.synthesize(
      { lang: 'zh-CN', text: '你好', voice: 'ds1:Serena', pitch: 1 },
      new AbortController().signal,
    );
    expect(new Uint8Array(base64Res.audio)).toEqual(new Uint8Array([1, 2, 3]));
    expect(fetchMock).toHaveBeenCalledTimes(1);

    services = [dashScopeService({ id: 'cosy1', model: 'cosyvoice-v2', responseFormat: 'mp3' })];
    fetchMock.mockResolvedValueOnce(audioResponse([4, 5, 6], 'audio/mpeg'));
    const cosyRes = await provider.synthesize(
      { lang: 'zh-CN', text: '你好', voice: 'cosy1:longxiaochun', pitch: 1 },
      new AbortController().signal,
    );
    expect(new Uint8Array(cosyRes.audio)).toEqual(new Uint8Array([4, 5, 6]));
    const [cosyUrl, cosyInit] = fetchMock.mock.calls[1]!;
    expect(cosyUrl).toBe(
      'https://dashscope.aliyuncs.com/api/v1/services/audio/tts/SpeechSynthesizer',
    );
    expect(JSON.parse(cosyInit.body)).toEqual({
      model: 'cosyvoice-v2',
      input: { text: '你好' },
      voice: 'longxiaochun',
      format: 'mp3',
      sample_rate: 22050,
    });
  });

  it('classifies DashScope errors into fatal, transient, and permanent', async () => {
    services = [dashScopeService()];
    fetchMock.mockResolvedValueOnce(
      Response.json({ code: 'InvalidApiKey', message: 'bad key' }, { status: 401 }),
    );
    await expect(
      provider.synthesize(
        { lang: 'zh', text: '测试', voice: 'ds1:Cherry', pitch: 1 },
        new AbortController().signal,
      ),
    ).rejects.toBeInstanceOf(SpeechSynthesisFatalError);

    fetchMock.mockResolvedValueOnce(
      Response.json({ code: 'Throttling.RateQuota', message: 'busy' }, { status: 429 }),
    );
    const transient = await provider
      .synthesize(
        { lang: 'zh', text: '测试', voice: 'ds1:Cherry', pitch: 1 },
        new AbortController().signal,
      )
      .catch((e) => e);
    expect(transient).toBeInstanceOf(Error);
    expect(transient).not.toBeInstanceOf(SpeechSynthesisFatalError);
    expect(transient).not.toBeInstanceOf(SpeechSynthesisPermanentError);

    fetchMock.mockResolvedValueOnce(
      Response.json({ code: 'InvalidParameter', message: 'bad voice' }, { status: 400 }),
    );
    await expect(
      provider.synthesize(
        { lang: 'zh', text: '测试', voice: 'ds1:Cherry', pitch: 1 },
        new AbortController().signal,
      ),
    ).rejects.toBeInstanceOf(SpeechSynthesisPermanentError);
  });

  it('signs Alibaba Cloud NLS CreateToken requests with RFC 3986 HMAC-SHA1 matching node:crypto', async () => {
    expect(parseAliyunNlsCredentials('LTAI123:SEC456')).toEqual({
      accessKeyId: 'LTAI123',
      accessKeySecret: 'SEC456',
    });
    expect(formatAliyunNlsCredentials('LTAI123', 'SEC456')).toBe('LTAI123:SEC456');
    expect(resolveAliyunNlsMeta('https://nls-gateway-cn-beijing.aliyuncs.com')).toEqual({
      metaHost: 'nls-meta.cn-shanghai.aliyuncs.com',
      regionId: 'cn-shanghai',
    });
    expect(resolveAliyunNlsMeta('https://nls-gateway-ap-southeast-1.aliyuncs.com')).toEqual({
      metaHost: 'nlsmeta.ap-southeast-1.aliyuncs.com',
      regionId: 'ap-southeast-1',
    });

    const signedUrl = await buildAliyunNlsCreateTokenUrl({
      accessKeyId: 'LTAIEXAMPLE',
      accessKeySecret: 'SECRETEXAMPLE',
      metaHost: 'nls-meta.cn-shanghai.aliyuncs.com',
      regionId: 'cn-shanghai',
      timestampIso: '2026-06-06T12:00:00Z',
      nonce: 'nonce-123',
    });

    const parsed = new URL(signedUrl);
    expect(parsed.hostname).toBe('nls-meta.cn-shanghai.aliyuncs.com');
    const expectedCanonical =
      'AccessKeyId=LTAIEXAMPLE&Action=CreateToken&Format=JSON&RegionId=cn-shanghai&SignatureMethod=HMAC-SHA1&SignatureNonce=nonce-123&SignatureVersion=1.0&Timestamp=2026-06-06T12%3A00%3A00Z&Version=2019-02-28';
    const stringToSign = `GET&%2F&${encodeURIComponent(expectedCanonical)}`;
    const expectedSig = crypto
      .createHmac('sha1', 'SECRETEXAMPLE&')
      .update(stringToSign)
      .digest('base64');

    expect(parsed.searchParams.get('Signature')).toBe(expectedSig);
  });

  it('fetches and caches NLS tokens, refreshes once on expiration, and splits >280 char texts', async () => {
    const futureExpire = Math.floor(Date.now() / 1000) + 7200;
    fetchMock
      // 1. CreateToken
      .mockResolvedValueOnce(Response.json({ Token: { Id: 'tok-1', ExpireTime: futureExpire } }))
      // 2. First synthesis succeeds using cached token
      .mockResolvedValueOnce(audioResponse([11, 22]))
      // 3. Second synthesis hits expired token -> refreshes token -> succeeds
      .mockResolvedValueOnce(
        Response.json({ status: 40000001, message: 'Token expired' }, { status: 400 }),
      )
      .mockResolvedValueOnce(Response.json({ Token: { Id: 'tok-2', ExpireTime: futureExpire } }))
      .mockResolvedValueOnce(audioResponse([33, 44]));

    const first = await provider.synthesize(
      { lang: 'zh-CN', text: '第一句', voice: 'nls1:xiaoyun', pitch: 1 },
      new AbortController().signal,
    );
    expect(new Uint8Array(first.audio)).toEqual(new Uint8Array([11, 22]));
    const [ttsUrl, ttsInit] = fetchMock.mock.calls[1]!;
    expect(ttsUrl).toBe('https://nls-gateway-cn-shanghai.aliyuncs.com/stream/v1/tts');
    expect(ttsInit.headers['X-NLS-Token']).toBe('tok-1');
    expect(JSON.parse(ttsInit.body)).toMatchObject({
      appkey: 'appkey-xyz',
      token: 'tok-1',
      text: '第一句',
      format: 'mp3',
      sample_rate: 16000,
      voice: 'xiaoyun',
    });

    const second = await provider.synthesize(
      { lang: 'zh-CN', text: '第二句', voice: 'nls1:ruoxi', pitch: 1 },
      new AbortController().signal,
    );
    expect(new Uint8Array(second.audio)).toEqual(new Uint8Array([33, 44]));
    expect(fetchMock).toHaveBeenCalledTimes(5);
    expect(fetchMock.mock.calls[4]![1].headers['X-NLS-Token']).toBe('tok-2');

    // Long text (> 280 chars) splits into multiple chunks and concatenates audio using cached tok-2.
    const longText = '阿里云智能语音交互短文本合成接口单次最多支持三百个字符，'.repeat(12);
    const chunks = splitTextByMaxChars(longText, 280);
    expect(chunks.length).toBeGreaterThan(1);
    for (let i = 0; i < chunks.length; i++) {
      fetchMock.mockResolvedValueOnce(audioResponse([i + 1, i + 2]));
    }
    const longRes = await provider.synthesize(
      { lang: 'zh-CN', text: longText, voice: 'nls1:xiaoyun', pitch: 1 },
      new AbortController().signal,
    );
    expect(new Uint8Array(longRes.audio)).toEqual(new Uint8Array([1, 2, 2, 3]));
  });
});
