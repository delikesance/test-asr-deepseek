import 'dotenv/config';
import { serve } from '@hono/node-server';
import { existsSync } from 'node:fs';
import { createApp } from './app.js';

const port = Number(process.env.PORT || 3001);
const serveClient = existsSync('dist/client/index.html');
const apiKeyConfigured = Boolean(process.env.DEEPSEEK_API_KEY?.trim());

const app = createApp({ serveClient });

serve(
  {
    fetch: app.fetch,
    port,
  },
  (info) => {
    console.log(
      `[deepseek-asr] Serveur démarré sur http://localhost:${info.port} (clé API configurée: ${apiKeyConfigured ? 'oui' : 'non'}, client statique: ${serveClient ? 'oui' : 'non'})`,
    );
  },
);
