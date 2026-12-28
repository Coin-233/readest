// Tencent Cloud Text-to-Speech (`TextToVoice`, API 2019-08-23) support.
// Uses native Web Crypto (`crypto.subtle`) for TC3-HMAC-SHA256 signing so
// requests go straight from the device with no extra runtime dependencies.

import type { TTSWordBoundary } from '@/libs/edgeTTS';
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

export const TENCENT_TTS_DEFAULT_BASE_URL = 'https://tts.tencentcloudapi.com';
export const TENCENT_TTS_INTL_BASE_URL = 'https://tts.intl.tencentcloudapi.com';
export const TENCENT_TTS_DEFAULT_MODEL = 'default';

export const TENCENT_TTS_REGIONS = [
  'default',
  'ap-guangzhou',
  'ap-shanghai',
  'ap-beijing',
  'ap-chengdu',
  'ap-chongqing',
  'ap-nanjing',
  'ap-hongkong',
  'ap-singapore',
  'na-siliconvalley',
  'na-ashburn',
  'eu-frankfurt',
] as const;

const TENCENT_TTS_SERVICE = 'tts';
const TENCENT_TTS_ACTION = 'TextToVoice';
const TENCENT_TTS_VERSION = '2019-08-23';
const TENCENT_TTS_SAMPLE_RATE = 16000;
const TICKS_PER_MS = 10_000;

// Tencent Cloud `TextToVoice` accepts up to 150 Chinese characters (full-width)
// or 500 ASCII characters per request. Keep a safe safety margin when splitting
// unusually long book sentences.
const MAX_WEIGHTED_UNITS = 140;
const MAX_ASCII_CHARS = 460;
const ASCII_CHAR_WEIGHT = 150 / 500;

export type TencentVoiceCategory =
  | 'premium'
  | 'supernatural2'
  | 'supernatural'
  | 'llm'
  | 'standard';

export const TENCENT_TTS_VOICE_CATEGORIES: { id: TencentVoiceCategory; labelKey: string }[] = [
  { id: 'premium', labelKey: 'Premium Voices' },
  { id: 'supernatural2', labelKey: 'Supernatural LLM 2.0' },
  { id: 'supernatural', labelKey: 'Supernatural LLM' },
  { id: 'llm', labelKey: 'LLM Voices' },
  { id: 'standard', labelKey: 'Standard Voices' },
];

export interface TencentListedVoice {
  name: string;
  displayName: string;
  scene: string;
  category: TencentVoiceCategory;
  label: string;
  lang: string;
  gender?: TTSVoice['gender'];
}

const makeTencentVoice = (
  name: string,
  displayName: string,
  scene: string,
  category: TencentVoiceCategory,
  lang: string,
  gender: TTSVoice['gender'],
): TencentListedVoice => ({
  name,
  displayName,
  scene,
  category,
  label: `${displayName} (${scene} · ${name})`,
  lang,
  gender,
});

