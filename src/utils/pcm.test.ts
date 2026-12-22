import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CHUNK_SAMPLES_16K,
  PcmChunkAccumulator,
  base64ToUint8,
  calculateRmsLevel,
  float32ToInt16Pcm,
  int16ToBase64,
  resampleFloat32,
} from './pcm';

test('float32ToInt16Pcm clamps and maps boundary values accurately', () => {
  const samples = new Float32Array([-1.5, -1.0, 0, 0.5, 1.0, 2.0]);
  const pcm = float32ToInt16Pcm(samples);
  assert.equal(pcm[0], -32768);
  assert.equal(pcm[1], -32768);
  assert.equal(pcm[2], 0);
  assert.equal(pcm[3], 16384);
  assert.equal(pcm[4], 32767);
  assert.equal(pcm[5], 32767);
});

test('resampleFloat32 downsamples 48kHz to 16kHz at exact 3:1 ratio', () => {
  const input = new Float32Array(4800);
  input.fill(0.25);
  const resampled = resampleFloat32(input, 48000, 16000);
  assert.equal(resampled.length, 1600);
  assert.ok(Math.abs(resampled[0] - 0.25) < 1e-6);
  assert.ok(Math.abs(resampled[1599] - 0.25) < 1e-6);
});

test('resampleFloat32 returns input unchanged when rates already match 16kHz', () => {
  const input = new Float32Array([0.1, -0.2, 0.3]);
  const resampled = resampleFloat32(input, 16000, 16000);
  assert.equal(resampled, input);
});

test('PcmChunkAccumulator emits exact 100ms (1600-sample) Int16 chunks across uneven callbacks', () => {
  const acc = new PcmChunkAccumulator(CHUNK_SAMPLES_16K, 16000);

  // Push 1000 samples @ 16kHz -> not enough for 1 chunk yet
  const first = acc.push(new Float32Array(1000).fill(0.5), 16000);
  assert.equal(first.length, 0);

  // Push 1200 more samples -> 2200 total -> 1 full 1600-sample chunk, 600 buffered
  const second = acc.push(new Float32Array(1200).fill(0.5), 16000);
  assert.equal(second.length, 1);
  assert.equal(second[0].length, 1600);

  // Push 1000 more samples -> 1600 buffered -> 1 full chunk
  const third = acc.push(new Float32Array(1000).fill(-0.5), 16000);
  assert.equal(third.length, 1);
  assert.equal(third[0].length, 1600);
});

test('int16ToBase64 preserves little-endian 16-bit PCM byte order', () => {
  const pcm = new Int16Array([0x0102, -1]);
  const encoded = int16ToBase64(pcm);
  const decoded = base64ToUint8(encoded);
  assert.equal(decoded.length, 4);
  // Little-endian: 0x0102 -> [0x02, 0x01], -1 -> [0xff, 0xff]
  assert.equal(decoded[0], 0x02);
  assert.equal(decoded[1], 0x01);
  assert.equal(decoded[2], 0xff);
  assert.equal(decoded[3], 0xff);
});

test('calculateRmsLevel returns 0 for silence and <= 1 for loud signals', () => {
  assert.equal(calculateRmsLevel(new Float32Array(256)), 0);
  const loud = calculateRmsLevel(new Float32Array(256).fill(0.9));
  assert.equal(loud, 1);
  const speech = calculateRmsLevel(new Float32Array(256).fill(0.1));
  assert.ok(speech > 0.2 && speech < 0.6);
});
