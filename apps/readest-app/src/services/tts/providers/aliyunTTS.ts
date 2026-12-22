// Alibaba Cloud Text-to-Speech support for BOTH official APIs:
// 1. Model Studio / DashScope (`qwen3-tts-flash`, `qwen3-tts-instruct-flash`,
//    `qwen-tts`, `cosyvoice-*`) via Bearer API Key.
// 2. Intelligent Speech Interaction / NLS (`/stream/v1/tts`) via AppKey +
//    AccessKey ID/Secret (auto-fetching and caching 24h tokens via POP RPC
//    HMAC-SHA1 `CreateToken`, using Web Crypto with zero extra dependencies).

import { getAIFetch } from '@/services/ai/utils/httpFetch';
import type { CustomTTSService } from '@/types/customTTS';
import { normalizedLangCode } from '@/utils/lang';
import { MULTILINGUAL_LANG, type TTSVoice } from '../types';
import {
  SpeechSynthesisFatalError,
  SpeechSynthesisPermanentError,
  type SpeechSynthesisRequest,
  type SpeechSynthesisResult,
} from './types';

export const ALIYUN_DASHSCOPE_DEFAULT_BASE_URL = 'https://dashscope.aliyuncs.com';
export const ALIYUN_DASHSCOPE_INTL_BASE_URL = 'https://dashscope-intl.aliyuncs.com';
export const ALIYUN_DASHSCOPE_US_BASE_URL = 'https://dashscope-us.aliyuncs.com';
export const ALIYUN_DASHSCOPE_DEFAULT_MODEL = 'qwen3-tts-flash';

export const ALIYUN_DASHSCOPE_MODEL_PRESETS = [
  'qwen3-tts-flash',
  'qwen3-tts-instruct-flash',
  'qwen-tts',
  'qwen-tts-latest',
  'cosyvoice-v2',
  'cosyvoice-v3-flash',
  'cosyvoice-v3-plus',
] as const;

export const ALIYUN_NLS_DEFAULT_BASE_URL = 'https://nls-gateway-cn-shanghai.aliyuncs.com';
export const ALIYUN_NLS_BASE_URL_PRESETS = [
  'https://nls-gateway-cn-shanghai.aliyuncs.com',
  'https://nls-gateway-cn-beijing.aliyuncs.com',
  'https://nls-gateway-cn-shenzhen.aliyuncs.com',
  'https://nls-gateway-ap-southeast-1.aliyuncs.com',
] as const;

const DASHSCOPE_MAX_CHARS = 550;
// NLS `/stream/v1/tts` silently truncates text beyond 300 characters.
const NLS_MAX_CHARS = 280;
const NLS_SAMPLE_RATE = 16000;
const NLS_TOKEN_REFRESH_MARGIN_SEC = 300;
const NLS_API_VERSION = '2019-02-28';

export interface AliyunListedVoice {
  name: string;
  label: string;
  lang: string;
  gender?: TTSVoice['gender'];
}

