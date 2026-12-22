export const TARGET_SAMPLE_RATE = 16000;
export const CHUNK_DURATION_MS = 100;
export const CHUNK_SAMPLES_16K = (TARGET_SAMPLE_RATE * CHUNK_DURATION_MS) / 1000; // 1600 samples = 3200 bytes
export const LIVE_CHUNK_DURATION_MS = 60;
export const LIVE_CHUNK_SAMPLES_16K = (TARGET_SAMPLE_RATE * LIVE_CHUNK_DURATION_MS) / 1000; // 960 samples = 1920 bytes

/**
 * Downsamples or resamples mono Float32 PCM audio to targetSampleRate (default 16kHz)
 * using linear interpolation with box-averaging anti-aliasing when downsampling.
 */
export function resampleFloat32(
  input: Float32Array,
  inputSampleRate: number,
  targetSampleRate: number = TARGET_SAMPLE_RATE,
): Float32Array {
  if (input.length === 0 || inputSampleRate <= 0 || targetSampleRate <= 0) {
    return new Float32Array(0);
  }
  if (inputSampleRate === targetSampleRate) {
    return input;
  }

  const ratio = inputSampleRate / targetSampleRate;
  const outputLength = Math.floor(input.length / ratio);
  if (outputLength <= 0) {
    return new Float32Array(0);
  }

  const output = new Float32Array(outputLength);

  if (ratio > 1) {
    // Downsampling: average samples inside each bin for simple anti-aliasing
    for (let i = 0; i < outputLength; i++) {
      const start = Math.floor(i * ratio);
      const end = Math.min(input.length, Math.floor((i + 1) * ratio));
      let sum = 0;
      let count = 0;
      for (let j = start; j < end; j++) {
        sum += input[j];
        count++;
      }
      output[i] = count > 0 ? sum / count : input[Math.min(start, input.length - 1)];
    }
  } else {
    // Upsampling: linear interpolation
    for (let i = 0; i < outputLength; i++) {
      const pos = i * ratio;
      const idx = Math.floor(pos);
      const frac = pos - idx;
      const a = input[idx] ?? 0;
      const b = input[Math.min(idx + 1, input.length - 1)] ?? a;
      output[i] = a + (b - a) * frac;
    }
  }

  return output;
}

/**
 * Converts normalized Float32 audio samples [-1.0, 1.0] to signed 16-bit PCM.
 */
export function float32ToInt16Pcm(samples: Float32Array): Int16Array {
  const pcm = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    pcm[i] = clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff);
  }
  return pcm;
}

/**
 * Encodes an Int16Array (little-endian 16-bit PCM) to a base64 string.
 * Works in both browser and Node environments.
 */
export function int16ToBase64(pcm: Int16Array): string {
  const bytes = new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  if (typeof btoa === 'function') {
    let binary = '';
    const stride = 0x8000;
    for (let i = 0; i < bytes.length; i += stride) {
      const slice = bytes.subarray(i, Math.min(i + stride, bytes.length));
      binary += String.fromCharCode(...slice);
    }
    return btoa(binary);
  }
  return Buffer.from(bytes).toString('base64');
}

/**
 * Decodes a base64 string into a Uint8Array (useful for tests and verification).
 */
export function base64ToUint8(base64: string): Uint8Array {
  if (typeof atob === 'function') {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  }
  return new Uint8Array(Buffer.from(base64, 'base64'));
}

/**
 * Computes a smoothed RMS audio level in [0, 1] for visual mic activity meters.
 */
export function calculateRmsLevel(samples: Float32Array): number {
  if (samples.length === 0) return 0;
  let sumSquares = 0;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    sumSquares += s * s;
  }
  const rms = Math.sqrt(sumSquares / samples.length);
  // Boost gently so normal conversational speech (~0.05-0.25 RMS) registers cleanly
  return Math.min(1, rms * 3.5);
}

/**
 * Accumulates incoming Float32 audio at arbitrary sample rates, resamples to 16kHz,
 * and emits exact ~100ms Int16 PCM chunks (1600 samples each).
 */
export class PcmChunkAccumulator {
  private readonly chunkSize: number;
  private readonly targetRate: number;
  private buffer: Float32Array;
  private offset = 0;

  constructor(
    chunkSize: number = CHUNK_SAMPLES_16K,
    targetRate: number = TARGET_SAMPLE_RATE,
  ) {
    this.chunkSize = chunkSize;
    this.targetRate = targetRate;
    this.buffer = new Float32Array(chunkSize);
  }

  push(samples: Float32Array, inputSampleRate: number): Int16Array[] {
    const resampled = resampleFloat32(samples, inputSampleRate, this.targetRate);
    if (resampled.length === 0) return [];

    const chunks: Int16Array[] = [];
    let readPos = 0;

    while (readPos < resampled.length) {
      const remainingInChunk = this.chunkSize - this.offset;
      const toCopy = Math.min(remainingInChunk, resampled.length - readPos);
      this.buffer.set(resampled.subarray(readPos, readPos + toCopy), this.offset);
      this.offset += toCopy;
      readPos += toCopy;

      if (this.offset === this.chunkSize) {
        chunks.push(float32ToInt16Pcm(this.buffer));
        this.offset = 0;
      }
    }

    return chunks;
  }

  reset(): void {
    this.offset = 0;
  }
}