// Official Tencent Cloud TextToVoice (`2019-08-23`) voice catalog.
// Placed with `101001` first because standard/premium voices are enabled by
// default on all Tencent Cloud accounts (so the Settings Test button works
// out of the box), followed by Supernatural LLM 2.0, Supernatural LLM, LLM,
// and Standard voices.
export const TENCENT_TTS_VOICES: TencentListedVoice[] = [
  // 精品音色 (Premium Voices)
  makeTencentVoice('101001', '智瑜', '情感女声', 'premium', 'zh-CN', 'female'),
  makeTencentVoice('101002', '智聆', '通用女声', 'premium', 'zh-CN', 'female'),
  makeTencentVoice('101003', '智美', '客服女声', 'premium', 'zh-CN', 'female'),
  makeTencentVoice('101004', '智云', '通用男声', 'premium', 'zh-CN', 'male'),
  makeTencentVoice('101005', '智莉', '通用女声', 'premium', 'zh-CN', 'female'),
  makeTencentVoice('101011', '智燕', '新闻女声', 'premium', 'zh-CN', 'female'),
  makeTencentVoice('101013', '智辉', '新闻男声', 'premium', 'zh-CN', 'male'),
  makeTencentVoice('101015', '智萌', '男童声', 'premium', 'zh-CN', 'male'),
  makeTencentVoice('101016', '智甜', '女童声', 'premium', 'zh-CN', 'female'),
  makeTencentVoice('101019', '智彤', '粤语女声', 'premium', 'zh-CN', 'female'),
  makeTencentVoice('101021', '智瑞', '新闻男声', 'premium', 'zh-CN', 'male'),
  makeTencentVoice('101026', '智希', '通用女声', 'premium', 'zh-CN', 'female'),
  makeTencentVoice('101027', '智梅', '通用女声', 'premium', 'zh-CN', 'female'),
  makeTencentVoice('101030', '智柯', '通用男声', 'premium', 'zh-CN', 'male'),
  makeTencentVoice('101040', '智川', '四川话女声', 'premium', 'zh-CN', 'female'),
  makeTencentVoice('101050', 'WeJack', '英文男声', 'premium', 'en-US', 'male'),
  makeTencentVoice('101051', 'WeRose', '英文女声', 'premium', 'en-US', 'female'),
  makeTencentVoice('101054', '智友', '通用男声', 'premium', 'zh-CN', 'male'),
  makeTencentVoice('101055', '智付', '通用女声', 'premium', 'zh-CN', 'female'),
  makeTencentVoice('301037', '爱小静', '对话女声', 'premium', 'zh-CN', 'female'),

  // 超自然大模型2.0音色 (Supernatural LLM 2.0)
  makeTencentVoice('402000', '云晓芙', '聊天女声', 'supernatural2', MULTILINGUAL_LANG, 'female'),
  makeTencentVoice(
    '402001',
    '云小团',
    '温柔甜美女声',
    'supernatural2',
    MULTILINGUAL_LANG,
    'female',
  ),
  makeTencentVoice('402002', '云大围', '磁性男声', 'supernatural2', MULTILINGUAL_LANG, 'male'),
  makeTencentVoice('403000', '云小朵', '特色女童声', 'supernatural2', MULTILINGUAL_LANG, 'female'),
  makeTencentVoice('403001', '云小和', '聊天女声', 'supernatural2', MULTILINGUAL_LANG, 'female'),
  makeTencentVoice('403002', '云小帅', '解说男声', 'supernatural2', MULTILINGUAL_LANG, 'male'),
  makeTencentVoice('403003', '云小天', '青春校园男声', 'supernatural2', MULTILINGUAL_LANG, 'male'),
  makeTencentVoice('403004', '云大川', '活力男老师', 'supernatural2', MULTILINGUAL_LANG, 'male'),
  makeTencentVoice('403005', '云雅琴', '沉稳女老师', 'supernatural2', MULTILINGUAL_LANG, 'female'),
  makeTencentVoice('403006', 'YunMia', '美音女助手', 'supernatural2', MULTILINGUAL_LANG, 'female'),
  makeTencentVoice('403007', 'YunLeo', '美音男助手', 'supernatural2', MULTILINGUAL_LANG, 'male'),
  makeTencentVoice('403008', '云小洋', '机灵男童', 'supernatural2', MULTILINGUAL_LANG, 'male'),
  makeTencentVoice('403009', '云嘉尔', '慵懒男声', 'supernatural2', MULTILINGUAL_LANG, 'male'),
  makeTencentVoice('403010', '云嘉和', '温和男声', 'supernatural2', MULTILINGUAL_LANG, 'male'),
  makeTencentVoice(
    '403011',
    '云嘉瑜',
    '情感解说女声',
    'supernatural2',
    MULTILINGUAL_LANG,
    'female',
  ),
  makeTencentVoice('403012', '云嘉辉', '激情解说男声', 'supernatural2', MULTILINGUAL_LANG, 'male'),
  makeTencentVoice('403013', '云小璇', '活力女青年', 'supernatural2', MULTILINGUAL_LANG, 'female'),
  makeTencentVoice('403014', '云佳洁', '轻熟姐姐', 'supernatural2', MULTILINGUAL_LANG, 'female'),
  makeTencentVoice('403015', '云大渊', '宽厚男声', 'supernatural2', MULTILINGUAL_LANG, 'male'),
  makeTencentVoice('403016', '云小驰', '活力男声', 'supernatural2', MULTILINGUAL_LANG, 'male'),
  makeTencentVoice('403017', '云嘉言', '干练女声', 'supernatural2', MULTILINGUAL_LANG, 'female'),
  makeTencentVoice('403018', '云佳宁', '柔和女声', 'supernatural2', MULTILINGUAL_LANG, 'female'),
  makeTencentVoice('403019', '云小柚', '俏皮女声', 'supernatural2', MULTILINGUAL_LANG, 'female'),
  makeTencentVoice('403020', '云小灵', '活泼女声', 'supernatural2', MULTILINGUAL_LANG, 'female'),
  makeTencentVoice('403021', '云大岩', '稳重男声', 'supernatural2', MULTILINGUAL_LANG, 'male'),
  makeTencentVoice('403022', '云小舟', '朝气男童', 'supernatural2', MULTILINGUAL_LANG, 'male'),
  makeTencentVoice(
    '404000',
    '云佳妍（广）',
    '广粤亲和女声',
    'supernatural2',
    MULTILINGUAL_LANG,
    'female',
  ),
  makeTencentVoice(
    '404001',
    '云阿仁（广）',
    '广粤男声',
    'supernatural2',
    MULTILINGUAL_LANG,
    'male',
  ),
  makeTencentVoice(
    '404002',
    '云佳妍（港）',
    '港粤亲和女声',
    'supernatural2',
    MULTILINGUAL_LANG,
    'female',
  ),
  makeTencentVoice('404003', '云阿锦', '川韵男声', 'supernatural2', MULTILINGUAL_LANG, 'male'),
  makeTencentVoice('404004', '云佳蓉', '川韵女声', 'supernatural2', MULTILINGUAL_LANG, 'female'),

  // 超自然大模型音色 (Supernatural LLM)
  makeTencentVoice('502001', '智小柔', '聊天女声', 'supernatural', MULTILINGUAL_LANG, 'female'),
  makeTencentVoice('502003', '智小敏', '聊天女声', 'supernatural', MULTILINGUAL_LANG, 'female'),
  makeTencentVoice('502004', '智小满', '营销女声', 'supernatural', MULTILINGUAL_LANG, 'female'),
  makeTencentVoice('502005', '智小解', '解说男声', 'supernatural', MULTILINGUAL_LANG, 'male'),
  makeTencentVoice('502006', '智小悟', '聊天男声', 'supernatural', MULTILINGUAL_LANG, 'male'),
  makeTencentVoice('502007', '智小虎', '聊天童声', 'supernatural', MULTILINGUAL_LANG, 'male'),
  makeTencentVoice('602003', '爱小悠', '聊天女声', 'supernatural', MULTILINGUAL_LANG, 'female'),

  // 大模型音色 (LLM Voices)
  makeTencentVoice('501000', '智斌', '阅读男声', 'llm', MULTILINGUAL_LANG, 'male'),
  makeTencentVoice('501001', '智兰', '资讯女声', 'llm', 'zh-CN', 'female'),
  makeTencentVoice('501002', '智菊', '阅读女声', 'llm', 'zh-CN', 'female'),
  makeTencentVoice('501003', '智宇', '阅读男声', 'llm', MULTILINGUAL_LANG, 'male'),
  makeTencentVoice('501004', '月华', '聊天女声', 'llm', MULTILINGUAL_LANG, 'female'),
  makeTencentVoice('501005', '飞镜', '聊天男声', 'llm', MULTILINGUAL_LANG, 'male'),
  makeTencentVoice('501006', '千嶂', '聊天男声', 'llm', MULTILINGUAL_LANG, 'male'),
  makeTencentVoice('501007', '浅草', '聊天男声', 'llm', MULTILINGUAL_LANG, 'male'),
  makeTencentVoice('501008', 'WeJames', '外语男声', 'llm', 'en-US', 'male'),
  makeTencentVoice('501009', 'WeWinny', '外语女声', 'llm', 'en-US', 'female'),
  makeTencentVoice('601000', '爱小溪', '聊天女声', 'llm', 'zh-CN', 'female'),
  makeTencentVoice('601001', '爱小洛', '阅读女声', 'llm', 'zh-CN', 'female'),
  makeTencentVoice('601002', '爱小辰', '聊天男声', 'llm', 'zh-CN', 'male'),
  makeTencentVoice('601003', '爱小荷', '阅读女声', 'llm', 'zh-CN', 'female'),
  makeTencentVoice('601004', '爱小树', '资讯男声', 'llm', 'zh-CN', 'male'),
  makeTencentVoice('601005', '爱小静', '聊天女声', 'llm', 'zh-CN', 'female'),
  makeTencentVoice('601006', '爱小耀', '阅读男声', 'llm', 'zh-CN', 'male'),
  makeTencentVoice('601007', '爱小叶', '聊天女声', 'llm', 'zh-CN', 'female'),
  makeTencentVoice('601008', '爱小豪', '聊天男声', 'llm', 'zh-CN', 'male'),
  makeTencentVoice('601009', '爱小芊', '聊天女声', 'llm', 'zh-CN', 'female'),
  makeTencentVoice('601010', '爱小娇', '聊天女声', 'llm', 'zh-CN', 'female'),
  makeTencentVoice('601011', '爱小川', '聊天男声', 'llm', 'zh-CN', 'male'),
  makeTencentVoice('601012', '爱小璟', '特色女声', 'llm', 'zh-CN', 'female'),
  makeTencentVoice('601013', '爱小伊', '阅读女声', 'llm', 'zh-CN', 'female'),
  makeTencentVoice('601014', '爱小简', '聊天男声', 'llm', 'zh-CN', 'male'),
  makeTencentVoice('601015', '爱小童', '男童声', 'llm', 'zh-CN', 'male'),

  // 基础音色 (Standard Voices)
  makeTencentVoice('1001', '智瑜', '基础女声', 'standard', 'zh-CN', 'female'),
  makeTencentVoice('1002', '智聆', '基础女声', 'standard', 'zh-CN', 'female'),
  makeTencentVoice('1003', '智美', '基础女声', 'standard', 'zh-CN', 'female'),
];