// Built-in Qwen-TTS / Qwen3-TTS multilingual voices.
export const ALIYUN_QWEN_TTS_VOICES: AliyunListedVoice[] = [
  { name: 'Cherry', label: 'Cherry · 芊悦 (阳光女声)', lang: MULTILINGUAL_LANG, gender: 'female' },
  { name: 'Serena', label: 'Serena · 苏瑶 (温柔女声)', lang: MULTILINGUAL_LANG, gender: 'female' },
  { name: 'Ethan', label: 'Ethan · 晨煦 (阳光男声)', lang: MULTILINGUAL_LANG, gender: 'male' },
  {
    name: 'Chelsie',
    label: 'Chelsie · 千雪 (二次元女声)',
    lang: MULTILINGUAL_LANG,
    gender: 'female',
  },
  { name: 'Momo', label: 'Momo · 茉兔 (活泼女声)', lang: MULTILINGUAL_LANG, gender: 'female' },
  { name: 'Vivian', label: 'Vivian · 十三 (飒爽女声)', lang: MULTILINGUAL_LANG, gender: 'female' },
  { name: 'Moon', label: 'Moon · 月白 (率性男声)', lang: MULTILINGUAL_LANG, gender: 'male' },
  { name: 'Maia', label: 'Maia · 四月 (知性女声)', lang: MULTILINGUAL_LANG, gender: 'female' },
  { name: 'Kai', label: 'Kai · 凯 (磁性男声)', lang: MULTILINGUAL_LANG, gender: 'male' },
  { name: 'Bella', label: 'Bella · 萌宝 (少女音)', lang: MULTILINGUAL_LANG, gender: 'female' },
  {
    name: 'Jennifer',
    label: 'Jennifer · 詹妮弗 (电影女声)',
    lang: MULTILINGUAL_LANG,
    gender: 'female',
  },
  { name: 'Ryan', label: 'Ryan · 甜茶 (戏感男声)', lang: MULTILINGUAL_LANG, gender: 'male' },
  {
    name: 'Katerina',
    label: 'Katerina · 卡捷琳娜 (御姐女声)',
    lang: MULTILINGUAL_LANG,
    gender: 'female',
  },
  { name: 'Aiden', label: 'Aiden · 艾登 (美语男声)', lang: MULTILINGUAL_LANG, gender: 'male' },
  { name: 'Elias', label: 'Elias · 墨讲师 (知识讲解)', lang: MULTILINGUAL_LANG, gender: 'male' },
  { name: 'Jada', label: 'Jada · 上海-阿珍', lang: 'zh-CN', gender: 'female' },
  { name: 'Dylan', label: 'Dylan · 北京-晓东', lang: 'zh-CN', gender: 'male' },
  { name: 'Sunny', label: 'Sunny · 四川-晴儿', lang: 'zh-CN', gender: 'female' },
  { name: 'Eric', label: 'Eric · 四川-程川', lang: 'zh-CN', gender: 'male' },
  { name: 'Rocky', label: 'Rocky · 粤语-阿强', lang: 'zh-HK', gender: 'male' },
  { name: 'Kiki', label: 'Kiki · 粤语-阿清', lang: 'zh-HK', gender: 'female' },
];

// Built-in DashScope CosyVoice voices.
export const ALIYUN_COSYVOICE_VOICES: AliyunListedVoice[] = [
  {
    name: 'longxiaochun',
    label: '龙小淳 (知性女声 · longxiaochun)',
    lang: MULTILINGUAL_LANG,
    gender: 'female',
  },
  {
    name: 'longxiaoxia',
    label: '龙小夏 (沉稳女声 · longxiaoxia)',
    lang: MULTILINGUAL_LANG,
    gender: 'female',
  },
  {
    name: 'longxiaocheng',
    label: '龙小诚 (磁性男声 · longxiaocheng)',
    lang: MULTILINGUAL_LANG,
    gender: 'male',
  },
  {
    name: 'longxiaobai',
    label: '龙小白 (闲聊女声 · longxiaobai)',
    lang: MULTILINGUAL_LANG,
    gender: 'female',
  },
  { name: 'longshu', label: '龙书 (有声书男声 · longshu)', lang: 'zh-CN', gender: 'male' },
  { name: 'longshuo', label: '龙硕 (新闻男声 · longshuo)', lang: 'zh-CN', gender: 'male' },
  { name: 'longjing', label: '龙婧 (严厉女声 · longjing)', lang: 'zh-CN', gender: 'female' },
  { name: 'longmiao', label: '龙妙 (抑扬顿挫女声 · longmiao)', lang: 'zh-CN', gender: 'female' },
  { name: 'longyue', label: '龙悦 (朗诵女声 · longyue)', lang: 'zh-CN', gender: 'female' },
  { name: 'longyuan', label: '龙媛 (温柔女声 · longyuan)', lang: 'zh-CN', gender: 'female' },
  { name: 'longfei', label: '龙飞 (热血男声 · longfei)', lang: 'zh-CN', gender: 'male' },
  {
    name: 'loongstella',
    label: 'Stella (中英双语女声 · loongstella)',
    lang: MULTILINGUAL_LANG,
    gender: 'female',
  },
  {
    name: 'loongbella',
    label: 'Bella (中英双语女声 · loongbella)',
    lang: MULTILINGUAL_LANG,
    gender: 'female',
  },
];

