import { useCallback, useEffect, useRef, useState } from 'react';
import {
  MAX_AUDIO_BYTES,
  MIN_DURATION_SECONDS,
  SAFE_STOP_DURATION_SECONDS,
  TARGET_SAMPLE_RATE,
  type AsrErrorResponse,
  type AsrSuccessResponse,
} from '../../shared/types';
import { createWavBlob } from '../audio/wavEncoder';

export type RecorderStatus =
  | 'idle'
  | 'requesting_permission'
  | 'recording'
  | 'encoding'
  | 'transcribing'
  | 'error';

export interface UseVoiceRecorderReturn {
  status: RecorderStatus;
  elapsedSeconds: number;
  analyser: AnalyserNode | null;
  result: AsrSuccessResponse | null;
  audioUrl: string | null;
  error: string | null;
  startRecording: () => Promise<void>;
  stopAndTranscribe: () => Promise<void>;
  cancel: () => void;
  clearResult: () => void;
}

function mapMediaError(err: unknown): string {
  if (err instanceof DOMException) {
    switch (err.name) {
      case 'NotAllowedError':
      case 'PermissionDeniedError':
        return "Accès au microphone refusé. Autorisez le microphone dans votre navigateur puis réessayez.";
      case 'NotFoundError':
      case 'DevicesNotFoundError':
        return "Aucun microphone détecté sur cet appareil.";
      case 'NotReadableError':
      case 'TrackStartError':
        return "Le microphone est déjà utilisé par une autre application ou inaccessible.";
      case 'SecurityError':
        return "L'accès au microphone nécessite une connexion sécurisée (HTTPS ou localhost).";
      default:
        return `Erreur microphone (${err.name}) : ${err.message}`;
    }
  }
  if (err instanceof Error && err.message) {
    return err.message;
  }
  return "Impossible d'accéder au microphone.";
}

