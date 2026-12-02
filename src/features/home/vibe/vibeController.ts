import { playerEngine, setRadioRefillProvider } from "@/features/player/engine/playerEngine";
import { usePlayerStore } from "@/features/player/store/playerStore";
import { canRecommend } from "@/features/player/store/recommendationPreferences";
import { api, toClientTrack } from "@/shared/api";
import { loadListeningSignals } from "../hooks/listeningSignals";
import type { Track } from "@/shared/types/track";
import { shuffle } from "@/shared/utils/shuffle";
import { isNativeApp } from "@/shared/platform/native";
import { diag } from "@/shared/platform/diag";
import { languageFilter } from "./trackLanguage";
import { isOtherVibeLanguage, isVibeRegion, OTHER_VIBE_LANGUAGES, VIBE_REGION_LANGUAGES, vibeRegionForLanguage } from "./vibeLanguages";
import { collectAvailable, within } from "./vibeRequests";
import { isVibeTrack } from "./vibeTrack";
import {
  affinity,
  buildTaste,
  NO_VIBE_SETTINGS,
  pickWeighted,
  selectFresh,
  VIBE_CHARACTERS,
  VIBE_LANGUAGES,
  VIBE_MOODS,
  type TasteProfile,
  type VibeLanguage,
  type VibeMood,
  type VibeSettings,
} from "./vibeTaste";

// "My Vibe": an endless personal stream. Every batch is grown with the radio
// engine from a few seeds drawn from what the listener likes and plays (and
// likes / skips during the vibe), then filtered to music they haven't heard.
// With a mood picked, seeds and picks lean on tracks from mood playlists by
// artists the listener likes, and radio from those keeps the mood.

export type { VibeMood, VibeCharacter, VibeLanguage, VibeSettings } from "./vibeTaste";

const VIBE_CONTEXT_PREFIX = "radio:vibe:";
const RECENT_SEEDS_KEY = "lane_vibe_recent_seeds";
const SETTINGS_KEY = "lane_vibe_settings";
const BATCH = 20;
// the listener waits for the first batch: the lyrics lookups that decide the
// language get this long in all (refills run in the background, with more time)
const START_LANGUAGE_BUDGET_MS = 1500;
const REFILL_LANGUAGE_BUDGET_MS = 16000;

function recentSeeds(): string[] {
  try {
    return JSON.parse(localStorage.getItem(RECENT_SEEDS_KEY) || "[]") as string[];
  } catch {
    return [];
  }
}

function rememberSeeds(ids: string[]): void {
  try {
    const next = [...ids, ...recentSeeds().filter((x) => !ids.includes(x))].slice(0, 30);
    localStorage.setItem(RECENT_SEEDS_KEY, JSON.stringify(next));
  } catch {}
}

function pick<T extends string>(value: unknown, allowed: readonly T[]): T | null {
  return typeof value === "string" && (allowed as readonly string[]).includes(value) ? (value as T) : null;
}

function cleanSettings(raw: Partial<Record<keyof VibeSettings, unknown>> | null | undefined): VibeSettings {
  const language = raw?.language;
  return {
    character: pick(raw?.character, VIBE_CHARACTERS),
    mood: pick(raw?.mood, VIBE_MOODS),
    // "foreign" was the old name of the English filter
    language: pick(
      language === "foreign" ? "english"
        : typeof language === "string" ? vibeRegionForLanguage(language) : language,
      VIBE_LANGUAGES,
    ),
  };
}

export function storedSettings(): VibeSettings {
  try {
    return cleanSettings(JSON.parse(localStorage.getItem(SETTINGS_KEY) || "null"));
  } catch {
    return NO_VIBE_SETTINGS;
  }
}

export function storeSettings(settings: VibeSettings): void {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {}
}

export function sameSettings(a: VibeSettings, b: VibeSettings): boolean {
  return a.character === b.character && a.mood === b.mood && a.language === b.language;
}

/**
 * The context itself says it's a vibe (radio:vibe:…), so a vibe restored after
 * the app restarts (resume playback) keeps refilling as a vibe, with its settings.
 */
export function isVibeContext(playbackContext: string | null | undefined): boolean {
  return typeof playbackContext === "string" && playbackContext.startsWith(VIBE_CONTEXT_PREFIX);
}

/** the settings a vibe context was started with: radio:vibe:<character>:<mood>:<language>:<id> */
export function vibeSettingsOf(playbackContext: string | null | undefined): VibeSettings | null {
  if (!isVibeContext(playbackContext)) return null;
  const [, , character, mood, language] = playbackContext!.split(":");
  return cleanSettings({ character, mood, language });
}