// Built-in Alibaba Cloud NLS (Intelligent Speech Interaction) voices.
// `xiaoyun` is first because it is universally enabled on every NLS project.
export const ALIYUN_NLS_VOICES: AliyunListedVoice[] = [
  { name: 'xiaoyun', label: '小云 (标准女声 · xiaoyun)', lang: 'zh-CN', gender: 'female' },
  { name: 'xiaogang', label: '小刚 (标准男声 · xiaogang)', lang: 'zh-CN', gender: 'male' },
  { name: 'ruoxi', label: '若兮 (温柔女声 · ruoxi)', lang: 'zh-CN', gender: 'female' },
  { name: 'siqi', label: '思琪 (温柔女声 · siqi)', lang: 'zh-CN', gender: 'female' },
  { name: 'sijia', label: '思佳 (标准女声 · sijia)', lang: 'zh-CN', gender: 'female' },
  { name: 'sicheng', label: '思诚 (标准男声 · sicheng)', lang: 'zh-CN', gender: 'male' },
  { name: 'aiqi', label: '艾琪 (温柔女声 · aiqi)', lang: 'zh-CN', gender: 'female' },
  { name: 'aijia', label: '艾佳 (标准女声 · aijia)', lang: 'zh-CN', gender: 'female' },
  { name: 'aicheng', label: '艾诚 (标准男声 · aicheng)', lang: 'zh-CN', gender: 'male' },
  { name: 'aida', label: '艾达 (标准男声 · aida)', lang: 'zh-CN', gender: 'male' },
  { name: 'ninger', label: '宁儿 (标准女声 · ninger)', lang: 'zh-CN', gender: 'female' },
  { name: 'ruilin', label: '瑞琳 (标准女声 · ruilin)', lang: 'zh-CN', gender: 'female' },
  { name: 'zhiyan_emo', label: '知燕 (多情感女声 · zhiyan_emo)', lang: 'zh-CN', gender: 'female' },
  {
    name: 'zhitian_emo',
    label: '知甜 (多情感女声 · zhitian_emo)',
    lang: 'zh-CN',
    gender: 'female',
  },
  { name: 'zhifeng_emo', label: '知锋 (多情感男声 · zhifeng_emo)', lang: 'zh-CN', gender: 'male' },
  { name: 'zhibei_emo', label: '知贝 (多情感童声 · zhibei_emo)', lang: 'zh-CN', gender: 'female' },
  { name: 'emily', label: 'Emily (英式女声 · emily)', lang: 'en-GB', gender: 'female' },
  { name: 'luna', label: 'Luna (英式女声 · luna)', lang: 'en-GB', gender: 'female' },
  { name: 'luca', label: 'Luca (英式男声 · luca)', lang: 'en-GB', gender: 'male' },
  { name: 'andy', label: 'Andy (美式男声 · andy)', lang: 'en-US', gender: 'male' },
  { name: 'wendy', label: 'Wendy (英式女声 · wendy)', lang: 'en-GB', gender: 'female' },
  { name: 'william', label: 'William (英式男声 · william)', lang: 'en-GB', gender: 'male' },
  { name: 'tomoka', label: '智香 (日语女声 · tomoka)', lang: 'ja-JP', gender: 'female' },
  { name: 'tomoya', label: '智也 (日语男声 · tomoya)', lang: 'ja-JP', gender: 'male' },
  { name: 'shanshan', label: '姗姗 (粤语女声 · shanshan)', lang: 'zh-HK', gender: 'female' },
];

export const isAliyunDashScopeService = (service: Pick<CustomTTSService, 'baseUrl'>): boolean => {
  try {
    const host = new URL(service.baseUrl).hostname;
    return /^(?:dashscope(?:-[a-z0-9-]+)?|[a-z0-9-]+\.[a-z0-9-]+\.maas)\.aliyuncs\.com$/i.test(
      host,
    );
  } catch {
    return false;
  }
};

export const isAliyunCosyVoiceModel = (model?: string): boolean =>
  /^cosyvoice/i.test(model?.trim() ?? '');

export const isAliyunNlsService = (service: Pick<CustomTTSService, 'baseUrl'>): boolean => {
  try {
    return /^nls-gateway(?:-[a-z0-9-]+)?\.aliyuncs\.com$/i.test(new URL(service.baseUrl).hostname);
  } catch {
    return false;
  }
};

export const aliyunDashScopeEndpoint = (
  service: Pick<CustomTTSService, 'baseUrl' | 'model'>,
): string => {
  const origin = new URL(service.baseUrl).origin;
  return isAliyunCosyVoiceModel(service.model)
    ? `${origin}/api/v1/services/audio/tts/SpeechSynthesizer`
    : `${origin}/api/v1/services/aigc/multimodal-generation/generation`;
};

export const aliyunNlsEndpoint = (service: Pick<CustomTTSService, 'baseUrl'>): string =>
  `${new URL(service.baseUrl).origin}/stream/v1/tts`;

export const parseAliyunNlsCredentials = (
  apiKey?: string,
): { accessKeyId: string; accessKeySecret: string } => {
  const raw = apiKey ?? '';
  const sep = raw.indexOf(':');
  if (sep < 0) return { accessKeyId: raw.trim(), accessKeySecret: '' };
  return {
    accessKeyId: raw.slice(0, sep).trim(),
    accessKeySecret: raw.slice(sep + 1).trim(),
  };
};