export function useVoiceRecorder(): UseVoiceRecorderReturn {
  const [status, setStatus] = useState<RecorderStatus>('idle');
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [analyser, setAnalyser] = useState<AnalyserNode | null>(null);
  const [result, setResult] = useState<AsrSuccessResponse | null>(null);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const statusRef = useRef<RecorderStatus>('idle');
  const streamRef = useRef<MediaStream | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const sourceNodeRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const workletNodeRef = useRef<AudioWorkletNode | null>(null);
  const gainNodeRef = useRef<GainNode | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const chunksRef = useRef<Float32Array[]>([]);
  const sampleRateRef = useRef<number>(TARGET_SAMPLE_RATE);
  const timerRef = useRef<number | null>(null);
  const startTimeRef = useRef<number>(0);
  const abortControllerRef = useRef<AbortController | null>(null);
  const audioUrlRef = useRef<string | null>(null);
  const isStoppingRef = useRef(false);
  const sessionIdRef = useRef(0);

  const updateStatus = useCallback((next: RecorderStatus) => {
    statusRef.current = next;
    setStatus(next);
  }, []);

  const revokeAudioUrl = useCallback(() => {
    if (audioUrlRef.current) {
      URL.revokeObjectURL(audioUrlRef.current);
      audioUrlRef.current = null;
      setAudioUrl(null);
    }
  }, []);

  const cleanupAudio = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }

    if (workletNodeRef.current) {
      workletNodeRef.current.port.onmessage = null;
      workletNodeRef.current.disconnect();
      workletNodeRef.current = null;
    }

    if (sourceNodeRef.current) {
      sourceNodeRef.current.disconnect();
      sourceNodeRef.current = null;
    }

    if (gainNodeRef.current) {
      gainNodeRef.current.disconnect();
      gainNodeRef.current = null;
    }

    if (analyserRef.current) {
      analyserRef.current.disconnect();
      analyserRef.current = null;
      setAnalyser(null);
    }

    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        track.stop();
      }
      streamRef.current = null;
    }

    if (audioContextRef.current) {
      const ctx = audioContextRef.current;
      audioContextRef.current = null;
      void ctx.close().catch(() => {});
    }
  }, []);

  useEffect(() => {
    return () => {
      cleanupAudio();
      abortControllerRef.current?.abort();
      revokeAudioUrl();
    };
  }, [cleanupAudio, revokeAudioUrl]);

  const stopAndTranscribe = useCallback(async () => {
    if (isStoppingRef.current || statusRef.current !== 'recording') {
      return;
    }
    isStoppingRef.current = true;

    const capturedChunks = chunksRef.current;
    const nativeSampleRate = sampleRateRef.current;
    chunksRef.current = [];

    cleanupAudio();
    updateStatus('encoding');

    let totalSamples = 0;
    for (const chunk of capturedChunks) {
      totalSamples += chunk.length;
    }
    const capturedDuration = nativeSampleRate > 0 ? totalSamples / nativeSampleRate : 0;

    if (capturedDuration < MIN_DURATION_SECONDS) {
      setError('Enregistrement trop court (minimum 0,3 seconde).');
      updateStatus('error');
      isStoppingRef.current = false;
      return;
    }

    let wavBlob: Blob;
    try {
      wavBlob = createWavBlob(capturedChunks, nativeSampleRate, TARGET_SAMPLE_RATE);
    } catch {
      setError("Erreur lors de l'encodage audio WAV.");
      updateStatus('error');
      isStoppingRef.current = false;
      return;
    }

    if (wavBlob.size > MAX_AUDIO_BYTES) {
      setError('Audio trop volumineux (> 8 Mio). Essayez un enregistrement plus court.');
      updateStatus('error');
      isStoppingRef.current = false;
      return;
    }

    revokeAudioUrl();
    const nextUrl = URL.createObjectURL(wavBlob);
    audioUrlRef.current = nextUrl;
    setAudioUrl(nextUrl);

    const controller = new AbortController();
    abortControllerRef.current = controller;
    updateStatus('transcribing');

    try {
      const formData = new FormData();
      formData.append('file', wavBlob, 'recording.wav');

      const response = await fetch('/api/asr', {
        method: 'POST',
        body: formData,
        signal: controller.signal,
      });

      const payload = (await response.json().catch(() => null)) as
        | AsrSuccessResponse
        | AsrErrorResponse
        | null;

      if (!response.ok) {
        const message =
          payload && 'error' in payload && typeof payload.error === 'string'
            ? payload.error
            : `Erreur serveur (${response.status}).`;
        setError(message);
        updateStatus('error');
        return;
      }

      if (!payload || !('text' in payload)) {
        setError('Réponse invalide du serveur.');
        updateStatus('error');
        return;
      }

      setResult(payload);
      setError(null);
      updateStatus('idle');
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        updateStatus('idle');
        return;
      }
      setError('Impossible de contacter le serveur de transcription.');
      updateStatus('error');
    } finally {
      abortControllerRef.current = null;
      isStoppingRef.current = false;
    }
  }, [cleanupAudio, revokeAudioUrl, updateStatus]);

  const startRecording = useCallback(async () => {
    if (
      statusRef.current !== 'idle' &&
      statusRef.current !== 'error'
    ) {
      return;
    }

    setError(null);
    setElapsedSeconds(0);
    chunksRef.current = [];
    isStoppingRef.current = false;
    const sessionId = ++sessionIdRef.current;

    if (!navigator.mediaDevices?.getUserMedia) {
      setError(
        "Capture audio indisponible dans ce navigateur ou contexte non sécurisé (utilisez localhost ou HTTPS).",
      );
      updateStatus('error');
      return;
    }

    if (typeof AudioWorkletNode === 'undefined') {
      setError("AudioWorklet n'est pas supporté par ce navigateur.");
      updateStatus('error');
      return;
    }

    updateStatus('requesting_permission');

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      streamRef.current = stream;

      const audioContext = new AudioContext();
      audioContextRef.current = audioContext;
      if (audioContext.state === 'suspended') {
        await audioContext.resume();
      }
      sampleRateRef.current = audioContext.sampleRate;

      await audioContext.audioWorklet.addModule('/pcm-processor.js');

      // Guard against cancel() called while awaiting permission/module load
      if (sessionIdRef.current !== sessionId) {
        cleanupAudio();
        return;
      }

      const source = audioContext.createMediaStreamSource(stream);
      sourceNodeRef.current = source;

      const workletNode = new AudioWorkletNode(audioContext, 'pcm-capture-processor');
      workletNodeRef.current = workletNode;
      workletNode.port.onmessage = (event: MessageEvent<Float32Array>) => {
        if (event.data instanceof Float32Array && event.data.length > 0) {
          chunksRef.current.push(event.data);
        }
      };

      const muteGain = audioContext.createGain();
      muteGain.gain.value = 0;
      gainNodeRef.current = muteGain;

      const analyserNode = audioContext.createAnalyser();
      analyserNode.fftSize = 1024;
      analyserNode.smoothingTimeConstant = 0.85;
      analyserRef.current = analyserNode;
      setAnalyser(analyserNode);

      source.connect(workletNode);
      workletNode.connect(muteGain);
      muteGain.connect(audioContext.destination);
      source.connect(analyserNode);

      startTimeRef.current = performance.now();
      updateStatus('recording');

      timerRef.current = window.setInterval(() => {
        const elapsed = (performance.now() - startTimeRef.current) / 1000;
        setElapsedSeconds(elapsed);
        if (elapsed >= SAFE_STOP_DURATION_SECONDS) {
          void stopAndTranscribe();
        }
      }, 100);
    } catch (err) {
      cleanupAudio();
      if (sessionIdRef.current !== sessionId) {
        return;
      }
      setError(mapMediaError(err));
      updateStatus('error');
    }
  }, [cleanupAudio, stopAndTranscribe, updateStatus]);

  const cancel = useCallback(() => {
    sessionIdRef.current += 1;
    chunksRef.current = [];
    isStoppingRef.current = false;
    cleanupAudio();

    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }

    setElapsedSeconds(0);
    setError(null);
    updateStatus('idle');
  }, [cleanupAudio, updateStatus]);

  const clearResult = useCallback(() => {
    setResult(null);
    setError(null);
    revokeAudioUrl();
    if (statusRef.current === 'error') {
      updateStatus('idle');
    }
  }, [revokeAudioUrl, updateStatus]);

  return {
    status,
    elapsedSeconds,
    analyser,
    result,
    audioUrl,
    error,
    startRecording,
    stopAndTranscribe,
    cancel,
    clearResult,
  };
}