// ---- signals ----------------------------------------------------------------

type ApiTrackInput = Parameters<typeof toClientTrack>[0];

function loadSignals(): Promise<{ liked: Track[]; history: Track[] }> {
  return loadListeningSignals(300, 200);
}

/** what happened during the current vibe: plays that were skipped early */
const session = { played: new Map<string, Track>(), skipped: new Map<string, Track>() };
let lastTrack: { track: Track; context: string | null } | null = null;

usePlayerStore.subscribe((state, prev) => {
  if (state.currentTrack?.id === prev.currentTrack?.id) return;
  const before = lastTrack;
  lastTrack = state.currentTrack ? { track: state.currentTrack, context: state.playbackContext } : null;
  if (!before || !isVibeContext(before.context)) return;
  session.played.set(before.track.id, before.track);
  // going back to the previous track isn't a "not for me"
  if (state.playbackContext === before.context && state.currentIndex >= 0 && state.currentIndex < prev.currentIndex) return;
  // left within 25 s (and not near the end): counts as "not for me"
  const duration = prev.durationMs || before.track.durationMs || 0;
  if (prev.positionMs < 25_000 && (duration === 0 || prev.positionMs < duration - 5000)) {
    session.skipped.set(before.track.id, before.track);
  }
});

// ---- mood pools ---------------------------------------------------------------

type PoolKey = VibeMood | "instrumental" | "popular";

// with a language picked the mood is looked for in that language, so
// "energetic + Russian" starts from Russian energetic playlists
const MOOD_QUERIES_RU: Record<PoolKey, string[]> = {
  energetic: ["энергичная русская музыка", "русский рэп качает", "русские треки для тренировки"],
  happy: ["весёлые русские песни", "русские хиты для настроения", "позитивные русские треки"],
  instrumental: ["музыка без слов", "instrumental music", "lofi beats"],
  popular: ["русские хиты", "топ русских песен", "популярные русские треки"],
  calm: ["спокойная русская музыка", "русский чилл", "русские песни для души"],
  sad: ["грустные русские песни", "русский грустный рэп", "печальные русские треки"],
};
const MOOD_QUERIES_UA: Record<PoolKey, string[]> = {
  energetic: ["енергійна українська музика", "український реп", "українські треки для тренувань"],
  happy: ["веселі українські пісні", "українські хіти для настрою", "позитивна українська музика"],
  instrumental: ["музика без слів", "instrumental music", "lofi beats"],
  popular: ["українські хіти", "топ українських пісень", "популярна українська музика"],
  calm: ["спокійна українська музика", "український чіл", "українські пісні для душі"],
  sad: ["сумні українські пісні", "український сумний реп", "сумна українська музика"],
};
const MOOD_QUERIES_EN: Record<PoolKey, string[]> = {
  energetic: ["workout hits", "upbeat songs", "high energy rap"],
  happy: ["feel good hits", "happy songs", "good vibes playlist"],
  instrumental: ["instrumental music", "lofi beats", "piano instrumental"],
  popular: ["English language hits", "popular songs in English"],
  calm: ["chill vibes", "relaxing songs", "acoustic chill"],
  sad: ["sad songs", "melancholic", "sad rap"],
};
const MOOD_QUERIES: Record<PoolKey, string[]> = {
  energetic: ["энергичная музыка", "workout hits", "upbeat songs"],
  happy: ["весёлые песни", "feel good hits", "happy songs"],
  instrumental: ["музыка без слов", "instrumental music", "lofi beats"],
  popular: ["хиты", "top hits", "trending songs"],
  calm: ["спокойная музыка", "chill vibes", "relaxing songs"],
  sad: ["грустные песни", "sad songs", "melancholic"],
};
const moodPools = new Map<string, { promise: Promise<Track[]>; expires: number }>();

