import type { ParamValues, RenderOptions } from '../types/live2d';

export const STAGE_SYNC_CHANNEL_NAME = 'live2d-studio-stage-sync-v1';

export type PartStateMap = Record<string, { visible: boolean; opacity: number }>;

export type StageSyncMessage =
  | { type: 'stage:hello'; peerId: string }
  | { type: 'stage:bye'; peerId: string }
  | {
      type: 'stage:state';
      characterId: string;
      partStates: PartStateMap;
      showMeshWireframe?: boolean;
    }
  | {
      type: 'stage:frame';
      params: ParamValues;
      ts: number;
    };

export interface PopoutStageUrlOptions {
  characterId: string;
  bg?: RenderOptions['backgroundStyle'];
  zoom?: number;
  panX?: number;
  panY?: number;
}

/** Builds a clean `?stage=1` pop-out URL for Window Capture / Chroma Key without stale mode flags. */
export function buildPopoutStageUrl(currentHref: string, opts: PopoutStageUrlOptions): string {
  const url = new URL(currentHref);
  url.search = '';
  url.hash = '';
  url.searchParams.set('stage', '1');
  url.searchParams.set('char', opts.characterId);
  url.searchParams.set('bg', opts.bg ?? 'chroma');
  if (typeof opts.zoom === 'number' && Number.isFinite(opts.zoom)) {
    url.searchParams.set('zoom', opts.zoom.toFixed(2));
  }
  if (typeof opts.panX === 'number' && Number.isFinite(opts.panX)) {
    url.searchParams.set('panX', opts.panX.toFixed(2));
  }
  if (typeof opts.panY === 'number' && Number.isFinite(opts.panY)) {
    url.searchParams.set('panY', opts.panY.toFixed(2));
  }
  return url.toString();
}

/** Resolves initial background style while preserving `?obs=1` transparency unless `bg` is set. */
export function resolveStageBackground(
  isObsMode: boolean,
  isStageMode: boolean,
  queryBg: RenderOptions['backgroundStyle'] | null
): RenderOptions['backgroundStyle'] {
  if (queryBg) return queryBg;
  if (isStageMode) return 'chroma';
  if (isObsMode) return 'transparent';
  return 'studio';
}

export interface StageSyncHandle {
  post: (msg: StageSyncMessage) => void;
  close: () => void;
}

type BroadcastChannelLike = {
  onmessage: ((event: { data: unknown }) => void) | null;
  postMessage: (data: unknown) => void;
  close: () => void;
};

type BroadcastChannelCtorLike = new (name: string) => BroadcastChannelLike;

/** Opens a typed BroadcastChannel wrapper with graceful SSR/unsupported-environment fallback. */
export function createStageSyncChannel(
  onMessage: (msg: StageSyncMessage) => void,
  channelName: string = STAGE_SYNC_CHANNEL_NAME,
  ChannelCtor?: BroadcastChannelCtorLike
): StageSyncHandle {
  const Ctor =
    ChannelCtor ??
    (typeof BroadcastChannel !== 'undefined'
      ? (BroadcastChannel as unknown as BroadcastChannelCtorLike)
      : undefined);

  if (!Ctor) {
    return {
      post: () => {},
      close: () => {},
    };
  }

  let closed = false;
  let channel: BroadcastChannelLike | null = null;
  try {
    channel = new Ctor(channelName);
    channel.onmessage = (event) => {
      if (closed) return;
      const data = event?.data;
      if (data && typeof data === 'object' && 'type' in data) {
        onMessage(data as StageSyncMessage);
      }
    };
  } catch {
    return {
      post: () => {},
      close: () => {},
    };
  }

  return {
    post: (msg) => {
      if (closed || !channel) return;
      try {
        channel.postMessage(msg);
      } catch {
        // Ignore transient structured-clone or closed-channel errors
      }
    },
    close: () => {
      if (closed) return;
      closed = true;
      if (channel) {
        channel.onmessage = null;
        try {
          channel.close();
        } catch {
          // Ignore close errors
        }
        channel = null;
      }
    },
  };
}
