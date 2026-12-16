import { create } from 'zustand';
import type {
  AnnotationReply,
  CallParticipant,
  ChatMessage,
  LaserPayload,
  MediaAsset,
  PlaybackBroadcastPayload,
  PlaybackState,
  ReactionPayload,
  RoomMember,
  RoomSnapshot,
  RoomSummary,
  SavedAnnotation,
  ScreenShareState,
  StageSourceType,
  Stroke,
  StrokeTool,
  ViewProposal,
} from '@fauve/shared';

export type StageMode = 'control' | 'annotate';
export type DrawTool = 'laser' | StrokeTool;

interface RoomUIState {
  snapshot: RoomSnapshot | null;
  stageMode: StageMode;
  drawTool: DrawTool;
  drawColor: string;
  drawWidth: number;
  lastBroadcastImmediateSeq: number;
  focusedAnnotation: SavedAnnotation | null;
  remoteLasers: Record<string, LaserPayload>;
  reactions: ReactionPayload[];
  showReactions: boolean;
  localHostPreviewAsset: { id: string; url: string; kind: 'image' | 'mp4'; name: string } | null;

  setSnapshot: (snapshot: RoomSnapshot | null) => void;
  setStageMode: (mode: StageMode) => void;
  setDrawTool: (tool: DrawTool) => void;
  setDrawColor: (color: string) => void;
  setDrawWidth: (width: number) => void;
  setShowReactions: (show: boolean) => void;
  setLocalHostPreviewAsset: (
    asset: { id: string; url: string; kind: 'image' | 'mp4'; name: string } | null
  ) => void;

  applyStageUpdate: (payload: {
    sourceType: StageSourceType;
    mediaId: string | null;
    playback: PlaybackState;
  }) => void;
  applyPlaybackState: (payload: PlaybackBroadcastPayload) => void;
  addLiveStroke: (stroke: Stroke) => void;
  popLastOwnStroke: (memberKey: string) => void;
  removeLiveStroke: (strokeId: string) => void;
  clearLiveStrokes: () => void;
  addAnnotation: (annotation: SavedAnnotation) => void;
  updateAnnotation: (annotation: SavedAnnotation) => void;
  addAnnotationReply: (annotationId: string, reply: AnnotationReply) => void;
  removeAnnotation: (annotationId: string) => void;
  setFocusedAnnotation: (annotation: SavedAnnotation | null) => void;
  addMediaAsset: (asset: MediaAsset) => void;
  removeMediaAsset: (mediaId: string) => void;
  setMembers: (members: RoomMember[]) => void;
  setNekoStatus: (status: RoomSnapshot['nekoStatus']) => void;
  setScreenShare: (screenShare: ScreenShareState) => void;
  setViewProposals: (viewProposals: ViewProposal[]) => void;
  updateRoomSummary: (room: RoomSummary) => void;
  upsertRemoteLaser: (payload: LaserPayload) => void;
  removeRemoteLaser: (memberKey: string) => void;
  addChatMessage: (message: ChatMessage) => void;
  addReaction: (reaction: ReactionPayload) => void;
  pruneReactions: () => void;
  setCallParticipants: (participants: CallParticipant[]) => void;
}

