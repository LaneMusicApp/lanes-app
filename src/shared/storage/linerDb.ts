import type { Track } from "@/shared/types";
import type { LyricsCandidate, LyricsSyncLevel } from "@/shared/contracts/lyrics";
import type { LyricsProviderOption } from "@/features/lyrics/store/lyricsStore";
import {
  shouldCacheLyricsCandidate,
  compareLyricsCandidates,
} from "@/features/lyrics";

export interface CachedTrackRecord {
  id: string;
  title: string;
  artists: string;
  albumTitle?: string;
  albumId?: string;
  coverUrl?: string;
  durationMs: number;
  likedAt?: string | number;
  savedAt: number;
}

export interface CachedAudioRecord {
  trackId: string;
  blob: Blob;
  mimeType: string;
  byteSize: number;
  savedAt: number;
  lastPlayedAt?: number;
}

export interface CachedLyricsRecord {
  trackId: string;
  syncLevel: LyricsSyncLevel;
  quality: number;
  activeProvider: string;
  availableProviders: LyricsProviderOption[];
  rawLyrics: string;
  rawFormat: string;
  candidate: LyricsCandidate;
  providers?: Record<string, LyricsCandidate>;
  lastCheckedAt: number;
  updatedAt: number;
  userLocked?: boolean;
  sourceApi?: string;
  complete?: boolean;
  fallback?: boolean;
}

export interface CachedArtistRecord {
  id: string;
  data: any;
  savedAt: number;
  lastCheckedAt: number;
}

const DB_NAME = "liner_db_v1";
const DB_VERSION = 5;
type CacheStore = "tracks" | "audio" | "lyrics" | "artists" | "likedSnapshots";

const MEM_AUDIO_LIMIT = 3;

class LinerDb {
  private dbPromise: Promise<IDBDatabase> | null = null;
  private isSupported = typeof indexedDB !== "undefined";

  private memTracks = new Map<string, CachedTrackRecord>();
  private memAudio = new Map<string, CachedAudioRecord>();
  private memLyrics = new Map<string, CachedLyricsRecord>();
  private memArtists = new Map<string, CachedArtistRecord>();

  private handleDbError(err: unknown) {
    this.dbPromise = null;
  }

