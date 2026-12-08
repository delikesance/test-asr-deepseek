export const MAX_AUDIO_BYTES = 8 * 1024 * 1024; // 8 MiB
export const MAX_DURATION_SECONDS = 120;
export const SAFE_STOP_DURATION_SECONDS = 119.5;
export const MIN_DURATION_SECONDS = 0.3;
export const TARGET_SAMPLE_RATE = 16000;

export interface AsrSuccessResponse {
  request_id: string;
  text: string;
  duration_ms: number;
}

export interface AsrErrorResponse {
  error: string;
  code: string;
  status: number;
}

export interface HealthResponse {
  ok: true;
  apiKeyConfigured: boolean;
}
