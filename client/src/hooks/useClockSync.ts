import { useCallback, useEffect, useState } from 'react';
import type { FauveSocket } from '../lib/socket.js';

export interface ClockSyncMetrics {
  offsetMs: number;
  bestRttMs: number;
  samples: Array<{ rttMs: number; offsetMs: number }>;
  syncedAt: number | null;
}

export function getSimulatedClockSkewMs(): number {
  if (typeof window === 'undefined') return 0;
  const globalSkew = (window as { __FAUVE_CLOCK_SKEW_MS__?: number }).__FAUVE_CLOCK_SKEW_MS__;
  if (typeof globalSkew === 'number' && Number.isFinite(globalSkew)) return globalSkew;
  const param = new URLSearchParams(window.location.search).get('clockSkewMs');
  if (param) {
    const parsed = Number(param);
    if (Number.isFinite(parsed)) return parsed;
  }
  return 0;
}

/**
 * Runs 3 sequential `clock:sync` samples and picks the sample with the lowest RTT.
 * Supports simulated local clock skew via `?clockSkewMs=` or `window.__FAUVE_CLOCK_SKEW_MS__`.
 */
export async function runThreeSampleClockSync(
  socket: FauveSocket,
  localNowFn: () => number = () => Date.now() + getSimulatedClockSkewMs()
): Promise<ClockSyncMetrics> {
  const samples: Array<{ rttMs: number; offsetMs: number }> = [];

  for (let i = 0; i < 3; i++) {
    const t0 = performance.now();
    const localSend = localNowFn();
    const res = await new Promise<{ serverTimeMs: number }>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('clock:sync timeout')), 3000);
      socket.emit('clock:sync', (data) => {
        clearTimeout(timer);
        resolve(data);
      });
    });
    const t1 = performance.now();
    const rttMs = Math.max(0, t1 - t0);
    const localMid = localSend + rttMs / 2;
    const offsetMs = res.serverTimeMs - localMid;
    samples.push({ rttMs, offsetMs });
  }

  let best = samples[0];
  for (const sample of samples) {
    if (sample.rttMs < best.rttMs) {
      best = sample;
    }
  }

  return {
    offsetMs: best.offsetMs,
    bestRttMs: best.rttMs,
    samples,
    syncedAt: Date.now(),
  };
}

export function useClockSync(socket: FauveSocket, connected: boolean) {
  const [metrics, setMetrics] = useState<ClockSyncMetrics>({
    offsetMs: 0,
    bestRttMs: 0,
    samples: [],
    syncedAt: null,
  });

  const resync = useCallback(async () => {
    if (!socket.connected) return;
    try {
      const result = await runThreeSampleClockSync(socket);
      setMetrics(result);
    } catch {
      // ignore transient sync failure
    }
  }, [socket]);

  useEffect(() => {
    if (!connected) return;
    void resync();
  }, [connected, resync]);

  return { clockMetrics: metrics, resyncClock: resync };
}