  private open(): Promise<IDBDatabase> {
    if (!this.isSupported) {
      return Promise.reject(new Error("IndexedDB is not available"));
    }

    if (this.dbPromise) return this.dbPromise;

    this.dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      let request: IDBOpenDBRequest;
      try {
        request = indexedDB.open(DB_NAME, DB_VERSION);
      } catch (err) {
        this.dbPromise = null;
        reject(err);
        return;
      }

      request.onupgradeneeded = (event) => {
        const db = request.result;

        if (!db.objectStoreNames.contains("tracks")) {
          const trackStore = db.createObjectStore("tracks", { keyPath: "id" });
          trackStore.createIndex("savedAt", "savedAt", { unique: false });
        }

        if (!db.objectStoreNames.contains("audio")) {
          const audioStore = db.createObjectStore("audio", { keyPath: "trackId" });
          audioStore.createIndex("savedAt", "savedAt", { unique: false });
          audioStore.createIndex("byteSize", "byteSize", { unique: false });
          audioStore.createIndex("lastPlayedAt", "lastPlayedAt", { unique: false });
        } else {
          const audioStore = request.transaction?.objectStore("audio");
          if (audioStore && !audioStore.indexNames.contains("lastPlayedAt")) {
            audioStore.createIndex("lastPlayedAt", "lastPlayedAt", { unique: false });
          }
        }

        if (!db.objectStoreNames.contains("lyrics")) {
          const lyricsStore = db.createObjectStore("lyrics", { keyPath: "trackId" });
          lyricsStore.createIndex("lastCheckedAt", "lastCheckedAt", { unique: false });
          lyricsStore.createIndex("syncLevel", "syncLevel", { unique: false });
        } else if (event.oldVersion < 4) {
          // clear legacy lyrics store on v4 migration
          try {
            request.transaction?.objectStore("lyrics").clear();
          } catch {}
        }

        if (!db.objectStoreNames.contains("likedSnapshots")) {
          db.createObjectStore("likedSnapshots");
        }

        if (!db.objectStoreNames.contains("artists")) {
          const artistStore = db.createObjectStore("artists", { keyPath: "id" });
          artistStore.createIndex("lastCheckedAt", "lastCheckedAt", { unique: false });
        }
      };

      request.onsuccess = () => {
        const db = request.result;
        db.onclose = () => {
          this.dbPromise = null;
        };
        db.onversionchange = () => {
          try {
            db.close();
          } catch {}
          this.dbPromise = null;
        };
        db.onerror = () => {
          this.dbPromise = null;
        };
        resolve(db);
      };

      request.onerror = () => {
        this.dbPromise = null;
        reject(request.error);
      };

      request.onblocked = () => {
        this.dbPromise = null;
        reject(new Error("IndexedDB upgrade blocked"));
      };
    });

    return this.dbPromise;
  }

  // executes indexeddb transaction with one auto-reconnect retry and zero unhandled rejections
  private async runTransaction<T>(
    storeName: CacheStore,
    mode: IDBTransactionMode,
    operation: (store: IDBObjectStore) => Promise<T>,
  ): Promise<T | null> {
    if (!this.isSupported) return null;

    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const db = await this.open();
        return await new Promise<T>((resolve, reject) => {
          try {
            const tx = db.transaction(storeName, mode);
            const store = tx.objectStore(storeName);
            tx.onerror = () => reject(tx.error);
            tx.onabort = () => reject(new Error("tx aborted"));
            operation(store).then(resolve, reject);
          } catch (err) {
            reject(err);
          }
        });
      } catch (err) {
        this.handleDbError(err);
        if (attempt === 0) {
          // retry once on fresh connection
          continue;
        }
      }
    }
    return null;
  }

  async getLikedSnapshot(owner: string): Promise<{ tracks: Track[]; revision?: string } | null> {
    return this.runTransaction("likedSnapshots", "readonly", store =>
      new Promise<{ tracks: Track[]; revision?: string } | null>((resolve, reject) => {
        const request = store.get(owner);
        request.onsuccess = () => {
          const value = request.result;
          if (Array.isArray(value)) resolve({ tracks: value });
          else if (Array.isArray(value?.tracks)) {
            resolve({ tracks: value.tracks, revision: typeof value.revision === "string" ? value.revision : undefined });
          } else resolve(null);
        };
        request.onerror = () => reject(request.error);
      }));
  }

  async putLikedSnapshot(owner: string, tracks: Track[], revision?: string): Promise<void> {
    await this.runTransaction("likedSnapshots", "readwrite", store =>
      new Promise<void>((resolve, reject) => {
        const request = store.put(revision === undefined ? tracks : { tracks, revision }, owner);
        request.onerror = () => reject(request.error);
        store.transaction.oncomplete = () => resolve();
      }));
  }

  async getTrack(id: string): Promise<CachedTrackRecord | null> {
    const mem = this.memTracks.get(id);
    if (mem) return mem;

    const result = await this.runTransaction("tracks", "readonly", (store) => {
      return new Promise<CachedTrackRecord | null>((resolve) => {
        const req = store.get(id);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => resolve(null);
      });
    });

    if (result) {
      this.memTracks.set(id, result);
      return result;
    }
    return this.memTracks.get(id) || null;
  }

  /** Read cached metadata for a set of IDs in one IndexedDB transaction. */
  async getTracks(ids: string[]): Promise<CachedTrackRecord[]> {
    const uniqueIds = [...new Set(ids)];
    const records = new Map<string, CachedTrackRecord>();
    for (const id of uniqueIds) {
      const cached = this.memTracks.get(id);
      if (cached) records.set(id, cached);
    }
    const missing = uniqueIds.filter((id) => !records.has(id));
    if (missing.length) {
      const loaded = await this.runTransaction("tracks", "readonly", (store) =>
        new Promise<CachedTrackRecord[]>((resolve) => {
          const found: CachedTrackRecord[] = [];
          let remaining = missing.length;
          const done = () => {
            remaining -= 1;
            if (remaining === 0) resolve(found);
          };
          for (const id of missing) {
            const request = store.get(id);
            request.onsuccess = () => {
              if (request.result) found.push(request.result as CachedTrackRecord);
              done();
            };
            request.onerror = done;
          }
        }),
      );
      for (const record of loaded ?? []) {
        records.set(record.id, record);
        this.memTracks.set(record.id, record);
      }
    }
    return uniqueIds.map((id) => records.get(id)).filter((record): record is CachedTrackRecord => Boolean(record));
  }

  async listTracks(): Promise<CachedTrackRecord[]> {
    const result = await this.runTransaction("tracks", "readonly", (store) => {
      return new Promise<CachedTrackRecord[]>((resolve) => {
        const records: CachedTrackRecord[] = [];
        const req = store.openCursor();
        req.onsuccess = () => {
          const cursor = req.result;
          if (cursor) {
            records.push(cursor.value as CachedTrackRecord);
            cursor.continue();
          } else {
            resolve(records);
          }
        };
        req.onerror = () => resolve([]);
      });
    });
    const records = result && result.length > 0 ? result : Array.from(this.memTracks.values());
    records.sort((a, b) => b.savedAt - a.savedAt);
    for (const record of records) this.memTracks.set(record.id, record);
    return records;
  }

  async putTrack(track: Track): Promise<void> {
    const record: CachedTrackRecord = {
      id: track.id,
      title: track.title,
      artists: track.artists,
      albumTitle: track.album?.title,
      albumId: track.album?.id,
      coverUrl: track.coverUrl,
      durationMs: track.durationMs,
      likedAt: track.likedAt,
      savedAt: Date.now(),
    };
    this.memTracks.set(track.id, record);

    await this.runTransaction("tracks", "readwrite", (store) => {
      return new Promise<void>((resolve, reject) => {
        const req = store.put(record);
        req.onsuccess = () => resolve();
        req.onerror = () => reject(req.error);
      });
    });
  }

  async getTotalTrackBytes(): Promise<number> {
    const result = await this.runTransaction("tracks", "readonly", (store) => {
      return new Promise<number>((resolve) => {
        let total = 0;
        const req = store.openCursor();
        req.onsuccess = () => {
          const cursor = req.result;
          if (cursor) {
            const val = cursor.value as CachedTrackRecord;
            total += JSON.stringify(val || {}).length * 2;
            cursor.continue();
          } else {
            resolve(total);
          }
        };
        req.onerror = () => resolve(0);
      });
    });

    if (result !== null && result !== undefined) {
      return result;
    }

    let total = 0;
    for (const item of this.memTracks.values()) {
      total += JSON.stringify(item || {}).length * 2;
    }
    return total;
  }

  async getStoreCount(storeName: CacheStore): Promise<number> {
    const result = await this.runTransaction(storeName, "readonly", (store) => {
      return new Promise<number>((resolve) => {
        const req = store.count();
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(0);
      });
    });

    if (result !== null && result !== undefined) return result;
    if (storeName === "tracks") return this.memTracks.size;
    if (storeName === "audio") return this.memAudio.size;
    if (storeName === "lyrics") return this.memLyrics.size;
    return this.memArtists.size;
  }

  private rememberAudio(trackId: string, record: CachedAudioRecord): void {
    this.memAudio.delete(trackId);
    this.memAudio.set(trackId, record);
    while (this.memAudio.size > MEM_AUDIO_LIMIT) {
      const oldest = this.memAudio.keys().next().value;
      if (oldest === undefined) break;
      this.memAudio.delete(oldest);
    }
  }

  async getAudio(trackId: string): Promise<CachedAudioRecord | null> {
    const mem = this.memAudio.get(trackId);
    if (mem) {
      this.rememberAudio(trackId, mem);
      return mem;
    }

    const result = await this.runTransaction("audio", "readonly", (store) => {
      return new Promise<CachedAudioRecord | null>((resolve) => {
        const req = store.get(trackId);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => resolve(null);
      });
    });

    if (result) {
      this.rememberAudio(trackId, result);
      return result;
    }
    return this.memAudio.get(trackId) || null;
  }

  async putAudio(trackId: string, blob: Blob, mimeType: string, lastPlayedAt?: number): Promise<void> {
    const existing = this.memAudio.get(trackId);
    const now = Date.now();
    const record: CachedAudioRecord = {
      trackId,
      blob,
      mimeType,
      byteSize: blob.size,
      savedAt: existing?.savedAt ?? now,
      lastPlayedAt: lastPlayedAt ?? now,
    };
    // Do not report a cached song until the disk transaction commits. A
    // successful request can still be followed by a quota/transaction failure.
    const db = await this.open();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction("audio", "readwrite");
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error("Audio cache write failed"));
      tx.onabort = () => reject(tx.error ?? new Error("Audio cache write aborted"));
      tx.objectStore("audio").put(record);
    });
    this.rememberAudio(trackId, record);
  }

  async touchAudio(trackId: string): Promise<void> {
    const record = await this.getAudio(trackId);
    if (!record) return;
    record.lastPlayedAt = Date.now();
    this.rememberAudio(trackId, record);

    await this.runTransaction("audio", "readwrite", (store) => {
      return new Promise<void>((resolve) => {
        const req = store.put(record);
        req.onsuccess = () => resolve();
        req.onerror = () => resolve();
      });
    });
  }

  async getOldestAudioRecords(): Promise<Pick<CachedAudioRecord, "trackId" | "byteSize" | "savedAt" | "lastPlayedAt">[]> {
    type Entry = Pick<CachedAudioRecord, "trackId" | "byteSize" | "savedAt" | "lastPlayedAt">;
    const toEntry = ({ trackId, byteSize, blob, savedAt, lastPlayedAt }: CachedAudioRecord): Entry =>
      ({ trackId, byteSize: byteSize || blob?.size || 0, savedAt, lastPlayedAt });
    const result = await this.runTransaction("audio", "readonly", (store) => {
      return new Promise<Entry[]>((resolve) => {
        const records: Entry[] = [];
        const req = store.openCursor();
        req.onsuccess = () => {
          const cursor = req.result;
          if (cursor) {
            records.push(toEntry(cursor.value as CachedAudioRecord));
            cursor.continue();
          } else {
            records.sort((a, b) => (a.lastPlayedAt ?? a.savedAt) - (b.lastPlayedAt ?? b.savedAt));
            resolve(records);
          }
        };
        req.onerror = () => resolve([]);
      });
    });

    if (result && result.length > 0) {
      return result;
    }

    const memList = Array.from(this.memAudio.values(), toEntry);
    memList.sort((a, b) => (a.lastPlayedAt ?? a.savedAt) - (b.lastPlayedAt ?? b.savedAt));
    return memList;
  }

  async listAudioEntries(): Promise<Omit<CachedAudioRecord, "blob">[]> {
    const result = await this.runTransaction("audio", "readonly", store => new Promise<Omit<CachedAudioRecord, "blob">[]>((resolve, reject) => {
      const items: Omit<CachedAudioRecord, "blob">[] = [];
      const request = store.openCursor();
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) { resolve(items); return; }
        const { blob, ...entry } = cursor.value as CachedAudioRecord;
        items.push(entry);
        cursor.continue();
      };
      request.onerror = () => reject(request.error);
    }));
    return (result ?? Array.from(this.memAudio.values()).map(({ blob, ...entry }) => entry))
      .sort((a, b) => (b.lastPlayedAt ?? b.savedAt) - (a.lastPlayedAt ?? a.savedAt));
  }

  async hasAudio(trackId: string): Promise<boolean> {
    if (this.memAudio.has(trackId)) return true;

    const result = await this.runTransaction("audio", "readonly", (store) => {
      return new Promise<boolean>((resolve) => {
        const req = store.count(IDBKeyRange.only(trackId));
        req.onsuccess = () => resolve(req.result > 0);
        req.onerror = () => resolve(false);
      });
    });

    return result ?? this.memAudio.has(trackId);
  }

  async deleteAudio(trackId: string): Promise<void> {
    this.memAudio.delete(trackId);

    await this.runTransaction("audio", "readwrite", (store) => {
      return new Promise<void>((resolve) => {
        const req = store.delete(trackId);
        req.onsuccess = () => resolve();
        req.onerror = () => resolve();
      });
    });
  }

  async getTotalAudioBytes(): Promise<number> {
    const result = await this.runTransaction("audio", "readonly", (store) => {
      return new Promise<number>((resolve) => {
        let total = 0;
        const req = store.openCursor();
        req.onsuccess = () => {
          const cursor = req.result;
          if (cursor) {
            const val = cursor.value as CachedAudioRecord;
            total += val.byteSize || val.blob?.size || 0;
            cursor.continue();
          } else {
            resolve(total);
          }
        };
        req.onerror = () => resolve(0);
      });
    });

    if (result !== null && result !== undefined) {
      return result;
    }

    let total = 0;
    for (const item of this.memAudio.values()) {
      total += item.byteSize || 0;
    }
    return total;
  }

  async getLyrics(trackId: string): Promise<CachedLyricsRecord | null> {
    const mem = this.memLyrics.get(trackId);
    if (mem) return mem;

    const result = await this.runTransaction("lyrics", "readonly", (store) => {
      return new Promise<CachedLyricsRecord | null>((resolve) => {
        const req = store.get(trackId);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => resolve(null);
      });
    });

    if (result) {
      if (!result.providers) {
        result.providers = {};
        if (result.candidate) {
          result.providers[result.candidate.provider.toLowerCase().trim()] =
            result.candidate;
        }
        if (result.availableProviders) {
          for (const opt of result.availableProviders) {
            if (opt.candidate) {
              result.providers[opt.provider.toLowerCase().trim()] =
                opt.candidate;
            }
          }
        }
      }
      this.memLyrics.set(trackId, result);
      return result;
    }
    return this.memLyrics.get(trackId) || null;
  }

  async putLyrics(record: CachedLyricsRecord): Promise<void> {
    const providers: Record<string, LyricsCandidate> = {
      ...(record.providers || {}),
    };

    if (record.candidate && shouldCacheLyricsCandidate(record.candidate)) {
      providers[record.candidate.provider.toLowerCase().trim()] =
        record.candidate;
    }

    if (record.availableProviders) {
      for (const opt of record.availableProviders) {
        if (opt.candidate && shouldCacheLyricsCandidate(opt.candidate)) {
          providers[opt.candidate.provider.toLowerCase().trim()] =
            opt.candidate;
        }
      }
    }

    const validCandidates = Object.values(providers).filter(
      shouldCacheLyricsCandidate,
    );
    if (validCandidates.length === 0) {
      return;
    }

    const validOptions: LyricsProviderOption[] = validCandidates
      .map((c) => ({
        provider: c.provider,
        syncLevel: c.syncLevel,
        quality: c.quality.total,
        candidate: c,
      }))
      .sort((a, b) => compareLyricsCandidates(a.candidate, b.candidate));

    const primaryCandidate =
      record.candidate && shouldCacheLyricsCandidate(record.candidate)
        ? record.candidate
        : validOptions[0].candidate;

    const sanitizedRecord: CachedLyricsRecord = {
      ...record,
      syncLevel: primaryCandidate.syncLevel,
      quality: primaryCandidate.quality.total,
      activeProvider: primaryCandidate.provider,
      rawLyrics: primaryCandidate.lyrics.content,
      rawFormat: primaryCandidate.lyrics.format,
      candidate: primaryCandidate,
      providers,
      availableProviders: validOptions,
    };

    this.memLyrics.set(record.trackId, sanitizedRecord);

    await this.runTransaction("lyrics", "readwrite", (store) => {
      return new Promise<void>((resolve, reject) => {
        const req = store.put(sanitizedRecord);
        req.onsuccess = () => resolve();
        req.onerror = () => reject(req.error);
      });
    });
  }

  async updateLyricsChecked(trackId: string): Promise<void> {
    const existing = await this.getLyrics(trackId);
    if (!existing) return;
    existing.lastCheckedAt = Date.now();
    await this.putLyrics(existing);
  }

  async getTotalLyricsBytes(): Promise<number> {
    const result = await this.runTransaction("lyrics", "readonly", (store) => {
      return new Promise<number>((resolve) => {
        let total = 0;
        const req = store.openCursor();
        req.onsuccess = () => {
          const cursor = req.result;
          if (cursor) {
            const val = cursor.value as CachedLyricsRecord;
            let recordBytes = 0;
            if (val.providers) {
              for (const cand of Object.values(val.providers)) {
                recordBytes += (cand.lyrics?.content?.length || 0) * 2;
              }
            } else {
              recordBytes = (val.rawLyrics?.length || 0) * 2;
            }
            total += recordBytes;
            cursor.continue();
          } else {
            resolve(total);
          }
        };
        req.onerror = () => resolve(0);
      });
    });

    if (result !== null && result !== undefined) {
      return result;
    }

    let total = 0;
    for (const item of this.memLyrics.values()) {
      let recordBytes = 0;
      if (item.providers) {
        for (const cand of Object.values(item.providers)) {
          recordBytes += (cand.lyrics?.content?.length || 0) * 2;
        }
      } else {
        recordBytes = (item.rawLyrics?.length || 0) * 2;
      }
      total += recordBytes;
    }
    return total;
  }

  async getArtist(id: string): Promise<CachedArtistRecord | null> {
    const mem = this.memArtists.get(id);
    if (mem) return mem;

    const result = await this.runTransaction("artists", "readonly", (store) => {
      return new Promise<CachedArtistRecord | null>((resolve) => {
        const req = store.get(id);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => resolve(null);
      });
    });

    if (result) {
      this.memArtists.set(id, result);
      return result;
    }
    return this.memArtists.get(id) || null;
  }

  async putArtist(record: CachedArtistRecord): Promise<void> {
    this.memArtists.set(record.id, record);

    await this.runTransaction("artists", "readwrite", (store) => {
      return new Promise<void>((resolve, reject) => {
        const req = store.put(record);
        req.onsuccess = () => resolve();
        req.onerror = () => reject(req.error);
      });
    });
  }

  async updateArtistChecked(id: string): Promise<void> {
    const existing = await this.getArtist(id);
    if (!existing) return;
    existing.lastCheckedAt = Date.now();
    await this.putArtist(existing);
  }

  async getTotalArtistBytes(): Promise<number> {
    const result = await this.runTransaction("artists", "readonly", (store) => {
      return new Promise<number>((resolve) => {
        let total = 0;
        const req = store.openCursor();
        req.onsuccess = () => {
          const cursor = req.result;
          if (cursor) {
            const val = cursor.value as CachedArtistRecord;
            total += JSON.stringify(val.data || {}).length * 2;
            cursor.continue();
          } else {
            resolve(total);
          }
        };
        req.onerror = () => resolve(0);
      });
    });

    if (result !== null && result !== undefined) {
      return result;
    }

    let total = 0;
    for (const item of this.memArtists.values()) {
      total += JSON.stringify(item.data || {}).length * 2;
    }
    return total;
  }

  async clearStore(storeName: CacheStore): Promise<void> {
    const db = await this.open();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(storeName, "readwrite");
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error("Cache clear failed"));
      tx.onabort = () => reject(tx.error ?? new Error("Cache clear aborted"));
      tx.objectStore(storeName).clear();
    });
    if (storeName === "tracks") this.memTracks.clear();
    if (storeName === "audio") this.memAudio.clear();
    if (storeName === "lyrics") this.memLyrics.clear();
    if (storeName === "artists") this.memArtists.clear();
  }

  async close(): Promise<void> {
    if (this.dbPromise) {
      try {
        const db = await this.dbPromise;
        db.close();
      } catch {}
      this.dbPromise = null;
    }
  }

  async clearAll(): Promise<void> {
    this.memTracks.clear();
    this.memAudio.clear();
    this.memLyrics.clear();
    this.memArtists.clear();
    await this.clearStore("audio");
    await this.clearStore("tracks");
    await this.clearStore("lyrics");
    await this.clearStore("artists");
    await this.clearStore("likedSnapshots");
  }
}

export const linerDb = new LinerDb();
