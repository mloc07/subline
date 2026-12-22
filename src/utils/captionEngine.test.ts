import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyFinalizedInput,
  applyInterimInput,
  applyTranslationDelta,
  applyTranslationTurnComplete,
  buildInterpreterSystemInstruction,
  clearCaptions,
  createInitialCaptionState,
  getContinuitySentences,
  manualBreakSentence,
  segmentSubtitleLines,
} from './captionEngine';

test('interim draft updates cleanly and is replaced on finalized input', () => {
  let state = createInitialCaptionState();
  state = applyInterimInput(state, 'Welcome everyone to our');
  assert.equal(state.activeEnInterim, 'Welcome everyone to our');
  assert.equal(state.activeEnFinalized, '');

  state = applyFinalizedInput(state, 'Welcome everyone to our live product demo.');
  assert.equal(state.activeEnInterim, '');
  assert.equal(state.activeEnFinalized, 'Welcome everyone to our live product demo.');
});

test('segmentSubtitleLines keeps active output strictly to max 2 compact lines and preserves interim vs finalized tokens', () => {
  const longFinalized =
    'Today we are launching a brand new real-time translation engine that works directly over live video streams, without covering the presenter.';
  const draft = 'Let us see how it handles long clauses';

  const lines = segmentSubtitleLines(longFinalized, draft, 56, 2);
  assert.equal(lines.length, 2);

  // Last token on the second line must be marked as interim
  const lastLine = lines[lines.length - 1];
  const lastToken = lastLine[lastLine.length - 1];
  assert.equal(lastToken.isInterim, true);
  assert.ok(lastToken.text.includes('clauses'));
});

test('applyTranslationDelta streams muted draft tokens and promotes completed Vietnamese sentences automatically', () => {
  let state = createInitialCaptionState();
  state = applyFinalizedInput(state, 'Hello everyone.');

  state = applyTranslationDelta(state, 'Xin chào ', 1000);
  assert.equal(state.activeViFinalized, '');
  assert.equal(state.activeViInterim, 'Xin chào ');

  state = applyTranslationDelta(state, 'mọi người. Hôm nay ', 1100);
  assert.equal(state.activeViFinalized, 'Xin chào mọi người.');
  assert.equal(state.activeViInterim, 'Hôm nay ');
  assert.equal(state.history.length, 1);
  assert.equal(state.history[0].vi, 'Xin chào mọi người.');

  state = applyTranslationTurnComplete(state, 1200);
  assert.equal(state.activeViInterim, '');
  assert.equal(state.activeViFinalized, 'Xin chào mọi người. Hôm nay');
});

test('manualBreakSentence archives active text and resets active display to empty', () => {
  let state = createInitialCaptionState();
  state = applyFinalizedInput(state, 'First point on the roadmap');
  state = applyTranslationDelta(state, 'Điểm đầu tiên trong lộ trình', 2000);

  state = manualBreakSentence(state, 2100);
  assert.equal(state.activeEnFinalized, '');
  assert.equal(state.activeEnInterim, '');
  assert.equal(state.activeViFinalized, '');
  assert.equal(state.activeViInterim, '');
  assert.equal(state.history.length, 1);
  assert.equal(state.history[0].en, 'First point on the roadmap');
  assert.equal(state.history[0].vi, 'Điểm đầu tiên trong lộ trình');
});

test('clearCaptions clears active lines while optionally keeping or clearing history', () => {
  let state = createInitialCaptionState();
  state = applyFinalizedInput(state, 'Testing clear behavior.');
  state = applyTranslationDelta(state, 'Đang kiểm tra nút xóa.', 3000);
  assert.equal(state.history.length, 1);

  const activeCleared = clearCaptions(state, false);
  assert.equal(activeCleared.activeEnFinalized, '');
  assert.equal(activeCleared.activeViFinalized, '');
  assert.equal(activeCleared.history.length, 1);

  const fullCleared = clearCaptions(state, true);
  assert.equal(fullCleared.history.length, 0);
});

test('getContinuitySentences extracts last 3 finalized Vietnamese sentences and injects them into system instruction', () => {
  const history = [
    { id: '1', en: 'One.', vi: 'Câu thứ nhất.', timestamp: 1 },
    { id: '2', en: 'Two. Three.', vi: 'Câu thứ hai. Câu thứ ba.', timestamp: 2 },
    { id: '3', en: 'Four.', vi: 'Câu thứ tư.', timestamp: 3 },
  ];

  const last3 = getContinuitySentences(history, 3);
  assert.deepEqual(last3, ['Câu thứ hai.', 'Câu thứ ba.', 'Câu thứ tư.']);

  const instruction = buildInterpreterSystemInstruction(last3);
  assert.ok(instruction.includes('1. Câu thứ hai.'));
  assert.ok(instruction.includes('2. Câu thứ ba.'));
  assert.ok(instruction.includes('3. Câu thứ tư.'));
  assert.ok(instruction.includes('strict real-time simultaneous speech interpreter'));
  assert.ok(!instruction.includes('Câu thứ nhất.'));
});

test('consecutive finalized sentences archive each English sentence once without duplication', () => {
  let state = createInitialCaptionState();
  state = applyFinalizedInput(state, 'First sentence.');
  state = applyTranslationDelta(state, 'Câu đầu tiên.', 1000);
  state = applyTranslationTurnComplete(state, 1050);

  state = applyFinalizedInput(state, 'Second sentence.');
  state = applyTranslationDelta(state, 'Câu thứ hai.', 2000);
  state = applyTranslationTurnComplete(state, 2050);

  assert.equal(state.history.length, 2);
  assert.equal(state.history[0].en, 'First sentence.');
  assert.equal(state.history[0].vi, 'Câu đầu tiên.');
  assert.equal(state.history[1].en, 'Second sentence.');
  assert.equal(state.history[1].vi, 'Câu thứ hai.');
});
