import type { RecordPlaybackEventRequest } from "../contracts/history";

/** One durable, cumulative snapshot per account and playback session. */
export interface PlaybackOutboxOptions {
  owner: () => string | null;
  storage: Pick<Storage, "length" | "key" | "getItem" | "setItem" | "removeItem">;
  send: (event: RecordPlaybackEventRequest, owner: string) => Promise<void>;
  online: () => boolean;
  onError: (error: unknown) => void;
}

const PREFIX = "lane_playback_outbox_v1:";
const RETRY_MIN = 5_000;
const RETRY_MAX = 5 * 60_000;

export class PlaybackOutbox {
  private volatile = new Map<string, string>();
  private inFlight: Promise<void> | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private retryDelay = RETRY_MIN;
  private readonly deferred = new Set<string>();

  constructor(private readonly options: PlaybackOutboxOptions) {}

  private prefix(owner: string): string {
    return PREFIX + encodeURIComponent(owner) + ":";
  }

  enqueue(owner: string, event: RecordPlaybackEventRequest): Promise<void> {
    const key = this.prefix(owner) + encodeURIComponent(event.playbackSessionId);
    const value = JSON.stringify(event);
    this.deferred.delete(key);
    try {
      // Synchronous persistence also works during beforeunload.
      this.options.storage.setItem(key, value);
      this.volatile.delete(key);
    } catch (error) {
      this.volatile.set(key, value);
      this.options.onError(error);
    }
    return this.flush();
  }

  /** Wake on startup, account changes, online and foreground; no idle polling. */
  wake(): void {
    if (this.retryTimer !== null) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.retryDelay = RETRY_MIN;
    void this.flush();
  }

  private pending(owner: string): Map<string, string> {
    const prefix = this.prefix(owner);
    const result = new Map<string, string>();
    try {
      const storage = this.options.storage;
      for (let i = 0; i < storage.length; i++) {
        const key = storage.key(i);
        if (!key?.startsWith(prefix)) continue;
        const value = storage.getItem(key);
        if (value) result.set(key, value);
      }
    } catch (error) {
      this.options.onError(error);
    }
    for (const [key, value] of this.volatile) {
      if (key.startsWith(prefix)) result.set(key, value);
    }
    return result;
  }

  private acknowledge(key: string, sent: string): void {
    // An updated checkpoint/final event may have been queued during the request.
    if (this.volatile.has(key) && this.volatile.get(key) !== sent) return;
    try {
      const current = this.options.storage.getItem(key);
      if (current === sent || (current !== null && this.volatile.get(key) === sent)) {
        this.options.storage.removeItem(key);
      }
    } catch (error) {
      this.options.onError(error);
      // Storage may be completely unavailable (private WebView). The
      // acknowledged in-memory copy need not be transmitted again.
    }
    if (this.volatile.get(key) === sent) this.volatile.delete(key);
  }

  flush(): Promise<void> {
    if (this.inFlight) return this.inFlight;
    if (this.retryTimer !== null || !this.options.online() || !this.options.owner()) {
      return Promise.resolve();
    }
    const owner = this.options.owner()!;
    // Defer execution until inFlight is assigned (even if send throws synchronously).
    this.inFlight = Promise.resolve().then(() => this.drain(owner)).finally(() => {
      this.inFlight = null;
      if (this.options.owner() !== owner) this.wake();
    });
    return this.inFlight;
  }

  private async drain(owner: string): Promise<void> {
    // An invalid row must not stop unrelated tracks from syncing. Keep it
    // locally and retry with backoff rather than discarding listening history.
    const rejected = new Set<string>();
    let failed = false;
    let processed = 0;
    // Do not monopolize the network during a large offline backlog.
    const maxBatch = 20;
    while (this.options.online() && this.options.owner() === owner && processed < maxBatch) {
      const pending = this.pending(owner);
      // Put permanently rejected rows behind fresh ones across batches, so
      // twenty bad snapshots cannot starve the rest of the listening history.
      for (const key of this.deferred) {
        if (key.startsWith(this.prefix(owner)) && !pending.has(key)) this.deferred.delete(key);
      }
      const batch = [...pending].filter(([key]) => !rejected.has(key))
        .sort(([a], [b]) => Number(this.deferred.has(a)) - Number(this.deferred.has(b)));
      if (!batch.length) break;
      for (const [key, value] of batch) {
        if (!this.options.online() || this.options.owner() !== owner || processed >= maxBatch) break;
        processed++;
        try {
          const event = JSON.parse(value) as RecordPlaybackEventRequest;
          await this.options.send(event, owner);
          this.acknowledge(key, value);
          this.deferred.delete(key);
          // Skip if removing from storage failed; a newer snapshot is still eligible.
          try {
            if (this.options.storage.getItem(key) === value || this.volatile.get(key) === value) {
              rejected.add(key);
              failed = true;
            }
          } catch (error) {
            this.options.onError(error);
          }
        } catch (error) {
          this.options.onError(error);
          const status = (error as { status?: number } | null)?.status;
          rejected.add(key);
          failed = true;
          if (status !== 400 && status !== 404 && status !== 422) break;
          this.deferred.add(key);
        }
      }
      if (failed) break;
    }
    if (this.options.owner() === owner && this.pending(owner).size > 0) {
      this.retryTimer = setTimeout(() => {
        this.retryTimer = null;
        void this.flush();
      }, failed ? this.retryDelay : 250);
      this.retryDelay = failed ? Math.min(this.retryDelay * 2, RETRY_MAX) : RETRY_MIN;
    } else {
      this.retryDelay = RETRY_MIN;
    }
  }
}