const BUILTIN_VOICE_BY_ID = new Map(TENCENT_TTS_VOICES.map((voice) => [voice.name, voice]));

export const parseSelectedTencentVoiceIds = (voices?: string): Set<string> => {
  const ids = new Set<string>();
  const rawEntries = voices
    ?.split(/[,，\n]/)
    .map((item) => item.trim())
    .filter(Boolean);
  if (!rawEntries?.length) return ids;
  for (const entry of rawEntries) {
    const match = entry.match(/^(\d+)(?:\s*[=:]\s*(.+))?$/);
    if (match) ids.add(match[1]!);
  }
  return ids;
};

// Toggle a VoiceType ID inside the comma-separated `voices` string while
// preserving any custom `id=label` entries or unknown VoiceType IDs.
export const toggleTencentVoiceId = (voices: string | undefined, voiceId: string): string => {
  const rawEntries = (voices ?? '')
    .split(/[,，\n]/)
    .map((item) => item.trim())
    .filter(Boolean);

  let found = false;
  const remaining: string[] = [];
  for (const entry of rawEntries) {
    const match = entry.match(/^(\d+)(?:\s*[=:]\s*(.+))?$/);
    if (match && match[1] === voiceId) {
      found = true;
      continue;
    }
    remaining.push(entry);
  }
  if (!found) {
    remaining.push(voiceId);
  }
  return remaining.join(', ');
};

