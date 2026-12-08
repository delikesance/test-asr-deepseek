import { useEffect, useState } from 'react';
import { MAX_DURATION_SECONDS, type HealthResponse } from '../shared/types';
import { WaveformVisualizer } from './components/WaveformVisualizer';
import { useVoiceRecorder, type RecorderStatus } from './hooks/useVoiceRecorder';

type ServerHealth = 'checking' | 'ready' | 'missing_key' | 'offline';

function formatClock(seconds: number): string {
  const clamped = Math.max(0, Math.min(MAX_DURATION_SECONDS, Math.floor(seconds)));
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function formatDurationMs(durationMs: number): string {
  const seconds = Math.max(0, durationMs) / 1000;
  return `${seconds.toFixed(1).replace('.', ',')} s`;
}

function statusCaption(status: RecorderStatus): string {
  switch (status) {
    case 'requesting_permission':
      return 'Demande d’accès au microphone…';
    case 'recording':
      return 'Enregistrement en cours — cliquez sur Arrêter ou appuyez sur Espace';
    case 'encoding':
      return 'Préparation de l’audio WAV 16 kHz…';
    case 'transcribing':
      return 'Transcription DeepSeek en cours…';
    case 'error':
      return 'Cliquez sur le micro pour réessayer';
    case 'idle':
    default:
      return 'Cliquez sur le micro ou appuyez sur Espace pour parler (max 2 min)';
  }
}

export function App() {
  const {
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
  } = useVoiceRecorder();

  const [health, setHealth] = useState<ServerHealth>('checking');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let active = true;
    fetch('/api/health')
      .then(async (res) => {
        if (!res.ok) {
          throw new Error('health check failed');
        }
        return (await res.json()) as HealthResponse;
      })
      .then((data) => {
        if (!active) return;
        setHealth(data.apiKeyConfigured ? 'ready' : 'missing_key');
      })
      .catch(() => {
        if (!active) return;
        setHealth('offline');
      });

    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.repeat) return;

      const target = event.target as HTMLElement | null;
      const tag = target?.tagName;
      const isInteractive =
        tag === 'INPUT' ||
        tag === 'TEXTAREA' ||
        tag === 'BUTTON' ||
        tag === 'SELECT' ||
        target?.isContentEditable === true;

      if (event.code === 'Escape' && (status === 'recording' || status === 'transcribing' || status === 'requesting_permission')) {
        event.preventDefault();
        cancel();
        return;
      }

      if (event.code === 'Space' && !isInteractive) {
        if (status === 'idle' || status === 'error') {
          event.preventDefault();
          void startRecording();
        } else if (status === 'recording') {
          event.preventDefault();
          void stopAndTranscribe();
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [cancel, startRecording, status, stopAndTranscribe]);

  const handleMicClick = () => {
    if (status === 'recording') {
      void stopAndTranscribe();
    } else if (status === 'idle' || status === 'error') {
      void startRecording();
    }
  };

  const handleCopy = async () => {
    if (!result?.text) return;
    try {
      await navigator.clipboard.writeText(result.text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  };

  const isRecording = status === 'recording';
  const isBusy = status === 'requesting_permission' || status === 'encoding' || status === 'transcribing';
  const isNearLimit = isRecording && elapsedSeconds >= MAX_DURATION_SECONDS - 15;

  const healthLabel =
    health === 'ready'
      ? 'Prêt'
      : health === 'missing_key'
        ? 'Clé API manquante (.env)'
        : health === 'offline'
          ? 'Serveur indisponible'
          : 'Vérification…';

  return (
    <div className="page">
      <header className="topbar">
        <div className="brand">
          <span className="brand-dot" aria-hidden="true" />
          <div>
            <h1 className="brand-title">DeepSeek ASR</h1>
            <p className="brand-subtitle">Speech-to-Text · WAV 16 kHz · Détection auto (21 langues)</p>
          </div>
        </div>

        <div className={`health-pill health-${health}`} role="status">
          <span className="health-dot" aria-hidden="true" />
          <span>{healthLabel}</span>
        </div>
      </header>

      <main className="studio">
        <section className="recorder-card" aria-label="Enregistrement vocal">
          <div className="mic-zone">
            <button
              type="button"
              className={`mic-button ${isRecording ? 'is-recording' : ''}`}
              onClick={handleMicClick}
              disabled={isBusy}
              aria-pressed={isRecording}
              aria-label={isRecording ? 'Arrêter l’enregistrement et transcrire' : 'Démarrer l’enregistrement micro'}
            >
              {isRecording ? (
                <svg className="mic-icon" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                  <rect x="6" y="6" width="12" height="12" rx="2.5" />
                </svg>
              ) : (
                <svg className="mic-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" />
                  <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
                  <line x1="12" x2="12" y1="19" y2="22" />
                </svg>
              )}
              <span>{isRecording ? 'Arrêter' : isBusy ? 'Traitement…' : 'Micro'}</span>
            </button>

            {(isRecording || status === 'transcribing' || status === 'requesting_permission') && (
              <button type="button" className="btn-secondary" onClick={cancel}>
                Annuler
              </button>
            )}
          </div>

          <WaveformVisualizer analyser={analyser} isRecording={isRecording} />

          <div className="recorder-meta">
            <span className={`timer ${isNearLimit ? 'is-warning' : ''}`}>
              {formatClock(elapsedSeconds)} / {formatClock(MAX_DURATION_SECONDS)}
            </span>
            <p className="caption">{statusCaption(status)}</p>
          </div>

          {error && (
            <div className="alert-error" role="alert">
              {error}
            </div>
          )}
        </section>

        <section className="transcript-card" aria-label="Transcription">
          <div className="transcript-header">
            <h2 className="transcript-title">Transcription</h2>
            {result && (
              <div className="transcript-actions">
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={handleCopy}
                  disabled={!result.text.trim()}
                >
                  {copied ? 'Copié !' : 'Copier'}
                </button>
                <button type="button" className="btn-ghost" onClick={clearResult}>
                  Effacer
                </button>
              </div>
            )}
          </div>

          {result ? (
            <>
              <div className="transcript-body">
                {result.text.trim() ? (
                  <p className="transcript-text">{result.text}</p>
                ) : (
                  <p className="transcript-empty">Aucune parole détectée dans cet enregistrement.</p>
                )}
              </div>

              {audioUrl && (
                <div className="audio-replay">
                  <audio controls src={audioUrl} className="audio-player" />
                </div>
              )}

              <dl className="metadata-row">
                <div>
                  <dt>Durée audio</dt>
                  <dd>{formatDurationMs(result.duration_ms)}</dd>
                </div>
                {result.request_id && (
                  <div>
                    <dt>Request ID</dt>
                    <dd className="mono">{result.request_id}</dd>
                  </div>
                )}
              </dl>
            </>
          ) : (
            <p className="transcript-placeholder">
              Appuyez sur <strong>Micro</strong>, parlez puis arrêtez l’enregistrement pour afficher le texte transcrit ici.
            </p>
          )}
        </section>
      </main>
    </div>
  );
}
export default App;
