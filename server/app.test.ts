import { describe, expect, it } from 'vitest';
import { MAX_AUDIO_BYTES } from '../shared/types.js';
import { createApp } from './app.js';

function makeMinimalWavFile(name = 'speech.wav'): File {
  const bytes = new Uint8Array(44);
  // "RIFF" ... "WAVEfmt " ... "data"
  bytes.set([0x52, 0x49, 0x46, 0x46], 0);
  bytes.set([0x57, 0x41, 0x56, 0x45], 8);
  return new File([bytes], name, { type: 'audio/wav' });
}

function makeMinimalOggFile(name = 'speech.ogg'): File {
  const bytes = new Uint8Array(16);
  bytes.set([0x4f, 0x67, 0x67, 0x53], 0); // OggS
  return new File([bytes], name, { type: 'audio/ogg' });
}

describe('ASR Proxy App', () => {
  it('GET /api/health reports whether API key is configured without leaking it', async () => {
    const appNoKey = createApp({ apiKey: '' });
    const res1 = await appNoKey.request('/api/health');
    expect(res1.status).toBe(200);
    expect(await res1.json()).toEqual({ ok: true, apiKeyConfigured: false });

    const secret = 'sk-secret-unit-test-value';
    const appWithKey = createApp({ apiKey: secret });
    const res2 = await appWithKey.request('/api/health');
    expect(res2.status).toBe(200);
    const text2 = await res2.text();
    expect(JSON.parse(text2)).toEqual({ ok: true, apiKeyConfigured: true });
    expect(text2).not.toContain(secret);
  });

  it('POST /api/asr returns 503 when DEEPSEEK_API_KEY is missing', async () => {
    const app = createApp({ apiKey: '' });
    const form = new FormData();
    form.append('file', makeMinimalWavFile());

    const res = await app.request('/api/asr', { method: 'POST', body: form });
    expect(res.status).toBe(503);
    const body = (await res.json()) as { code: string };
    expect(body.code).toBe('missing_api_key');
  });

  it('POST /api/asr returns 400 when file field is missing', async () => {
    const app = createApp({ apiKey: 'test-key' });
    const res = await app.request('/api/asr', { method: 'POST', body: new FormData() });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { code: string };
    expect(body.code).toBe('missing_file');
  });

  it('POST /api/asr returns 400 for non-WAV/non-Ogg files', async () => {
    const app = createApp({ apiKey: 'test-key' });
    const form = new FormData();
    form.append('file', new File(['not audio'], 'bad.webm', { type: 'audio/webm' }));

    const res = await app.request('/api/asr', { method: 'POST', body: form });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { code: string };
    expect(body.code).toBe('unsupported_audio_format');
  });

  it('POST /api/asr returns 413 when file exceeds 8 MiB', async () => {
    const app = createApp({ apiKey: 'test-key' });
    const oversized = new Uint8Array(MAX_AUDIO_BYTES + 1);
    oversized.set([0x52, 0x49, 0x46, 0x46], 0);
    oversized.set([0x57, 0x41, 0x56, 0x45], 8);
    const form = new FormData();
    form.append('file', new File([oversized], 'huge.wav', { type: 'audio/wav' }));

    const res = await app.request('/api/asr', { method: 'POST', body: form });
    expect(res.status).toBe(413);
    const body = (await res.json()) as { code: string };
    expect(body.code).toBe('file_too_large');
  });

  it('POST /api/asr forwards WAV file to DeepSeek and returns transcript', async () => {
    let capturedUrl = '';
    let capturedMethod = '';
    let capturedAuth = '';
    let capturedFile: FormDataEntryValue | null = null;

    const mockFetch: typeof fetch = async (input, init) => {
      capturedUrl = String(input);
      capturedMethod = init?.method ?? 'GET';
      const headers = new Headers(init?.headers);
      capturedAuth = headers.get('Authorization') ?? '';
      if (init?.body instanceof FormData) {
        capturedFile = init.body.get('file');
      }
      return new Response(
        JSON.stringify({
          request_id: 'req-123',
          text: 'Bonjour le monde',
          duration_ms: 1450,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    };

    const app = createApp({ apiKey: 'test-key', fetchImpl: mockFetch });
    const form = new FormData();
    form.append('file', makeMinimalWavFile());

    const res = await app.request('/api/asr', { method: 'POST', body: form });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      request_id: 'req-123',
      text: 'Bonjour le monde',
      duration_ms: 1450,
    });
    expect(capturedUrl).toBe('https://api.deepseek.com/v1/tools/asr');
    expect(capturedMethod).toBe('POST');
    expect(capturedAuth).toBe('Bearer test-key');
    expect(capturedFile).toBeInstanceOf(File);
  });

  it('POST /api/asr accepts OggS files', async () => {
    const mockFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({ request_id: 'req-ogg', text: 'Test Ogg', duration_ms: 800 }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );

    const app = createApp({ apiKey: 'test-key', fetchImpl: mockFetch });
    const form = new FormData();
    form.append('file', makeMinimalOggFile());

    const res = await app.request('/api/asr', { method: 'POST', body: form });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      request_id: 'req-ogg',
      text: 'Test Ogg',
      duration_ms: 800,
    });
  });

  it.each([
    [401, 'auth_failed'],
    [402, 'insufficient_balance'],
    [429, 'rate_limited'],
    [503, 'service_overloaded'],
  ])('POST /api/asr maps upstream status %i to code %s without leaking key', async (status, code) => {
    const secret = 'sk-never-leak-this';
    const mockFetch: typeof fetch = async () =>
      new Response(JSON.stringify({ error: { message: 'upstream failure' } }), { status });

    const app = createApp({ apiKey: secret, fetchImpl: mockFetch });
    const form = new FormData();
    form.append('file', makeMinimalWavFile());

    const res = await app.request('/api/asr', { method: 'POST', body: form });
    expect(res.status).toBe(status);
    const bodyText = await res.text();
    expect(bodyText).not.toContain(secret);
    const parsed = JSON.parse(bodyText) as { code: string; status: number };
    expect(parsed.code).toBe(code);
    expect(parsed.status).toBe(status);
  });
});
