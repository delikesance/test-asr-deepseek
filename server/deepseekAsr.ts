import type { AsrErrorResponse, AsrSuccessResponse } from '../shared/types.js';

export const DEEPSEEK_ASR_URL = 'https://api.deepseek.com/v1/tools/asr';
const UPLOAD_TIMEOUT_MS = 120_000;

export type SupportedAudioFormat = 'wav' | 'ogg';

/**
 * Inspects the leading magic bytes of an audio file to verify WAV (RIFF/WAVE) or Ogg (OggS).
 */
export function detectSupportedAudioFormat(bytes: Uint8Array): SupportedAudioFormat | null {
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 && // R
    bytes[1] === 0x49 && // I
    bytes[2] === 0x46 && // F
    bytes[3] === 0x46 && // F
    bytes[8] === 0x57 && // W
    bytes[9] === 0x41 && // A
    bytes[10] === 0x56 && // V
    bytes[11] === 0x45 // E
  ) {
    return 'wav';
  }

  if (
    bytes.length >= 4 &&
    bytes[0] === 0x4f && // O
    bytes[1] === 0x67 && // g
    bytes[2] === 0x67 && // g
    bytes[3] === 0x53 // S
  ) {
    return 'ogg';
  }

  return null;
}

/**
 * Maps DeepSeek HTTP status codes to clear French user-facing errors and stable codes.
 */
export function mapDeepSeekError(status: number, upstreamMessage?: string): AsrErrorResponse {
  const detail = upstreamMessage?.trim();

  switch (status) {
    case 400:
      return {
        error: detail
          ? `Requête invalide envoyée à DeepSeek : ${detail}`
          : 'Requête audio invalide (format WAV PCM 16-bit ou Ogg Opus requis).',
        code: 'invalid_format',
        status: 400,
      };
    case 401:
      return {
        error: 'Authentification DeepSeek refusée : vérifiez DEEPSEEK_API_KEY dans .env.',
        code: 'auth_failed',
        status: 401,
      };
    case 402:
      return {
        error: 'Solde DeepSeek insuffisant pour effectuer la transcription.',
        code: 'insufficient_balance',
        status: 402,
      };
    case 408:
      return {
        error: "Délai d'envoi dépassé vers DeepSeek. Vérifiez votre connexion et réessayez.",
        code: 'request_timeout',
        status: 408,
      };
    case 413:
      return {
        error: 'Le fichier audio dépasse la limite maximale de 8 Mio.',
        code: 'file_too_large',
        status: 413,
      };
    case 422:
      return {
        error: detail
          ? `Paramètres audio invalides : ${detail}`
          : 'Paramètres audio invalides (durée max 120 s, WAV PCM 16-bit ou Ogg Opus).',
        code: 'invalid_parameters',
        status: 422,
      };
    case 429:
      return {
        error: 'Limite de requêtes DeepSeek atteinte. Patientez quelques instants avant de réessayer.',
        code: 'rate_limited',
        status: 429,
      };
    case 500:
      return {
        error: 'Erreur interne du serveur DeepSeek. Réessayez dans un instant.',
        code: 'server_error',
        status: 500,
      };
    case 503:
      return {
        error: 'Service DeepSeek temporairement surchargé. Réessayez dans quelques secondes.',
        code: 'service_overloaded',
        status: 503,
      };
    case 504:
      return {
        error: 'Délai dépassé côté passerelle DeepSeek. Réessayez avec un audio plus court.',
        code: 'gateway_timeout',
        status: 504,
      };
    default:
      return {
        error: detail
          ? `Erreur DeepSeek (${status}) : ${detail}`
          : `Erreur inattendue de l'API DeepSeek (statut ${status}).`,
        code: 'upstream_error',
        status: status >= 400 && status < 600 ? status : 502,
      };
  }
}

function extractUpstreamErrorMessage(payload: unknown): string | undefined {
  if (!payload || typeof payload !== 'object') {
    return undefined;
  }

  const record = payload as Record<string, unknown>;
  if (typeof record.message === 'string' && record.message.trim()) {
    return record.message;
  }
  if (record.error && typeof record.error === 'object') {
    const nested = record.error as Record<string, unknown>;
    if (typeof nested.message === 'string' && nested.message.trim()) {
      return nested.message;
    }
  }
  if (typeof record.error === 'string' && record.error.trim()) {
    return record.error;
  }

  return undefined;
}

export async function transcribeWithDeepSeek(
  file: File,
  apiKey: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: true; data: AsrSuccessResponse } | { ok: false; error: AsrErrorResponse }> {
  const form = new FormData();
  form.append('file', file, file.name || 'recording.wav');

  let response: Response;
  try {
    response = await fetchImpl(DEEPSEEK_ASR_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
      },
      body: form,
      signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
    });
  } catch (err) {
    const isTimeout =
      err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
    return {
      ok: false,
      error: isTimeout
        ? mapDeepSeekError(504)
        : {
            error: "Impossible de joindre l'API DeepSeek. Vérifiez la connexion réseau du serveur.",
            code: 'upstream_unreachable',
            status: 502,
          },
    };
  }

  const rawText = await response.text();
  let parsed: unknown = null;
  if (rawText.trim()) {
    try {
      parsed = JSON.parse(rawText);
    } catch {
      parsed = null;
    }
  }

  if (!response.ok) {
    const upstreamMsg = extractUpstreamErrorMessage(parsed) ?? (rawText.trim() || undefined);
    return {
      ok: false,
      error: mapDeepSeekError(response.status, upstreamMsg),
    };
  }

  if (!parsed || typeof parsed !== 'object') {
    return {
      ok: false,
      error: {
        error: "Réponse invalide reçue de l'API DeepSeek.",
        code: 'invalid_upstream_response',
        status: 502,
      },
    };
  }

  const data = parsed as Record<string, unknown>;
  if (typeof data.text !== 'string') {
    return {
      ok: false,
      error: {
        error: "Réponse DeepSeek incomplète (champ 'text' manquant).",
        code: 'invalid_upstream_response',
        status: 502,
      },
    };
  }

  return {
    ok: true,
    data: {
      request_id: typeof data.request_id === 'string' ? data.request_id : '',
      text: data.text,
      duration_ms: typeof data.duration_ms === 'number' && Number.isFinite(data.duration_ms)
        ? data.duration_ms
        : 0,
    },
  };
}
