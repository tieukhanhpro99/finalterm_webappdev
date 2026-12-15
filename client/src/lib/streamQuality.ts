export type Quality = 'auto' | 'main' | 'mobile';

export function preferLowDelay(receiver: RTCRtpReceiver) {
  if (receiver.track.kind !== 'video') return;
  const r = receiver as { jitterBufferTarget?: number; playoutDelayHint?: number };
  try {
    if ('jitterBufferTarget' in r) r.jitterBufferTarget = 40; // milliseconds
    else if ('playoutDelayHint' in r) r.playoutDelayHint = 0.04; // seconds
  } catch {
    // A browser may expose a read-only or unsupported hint.
  }
}

export interface QualityWindow {
  light: boolean;
  bad: number;
  good: number;
}

// Use consecutive samples, not cumulative packet loss or a single spike.
export function nextQuality(state: QualityWindow, loss: number, jitterMs: number, rttMs: number): QualityWindow {
  const bad = loss >= 0.03 || jitterMs >= 60 || rttMs >= 350 ? state.bad + 1 : 0;
  const good = loss < 0.005 && jitterMs < 25 && rttMs < 170 ? state.good + 1 : 0;
  return { light: bad >= 2 || (state.light && good < 15), good, bad };
}
