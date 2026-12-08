import { TARGET_SAMPLE_RATE } from '../../shared/types';

/**
 * Concatenates an array of Float32Array PCM chunks into one contiguous buffer.
 */
export function mergeFloat32Chunks(chunks: readonly Float32Array[]): Float32Array {
  let totalLength = 0;
  for (const chunk of chunks) {
    totalLength += chunk.length;
  }

  const merged = new Float32Array(totalLength);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.length;
  }

  return merged;
}

/**
 * Resamples mono Float32 PCM samples from inputSampleRate to targetSampleRate.
 * Uses box-filter averaging when downsampling to limit aliasing.
 */
export function downsampleBuffer(
  samples: Float32Array,
  inputSampleRate: number,
  targetSampleRate = TARGET_SAMPLE_RATE,
): Float32Array {
  if (samples.length === 0 || inputSampleRate <= 0 || targetSampleRate <= 0) {
    return new Float32Array(0);
  }

  if (inputSampleRate === targetSampleRate) {
    return new Float32Array(samples);
  }

  const ratio = inputSampleRate / targetSampleRate;
  const newLength = Math.floor(samples.length / ratio);
  if (newLength <= 0) {
    return new Float32Array(0);
  }

  const result = new Float32Array(newLength);

  if (inputSampleRate > targetSampleRate) {
    for (let i = 0; i < newLength; i++) {
      const start = Math.floor(i * ratio);
      const end = Math.min(samples.length, Math.floor((i + 1) * ratio));
      let sum = 0;
      let count = 0;
      for (let j = start; j < end; j++) {
        sum += samples[j] ?? 0;
        count++;
      }
      result[i] = count > 0 ? sum / count : 0;
    }
    return result;
  }

  // Linear interpolation if inputSampleRate < targetSampleRate
  for (let i = 0; i < newLength; i++) {
    const pos = i * ratio;
    const idx = Math.floor(pos);
    const frac = pos - idx;
    const s0 = samples[idx] ?? 0;
    const s1 = samples[Math.min(samples.length - 1, idx + 1)] ?? s0;
    result[i] = s0 + (s1 - s0) * frac;
  }
  return result;
}

function writeAscii(view: DataView, offset: number, text: string): void {
  for (let i = 0; i < text.length; i++) {
    view.setUint8(offset + i, text.charCodeAt(i));
  }
}

/**
 * Encodes mono Float32 PCM samples into a 16-bit PCM RIFF/WAVE ArrayBuffer.
 */
export function encodeWav16BitMono(
  samples: Float32Array,
  sampleRate = TARGET_SAMPLE_RATE,
): ArrayBuffer {
  const numChannels = 1;
  const bitsPerSample = 16;
  const blockAlign = (numChannels * bitsPerSample) / 8;
  const byteRate = sampleRate * blockAlign;
  const dataLength = samples.length * blockAlign;
  const buffer = new ArrayBuffer(44 + dataLength);
  const view = new DataView(buffer);

  writeAscii(view, 0, 'RIFF');
  view.setUint32(4, 36 + dataLength, true);
  writeAscii(view, 8, 'WAVE');
  writeAscii(view, 12, 'fmt ');
  view.setUint32(16, 16, true); // Subchunk1Size (PCM)
  view.setUint16(20, 1, true); // AudioFormat = 1 (PCM)
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);
  writeAscii(view, 36, 'data');
  view.setUint32(40, dataLength, true);

  let offset = 44;
  for (let i = 0; i < samples.length; i++) {
    const raw = samples[i] ?? 0;
    const clamped = Math.max(-1, Math.min(1, raw));
    const pcm = clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff);
    view.setInt16(offset, Math.max(-32768, Math.min(32767, pcm)), true);
    offset += 2;
  }

  return buffer;
}

export function createWavBlob(
  chunks: readonly Float32Array[],
  inputSampleRate: number,
  targetSampleRate = TARGET_SAMPLE_RATE,
): Blob {
  const merged = mergeFloat32Chunks(chunks);
  const resampled = downsampleBuffer(merged, inputSampleRate, targetSampleRate);
  const wavBuffer = encodeWav16BitMono(resampled, targetSampleRate);
  return new Blob([wavBuffer], { type: 'audio/wav' });
}
