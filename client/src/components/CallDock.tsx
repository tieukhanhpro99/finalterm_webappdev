import { useEffect, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  Mic,
  MicOff,
  Phone,
  PhoneOff,
  Video,
  VideoOff,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type { CallParticipant } from '@fauve/shared';
import type { PeerCallMedia } from '../hooks/useRoomCall.js';
import { useT } from '../i18n/translations.js';

function PeerMediaElement({
  peer,
  showVideo,
  onSetVolume,
  onToggleMute,
}: {
  peer: PeerCallMedia;
  showVideo: boolean;
  onSetVolume: (v: number) => void;
  onToggleMute: () => void;
}) {
  const mediaRef = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    const el = mediaRef.current;
    if (!el) return;
    if (!peer.stream) {
      el.srcObject = null;
      return;
    }
    el.srcObject = peer.stream;
    void el.play().catch(() => {});
  }, [peer.stream, showVideo]);

  useEffect(() => {
    const el = mediaRef.current;
    if (!el) return;
    el.muted = peer.muted;
    el.volume = peer.muted ? 0 : peer.volume;
  }, [peer.muted, peer.volume]);

  return (
    <div className="flex flex-col gap-1.5 rounded-[14px] border border-[var(--separator)] bg-[var(--bg-cell)] p-2">
      <div className={showVideo ? 'relative aspect-video w-36 overflow-hidden rounded-[10px] bg-black' : 'hidden'}>
        <video ref={mediaRef} autoPlay playsInline className="h-full w-full object-cover" />
      </div>

      <div className="flex items-center justify-between gap-2 text-[11px]">
        <span className="max-w-[90px] truncate font-semibold text-[var(--label)]">
          {peer.displayName}
        </span>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={onToggleMute}
            aria-pressed={peer.muted}
            aria-label={peer.muted ? `Bật tiếng ${peer.displayName}` : `Tắt tiếng ${peer.displayName}`}
            title={peer.muted ? 'Bật tiếng người này' : 'Tắt tiếng người này'}
            className="apple-hit-target flex h-8 w-8 items-center justify-center rounded-full text-[var(--label-2)] hover:bg-[var(--fill-2)]"
          >
            {peer.muted || peer.volume === 0 ? (
              <VolumeX className="h-3.5 w-3.5 text-[var(--red-text)]" />
            ) : (
              <Volume2 className="h-3.5 w-3.5 text-[var(--green-text)]" />
            )}
          </button>
          <input
            type="range"
            min={0}
            max={1}
            step={0.05}
            value={peer.muted ? 0 : peer.volume}
            onChange={(e) => onSetVolume(Number(e.target.value))}
            aria-label={`Âm lượng ${peer.displayName}`}
            className="h-1 w-14 cursor-pointer accent-[var(--green)]"
          />
        </div>
      </div>
    </div>
  );
}

interface Props {
  joined: boolean;
  audioEnabled: boolean;
  videoEnabled: boolean;
  callError: string | null;
  localStream: MediaStream | null;
  participants: CallParticipant[];
  remotePeers: PeerCallMedia[];
  onJoin: (withVideo: boolean) => Promise<void>;
  onLeave: () => void;
  onToggleMic: () => void;
  onToggleCamera: () => Promise<void>;
  onSetPeerVolume: (memberKey: string, v: number) => void;
  onTogglePeerMute: (memberKey: string) => void;
}

