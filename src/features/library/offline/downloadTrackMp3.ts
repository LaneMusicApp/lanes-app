import { downloadPlaybackAudio } from "@/features/player/engine/downloadPlaybackAudio";
import { resolvePlaybackStream } from "@/features/player/engine/streamResolver";
import { usePlayerStore } from "@/features/player/store/playerStore";
import { isNativeApp } from "@/shared/platform/native";
import { downloadsDb } from "@/shared/storage/downloadsDb";
import { linerDb } from "@/shared/storage/linerDb";
import type { Track } from "@/shared/types";

const MP3_TYPE = "audio/mpeg";

function isMp3(buffer: ArrayBuffer): boolean {
  const bytes = new Uint8Array(buffer);
  let start = 0;
  if (bytes.length >= 10 && bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) {
    const tagSize = (bytes[6] << 21) | (bytes[7] << 14) | (bytes[8] << 7) | bytes[9];
    start = 10 + tagSize;
    if (bytes[3] === 4 && (bytes[5] & 0x10)) start += 10;
  }
  // Frame sync, a valid MPEG version and Layer III (excludes ADTS/AAC).
  return start + 3 < bytes.length && bytes[start] === 0xff &&
    (bytes[start + 1] & 0xe6) === 0xe2 && (bytes[start + 1] & 0x18) !== 0x08 &&
    (bytes[start + 2] & 0xf0) !== 0xf0 && (bytes[start + 2] & 0x0c) !== 0x0c;
}

async function encodeMp3(source: Blob, signal: AbortSignal): Promise<Blob> {
  const bytes = await source.arrayBuffer();
  signal.throwIfAborted();
  if (isMp3(bytes)) return source.slice(0, source.size, MP3_TYPE);

  const sampleRate = 44100;
  const decoder = new OfflineAudioContext(1, 1, sampleRate);
  let audio = await decoder.decodeAudioData(bytes);
  signal.throwIfAborted();
  if (audio.numberOfChannels > 2) {
    const mix = new OfflineAudioContext(2, audio.length, sampleRate);
    const input = mix.createBufferSource();
    input.buffer = audio;
    input.connect(mix.destination);
    input.start();
    audio = await mix.startRendering();
    signal.throwIfAborted();
  }

  const channels = Array.from({ length: audio.numberOfChannels }, (_, index) => audio.getChannelData(index).slice());
  const worker = new Worker(new URL("./encodeMp3.worker.ts", import.meta.url), { type: "module" });
  let onAbort: () => void = () => {};
  try {
    return await new Promise<Blob>((resolve, reject) => {
      onAbort = () => reject(signal.reason);
      signal.addEventListener("abort", onAbort, { once: true });
      worker.onmessage = ({ data }: MessageEvent<Blob | null>) => {
        if (data?.size) resolve(data);
        else reject(new Error("MP3 encoding failed"));
      };
      worker.onerror = () => reject(new Error("MP3 encoder could not run"));
      worker.postMessage({ channels, sampleRate }, channels.map(channel => channel.buffer));
    });
  } finally {
    signal.removeEventListener("abort", onAbort);
    worker.terminate();
  }
}

async function shareMp3(blob: Blob, filename: string, signal: AbortSignal) {
  const [{ Filesystem, Directory }, { Share }] = await Promise.all([
    import("@capacitor/filesystem"),
    import("@capacitor/share"),
  ]);
  const data = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",", 2)[1]);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
  signal.throwIfAborted();
  const path = `track-exports/${crypto.randomUUID()}`;
  const file = await Filesystem.writeFile({
    path: `${path}/${filename}`,
    directory: Directory.Cache,
    recursive: true,
    data,
  });
  try {
    signal.throwIfAborted();
    await Share.share({ files: [file.uri] });
  } catch (error) {
    if (!(error instanceof Error && error.message === "Share canceled")) throw error;
  } finally {
    // Let the receiving app open the shared file after the sheet closes.
    setTimeout(() => {
      void Filesystem.rmdir({ path, directory: Directory.Cache, recursive: true }).catch(() => {});
    }, 300_000);
  }
}

export async function downloadTrackMp3(track: Track, signal: AbortSignal): Promise<void> {
  const cached = await downloadsDb.get(track.id).catch(() => undefined)
    ?? await linerDb.getAudio(track.id).catch(() => null);
  signal.throwIfAborted();
  let source = cached?.blob;
  if (!source?.size) {
    const stream = await resolvePlaybackStream(track, signal, usePlayerStore.getState().audioQuality);
    source = (await downloadPlaybackAudio(stream, signal)) ?? undefined;
  }
  if (!source?.size) throw new Error("No audio to export");

  const blob = await encodeMp3(source, signal);
  signal.throwIfAborted();
  const base = [track.artists, track.title].filter(Boolean).join(" - ")
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_")
    .slice(0, 80).trim().replace(/\.+$/, "");
  const filename = `${base || "track"}.mp3`;
  if (isNativeApp()) {
    await shareMp3(blob, filename, signal);
    return;
  }

  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
