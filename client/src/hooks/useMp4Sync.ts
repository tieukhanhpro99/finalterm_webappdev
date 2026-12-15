import { useCallback, useEffect, useRef, useState } from 'react';
import type { PlaybackBroadcastPayload, PlaybackState } from '@fauve/shared';
import { getSimulatedClockSkewMs } from './useClockSync.js';

export const AUTO_DRIFT_THRESHOLD_SEC = 0.35;

export function computeExpectedPlaybackPosition(
  playback: PlaybackState,
  clockOffsetMs: number,
  localNowMs: number = Date.now() + getSimulatedClockSkewMs()
): number {
  if (playback.paused) {
    return Math.max(0, playback.refPositionSec);
  }
  const serverNowMs = localNowMs + clockOffsetMs;
  const elapsedSec = Math.max(0, (serverNowMs - playback.appliedAtServerMs) / 1000);
  return Math.max(0, playback.refPositionSec + elapsedSec * playback.playbackRate);
}

export function useMp4Sync(params: {
  videoRef: React.RefObject<HTMLVideoElement | null>;
  active: boolean;
  playback: PlaybackState;
  clockOffsetMs: number;
  lastBroadcastImmediate: number;
  detached?: boolean;
  catchUpSeq?: number;
}) {
  const {
    videoRef,
    active,
    playback,
    clockOffsetMs,
    lastBroadcastImmediate,
    detached = false,
    catchUpSeq = 0,
  } = params;
  const [autoplayBlocked, setAutoplayBlocked] = useState(false);
  const [driftMs, setDriftMs] = useState(0);
  const [liveTargetSec, setLiveTargetSec] = useState(() =>
    computeExpectedPlaybackPosition(playback, clockOffsetMs)
  );
  const lastStateVersionRef = useRef<number>(0);
  const prevDetachedRef = useRef<boolean>(detached);

  const applyPlaybackNow = useCallback(
    async (immediate: boolean) => {
      const targetSec = computeExpectedPlaybackPosition(playback, clockOffsetMs);
      setLiveTargetSec(targetSec);
      const video = videoRef.current;
      if (!video || !active || detached) return;

      if (playback.stateVersion < lastStateVersionRef.current) {
        return; // Ignore stale state
      }
      lastStateVersionRef.current = playback.stateVersion;

      const currentDrift = video.currentTime - targetSec;
      setDriftMs(Math.round(currentDrift * 1000));

      if (immediate || Math.abs(currentDrift) > AUTO_DRIFT_THRESHOLD_SEC) {
        if (
          Number.isFinite(targetSec) &&
          (!video.duration || targetSec <= video.duration)
        ) {
          video.currentTime = targetSec;
        }
      }

      if (playback.paused) {
        if (!video.paused) {
          video.pause();
        }
        setAutoplayBlocked(false);
      } else if (video.paused) {
        try {
          await video.play();
          setAutoplayBlocked(false);
        } catch (err: unknown) {
          if (err instanceof Error && err.name === 'NotAllowedError') {
            setAutoplayBlocked(true);
          }
        }
      }
    },
    [videoRef, active, playback, clockOffsetMs, detached]
  );

  // Apply when playback state changes, immediate command arrives, or user catches up from detached mode
  useEffect(() => {
    if (!active) return;
    const caughtUp = prevDetachedRef.current && !detached;
    prevDetachedRef.current = detached;
    void applyPlaybackNow(lastBroadcastImmediate > 0 || caughtUp || catchUpSeq > 0);
  }, [active, playback, lastBroadcastImmediate, detached, catchUpSeq, applyPlaybackNow]);

  // Periodic drift monitor (every 1s) + liveTargetSec estimator while detached
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => {
      setLiveTargetSec(computeExpectedPlaybackPosition(playback, clockOffsetMs));
      if (!detached) {
        void applyPlaybackNow(false);
      }
    }, 500);
    return () => clearInterval(timer);
  }, [active, detached, playback, clockOffsetMs, applyPlaybackNow]);

  const handleJoinPlayback = useCallback(async () => {
    await applyPlaybackNow(true);
  }, [applyPlaybackNow]);

  const handleRecoveredFromWaiting = useCallback(() => {
    void applyPlaybackNow(true);
  }, [applyPlaybackNow]);

  return {
    autoplayBlocked,
    driftMs,
    liveTargetSec,
    handleJoinPlayback,
    handleRecoveredFromWaiting,
  };
}

export type { PlaybackBroadcastPayload };
