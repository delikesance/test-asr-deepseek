import { describe, expect, it } from 'vitest';
import { MAX_AUDIO_BYTES, MAX_DURATION_SECONDS, TARGET_SAMPLE_RATE } from '../../shared/types';
import {
  createWavBlob,
  downsampleBuffer,
  encodeWav16BitMono,
  mergeFloat32Chunks,
} from './wavEncoder';

function readAscii(view: DataView, start: number, length: number): string {
  let out = '';
  for (let i = 0; i < length; i++) {
    out += String.fromCharCode(view.getUint8(start + i));
  }
  return out;
}

describe('wavEncoder', () => {
  it('merges Float32Array chunks sequentially', () => {
    const a = new Float32Array([0.1, 0.2]);
    const b = new Float32Array([-0.3, 0.4, 0.5]);
    const merged = mergeFloat32Chunks([a, b]);
    expect(merged.length).toBe(5);
    expect(Array.from(merged)).toEqual(Array.from(new Float32Array([0.1, 0.2, -0.3, 0.4, 0.5])));
  });

  it('downsamples 48kHz to 16kHz with exact 1/3 length and preserves DC value', () => {
    const input = new Float32Array(4800).fill(0.25);
    const downsampled = downsampleBuffer(input, 48000, TARGET_SAMPLE_RATE);
    expect(downsampled.length).toBe(1600);
    expect(downsampled[0]).toBeCloseTo(0.25, 5);
    expect(downsampled[1599]).toBeCloseTo(0.25, 5);
  });

  it('writes a valid 44-byte RIFF/WAVE 16-bit mono PCM header and clamps samples', () => {
    const samples = new Float32Array([-2.0, -1.0, 0, 1.0, 2.0]);
    const buffer = encodeWav16BitMono(samples, TARGET_SAMPLE_RATE);
    expect(buffer.byteLength).toBe(44 + samples.length * 2);

    const view = new DataView(buffer);
    expect(readAscii(view, 0, 4)).toBe('RIFF');
    expect(view.getUint32(4, true)).toBe(36 + samples.length * 2);
    expect(readAscii(view, 8, 4)).toBe('WAVE');
    expect(readAscii(view, 12, 4)).toBe('fmt ');
    expect(view.getUint32(16, true)).toBe(16);
    expect(view.getUint16(20, true)).toBe(1); // PCM
    expect(view.getUint16(22, true)).toBe(1); // Mono
    expect(view.getUint32(24, true)).toBe(16000);
    expect(view.getUint32(28, true)).toBe(32000);
    expect(view.getUint16(32, true)).toBe(2);
    expect(view.getUint16(34, true)).toBe(16);
    expect(readAscii(view, 36, 4)).toBe('data');
    expect(view.getUint32(40, true)).toBe(samples.length * 2);

    expect(view.getInt16(44, true)).toBe(-32768);
    expect(view.getInt16(46, true)).toBe(-32768);
    expect(view.getInt16(48, true)).toBe(0);
    expect(view.getInt16(50, true)).toBe(32767);
    expect(view.getInt16(52, true)).toBe(32767);
  });

  it('keeps 120 seconds of 16kHz mono WAV well under the 8 MiB DeepSeek limit', () => {
    const samples = new Float32Array(TARGET_SAMPLE_RATE * MAX_DURATION_SECONDS);
    const blob = createWavBlob([samples], TARGET_SAMPLE_RATE, TARGET_SAMPLE_RATE);
    expect(blob.size).toBe(3_840_044);
    expect(blob.size).toBeLessThan(MAX_AUDIO_BYTES);
  });
});
