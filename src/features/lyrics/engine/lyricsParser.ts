import { detectParser, LRCParser, PlainParser, type Lyric, type LyricPart } from "@braccato/parsers";

export interface WordData {
  timeMs: number;
  endMs: number;
  text: string;
  isBackground?: boolean;
}

export interface SyncedLine {
  timeMs: number;
  durationMs?: number;
  text: string;
  isInstrumental?: boolean;
  words?: WordData[];
}

export interface ParsedLyrics {
  braccatoLyrics: Lyric[];
  syncedLines: SyncedLine[];
  plainLyrics: string | null;
}

const LRC_CUE = /^\s*((?:\[\d+:\d+(?:[.,:]\d+)?\]\s*)+)(.*)$/;
const LRC_WORD = /<(\d+):(\d+)(?:[.,:](\d+))?>/g;

function lrcTimeMs(minutes: string, seconds: string, fraction = ""): number {
  return Number(minutes) * 60_000 + Number(seconds) * 1_000 + Number(fraction.padEnd(3, "0").slice(0, 3));
}

function lrcTimestamp(ms: number): string {
  return `${Math.floor(ms / 60_000)}:${((ms % 60_000) / 1_000).toFixed(3)}`;
}

function normalizeLrc(raw: string): string | null {
  const cues: { time: number; line: string }[] = [];
  let offset = 0;
  for (const line of raw.split(/\r?\n/)) {
    const offsetTag = line.match(/^\s*\[offset:\s*([+-]?\d+)\s*\]\s*$/i);
    if (offsetTag) offset = Number(offsetTag[1]);
    const cue = line.match(LRC_CUE);
    if (!cue) continue;

    // Each tag is a separate occurrence. Sort before Braccato infers durations
    // from the next line, and keep enhanced word tags relative to the first cue.
    const starts = Array.from(cue[1].matchAll(/\[(\d+):(\d+)(?:[.,:](\d+))?\]/g),
      ([, minutes, seconds, fraction]) => lrcTimeMs(minutes, seconds, fraction));
    for (const time of new Set(starts)) {
      const hasPrefix = cue[2].search(LRC_WORD) > 0;
      const text = cue[2].replace(LRC_WORD, (_tag, minutes, seconds, fraction) => {
        const wordTime = Math.max(0, lrcTimeMs(minutes, seconds, fraction) + time - starts[0]);
        return `<${lrcTimestamp(wordTime)}>`;
      });
      const timestamp = lrcTimestamp(time);
      cues.push({ time, line: `[${timestamp}]${hasPrefix ? `<${timestamp}>` : ""}${text}` });
    }
  }
  if (!cues.length) return null;
  // Braccato's parser expects the offset in seconds; LRC stores milliseconds.
  return [`[offset:${offset / 1_000}]`, ...cues.sort((a, b) => a.time - b.time).map(cue => cue.line)].join("\n");
}

function tryParseRichsync(raw: string): Lyric[] | null {
  const trimmed = raw.trim();
  if (!trimmed.startsWith("[")) return null;
  try {
    const lines = JSON.parse(trimmed);
    if (!Array.isArray(lines) || lines.length === 0 || typeof lines[0]?.ts !== "number") {
      return null;
    }
    return lines.map((line: any): Lyric => {
      const startMs = Math.round(line.ts * 1000);
      const endMs = Math.round(line.te * 1000);
      const durationMs = Math.max(0, endMs - startMs);
      const wordsArray: { c: string; o?: number }[] = Array.isArray(line.l) ? line.l : [];

      // Musixmatch richsync emits spaces as standalone tokens { c: " ", o: ... }.
      // Merge whitespace tokens into preceding word so words carry their natural trailing space.
      const mergedWords: { c: string; o?: number }[] = [];
      for (const w of wordsArray) {
        if (!w || typeof w.c !== "string") continue;
        if (w.c.trim().length === 0) {
          if (mergedWords.length > 0) {
            mergedWords[mergedWords.length - 1] = {
              ...mergedWords[mergedWords.length - 1],
              c: mergedWords[mergedWords.length - 1].c + w.c,
            };
          }
        } else {
          mergedWords.push(w);
        }
      }

      const text = mergedWords.map((w) => w.c).join("");

      const parts: LyricPart[] = mergedWords.map((w, i, arr): LyricPart => {
        const rawOffsetMs = Math.round((w.o ?? 0) * 1000);
        const wordStart = rawOffsetMs >= startMs ? rawOffsetMs : startMs + rawOffsetMs;
        const nextRaw = arr[i + 1]?.o;
        const nextWordStart =
          nextRaw !== undefined
            ? (Math.round((nextRaw ?? 0) * 1000) >= startMs
                ? Math.round((nextRaw ?? 0) * 1000)
                : startMs + Math.round((nextRaw ?? 0) * 1000))
            : endMs;
        return {
          startTimeMs: wordStart,
          durationMs: Math.max(0, nextWordStart - wordStart),
          words: w.c,
        };
      });

      return {
        startTimeMs: startMs,
        durationMs,
        words: text,
        parts: parts.length > 0 ? parts : undefined,
      };
    });
  } catch {
    return null;
  }
}