export const formatAliyunNlsCredentials = (
  accessKeyId: string,
  accessKeySecret: string,
): string => {
  const id = accessKeyId.trim();
  const secret = accessKeySecret.trim();
  if (!id && !secret) return '';
  return `${id}:${secret}`;
};

const parseCustomAliyunVoices = (
  voices: string | undefined,
  defaults: AliyunListedVoice[],
): AliyunListedVoice[] => {
  const rawEntries = voices
    ?.split(/[,，\n]/)
    .map((item) => item.trim())
    .filter(Boolean);
  if (!rawEntries?.length) return defaults;

  const byId = new Map(defaults.map((voice) => [voice.name.toLowerCase(), voice]));
  const parsed: AliyunListedVoice[] = [];
  for (const entry of rawEntries) {
    const match = entry.match(/^([^=:]+?)(?:\s*[=:]\s*(.+))?$/);
    if (!match) continue;
    const id = match[1]!.trim();
    if (!id) continue;
    const customLabel = match[2]?.trim();
    const builtin = byId.get(id.toLowerCase());
    if (builtin) {
      parsed.push({
        ...builtin,
        name: id,
        label: customLabel || builtin.label,
      });
    } else {
      parsed.push({
        name: id,
        label: customLabel ? `${customLabel} (${id})` : id,
        lang: MULTILINGUAL_LANG,
      });
    }
  }
  return parsed.length ? parsed : defaults;
};

export const getAliyunDashScopeVoices = (
  service: Pick<CustomTTSService, 'model' | 'voices'>,
): AliyunListedVoice[] =>
  parseCustomAliyunVoices(
    service.voices,
    isAliyunCosyVoiceModel(service.model) ? ALIYUN_COSYVOICE_VOICES : ALIYUN_QWEN_TTS_VOICES,
  );

export const getAliyunNlsVoices = (
  service: Pick<CustomTTSService, 'voices'>,
): AliyunListedVoice[] => parseCustomAliyunVoices(service.voices, ALIYUN_NLS_VOICES);

const abortError = () => new DOMException('Aborted', 'AbortError');

const decodeBase64ToBytes = (base64: string): Uint8Array<ArrayBuffer> => {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
};

export const splitTextByMaxChars = (text: string, maxChars: number): string[] => {
  const trimmed = text.trim();
  if (!trimmed) return [];
  const chars = Array.from(trimmed);
  if (chars.length <= maxChars) return [trimmed];

  const chunks: string[] = [];
  let start = 0;
  while (start < chars.length) {
    let end = Math.min(chars.length, start + maxChars);
    if (end < chars.length) {
      const minPreferred = start + Math.floor((end - start) * 0.4);
      let softBreak = -1;
      let spaceBreak = -1;
      for (let i = end - 1; i >= minPreferred; i--) {
        const ch = chars[i]!;
        if (/[。！？!?；;，,、：:\n]/.test(ch)) {
          softBreak = i + 1;
          break;
        }
        if (spaceBreak < 0 && /\s/.test(ch)) {
          spaceBreak = i + 1;
        }
      }
      if (softBreak > start) end = softBreak;
      else if (spaceBreak > start) end = spaceBreak;
    }
    if (end <= start) end = start + 1;
    const part = chars.slice(start, end).join('').trim();
    if (part) chunks.push(part);
    start = end;
    while (start < chars.length && /\s/.test(chars[start]!)) start++;
  }
  return chunks;
};

const stripLeadingId3v2 = (bytes: Uint8Array): Uint8Array => {
  if (bytes.length < 10 || bytes[0] !== 0x49 || bytes[1] !== 0x44 || bytes[2] !== 0x33) {
    return bytes;
  }
  const size =
    ((bytes[6]! & 0x7f) << 21) |
    ((bytes[7]! & 0x7f) << 14) |
    ((bytes[8]! & 0x7f) << 7) |
    (bytes[9]! & 0x7f);
  const offset = 10 + size;
  return offset < bytes.length ? bytes.subarray(offset) : bytes;
};

const concatMp3Chunks = (chunks: Uint8Array[]): ArrayBuffer => {
  const parts = chunks.map((chunk, i) => (i === 0 ? chunk : stripLeadingId3v2(chunk)));
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    merged.set(part, offset);
    offset += part.length;
  }
  return merged.buffer;
};