export function CallDock({
  joined,
  audioEnabled,
  videoEnabled,
  callError,
  localStream,
  participants,
  remotePeers,
  onJoin,
  onLeave,
  onToggleMic,
  onToggleCamera,
  onSetPeerVolume,
  onTogglePeerMute,
}: Props) {
  const { t } = useT();
  const [collapsed, setCollapsed] = useState(false);
  const localVideoRef = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    const el = localVideoRef.current;
    if (!el || !localStream) return;
    el.srcObject = localStream;
    void el.play().catch(() => {});
  }, [localStream, videoEnabled, collapsed]);

  if (!joined) {
    return (
      <div className="flex items-center gap-1.5">
        {callError && (
          <span
            role="alert"
            title={callError}
            className="hidden max-w-[180px] truncate text-[11px] font-medium text-[var(--red-text)] md:inline"
          >
            {callError}
          </span>
        )}
        <button
          type="button"
          onClick={() => void onJoin(false)}
          aria-label={t('voiceCallBtn')}
          title="Tham gia gọi thoại (Voice Call)"
          className="apple-btn-tinted apple-hit-target min-w-[36px] bg-[var(--green-tint)] px-2.5 py-1.5 text-xs font-semibold text-[var(--green-text)] sm:px-3"
        >
          <Phone className="h-3.5 w-3.5" />
          <span className="hidden sm:inline">
            {t('voiceBtn')}
            {participants.length > 0 ? ` (${participants.length})` : ''}
          </span>
        </button>
        <button
          type="button"
          onClick={() => void onJoin(true)}
          aria-label={t('videoCallBtn')}
          title="Tham gia gọi hình (Video Call)"
          className="apple-btn-tinted apple-hit-target min-w-[36px] bg-[var(--blue-tint)] px-2.5 py-1.5 text-xs font-semibold text-[var(--blue-text)] sm:px-3"
        >
          <Video className="h-3.5 w-3.5" />
          <span className="hidden sm:inline">Video</span>
        </button>
      </div>
    );
  }

  return (
    <div className="call-dock apple-glass fixed bottom-3 left-3 z-40 max-w-[calc(100vw-1.5rem)] rounded-[22px] p-3">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <span className="status-dot animate-pulse bg-[var(--green)]" aria-hidden="true" />
          <span className="text-[13px] font-semibold text-[var(--label)]">
            {t('inCallLabel')} ({participants.length})
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={onToggleMic}
            aria-pressed={audioEnabled}
            aria-label={audioEnabled ? 'Tắt Mic' : 'Bật Mic'}
            title={audioEnabled ? 'Tắt Mic' : 'Bật Mic'}
            className={`apple-hit-target flex h-8 w-8 items-center justify-center rounded-full transition ${
              audioEnabled
                ? 'bg-[var(--fill-2)] text-[var(--label)] hover:bg-[var(--fill)]'
                : 'bg-[var(--red-tint)] text-[var(--red-text)]'
            }`}
          >
            {audioEnabled ? <Mic className="h-3.5 w-3.5" /> : <MicOff className="h-3.5 w-3.5" />}
          </button>

          <button
            type="button"
            onClick={() => void onToggleCamera()}
            aria-pressed={videoEnabled}
            aria-label={videoEnabled ? 'Tắt Camera' : 'Bật Camera'}
            title={videoEnabled ? 'Tắt Camera' : 'Bật Camera'}
            className={`apple-hit-target flex h-8 w-8 items-center justify-center rounded-full transition ${
              videoEnabled
                ? 'bg-[var(--accent-fill)] text-white'
                : 'bg-[var(--fill-2)] text-[var(--label-2)] hover:bg-[var(--fill)]'
            }`}
          >
            {videoEnabled ? (
              <Video className="h-3.5 w-3.5" />
            ) : (
              <VideoOff className="h-3.5 w-3.5" />
            )}
          </button>

          <button
            type="button"
            onClick={() => setCollapsed((c) => !c)}
            aria-expanded={!collapsed}
            aria-label={collapsed ? 'Mở rộng mixer thoại' : 'Thu gọn'}
            title={collapsed ? 'Mở rộng mixer thoại' : 'Thu gọn'}
            className="apple-hit-target flex h-8 w-8 items-center justify-center rounded-full bg-[var(--fill-2)] text-[var(--label-2)] hover:bg-[var(--fill)]"
          >
            {collapsed ? (
              <ChevronUp className="h-3.5 w-3.5" />
            ) : (
              <ChevronDown className="h-3.5 w-3.5" />
            )}
          </button>

          <button
            type="button"
            onClick={onLeave}
            aria-label="Rời cuộc gọi"
            title="Rời cuộc gọi"
            className="apple-hit-target flex h-8 w-8 items-center justify-center rounded-full bg-[var(--red-fill)] text-white hover:brightness-110"
          >
            <PhoneOff className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {callError && (
        <p className="mt-1.5 text-[12px] font-medium text-[var(--red-text)]">{callError}</p>
      )}

      <div
        className={
          !collapsed && (remotePeers.length > 0 || videoEnabled)
            ? 'mt-2.5 flex flex-wrap gap-2'
            : 'hidden'
        }
      >
        {videoEnabled && localStream && (
          <div className="relative aspect-video w-36 overflow-hidden rounded-[14px] border border-[var(--accent)] bg-black">
            <video
              ref={localVideoRef}
              autoPlay
              muted
              playsInline
              className="h-full w-full -scale-x-100 object-cover"
            />
            <span className="apple-glass-clear absolute bottom-1.5 left-1.5 rounded-md px-1.5 py-0.5 text-[11px] font-semibold">
              {t('youBadge')}
            </span>
          </div>
        )}

        {remotePeers.map((peer) => {
          const pState = participants.find((p) => p.memberKey === peer.memberKey);
          return (
            <PeerMediaElement
              key={peer.memberKey}
              peer={peer}
              showVideo={Boolean(pState?.videoEnabled && peer.stream)}
              onSetVolume={(v) => onSetPeerVolume(peer.memberKey, v)}
              onToggleMute={() => onTogglePeerMute(peer.memberKey)}
            />
          );
        })}
      </div>
    </div>
  );
}
