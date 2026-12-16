import assert from 'node:assert/strict';
import { it } from 'node:test';
import { nextQuality, preferLowDelay } from '../lib/streamQuality.js';
import { hasReachedMediaEnd, shouldSeek } from '../hooks/useMp4Sync.js';

it('ignores an isolated spike and waits for sustained recovery before HD', () => {
  let state = nextQuality({ light: false, bad: 0, good: 0 }, 0.09, 0, 0);
  assert.equal(state.light, false);
  state = nextQuality(state, 0, 0, 70);
  state = nextQuality(state, 0, 80, 70);
  assert.equal(state.light, false);
  state = nextQuality(state, 0, 0, 500);
  assert.equal(state.light, true);
  for (let i = 0; i < 14; i++) state = nextQuality(state, 0, 5, 50);
  assert.equal(state.light, true);
  assert.equal(nextQuality(state, 0, 5, 50).light, false);
});

it('uses milliseconds for jitterBufferTarget and seconds for the legacy hint', () => {
  const track = { kind: 'video' };
  const modern = { track, jitterBufferTarget: null };
  const legacy = { track, playoutDelayHint: null };
  preferLowDelay(modern as RTCRtpReceiver);
  preferLowDelay(legacy as unknown as RTCRtpReceiver);
  assert.equal(modern.jitterBufferTarget, 40);
  assert.equal(legacy.playoutDelayHint, 0.04);
});

it('does not force another seek on buffering recovery or an already aligned frame', () => {
  assert.equal(shouldSeek(-2, false, false, 3000), false);
  assert.equal(shouldSeek(-1, false, true, 100), false);
  assert.equal(shouldSeek(-1, false, true, 2400), true);
  assert.equal(shouldSeek(-1, true, false, 100), true);
  assert.equal(shouldSeek(0, true, true, 5000), false);
});

it('detects MP4 end-of-playback so finished videos do not auto-replay from zero', () => {
  assert.equal(hasReachedMediaEnd(2.59, 2.59, true), true);
  assert.equal(hasReachedMediaEnd(2.55, 2.59, false), true);
  assert.equal(hasReachedMediaEnd(2.5, 2.59, true), true);
  assert.equal(hasReachedMediaEnd(2.5, 2.59, false), false);
  assert.equal(hasReachedMediaEnd(0, 2.59, true), false);
  assert.equal(hasReachedMediaEnd(1, 0, true), false);
  assert.equal(hasReachedMediaEnd(1, Number.NaN, true), false);
});