const parseWavChunks = (bytes: Uint8Array): { fmt: Uint8Array; data: Uint8Array } | null => {
  if (bytes.length < 44) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const fourCC = (at: number) => String.fromCharCode(...bytes.subarray(at, at + 4));
  if (fourCC(0) !== 'RIFF' || fourCC(8) !== 'WAVE') return null;

  let fmt: Uint8Array | null = null;
  let data: Uint8Array | null = null;
  for (let at = 12; at + 8 <= bytes.length; ) {
    const id = fourCC(at);
    const size = view.getUint32(at + 4, true);
    const start = at + 8;
    const end = Math.min(bytes.length, start + size);
    if (id === 'fmt ' && end - start >= 16) fmt = bytes.subarray(start, end);
    else if (id === 'data') data = bytes.subarray(start, end);
    at = start + size + (size & 1);
  }
  return fmt && data ? { fmt, data } : null;
};

const concatAudioChunks = (chunks: Uint8Array[]): ArrayBuffer => {
  if (chunks.length === 1) {
    const only = chunks[0]!;
    return only.buffer.slice(only.byteOffset, only.byteOffset + only.byteLength) as ArrayBuffer;
  }
  const parsed = chunks.map(parseWavChunks);
  if (parsed.every(Boolean)) {
    const valid = parsed as NonNullable<(typeof parsed)[number]>[];
    const fmt = valid[0]!.fmt;
    const fmtPad = fmt.length & 1;
    const dataTotal = valid.reduce((sum, item) => sum + item.data.length, 0);
    const riffSize = 4 + 8 + fmt.length + fmtPad + 8 + dataTotal;
    const out = new Uint8Array(8 + riffSize);
    const view = new DataView(out.buffer);
    const writeTag = (at: number, tag: string) => {
      for (let i = 0; i < 4; i++) out[at + i] = tag.charCodeAt(i);
    };
    writeTag(0, 'RIFF');
    view.setUint32(4, riffSize, true);
    writeTag(8, 'WAVE');
    writeTag(12, 'fmt ');
    view.setUint32(16, fmt.length, true);
    out.set(fmt, 20);
    const dataAt = 20 + fmt.length + fmtPad;
    writeTag(dataAt, 'data');
    view.setUint32(dataAt + 4, dataTotal, true);
    let cursor = dataAt + 8;
    for (const item of valid) {
      out.set(item.data, cursor);
      cursor += item.data.length;
    }
    return out.buffer;
  }
  return concatMp3Chunks(chunks);
};