export const addTencentVoiceIds = (voices: string | undefined, voiceIds: string[]): string => {
  const rawEntries = (voices ?? '')
    .split(/[,，\n]/)
    .map((item) => item.trim())
    .filter(Boolean);
  const existing = parseSelectedTencentVoiceIds(voices);
  const next = [...rawEntries];
  for (const id of voiceIds) {
    if (!existing.has(id)) {
      existing.add(id);
      next.push(id);
    }
  }
  return next.join(', ');
};

export const isTencentCloudService = (service: Pick<CustomTTSService, 'baseUrl'>): boolean => {
  try {
    return /^tts(?:\.[a-z0-9-]+)*\.tencentcloudapi\.com$/i.test(new URL(service.baseUrl).hostname);
  } catch {
    return false;
  }
};

export const tencentCloudEndpoint = (service: Pick<CustomTTSService, 'baseUrl'>): string =>
  `${new URL(service.baseUrl).origin}/`;

export const parseTencentCredentials = (
  apiKey?: string,
): { secretId: string; secretKey: string } => {
  const raw = apiKey ?? '';
  const sep = raw.indexOf(':');
  if (sep < 0) return { secretId: raw.trim(), secretKey: '' };
  return {
    secretId: raw.slice(0, sep).trim(),
    secretKey: raw.slice(sep + 1).trim(),
  };
};

export const formatTencentCredentials = (secretId: string, secretKey: string): string => {
  const id = secretId.trim();
  const key = secretKey.trim();
  if (!id && !key) return '';
  return `${id}:${key}`;
};

