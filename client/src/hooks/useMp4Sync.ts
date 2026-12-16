import { useCallback, useEffect, useRef, useState } from 'react';
import type { PlaybackBroadcastPayload, PlaybackState } from '@fauve/shared';
import { getSimulatedClockSkewMs } from './useClockSync.js';

export const AUTO_DRIFT_THRESHOLD_SEC = 0.35;

export function shouldSeek(drift: number, command: boolean, ready: boolean, sinceSeekMs: number) {
  if (command) return Math.abs(drift) > 0.015;
  return ready && sinceSeekMs >= 2000 && Math.abs(drift) > AUTO_DRIFT_THRESHOLD_SEC;
}

export function hasReachedMediaEnd(
  targetSec: number,
  duration: number,
  ended: boolean
): boolean {
  if (!Number.isFinite(duration) || duration <= 0) return false;
  if (targetSec >= duration - 0.05) return true;
  return ended && targetSec >= duration - 0.15;
}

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
  const lastSeek = useRef(-Infinity);
  const previousCommand = useRef({
    version: -1,
    broadcast: -1,
    catchUp: -1,
    paused: playback.paused,
    refPos: playback.refPositionSec,
    appliedAt: playback.appliedAtServerMs,
  });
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

      const ready = !video.seeking && video.readyState >= 3;
      const finiteDuration =
        typeof video.duration === 'number' && Number.isFinite(video.duration) && video.duration > 0;
      const reachedEnd = finiteDuration && hasReachedMediaEnd(targetSec, video.duration, video.ended);
      const seekTarget = finiteDuration ? Math.min(targetSec, video.duration) : targetSec;
      if (
        !(video.ended && reachedEnd) &&
        shouldSeek(video.currentTime - seekTarget, immediate, ready, performance.now() - lastSeek.current)
      ) {
        if (Number.isFinite(seekTarget) && seekTarget >= 0) {
          lastSeek.current = performance.now();
          video.currentTime = seekTarget;
        }
      }

      if (playback.paused || reachedEnd) {
        if (playback.paused && !video.paused) {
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
    const previous = previousCommand.current;
    const changed =
      previous.version !== playback.stateVersion ||
      previous.broadcast !== lastBroadcastImmediate ||
      previous.catchUp !== catchUpSeq ||
      previous.paused !== playback.paused ||
      previous.refPos !== playback.refPositionSec ||
      previous.appliedAt !== playback.appliedAtServerMs;
    previousCommand.current = {
      version: playback.stateVersion,
      broadcast: lastBroadcastImmediate,
      catchUp: catchUpSeq,
      paused: playback.paused,
      refPos: playback.refPositionSec,
      appliedAt: playback.appliedAtServerMs,
    };
    void applyPlaybackNow(changed || caughtUp);
  }, [active, playback, lastBroadcastImmediate, detached, catchUpSeq, applyPlaybackNow]);

  // Re-apply immediate seek once video metadata becomes ready (handles paused/late-joiner seeks lost at readyState === 0)
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !active || detached) return;
    const onLoadedMetadata = () => {
      void applyPlaybackNow(true);
    };
    video.addEventListener('loadedmetadata', onLoadedMetadata);
    return () => video.removeEventListener('loadedmetadata', onLoadedMetadata);
  }, [videoRef, active, detached, applyPlaybackNow]);

  // Periodic drift monitor (every 500ms) + liveTargetSec estimator while detached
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
    void applyPlaybackNow(false);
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
