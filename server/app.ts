import { Hono } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { serveStatic } from '@hono/node-server/serve-static';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { MAX_AUDIO_BYTES, type HealthResponse } from '../shared/types.js';
import { detectSupportedAudioFormat, transcribeWithDeepSeek } from './deepseekAsr.js';

export interface AppOptions {
  apiKey?: string;
  fetchImpl?: typeof fetch;
  serveClient?: boolean;
}

export function createApp(options: AppOptions = {}): Hono {
  const app = new Hono();
  const configuredKey = (options.apiKey ?? process.env.DEEPSEEK_API_KEY ?? '').trim();

  app.get('/api/health', (c) => {
    const body: HealthResponse = {
      ok: true,
      apiKeyConfigured: configuredKey.length > 0,
    };
    return c.json(body, 200);
  });

  app.post('/api/asr', async (c) => {
    if (!configuredKey) {
      return c.json(
        {
          error: 'Clé API DeepSeek manquante côté serveur (.env).',
          code: 'missing_api_key',
          status: 503,
        },
        503,
      );
    }

    let formData: FormData;
    try {
      formData = await c.req.formData();
    } catch {
      return c.json(
        {
          error: 'Corps de requête multipart/form-data invalide.',
          code: 'invalid_multipart',
          status: 400,
        },
        400,
      );
    }

    const entry = formData.get('file');
    if (typeof entry === 'string' || !entry || entry.size <= 0) {
      return c.json(
        {
          error: "Aucun fichier audio non vide trouvé dans le champ 'file'.",
          code: 'missing_file',
          status: 400,
        },
        400,
      );
    }

    if (entry.size > MAX_AUDIO_BYTES) {
      return c.json(
        {
          error: 'Le fichier audio dépasse la limite de 8 Mio.',
          code: 'file_too_large',
          status: 413,
        },
        413,
      );
    }

    const headerBytes = new Uint8Array(await entry.slice(0, 16).arrayBuffer());
    if (detectSupportedAudioFormat(headerBytes) === null) {
      return c.json(
        {
          error: 'Format audio non supporté. Envoyez un fichier WAV PCM 16-bit ou Ogg Opus.',
          code: 'unsupported_audio_format',
          status: 400,
        },
        400,
      );
    }

    const result = await transcribeWithDeepSeek(entry, configuredKey, options.fetchImpl);
    if (!result.ok) {
      return c.json(result.error, result.error.status as ContentfulStatusCode);
    }

    return c.json(result.data, 200);
  });

  if (options.serveClient) {
    app.use('/*', serveStatic({ root: './dist/client' }));
    app.get('*', async (c) => {
      if (c.req.path.startsWith('/api/')) {
        return c.json({ error: 'Route introuvable.', code: 'not_found', status: 404 }, 404);
      }
      const html = await readFile(resolve('dist/client/index.html'), 'utf-8');
      return c.html(html);
    });
  }

  return app;
}