function moodPool(mood: PoolKey, language: VibeLanguage | null = null): Promise<Track[]> {
  const key = `${mood}:${language ?? "-"}`;
  const baseQueries =
    language === "russian"
      ? MOOD_QUERIES_RU
      : language === "ukrainian"
        ? MOOD_QUERIES_UA
        : language === "english"
          ? MOOD_QUERIES_EN
          : MOOD_QUERIES;
  let queries = baseQueries[mood].slice(0, 2);
  if (language && isVibeRegion(language)) {
    queries = [OTHER_VIBE_LANGUAGES[language][3], ...Object.values(VIBE_REGION_LANGUAGES[language]).map(([, query]) => query)].map(query =>
      mood === "popular" ? query : `${query} ${MOOD_QUERIES_EN[mood][0]}`);
  } else if (isOtherVibeLanguage(language) && language !== "ukrainian") {
    const nativeQuery = OTHER_VIBE_LANGUAGES[language][3];
    queries = MOOD_QUERIES_EN[mood].slice(0, 2).map(q => `${nativeQuery} ${q}`);
    if (mood === "popular") queries = [nativeQuery, `${nativeQuery} top hits`];
  }
  const cached = moodPools.get(key);
  let pool = cached && cached.expires > Date.now() ? cached.promise : undefined;
  if (!pool) {
    // Direct song results race playlist discovery. A single slow playlist must
    // not hold the first song hostage, and an empty pool must be retryable.
    const requests = queries.flatMap(q => [
      api.search(q, "track").then(r => r.items.flatMap(item =>
        item.type === "track" ? [toClientTrack(item as ApiTrackInput)] : []).filter(isVibeTrack)),
      within(api.search(q, "playlist"), 2000, { items: [] }).then(async r => {
        const playlists = r.items.filter(item => item.type === "playlist").slice(0, 2);
        return collectAvailable(playlists.map(p => api.getPlaylist(p.id).then(d => d.tracks.map(t => toClientTrack(t)).filter(isVibeTrack))), 2500, 30);
      }),
    ]);
    pool = collectAvailable(requests, 4500, 20);
    const entry = { promise: pool, expires: Date.now() + 10 * 60_000 };
    moodPools.set(key, entry);
    void pool.then(tracks => { if (!tracks.length && moodPools.get(key) === entry) moodPools.delete(key); });
  }
  return pool;
}

// ---- batches ------------------------------------------------------------------

interface Fallback {
  liked?: Track[];
  recent?: Track[];
  trending?: Track[];
}

async function radioFor(seed: Track, k = 25): Promise<Track[]> {
  return api
    .getRadio(seed.id, { k })
    .then((r) => (r.items || []).map((item) => toClientTrack(item)).filter(isVibeTrack))
    .catch(() => []);
}