export const useRoomStore = create<RoomUIState>((set) => ({
  snapshot: null,
  stageMode: 'control',
  drawTool: 'laser',
  drawColor: '#F97316',
  drawWidth: 4,
  lastBroadcastImmediateSeq: 0,
  focusedAnnotation: null,
  remoteLasers: {},
  reactions: [],
  showReactions: true,
  localHostPreviewAsset: null,

  setSnapshot: (snapshot) =>
    set({
      snapshot,
      focusedAnnotation: null,
      remoteLasers: {},
      reactions: [],
      localHostPreviewAsset: null,
    }),

  setStageMode: (stageMode) => set({ stageMode }),
  setDrawTool: (drawTool) => set({ drawTool }),
  setDrawColor: (drawColor) => set({ drawColor }),
  setDrawWidth: (drawWidth) => set({ drawWidth }),
  setShowReactions: (showReactions) => set({ showReactions }),
  setLocalHostPreviewAsset: (localHostPreviewAsset) => set({ localHostPreviewAsset }),

  applyStageUpdate: ({ sourceType, mediaId, playback }) =>
    set((s) => {
      if (!s.snapshot) return s;
      return {
        localHostPreviewAsset: null,
        focusedAnnotation: null,
        snapshot: {
          ...s.snapshot,
          currentSourceType: sourceType,
          currentMediaId: mediaId,
          playback,
          liveStrokes: [],
        },
        lastBroadcastImmediateSeq: s.lastBroadcastImmediateSeq + 1,
      };
    }),

  applyPlaybackState: (payload) =>
    set((s) => {
      if (!s.snapshot) return s;
      if (payload.stateVersion < s.snapshot.playback.stateVersion) {
        return s;
      }
      return {
        snapshot: {
          ...s.snapshot,
          playback: {
            stateVersion: payload.stateVersion,
            paused: payload.paused,
            refPositionSec: payload.refPositionSec,
            appliedAtServerMs: payload.appliedAtServerMs,
            playbackRate: payload.playbackRate,
          },
        },
        lastBroadcastImmediateSeq: payload.immediate
          ? s.lastBroadcastImmediateSeq + 1
          : s.lastBroadcastImmediateSeq,
      };
    }),

  addLiveStroke: (stroke) =>
    set((s) => {
      if (!s.snapshot) return s;
      if (s.snapshot.liveStrokes.some((st) => st.id === stroke.id)) return s;
      return {
        snapshot: {
          ...s.snapshot,
          liveStrokes: [...s.snapshot.liveStrokes, stroke],
        },
      };
    }),

  popLastOwnStroke: (memberKey) =>
    set((s) => {
      if (!s.snapshot) return s;
      const list = [...s.snapshot.liveStrokes];
      for (let i = list.length - 1; i >= 0; i--) {
        if (list[i].authorKey === memberKey || !list[i].authorKey) {
          list.splice(i, 1);
          break;
        }
      }
      return { snapshot: { ...s.snapshot, liveStrokes: list } };
    }),

  removeLiveStroke: (strokeId) =>
    set((s) => {
      if (!s.snapshot) return s;
      const next = s.snapshot.liveStrokes.filter((st) => st.id !== strokeId);
      if (next.length === s.snapshot.liveStrokes.length) return s;
      return { snapshot: { ...s.snapshot, liveStrokes: next } };
    }),

  clearLiveStrokes: () =>
    set((s) => {
      if (!s.snapshot) return s;
      return {
        focusedAnnotation: null,
        snapshot: { ...s.snapshot, liveStrokes: [] },
      };
    }),

  addAnnotation: (annotation) =>
    set((s) => {
      if (!s.snapshot) return s;
      if (s.snapshot.annotations.some((a) => a.id === annotation.id)) return s;
      return {
        snapshot: {
          ...s.snapshot,
          annotations: [annotation, ...s.snapshot.annotations],
        },
      };
    }),

  updateAnnotation: (annotation) =>
    set((s) => {
      if (!s.snapshot) return s;
      const annotations = s.snapshot.annotations.map((a) =>
        a.id === annotation.id ? annotation : a
      );
      return {
        focusedAnnotation:
          s.focusedAnnotation?.id === annotation.id ? annotation : s.focusedAnnotation,
        snapshot: { ...s.snapshot, annotations },
      };
    }),

  addAnnotationReply: (annotationId, reply) =>
    set((s) => {
      if (!s.snapshot) return s;
      const appendReply = (ann: SavedAnnotation): SavedAnnotation => {
        if (ann.id !== annotationId) return ann;
        if (ann.replies.some((r) => r.id === reply.id)) return ann;
        return { ...ann, replies: [...ann.replies, reply] };
      };
      return {
        focusedAnnotation:
          s.focusedAnnotation?.id === annotationId
            ? appendReply(s.focusedAnnotation)
            : s.focusedAnnotation,
        snapshot: {
          ...s.snapshot,
          annotations: s.snapshot.annotations.map(appendReply),
        },
      };
    }),

  removeAnnotation: (annotationId) =>
    set((s) => {
      if (!s.snapshot) return s;
      return {
        focusedAnnotation:
          s.focusedAnnotation?.id === annotationId ? null : s.focusedAnnotation,
        snapshot: {
          ...s.snapshot,
          annotations: s.snapshot.annotations.filter((a) => a.id !== annotationId),
        },
      };
    }),

  setFocusedAnnotation: (focusedAnnotation) => set({ focusedAnnotation }),

  addMediaAsset: (asset) =>
    set((s) => {
      if (!s.snapshot) return s;
      if (s.snapshot.mediaAssets.some((m) => m.id === asset.id)) return s;
      return {
        snapshot: {
          ...s.snapshot,
          mediaAssets: [asset, ...s.snapshot.mediaAssets],
        },
      };
    }),

  removeMediaAsset: (mediaId) =>
    set((s) => {
      if (!s.snapshot) return s;
      return {
        snapshot: {
          ...s.snapshot,
          mediaAssets: s.snapshot.mediaAssets.filter((m) => m.id !== mediaId),
          currentSourceType:
            s.snapshot.currentMediaId === mediaId ? 'none' : s.snapshot.currentSourceType,
          currentMediaId:
            s.snapshot.currentMediaId === mediaId ? null : s.snapshot.currentMediaId,
        },
      };
    }),

  setMembers: (members) =>
    set((s) => {
      if (!s.snapshot) return s;
      return { snapshot: { ...s.snapshot, members } };
    }),

  setNekoStatus: (nekoStatus) =>
    set((s) => {
      if (!s.snapshot) return s;
      return { snapshot: { ...s.snapshot, nekoStatus } };
    }),

  setScreenShare: (screenShare) =>
    set((s) => {
      if (!s.snapshot) return s;
      return { snapshot: { ...s.snapshot, screenShare } };
    }),

  setViewProposals: (viewProposals) =>
    set((s) => {
      if (!s.snapshot) return s;
      return { snapshot: { ...s.snapshot, viewProposals } };
    }),

  updateRoomSummary: (room) =>
    set((s) => {
      if (!s.snapshot) return s;
      return { snapshot: { ...s.snapshot, room } };
    }),

  upsertRemoteLaser: (payload) =>
    set((s) => ({
      remoteLasers: {
        ...s.remoteLasers,
        [payload.memberKey]: payload,
      },
    })),

  removeRemoteLaser: (memberKey) =>
    set((s) => {
      const next = { ...s.remoteLasers };
      delete next[memberKey];
      return { remoteLasers: next };
    }),

  addChatMessage: (message) =>
    set((s) => {
      if (!s.snapshot) return s;
      if (s.snapshot.messages.some((m) => m.id === message.id)) return s;
      return {
        snapshot: {
          ...s.snapshot,
          messages: [...s.snapshot.messages, message].slice(-150),
        },
      };
    }),

  addReaction: (reaction) =>
    set((s) => ({
      reactions: [...s.reactions.slice(-18), reaction],
    })),

  pruneReactions: () =>
    set((s) => {
      const cutoff = Date.now() - 2800;
      const fresh = s.reactions.filter((r) => r.ts > cutoff);
      if (fresh.length === s.reactions.length) return s;
      return { reactions: fresh };
    }),

  setCallParticipants: (callParticipants) =>
    set((s) => {
      if (!s.snapshot) return s;
      return { snapshot: { ...s.snapshot, callParticipants } };
    }),
}));