export const resolveTencentRegion = (model?: string): string | undefined => {
  const trimmed = model?.trim().toLowerCase() ?? '';
  if (!trimmed || trimmed === TENCENT_TTS_DEFAULT_MODEL) return undefined;
  return /^[a-z]{2}-[a-z0-9-]+$/.test(trimmed) ? trimmed : undefined;
};

// Accepts comma/newline-separated Tencent Cloud VoiceType IDs, with optional
// `id=label` or `id:label` display names (e.g. `101001, 501000=智斌`).
export const parseTencentVoices = (voices?: string): TencentListedVoice[] => {
  const rawEntries = voices
    ?.split(/[,，\n]/)
    .map((item) => item.trim())
    .filter(Boolean);
  if (!rawEntries?.length) return TENCENT_TTS_VOICES;

  const parsed: TencentListedVoice[] = [];
  for (const entry of rawEntries) {
    const match = entry.match(/^(\d+)(?:\s*[=:]\s*(.+))?$/);
    if (!match) continue;
    const id = match[1]!;
    const customLabel = match[2]?.trim();
    const builtin = BUILTIN_VOICE_BY_ID.get(id);
    if (builtin) {
      parsed.push({
        ...builtin,
        label: customLabel || builtin.label,
      });
    } else {
      parsed.push({
        name: id,
        displayName: customLabel || id,
        scene: '',
        category: 'standard',
        label: customLabel ? `${customLabel} (${id})` : id,
        lang: MULTILINGUAL_LANG,
      });
    }
  }
  return parsed.length ? parsed : TENCENT_TTS_VOICES;
};

const toHex = (buffer: ArrayBuffer): string =>
  Array.from(new Uint8Array(buffer))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');

const sha256Hex = async (message: string): Promise<string> => {
  const data = new TextEncoder().encode(message);
  return toHex(await globalThis.crypto.subtle.digest('SHA-256', data));
};