function tryParseMxmSubtitles(raw: string): Lyric[] | null {
  const trimmed = raw.trim();
  if (!trimmed.startsWith("[")) return null;
  try {
    const lines = JSON.parse(trimmed);
    if (!Array.isArray(lines) || lines.length === 0 || typeof lines[0]?.time?.total !== "number") {
      return null;
    }
    return lines
      .map((line: any): Lyric | null => {
        const text = typeof line.text === "string" ? line.text.trim() : "";
        if (!text) return null;
        const startMs = Math.round(Number(line.time?.total ?? 0) * 1000);
        return {
          startTimeMs: startMs,
          durationMs: 0,
          words: text,
        };
      })
      .filter((l): l is Lyric => Boolean(l));
  } catch {
    return null;
  }
}

export function parseRawLyrics(
  raw: string,
  _format?: string,
  songDurationMs?: number,
): ParsedLyrics {
  if (!raw || !raw.trim()) {
    return { braccatoLyrics: [], syncedLines: [], plainLyrics: null };
  }

  const trimmed = raw.trim();

  try {
    const richsyncLyrics = tryParseRichsync(trimmed);
    const mxmSubtitles = richsyncLyrics ? null : tryParseMxmSubtitles(trimmed);
    let braccatoLyrics = richsyncLyrics ?? mxmSubtitles;
    if (!braccatoLyrics) {
      const parser = detectParser(trimmed);
      const lrc = parser === LRCParser || parser === PlainParser ? normalizeLrc(trimmed) : null;
      braccatoLyrics = lrc ? LRCParser.parse(lrc, songDurationMs) : parser.parse(trimmed, songDurationMs);
    }

    if (!braccatoLyrics || braccatoLyrics.length === 0) {
      return {
        braccatoLyrics: [],
        syncedLines: [],
        plainLyrics: trimmed || null,
      };
    }

    const syncedLines: SyncedLine[] = braccatoLyrics.map((line) => ({
      timeMs: line.startTimeMs,
      durationMs: line.durationMs,
      text: line.words,
      isInstrumental: Boolean((line as any).isInstrumental),
      words: line.parts?.map((p) => ({
        timeMs: p.startTimeMs,
        endMs: p.startTimeMs + p.durationMs,
        text: p.words,
        isBackground: p.isBackground,
      })),
    }));

    const plainLyrics = braccatoLyrics.map((l) => l.words).join("\n").trim();

    return {
      braccatoLyrics,
      syncedLines,
      plainLyrics: plainLyrics || null,
    };
  } catch {
    return { braccatoLyrics: [], syncedLines: [], plainLyrics: trimmed || null };
  }
}

export function applyLyricsOffset(
  parsed: {
    braccatoLyrics: Lyric[];
    syncedLines: SyncedLine[];
  },
  offsetMs: number,
): {
  braccatoLyrics: Lyric[];
  syncedLines: SyncedLine[];
} {
  if (!offsetMs) {
    return parsed;
  }

  const braccatoLyrics: Lyric[] = parsed.braccatoLyrics.map((line) => {
    const startTimeMs = Math.max(0, line.startTimeMs + offsetMs);
    const parts = line.parts?.map((part) => ({
      ...part,
      startTimeMs: Math.max(0, part.startTimeMs + offsetMs),
    }));
    const timedRomanization = line.timedRomanization?.map((part) => ({
      ...part,
      startTimeMs: Math.max(0, part.startTimeMs + offsetMs),
    }));
    return {
      ...line,
      startTimeMs,
      ...(parts ? { parts } : {}),
      ...(timedRomanization ? { timedRomanization } : {}),
    };
  });

  const syncedLines = parsed.syncedLines.map((line) => {
    const timeMs = Math.max(0, line.timeMs + offsetMs);
    const words = line.words?.map((word) => ({
      ...word,
      timeMs: Math.max(0, word.timeMs + offsetMs),
      endMs: Math.max(0, word.endMs + offsetMs),
    }));
    return {
      ...line,
      timeMs,
      ...(words ? { words } : {}),
    };
  });

  return { braccatoLyrics, syncedLines };
}