async function nextBatch(
  settings: VibeSettings,
  exclude: Set<string>,
  fallback?: Fallback,
  languageBudgetMs = REFILL_LANGUAGE_BUDGET_MS,
  runKind: "start" | "refill" = "refill",
  useFallbackSignals = false,
): Promise<Track[]> {
  const startedAt = performance.now();
  let phaseAt = startedAt;
  let signalsMs = 0;
  let poolsMs = 0;
  let radioMs = 0;
  const report = (selected: number, candidates = 0) => {
    if (isNativeApp()) diag(`my-wave ${runKind}: signals=${useFallbackSignals ? "fallback" : `${signalsMs}ms`} pools=${poolsMs}ms radio=${radioMs}ms filter+pick=${Math.round(performance.now() - phaseAt)}ms candidates=${candidates} selected=${selected} total=${Math.round(performance.now() - startedAt)}ms`);
  };
  const { mood, character, language } = settings;
  const loaded = useFallbackSignals
    ? { liked: (fallback?.liked ?? []).slice(0, 300), history: (fallback?.recent ?? []).slice(0, 200) }
    : await within(loadSignals(), runKind === "start" ? 1500 : 5000, { liked: [] as Track[], history: [] as Track[] });
  signalsMs = Math.round(performance.now() - phaseAt);
  phaseAt = performance.now();
  const liked = (loaded.liked.length ? loaded.liked : fallback?.liked ?? []).filter(isVibeTrack);
  const history = (loaded.history.length ? loaded.history : fallback?.recent ?? []).filter(isVibeTrack);
  const trending = (fallback?.trending ?? []).filter(isVibeTrack);
  const likedIds = new Set(liked.map((t) => t.id));
  const taste: TasteProfile = buildTaste({
    liked,
    history,
    sessionLiked: [...session.played.values()].filter((t) => likedIds.has(t.id)),
    sessionSkipped: [...session.skipped.values()].filter((t) => !likedIds.has(t.id)),
  });
  // a listener with no history yet still gets a stream
  if (taste.seeds.length === 0) {
    for (const t of trending) taste.seeds.push({ track: t, weight: 1 });
  }
  const avoid = new Set(recentSeeds());

  // pools of tracks that carry the mood / "no words" / popularity
  // a language with nothing else picked: start from hits in that language
  const spoken = language !== null && language !== "instrumental";
  const [moodTracks, instrumentalTracks, popularTracks] = await Promise.all([
    mood ? moodPool(mood, language) : Promise.resolve([] as Track[]),
    language === "instrumental" ? moodPool("instrumental") : Promise.resolve([] as Track[]),
    character === "popular" || (spoken && !mood) || (!mood && !taste.seeds.length) ? moodPool("popular", language) : Promise.resolve([] as Track[]),
  ]);
  poolsMs = Math.round(performance.now() - phaseAt);
  phaseAt = performance.now();
  const fits = (t: Track) => isVibeTrack(t) && canRecommend(t) && !session.skipped.has(t.id);

  // the pool that defines the stream, if any: mood first, then the others
  // (for "no vocals" the instrumental search only seeds the radio: every pick
  // still has to be marked instrumental, see the language filter below)
  const pool = (
    mood
      ? moodTracks
      : language === "instrumental"
        ? instrumentalTracks
        : character === "popular" || spoken || !taste.seeds.length
          ? popularTracks
          : []
  ).filter(fits);
  // playlists searched in that language: their songs count as in it unless known otherwise
  const languagePoolIds = spoken ? new Set(pool.map((t) => t.id)) : new Set<string>();
  const poolIds = pool.length ? new Set(pool.map((t) => t.id)) : undefined;

  let seeds: Track[];
  let extra: Track[] = [];
  const tasteSeeds = taste.seeds.filter((s) => fits(s.track));
  if (pool.length) {
    // pool tracks by artists the listener likes make the best seeds
    const ranked = pool.map((track) => ({ track, weight: 0.25 + Math.max(0, affinity(taste, track)) * 4 }));
    seeds = pickWeighted(ranked, 3, avoid);
    const likedInPool = tasteSeeds.filter((s) => poolIds!.has(s.track.id)).map((s) => s.track);
    seeds.push(...pickWeighted(likedInPool.map((track) => ({ track, weight: 1 })), 1, avoid));
    extra = character === "unfamiliar" ? pool.filter((t) => affinity(taste, t) <= 0) : pool.filter((t) => affinity(taste, t) > 0);
    if (character === "popular") extra.push(...popularTracks.filter(fits).slice(0, 30));
    if (seeds.length === 0) seeds = pickWeighted(tasteSeeds.length ? tasteSeeds : taste.seeds, 3, avoid);
  } else {
    seeds = pickWeighted((tasteSeeds.length ? tasteSeeds : taste.seeds).slice(0, 250), 4, avoid);
  }
  if (seeds.length === 0) {
    report(0);
    return [];
  }
  // a language filter drops many candidates: start from more seeds
  if (language && seeds.length < 6) {
    seeds.push(...pickWeighted((pool.length ? pool : taste.seeds.map((s) => s.track)).map((track) => ({ track, weight: 1 })), 6 - seeds.length, new Set([...avoid, ...seeds.map((s) => s.id)])));
  }
  rememberSeeds(seeds.map((s) => s.id));

  // Start from the selected tag's pool immediately. Radio enriches refills;
  // previously even a full matching pool waited for up to six radio requests.
  let candidates = runKind === "start" && pool.length
    ? [...pool]
    : [...await collectAvailable(seeds.map(s => radioFor(s)), runKind === "start" ? 3000 : 7000, BATCH), ...pool, ...extra];
  if (!candidates.length && !mood && !language && character !== "unfamiliar") {
    candidates = [...liked, ...history, ...trending].filter(fits);
  }
  radioMs = Math.round(performance.now() - phaseAt);
  phaseAt = performance.now();
  // "favorite": the listener's own liked songs make up a good part of it
  if (character === "favorite") candidates.push(...shuffle(liked.filter(fits)).slice(0, 30));
  // "unfamiliar": artists the listener already knows are left out
  if (character === "unfamiliar") candidates = candidates.filter((t) => affinity(taste, t) <= 0);
  let filtered = candidates.filter(fits);
  if (language) {
    // the language is decided by the lyrics (LRCLIB), not by the name; the
    // lookups below share one time budget instead of adding up
    const deadline = Date.now() + languageBudgetMs;
    const budget = (cap: number) => Math.max(0, Math.min(cap, deadline - Date.now()));
    const speaks = await languageFilter(filtered, language, liked, budget(7000));
    const inLang = (t: Track) => speaks(t) || (languagePoolIds.has(t.id) && !speaks.known(t));
    let inLanguage = filtered.filter(inLang);
    const taken = new Set([...exclude, ...session.played.keys()]);
    const fresh = () => inLanguage.filter((t) => !taken.has(t.id)).length;
    if (fresh() < 12 && runKind !== "start" && Date.now() < deadline) {
      // the mood's radio mostly went elsewhere: grow more from songs that are
      // known to be in this language (the listener's own first, then the pool)
      const sample = shuffle([...liked, ...pool]).slice(0, 160);
      const sampleSpeaks = await languageFilter(sample, language, liked, budget(4000));
      const langSeeds = pickWeighted(
        sample
          .filter((t) => sampleSpeaks(t) || (languagePoolIds.has(t.id) && !sampleSpeaks.known(t)))
          .map((track) => ({ track, weight: poolIds?.has(track.id) ? 2 : 1 })),
        4,
        new Set([...avoid, ...seeds.map((s) => s.id)]),
      );
      if (langSeeds.length) {
        const more = (await collectAvailable(langSeeds.map(s => radioFor(s)), budget(4000), BATCH)).filter(fits);
        const moreSpeaks = await languageFilter(more, language, liked, budget(5000));
        const seen = new Set(inLanguage.map((t) => t.id));
        for (const t of [...langSeeds, ...more]) {
          if (!seen.has(t.id) && (moreSpeaks(t) || (languagePoolIds.has(t.id) && !moreSpeaks.known(t)))) {
            seen.add(t.id);
            inLanguage.push(t);
          }
        }
      }
    }
    if (fresh() < 8) {
      // still too little: let the title / artist name decide the unknown ones
      const seen = new Set(inLanguage.map((t) => t.id));
      inLanguage = [...inLanguage, ...filtered.filter((t) => !seen.has(t.id) && speaks(t, false))];
    }
    if (fresh() === 0 && pool.length) {
      // nothing at all yet: the language's own playlists carry the start
      inLanguage = pool.filter((t) => !speaks.known(t) || speaks(t));
    }
    const selected = selectFresh(inLanguage.filter(fits), taste, {
      count: BATCH,
      exclude: taken,
      moodIds: poolIds,
      familiarShare: character === "favorite" ? 0.6 : 0.2,
    });
    report(selected.length, inLanguage.length);
    return selected;
  }
  const selected = selectFresh(filtered.length >= 8 ? filtered : candidates, taste, {
    count: BATCH,
    exclude: new Set([...exclude, ...session.played.keys()]),
    moodIds: poolIds,
    familiarShare: character === "favorite" ? 0.6 : character === "unfamiliar" ? 0 : mood ? 0.1 : 0.15,
  });
  report(selected.length, filtered.length);
  return selected;
}

