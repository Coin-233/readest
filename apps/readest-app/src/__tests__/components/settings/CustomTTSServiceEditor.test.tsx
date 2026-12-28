// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

const { fetchMock } = vi.hoisted(() => ({ fetchMock: vi.fn() }));
vi.mock('@/services/ai/utils/httpFetch', () => ({ getAIFetch: () => fetchMock }));

const store = vi.hoisted(() => ({
  updateService: vi.fn(),
  addService: vi.fn(),
  saveCustomTTSServices: vi.fn(),
}));
vi.mock('@/store/customTTSStore', () => ({
  useCustomTTSStore: { getState: () => store },
}));
vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (s: string) => s,
}));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ envConfig: {} }) }));

import CustomTTSServiceEditor from '@/components/settings/CustomTTSServiceEditor';
import type { CustomTTSService } from '@/types/customTTS';

const service: CustomTTSService = {
  id: 's1',
  name: 'OpenAI',
  baseUrl: 'https://api.openai.com/v1',
  apiKey: 'sk-old',
  model: 'tts-1',
  addedAt: 1,
  updatedAt: 1,
};

afterEach(cleanup);

describe('CustomTTSServiceEditor', () => {
  it('saves a cleared API key as empty, so other devices drop it too', () => {
    render(<CustomTTSServiceEditor service={service} onBack={vi.fn()} />);
    fireEvent.change(screen.getByLabelText('API Key'), { target: { value: '' } });
    fireEvent.click(screen.getByText('Save'));
    expect(store.updateService).toHaveBeenCalledWith('s1', expect.objectContaining({ apiKey: '' }));
  });

  it('saves MP3 and cleared voices explicitly, so other devices change too', () => {
    render(
      <CustomTTSServiceEditor
        service={{ ...service, responseFormat: 'wav', voices: 'Kore' }}
        onBack={vi.fn()}
      />,
    );
    fireEvent.change(screen.getByLabelText('Format'), { target: { value: 'mp3' } });
    fireEvent.change(screen.getByLabelText('Voices'), { target: { value: '' } });
    fireEvent.click(screen.getByText('Save'));
    expect(store.updateService).toHaveBeenCalledWith(
      's1',
      expect.objectContaining({ responseFormat: 'mp3', voices: '' }),
    );
  });

  it('offers no format for MiMo, which always answers in MP3', () => {
    const mimo = { ...service, baseUrl: 'https://api.xiaomimimo.com', model: 'mimo-v2.5-tts' };
    render(<CustomTTSServiceEditor service={mimo} onBack={vi.fn()} />);
    expect(screen.queryByLabelText('Format')).toBeNull();
  });

  it('offers no format or instructions for Fish Audio, which takes neither', () => {
    const fish = { ...service, baseUrl: 'https://api.fish.audio/compat/v1', model: 's2.1-pro' };
    render(<CustomTTSServiceEditor service={fish} onBack={vi.fn()} />);
    expect(screen.queryByLabelText('Format')).toBeNull();
    expect(screen.queryByLabelText('Instructions')).toBeNull();
  });

  it('offers no format or instructions for ElevenLabs, which takes neither', () => {
    const eleven = {
      ...service,
      baseUrl: 'https://api.elevenlabs.io/v1',
      model: 'eleven_multilingual_v2',
    };
    render(<CustomTTSServiceEditor service={eleven} onBack={vi.fn()} />);
    expect(screen.queryByLabelText('Format')).toBeNull();
    expect(screen.queryByLabelText('Instructions')).toBeNull();
  });

  it('names the URL it tried when the test fails', async () => {
    fetchMock.mockImplementation(async () => new Response('Not found', { status: 404 }));
    render(<CustomTTSServiceEditor service={service} onBack={vi.fn()} />);
    fireEvent.click(screen.getByText('Test'));
    expect((await screen.findByText(/HTTP 404/)).textContent).toContain(
      'https://api.openai.com/v1/audio/speech',
    );
  });

  it('names the MiMo chat completions URL when its test fails', async () => {
    fetchMock.mockImplementation(async () => new Response('Not found', { status: 404 }));
    const mimo = { ...service, baseUrl: 'https://api.xiaomimimo.com', model: 'mimo-v2.5-tts' };
    render(<CustomTTSServiceEditor service={mimo} onBack={vi.fn()} />);
    fireEvent.click(screen.getByText('Test'));
    expect((await screen.findByText(/HTTP 404/)).textContent).toContain(
      'https://api.xiaomimimo.com/v1/chat/completions',
    );
  });

  it('names the Fish Audio timestamped URL when its test fails', async () => {
    fetchMock.mockImplementation(async () => new Response('Not found', { status: 404 }));
    const fish = { ...service, baseUrl: 'https://api.fish.audio/compat/v1', model: 's2.1-pro' };
    render(<CustomTTSServiceEditor service={fish} onBack={vi.fn()} />);
    fireEvent.click(screen.getByText('Test'));
    expect((await screen.findByText(/HTTP 404/)).textContent).toContain(
      'https://api.fish.audio/v1/tts/stream/with-timestamp',
    );
  });

  it('names the ElevenLabs timestamped URL when its test fails', async () => {
    fetchMock.mockImplementation(async () => new Response('Not found', { status: 404 }));
    const eleven = {
      ...service,
      baseUrl: 'https://api.elevenlabs.io/v1',
      model: 'eleven_multilingual_v2',
    };
    render(<CustomTTSServiceEditor service={eleven} onBack={vi.fn()} />);
    fireEvent.click(screen.getByText('Test'));
    expect((await screen.findByText(/HTTP 404/)).textContent).toContain(
      'https://api.elevenlabs.io/v1/text-to-speech/{voice_id}/with-timestamps',
    );
  });

  it('switches to Tencent Cloud TTS fields and stores SecretId:SecretKey in apiKey', () => {
    render(<CustomTTSServiceEditor onBack={vi.fn()} />);
    fireEvent.change(screen.getByLabelText('Service Type'), { target: { value: 'tencent' } });
    expect(screen.queryByLabelText('API Key')).toBeNull();
    expect(screen.queryByLabelText('Instructions')).toBeNull();
    expect(screen.getByLabelText('SecretId')).toBeTruthy();
    expect(screen.getByLabelText('SecretKey')).toBeTruthy();
    expect(screen.getByLabelText('Region')).toBeTruthy();

    fireEvent.change(screen.getByLabelText('SecretId'), { target: { value: 'AKID123' } });
    fireEvent.change(screen.getByLabelText('SecretKey'), { target: { value: 'SEC456' } });
    fireEvent.change(screen.getByLabelText('Region'), { target: { value: 'ap-guangzhou' } });
    fireEvent.click(screen.getByText('Save'));

    expect(store.addService).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'Tencent Cloud TTS',
        baseUrl: 'https://tts.tencentcloudapi.com',
        apiKey: 'AKID123:SEC456',
        model: 'ap-guangzhou',
        responseFormat: 'mp3',
      }),
    );
  });

  it('names the Tencent Cloud endpoint when its test fails', async () => {
    fetchMock.mockImplementation(async () => new Response('Forbidden', { status: 403 }));
    const tencent: CustomTTSService = {
      ...service,
      name: 'Tencent Cloud TTS',
      baseUrl: 'https://tts.tencentcloudapi.com',
      apiKey: 'AKID123:SEC456',
      model: 'default',
    };
    render(<CustomTTSServiceEditor service={tencent} onBack={vi.fn()} />);
    fireEvent.click(screen.getByText('Test'));
    expect((await screen.findByText(/HTTP 403/)).textContent).toContain(
      'https://tts.tencentcloudapi.com/',
    );
  });

  it('lets users filter and pick Tencent Cloud voices visually and syncs with the Voices input', () => {
    render(<CustomTTSServiceEditor onBack={vi.fn()} />);
    fireEvent.change(screen.getByLabelText('Service Type'), { target: { value: 'tencent' } });

    // Filter by category and search query
    fireEvent.click(screen.getByRole('tab', { name: /Supernatural LLM 2\.0/ }));
    fireEvent.change(screen.getByLabelText('Search voices'), { target: { value: '云晓芙' } });

    const voiceCheckbox = screen.getByRole('checkbox', { name: /云晓芙/ });
    expect(voiceCheckbox.getAttribute('aria-checked')).toBe('false');

    fireEvent.click(voiceCheckbox);
    expect(voiceCheckbox.getAttribute('aria-checked')).toBe('true');
    expect((screen.getByLabelText('Voices') as HTMLInputElement).value).toBe('402000');

    // Selecting another voice appends its VoiceType ID
    fireEvent.change(screen.getByLabelText('Search voices'), { target: { value: '402001' } });
    fireEvent.click(screen.getByRole('checkbox', { name: /云小团/ }));
    expect((screen.getByLabelText('Voices') as HTMLInputElement).value).toBe('402000, 402001');

    // Clearing selection resets back to empty (all built-in voices)
    fireEvent.click(screen.getByRole('button', { name: 'Clear Selection' }));
    expect((screen.getByLabelText('Voices') as HTMLInputElement).value).toBe('');
  });

  it('switches to Alibaba Cloud DashScope fields and hides Format for Qwen-TTS', async () => {
    render(<CustomTTSServiceEditor onBack={vi.fn()} />);
    fireEvent.change(screen.getByLabelText('Service Type'), {
      target: { value: 'aliyun-dashscope' },
    });
    expect(screen.getByLabelText('API Key')).toBeTruthy();
    expect(screen.getByLabelText('Model')).toBeTruthy();
    expect(screen.getByLabelText('Instructions')).toBeTruthy();
    expect(screen.queryByLabelText('Format')).toBeNull();

    fireEvent.change(screen.getByLabelText('API Key'), { target: { value: 'sk-dash' } });
    fireEvent.click(screen.getByText('Save'));
    expect(store.addService).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'Alibaba Cloud DashScope',
        baseUrl: 'https://dashscope.aliyuncs.com',
        apiKey: 'sk-dash',
        model: 'qwen3-tts-flash',
      }),
    );
  });

  it('switches to Alibaba Cloud NLS fields and stores AppKey + AccessKeyId:AccessKeySecret', () => {
    render(<CustomTTSServiceEditor onBack={vi.fn()} />);
    fireEvent.change(screen.getByLabelText('Service Type'), {
      target: { value: 'aliyun-nls' },
    });
    expect(screen.queryByLabelText('API Key')).toBeNull();
    expect(screen.queryByLabelText('Instructions')).toBeNull();
    expect(screen.getByLabelText('AppKey')).toBeTruthy();
    expect(screen.getByLabelText('AccessKey ID')).toBeTruthy();
    expect(screen.getByLabelText('AccessKey Secret')).toBeTruthy();

    fireEvent.change(screen.getByLabelText('AppKey'), { target: { value: 'my-appkey' } });
    fireEvent.change(screen.getByLabelText('AccessKey ID'), { target: { value: 'LTAI123' } });
    fireEvent.change(screen.getByLabelText('AccessKey Secret'), { target: { value: 'SEC456' } });
    fireEvent.click(screen.getByText('Save'));

    expect(store.addService).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'Alibaba Cloud NLS',
        baseUrl: 'https://nls-gateway-cn-shanghai.aliyuncs.com',
        apiKey: 'LTAI123:SEC456',
        model: 'my-appkey',
        responseFormat: 'mp3',
      }),
    );
  });
});