const hmacSha256Raw = async (key: BufferSource, message: string): Promise<ArrayBuffer> => {
  const cryptoKey = await globalThis.crypto.subtle.importKey(
    'raw',
    key,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  return globalThis.crypto.subtle.sign('HMAC', cryptoKey, new TextEncoder().encode(message));
};

export interface TencentSignParams {
  secretId: string;
  secretKey: string;
  host: string;
  payload: string;
  action?: string;
  service?: string;
  version?: string;
  region?: string;
  timestamp?: number;
}

// Compute TC3-HMAC-SHA256 request headers for Tencent Cloud API 3.0.
export const signTencentCloudRequest = async ({
  secretId,
  secretKey,
  host,
  payload,
  action = TENCENT_TTS_ACTION,
  service = TENCENT_TTS_SERVICE,
  version = TENCENT_TTS_VERSION,
  region,
  timestamp = Math.floor(Date.now() / 1000),
}: TencentSignParams): Promise<Record<string, string>> => {
  const contentType = 'application/json; charset=utf-8';
  const normalizedHost = host.toLowerCase();
  const normalizedAction = action.toLowerCase();
  const utcDate = new Date(timestamp * 1000).toISOString().slice(0, 10);

  const canonicalHeaders = `content-type:${contentType}\nhost:${normalizedHost}\nx-tc-action:${normalizedAction}\n`;
  const signedHeaders = 'content-type;host;x-tc-action';
  const hashedPayload = await sha256Hex(payload);

  const canonicalRequest = ['POST', '/', '', canonicalHeaders, signedHeaders, hashedPayload].join(
    '\n',
  );

  const algorithm = 'TC3-HMAC-SHA256';
  const credentialScope = `${utcDate}/${service}/tc3_request`;
  const hashedCanonicalRequest = await sha256Hex(canonicalRequest);
  const stringToSign = [algorithm, String(timestamp), credentialScope, hashedCanonicalRequest].join(
    '\n',
  );

  const encoder = new TextEncoder();
  const secretDate = await hmacSha256Raw(encoder.encode(`TC3${secretKey}`), utcDate);
  const secretService = await hmacSha256Raw(secretDate, service);
  const secretSigning = await hmacSha256Raw(secretService, 'tc3_request');
  const signature = toHex(await hmacSha256Raw(secretSigning, stringToSign));

  return {
    Authorization: `${algorithm} Credential=${secretId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
    'Content-Type': contentType,
    'X-TC-Action': action,
    'X-TC-Version': version,
    'X-TC-Timestamp': String(timestamp),
    ...(region ? { 'X-TC-Region': region } : {}),
  };
};

const charWeight = (ch: string): number => (ch.charCodeAt(0) <= 0x7f ? ASCII_CHAR_WEIGHT : 1);

const fitsTencentLimit = (text: string): boolean => {
  if (text.length > MAX_ASCII_CHARS) return false;
  let units = 0;
  for (const ch of text) {
    units += charWeight(ch);
    if (units > MAX_WEIGHTED_UNITS) return false;
  }
  return true;
};

// Split overly long sentences at natural clause/whitespace boundaries so
// Tencent Cloud's 150-Chinese / 500-ASCII per-request limit is never exceeded.
export const splitTencentText = (text: string): string[] => {
  const trimmed = text.trim();
  if (!trimmed || fitsTencentLimit(trimmed)) return trimmed ? [trimmed] : [];

  const chunks: string[] = [];
  const chars = Array.from(trimmed);
  let start = 0;

  while (start < chars.length) {
    let units = 0;
    let end = start;
    let lastSoftBreak = -1;
    let lastSpaceBreak = -1;

    while (end < chars.length && end - start < MAX_ASCII_CHARS) {
      const ch = chars[end]!;
      const nextUnits = units + charWeight(ch);
      if (nextUnits > MAX_WEIGHTED_UNITS) break;
      units = nextUnits;
      end++;
      if (/[。！？!?；;，,、：:\n]/.test(ch)) {
        lastSoftBreak = end;
      } else if (/\s/.test(ch)) {
        lastSpaceBreak = end;
      }
    }

    if (end < chars.length) {
      const minPreferred = start + Math.floor((end - start) * 0.4);
      if (lastSoftBreak >= minPreferred) {
        end = lastSoftBreak;
      } else if (lastSpaceBreak >= minPreferred) {
        end = lastSpaceBreak;
      }
    }

    // Always advance at least one character to guarantee termination.
    if (end <= start) end = start + 1;

    const part = chars.slice(start, end).join('').trim();
    if (part) chunks.push(part);
    start = end;
    while (start < chars.length && /\s/.test(chars[start]!)) start++;
  }

  return chunks;
};

const decodeBase64ToBytes = (base64: string): Uint8Array<ArrayBuffer> => {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
};

// Strip an ID3v2 header if present at the start of an MP3 chunk so raw MPEG
// frames can be concatenated cleanly across multi-chunk synthesis.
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

const parseWavInfo = (
  bytes: Uint8Array,
): { fmtChunk: Uint8Array; dataChunk: Uint8Array; durationMs: number } | null => {
  if (bytes.length < 44) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const fourCC = (at: number) => String.fromCharCode(...bytes.subarray(at, at + 4));
  if (fourCC(0) !== 'RIFF' || fourCC(8) !== 'WAVE') return null;

  let fmtChunk: Uint8Array | null = null;
  let dataChunk: Uint8Array | null = null;
  let byteRate = 0;

  for (let at = 12; at + 8 <= bytes.length; ) {
    const id = fourCC(at);
    const size = view.getUint32(at + 4, true);
    const start = at + 8;
    const end = Math.min(bytes.length, start + size);
    if (id === 'fmt ' && end - start >= 16) {
      fmtChunk = bytes.subarray(start, end);
      byteRate = view.getUint32(start + 8, true);
    } else if (id === 'data') {
      dataChunk = bytes.subarray(start, end);
    }
    at = start + size + (size & 1);
  }

  if (!fmtChunk || !dataChunk) return null;
  const durationMs = byteRate > 0 ? (dataChunk.length / byteRate) * 1000 : 0;
  return { fmtChunk, dataChunk, durationMs };
};

const concatWavChunks = (
  chunks: Uint8Array[],
): { audio: ArrayBuffer; chunkDurationsMs: number[] } => {
  const parsed = chunks.map(parseWavInfo);
  if (parsed.some((item) => !item)) {
    return { audio: concatMp3Chunks(chunks), chunkDurationsMs: [] };
  }
  const valid = parsed as NonNullable<(typeof parsed)[number]>[];
  const fmt = valid[0]!.fmtChunk;
  const fmtPad = fmt.length & 1;
  const dataTotal = valid.reduce((sum, item) => sum + item.dataChunk.length, 0);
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

  const dataHeaderAt = 20 + fmt.length + fmtPad;
  writeTag(dataHeaderAt, 'data');
  view.setUint32(dataHeaderAt + 4, dataTotal, true);

  let cursor = dataHeaderAt + 8;
  for (const item of valid) {
    out.set(item.dataChunk, cursor);
    cursor += item.dataChunk.length;
  }

  return {
    audio: out.buffer,
    chunkDurationsMs: valid.map((item) => item.durationMs),
  };
};

interface TencentSubtitle {
  Text?: string;
  BeginTime?: number;
  EndTime?: number;
  BeginIndex?: number;
  EndIndex?: number;
}

interface TencentTextToVoiceResponse {
  Response?: {
    Audio?: string;
    SessionId?: string;
    RequestId?: string;
    Subtitles?: TencentSubtitle[] | null;
    Error?: {
      Code?: string;
      Message?: string;
    };
  };
}

const mapSubtitles = (
  subtitles: TencentSubtitle[] | null | undefined,
  offsetMs = 0,
): TTSWordBoundary[] => {
  if (!Array.isArray(subtitles) || subtitles.length === 0) return [];
  const boundaries: TTSWordBoundary[] = [];
  for (const sub of subtitles) {
    const text = typeof sub.Text === 'string' ? sub.Text : '';
    if (!text) continue;
    const begin = typeof sub.BeginTime === 'number' ? sub.BeginTime : 0;
    const end = typeof sub.EndTime === 'number' ? sub.EndTime : begin;
    boundaries.push({
      text,
      offset: Math.round((offsetMs + begin) * TICKS_PER_MS),
      duration: Math.max(0, Math.round((end - begin) * TICKS_PER_MS)),
    });
  }
  return boundaries;
};

const isSubtitleUnsupportedError = (code: string, message: string): boolean => {
  const combined = `${code} ${message}`.toLowerCase();
  return (
    combined.includes('subtitle') ||
    code === 'InvalidParameterValue.EnableSubtitle' ||
    (code.startsWith('UnsupportedOperation') && combined.includes('timestamp'))
  );
};

const classifyTencentError = (serviceName: string, code: string, message: string): Error => {
  const full = `${serviceName}: ${code}${message ? ` - ${message}` : ''}`;
  // Signature expiration can happen after sleep/clock drift; allow retry.
  if (code === 'AuthFailure.SignatureExpire') return new Error(full);
  if (
    code.startsWith('AuthFailure') ||
    code.startsWith('UnauthorizedOperation') ||
    code === 'UnsupportedRegion' ||
    code === 'ResourceInsufficient' ||
    code === 'FailedOperation.NoFreeAmount' ||
    code === 'UnsupportedOperation.AccountArrears' ||
    code === 'UnsupportedOperation.NoFreeAccount' ||
    code === 'UnsupportedOperation.PkgExhausted'
  ) {
    return new SpeechSynthesisFatalError(full);
  }
  if (
    code.startsWith('LimitExceeded') ||
    code.startsWith('RequestLimitExceeded') ||
    code.startsWith('InternalError') ||
    code === 'ServiceUnavailable' ||
    code === 'FailedOperation.StatusFailed'
  ) {
    return new Error(full);
  }
  return new SpeechSynthesisPermanentError(full);
};

// Track voice types that rejected `EnableSubtitle: true` so we only fall back
// once per voice per session.
const subtitleUnsupportedVoices = new Set<number>();

export const resetTencentSubtitleCache = () => {
  subtitleUnsupportedVoices.clear();
};

const abortError = () => new DOMException('Aborted', 'AbortError');

const randomSessionId = (): string =>
  typeof globalThis.crypto?.randomUUID === 'function'
    ? globalThis.crypto.randomUUID()
    : `readest-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

export const synthesizeTencentCloud = async (
  service: CustomTTSService,
  voice: string,
  req: SpeechSynthesisRequest,
  signal: AbortSignal,
): Promise<SpeechSynthesisResult> => {
  const { secretId, secretKey } = parseTencentCredentials(service.apiKey);
  if (!secretId || !secretKey) {
    throw new SpeechSynthesisFatalError(
      `${service.name}: Tencent Cloud SecretId and SecretKey are required`,
    );
  }

  const voiceType = Number.parseInt(voice, 10);
  if (!Number.isInteger(voiceType)) {
    throw new SpeechSynthesisPermanentError(
      `${service.name}: Invalid Tencent Cloud VoiceType "${voice}"`,
    );
  }

  const chunks = splitTencentText(req.text);
  if (chunks.length === 0) {
    throw new SpeechSynthesisPermanentError(`${service.name}: Empty text`);
  }

  const url = tencentCloudEndpoint(service);
  const host = new URL(url).host;
  const region = resolveTencentRegion(service.model);
  const codec = service.responseFormat === 'wav' ? 'wav' : 'mp3';
  const primaryLanguage = normalizedLangCode(req.lang) === 'en' ? 2 : 1;

  const requestChunk = async (
    chunkText: string,
    enableSubtitle: boolean,
  ): Promise<{ bytes: Uint8Array<ArrayBuffer>; subtitles: TencentSubtitle[] }> => {
    if (signal.aborted) throw abortError();
    const payload = JSON.stringify({
      Text: chunkText,
      SessionId: randomSessionId(),
      Volume: 0,
      Speed: 0,
      ProjectId: 0,
      ModelType: 1,
      VoiceType: voiceType,
      PrimaryLanguage: primaryLanguage,
      SampleRate: TENCENT_TTS_SAMPLE_RATE,
      Codec: codec,
      EnableSubtitle: enableSubtitle,
    });
    const headers = await signTencentCloudRequest({
      secretId,
      secretKey,
      host,
      payload,
      region,
    });
    if (signal.aborted) throw abortError();

    // Follow the caller's signal only while the request is in flight: tauriFetch
    // rejects unhandled when a finished request is aborted.
    const controller = new AbortController();
    const onAbort = () => controller.abort();
    signal.addEventListener('abort', onAbort, { once: true });
    try {
      const res = await getAIFetch()(url, {
        method: 'POST',
        headers,
        body: payload,
        signal: controller.signal,
      });
      if (!res.ok) {
        const detail = (await res.text().catch(() => '')).slice(0, 300);
        const message = `${service.name}: HTTP ${res.status}${detail ? ` ${detail}` : ''}`;
        if (res.status === 401 || res.status === 403 || res.status === 404) {
          throw new SpeechSynthesisFatalError(message);
        }
        if (res.status < 500 && res.status !== 408 && res.status !== 429) {
          throw new SpeechSynthesisPermanentError(message);
        }
        throw new Error(message);
      }

      const json = (await res.json()) as TencentTextToVoiceResponse;
      const err = json.Response?.Error;
      if (err) {
        const code = err.Code || 'UnknownError';
        const message = err.Message || '';
        if (enableSubtitle && isSubtitleUnsupportedError(code, message)) {
          subtitleUnsupportedVoices.add(voiceType);
          return requestChunk(chunkText, false);
        }
        throw classifyTencentError(service.name, code, message);
      }

      const base64Audio = json.Response?.Audio;
      if (!base64Audio) {
        throw new Error(`${service.name}: Tencent Cloud returned no audio data`);
      }

      return {
        bytes: decodeBase64ToBytes(base64Audio),
        subtitles: json.Response?.Subtitles ?? [],
      };
    } finally {
      signal.removeEventListener('abort', onAbort);
    }
  };

  const results: { bytes: Uint8Array<ArrayBuffer>; subtitles: TencentSubtitle[] }[] = [];
  for (const chunk of chunks) {
    const useSubtitle = !subtitleUnsupportedVoices.has(voiceType);
    results.push(await requestChunk(chunk, useSubtitle));
  }

  if (results.length === 1) {
    const single = results[0]!;
    return {
      audio: single.bytes.buffer,
      boundaries: mapSubtitles(single.subtitles),
    };
  }

  if (codec === 'wav') {
    const { audio, chunkDurationsMs } = concatWavChunks(results.map((item) => item.bytes));
    let elapsedMs = 0;
    const boundaries =
      chunkDurationsMs.length === results.length
        ? results.flatMap((item, i) => {
            const mapped = mapSubtitles(item.subtitles, elapsedMs);
            elapsedMs += chunkDurationsMs[i]!;
            return mapped;
          })
        : [];
    return { audio, boundaries };
  }

  return {
    audio: concatMp3Chunks(results.map((item) => item.bytes)),
    boundaries: [],
  };
};