setRadioRefillProvider((context, queue) => {
  if (!isVibeContext(context)) return null;
  return nextBatch(vibeSettingsOf(context) ?? NO_VIBE_SETTINGS, new Set(queue.map((t) => t.id)));
});

/** start (or restart) the vibe with the given settings */
let startRevision = 0;
export async function startVibe(settings: VibeSettings, fallback?: Fallback): Promise<boolean | null> {
  const revision = ++startRevision;
  const initialTrack = usePlayerStore.getState().currentTrack?.id;
  const initialContext = usePlayerStore.getState().playbackContext;
  session.played.clear();
  session.skipped.clear();
  const hasFallbackSignals = Boolean(fallback?.liked?.length || fallback?.recent?.length || fallback?.trending?.length);
  // Make a fresh signals snapshot available for the next refill, but don't
  // hold the first song hostage while 3–5 paged API requests complete.
  if (hasFallbackSignals) void loadSignals().catch(() => undefined);
  const candidates = await nextBatch(settings, new Set(initialTrack ? [initialTrack] : []), fallback, START_LANGUAGE_BUDGET_MS, "start", hasFallbackSignals);
  const batch = candidates.filter(track => canRecommend(track)).map(track => ({ ...track, recommended: true }));
  const current = usePlayerStore.getState();
  // A slower old tag selection must never replace the latest selection or a
  // track the listener manually started while this batch was loading.
  if (revision !== startRevision || current.currentTrack?.id !== initialTrack || current.playbackContext !== initialContext) return null;
  if (batch.length === 0) return false;
  const { character, mood, language } = settings;
  const vibeContext = `${VIBE_CONTEXT_PREFIX}${character ?? "-"}:${mood ?? "-"}:${language ?? "-"}:${Date.now().toString(36)}`;
  await playerEngine.playTrack(batch[0], batch, vibeContext, batch[0].coverUrl ?? null, 0);
  return true;
}
