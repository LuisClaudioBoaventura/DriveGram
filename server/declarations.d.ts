declare module 'castv2-client' {
  export interface CastMediaStatus {
    currentTime?: number;
    playerState?: string;
    media?: {
      duration?: number;
    };
  }

  export interface CastMediaPayload {
    contentId: string;
    contentType: string;
    streamType: string;
    metadata?: {
      type?: number;
      metadataType?: number;
      title?: string;
    };
  }

  export interface CastMediaPlayer {
    load(
      media: CastMediaPayload,
      options: { autoplay?: boolean },
      callback: (err: Error | null, status?: CastMediaStatus) => void
    ): void;
    play(callback: (err?: Error | null) => void): void;
    pause(callback: (err?: Error | null) => void): void;
    stop(callback: (err?: Error | null) => void): void;
    seek(time: number, callback: (err?: Error | null) => void): void;
    getStatus(callback: (err: Error | null, status?: CastMediaStatus) => void): void;
    on(event: 'status', listener: (status: CastMediaStatus) => void): this;
    on(event: string, listener: (...args: unknown[]) => void): this;
  }

  export interface CastClient {
    connect(host: string, callback: () => void): void;
    launch(
      receiver: unknown,
      callback: (err: Error | null, player: CastMediaPlayer) => void
    ): void;
    setVolume(volume: { level: number }, callback: (err?: Error | null) => void): void;
    close(): void;
    on(event: 'error', listener: (err: Error) => void): this;
    on(event: string, listener: (...args: unknown[]) => void): this;
  }

  export interface CastClientConstructor {
    new (): CastClient;
  }

  export interface CastV2ModuleExports {
    Client?: CastClientConstructor;
    DefaultMediaReceiver?: unknown;
    default?: {
      Client?: CastClientConstructor;
      DefaultMediaReceiver?: unknown;
    };
  }

  export const Client: CastClientConstructor;
  export const DefaultMediaReceiver: unknown;
  const content: CastV2ModuleExports;
  export default content;
}