// Follow the caller's signal only while the fetch is in flight: tauriFetch
// rejects unhandled when a finished request is aborted.
const fetchWithSignal = async (
  url: string,
  init: RequestInit,
  signal: AbortSignal,
): Promise<Response> => {
  if (signal.aborted) throw abortError();
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  signal.addEventListener('abort', onAbort, { once: true });
  try {
    return await getAIFetch()(url, { ...init, signal: controller.signal });
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
};

// ============================================================================
// 1. Alibaba Cloud DashScope (Qwen-TTS & CosyVoice HTTP)
// ============================================================================

const DASHSCOPE_LANGUAGE_MAP: Record<string, string> = {
  zh: 'Chinese',
  en: 'English',
  ja: 'Japanese',
  ko: 'Korean',
  de: 'German',
  fr: 'French',
  ru: 'Russian',
  es: 'Spanish',
  it: 'Italian',
  pt: 'Portuguese',
};

const mapDashScopeLanguageType = (lang: string): string =>
  DASHSCOPE_LANGUAGE_MAP[normalizedLangCode(lang)] ?? 'Auto';

const classifyDashScopeError = (
  serviceName: string,
  status: number,
  code: string,
  message: string,
): Error => {
  const detail = [code, message].filter(Boolean).join(' - ');
  const full = `${serviceName}: HTTP ${status}${detail ? ` ${detail}` : ''}`;
  const lower = code.toLowerCase();
  if (
    status === 401 ||
    status === 403 ||
    status === 404 ||
    lower.includes('invalidapikey') ||
    lower.includes('accessdenied') ||
    lower.includes('arrearage') ||
    lower.includes('workspace') ||
    lower.includes('modelnotfound')
  ) {
    return new SpeechSynthesisFatalError(full);
  }
  if (
    status === 408 ||
    status === 429 ||
    status >= 500 ||
    lower.includes('throttl') ||
    lower.includes('limit') ||
    lower.includes('timeout') ||
    lower.includes('internal')
  ) {
    return new Error(full);
  }
  return new SpeechSynthesisPermanentError(full);
};

interface DashScopeResponse {
  code?: string;
  message?: string;
  output?: {
    audio?: {
      url?: string;
      data?: string;
    };
    audio_url?: string;
  };
}

export const synthesizeAliyunDashScope = async (
  service: CustomTTSService,
  voice: string,
  req: SpeechSynthesisRequest,
  signal: AbortSignal,
): Promise<SpeechSynthesisResult> => {
  const apiKey = service.apiKey?.trim();
  if (!apiKey) {
    throw new SpeechSynthesisFatalError(`${service.name}: DashScope API Key is required`);
  }

  const chunks = splitTextByMaxChars(req.text, DASHSCOPE_MAX_CHARS);
  if (!chunks.length) {
    throw new SpeechSynthesisPermanentError(`${service.name}: Empty text`);
  }

  const url = aliyunDashScopeEndpoint(service);
  const isCosy = isAliyunCosyVoiceModel(service.model);
  const codec = service.responseFormat === 'wav' ? 'wav' : 'mp3';
  const languageType = mapDashScopeLanguageType(req.lang);

  const audioChunks: Uint8Array[] = [];
  for (const chunkText of chunks) {
    const body = isCosy
      ? {
          model: service.model,
          input: { text: chunkText },
          voice,
          format: codec,
          sample_rate: 22050,
        }
      : {
          model: service.model,
          input: {
            text: chunkText,
            voice,
            language_type: languageType,
            ...(service.instructions ? { instructions: service.instructions } : {}),
          },
        };

    const res = await fetchWithSignal(
      url,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      },
      signal,
    );

    const contentType = res.headers.get('content-type') ?? '';
    if (!res.ok) {
      let code = '';
      let message = '';
      if (contentType.includes('application/json')) {
        const errBody = (await res.json().catch(() => null)) as DashScopeResponse | null;
        code = errBody?.code ?? '';
        message = errBody?.message ?? '';
      } else {
        message = (await res.text().catch(() => '')).slice(0, 300);
      }
      throw classifyDashScopeError(service.name, res.status, code, message);
    }

    if (contentType.includes('audio/') || contentType.includes('application/octet-stream')) {
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (!bytes.length) throw new Error(`${service.name}: DashScope returned empty audio`);
      audioChunks.push(bytes);
      continue;
    }

    const json = (await res.json()) as DashScopeResponse;
    if (json.code) {
      throw classifyDashScopeError(service.name, 400, json.code, json.message ?? '');
    }

    const base64Data = json.output?.audio?.data;
    const audioUrl = json.output?.audio?.url || json.output?.audio_url;

    if (typeof base64Data === 'string' && base64Data.length > 0) {
      audioChunks.push(decodeBase64ToBytes(base64Data));
    } else if (typeof audioUrl === 'string' && audioUrl.length > 0) {
      const audioRes = await fetchWithSignal(audioUrl, { method: 'GET' }, signal);
      if (!audioRes.ok) {
        throw new Error(`${service.name}: Failed to download audio (HTTP ${audioRes.status})`);
      }
      const bytes = new Uint8Array(await audioRes.arrayBuffer());
      if (!bytes.length) throw new Error(`${service.name}: Downloaded empty audio`);
      audioChunks.push(bytes);
    } else {
      throw new Error(`${service.name}: DashScope returned no audio data or URL`);
    }
  }

  return {
    audio: concatAudioChunks(audioChunks),
    boundaries: [],
  };
};

// ============================================================================
// 2. Alibaba Cloud NLS (Intelligent Speech Interaction RESTful TTS)
// ============================================================================

const rfc3986Encode = (value: string): string =>
  encodeURIComponent(value).replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );

const bytesToBase64 = (buffer: ArrayBuffer): string => {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary);
};

const hmacSha1Base64 = async (key: string, message: string): Promise<string> => {
  const encoder = new TextEncoder();
  const cryptoKey = await globalThis.crypto.subtle.importKey(
    'raw',
    encoder.encode(key),
    { name: 'HMAC', hash: 'SHA-1' },
    false,
    ['sign'],
  );
  const sig = await globalThis.crypto.subtle.sign('HMAC', cryptoKey, encoder.encode(message));
  return bytesToBase64(sig);
};

export const resolveAliyunNlsMeta = (baseUrl: string): { metaHost: string; regionId: string } => {
  try {
    const host = new URL(baseUrl).hostname.toLowerCase();
    if (host.includes('ap-southeast-1')) {
      return {
        metaHost: 'nlsmeta.ap-southeast-1.aliyuncs.com',
        regionId: 'ap-southeast-1',
      };
    }
  } catch {
    // Fall back to default Shanghai meta service.
  }
  return {
    metaHost: 'nls-meta.cn-shanghai.aliyuncs.com',
    regionId: 'cn-shanghai',
  };
};

export interface AliyunNlsCreateTokenParams {
  accessKeyId: string;
  accessKeySecret: string;
  metaHost: string;
  regionId: string;
  timestampIso?: string;
  nonce?: string;
}

// Build a signed Alibaba Cloud POP RPC v1.0 `CreateToken` URL (HMAC-SHA1).
export const buildAliyunNlsCreateTokenUrl = async ({
  accessKeyId,
  accessKeySecret,
  metaHost,
  regionId,
  timestampIso = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
  nonce = typeof globalThis.crypto?.randomUUID === 'function'
    ? globalThis.crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`,
}: AliyunNlsCreateTokenParams): Promise<string> => {
  const params: Record<string, string> = {
    AccessKeyId: accessKeyId,
    Action: 'CreateToken',
    Format: 'JSON',
    RegionId: regionId,
    SignatureMethod: 'HMAC-SHA1',
    SignatureNonce: nonce,
    SignatureVersion: '1.0',
    Timestamp: timestampIso,
    Version: NLS_API_VERSION,
  };

  const sortedKeys = Object.keys(params).sort();
  const canonicalQuery = sortedKeys
    .map((key) => `${rfc3986Encode(key)}=${rfc3986Encode(params[key]!)}`)
    .join('&');
  const stringToSign = `GET&${rfc3986Encode('/')}&${rfc3986Encode(canonicalQuery)}`;
  const signature = await hmacSha1Base64(`${accessKeySecret}&`, stringToSign);

  return `https://${metaHost}/?Signature=${rfc3986Encode(signature)}&${canonicalQuery}`;
};

interface CachedNlsToken {
  id: string;
  expireTime: number;
}

const nlsTokenCache = new Map<string, CachedNlsToken>();
const nlsTokenInFlight = new Map<string, Promise<string>>();

export const resetAliyunNlsTokenCache = () => {
  nlsTokenCache.clear();
  nlsTokenInFlight.clear();
};

const fetchAliyunNlsToken = async (
  service: CustomTTSService,
  accessKeyId: string,
  accessKeySecret: string,
  signal: AbortSignal,
  forceRefresh = false,
): Promise<string> => {
  const { metaHost, regionId } = resolveAliyunNlsMeta(service.baseUrl);
  const cacheKey = `${metaHost}|${accessKeyId}|${accessKeySecret}`;
  const nowSec = Math.floor(Date.now() / 1000);

  if (!forceRefresh) {
    const cached = nlsTokenCache.get(cacheKey);
    if (cached && cached.expireTime - NLS_TOKEN_REFRESH_MARGIN_SEC > nowSec) {
      return cached.id;
    }
    const existing = nlsTokenInFlight.get(cacheKey);
    if (existing) return existing;
  } else {
    nlsTokenCache.delete(cacheKey);
  }

  const requestPromise = (async () => {
    const tokenUrl = await buildAliyunNlsCreateTokenUrl({
      accessKeyId,
      accessKeySecret,
      metaHost,
      regionId,
    });
    const res = await fetchWithSignal(tokenUrl, { method: 'GET' }, signal);
    const json = (await res.json().catch(() => null)) as {
      Token?: { Id?: string; ExpireTime?: number };
      Code?: string;
      Message?: string;
    } | null;

    if (!res.ok || !json?.Token?.Id) {
      const code = json?.Code ?? `HTTP ${res.status}`;
      const message = json?.Message ?? '';
      const full = `${service.name}: CreateToken failed (${code}${message ? ` - ${message}` : ''})`;
      if (
        res.status === 401 ||
        res.status === 403 ||
        code.includes('Signature') ||
        code.includes('InvalidAccessKeyId') ||
        code.includes('Forbidden')
      ) {
        throw new SpeechSynthesisFatalError(full);
      }
      throw new Error(full);
    }

    const expireTime =
      typeof json.Token.ExpireTime === 'number' ? json.Token.ExpireTime : nowSec + 3600;
    nlsTokenCache.set(cacheKey, { id: json.Token.Id, expireTime });
    return json.Token.Id;
  })();

  nlsTokenInFlight.set(cacheKey, requestPromise);
  try {
    return await requestPromise;
  } finally {
    if (nlsTokenInFlight.get(cacheKey) === requestPromise) {
      nlsTokenInFlight.delete(cacheKey);
    }
  }
};

const isNlsTokenExpiredError = (httpStatus: number, status?: number, message = ''): boolean => {
  const lower = message.toLowerCase();
  return (
    httpStatus === 401 ||
    status === 40000001 ||
    status === 40000002 ||
    lower.includes('token') ||
    lower.includes('expired')
  );
};

const classifyNlsError = (
  serviceName: string,
  httpStatus: number,
  nlsStatus?: number,
  message = '',
): Error => {
  const code = nlsStatus ? String(nlsStatus) : `HTTP ${httpStatus}`;
  const full = `${serviceName}: ${code}${message ? ` - ${message}` : ''}`;
  if (
    httpStatus === 401 ||
    httpStatus === 403 ||
    httpStatus === 404 ||
    nlsStatus === 40000001 ||
    nlsStatus === 40000002 ||
    nlsStatus === 40000003 ||
    nlsStatus === 40010001 ||
    nlsStatus === 40010004 ||
    nlsStatus === 40010005 ||
    nlsStatus === 40020503
  ) {
    return new SpeechSynthesisFatalError(full);
  }
  if (
    httpStatus === 408 ||
    httpStatus === 429 ||
    httpStatus >= 500 ||
    nlsStatus === 40000004 ||
    nlsStatus === 40000005 ||
    nlsStatus === 40020105 ||
    nlsStatus === 41040201 ||
    (nlsStatus !== undefined && nlsStatus >= 50000000)
  ) {
    return new Error(full);
  }
  return new SpeechSynthesisPermanentError(full);
};

export const synthesizeAliyunNls = async (
  service: CustomTTSService,
  voice: string,
  req: SpeechSynthesisRequest,
  signal: AbortSignal,
): Promise<SpeechSynthesisResult> => {
  const appkey = service.model?.trim();
  if (!appkey) {
    throw new SpeechSynthesisFatalError(`${service.name}: Alibaba Cloud NLS AppKey is required`);
  }

  const { accessKeyId, accessKeySecret } = parseAliyunNlsCredentials(service.apiKey);
  if (!accessKeyId) {
    throw new SpeechSynthesisFatalError(
      `${service.name}: Alibaba Cloud AccessKey ID and AccessKey Secret are required`,
    );
  }

  const chunks = splitTextByMaxChars(req.text, NLS_MAX_CHARS);
  if (!chunks.length) {
    throw new SpeechSynthesisPermanentError(`${service.name}: Empty text`);
  }

  const url = aliyunNlsEndpoint(service);
  const format = service.responseFormat === 'wav' ? 'wav' : 'mp3';
  // If AccessKeySecret is provided, automatically obtain & cache a 24h NLS token.
  // If only a single raw value without `:` was provided, treat it as a direct token.
  const canRefreshToken = !!accessKeySecret;

  const getToken = async (forceRefresh = false): Promise<string> =>
    canRefreshToken
      ? fetchAliyunNlsToken(service, accessKeyId, accessKeySecret, signal, forceRefresh)
      : accessKeyId;

  const requestChunk = async (chunkText: string, retried = false): Promise<Uint8Array> => {
    const token = await getToken(retried);
    const res = await fetchWithSignal(
      url,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-NLS-Token': token,
        },
        body: JSON.stringify({
          appkey,
          token,
          text: chunkText,
          format,
          sample_rate: NLS_SAMPLE_RATE,
          voice,
        }),
      },
      signal,
    );

    const contentType = res.headers.get('content-type') ?? '';
    if (!res.ok || contentType.includes('application/json')) {
      const errJson = (await res.json().catch(() => null)) as {
        status?: number;
        message?: string;
      } | null;
      const nlsStatus = errJson?.status;
      const message = errJson?.message ?? '';
      if (canRefreshToken && !retried && isNlsTokenExpiredError(res.status, nlsStatus, message)) {
        return requestChunk(chunkText, true);
      }
      throw classifyNlsError(service.name, res.status, nlsStatus, message);
    }

    const bytes = new Uint8Array(await res.arrayBuffer());
    if (!bytes.length) throw new Error(`${service.name}: Alibaba Cloud NLS returned empty audio`);
    return bytes;
  };

  const audioChunks: Uint8Array[] = [];
  for (const chunkText of chunks) {
    audioChunks.push(await requestChunk(chunkText));
  }

  return {
    audio: concatAudioChunks(audioChunks),
    boundaries: [],
  };
};
