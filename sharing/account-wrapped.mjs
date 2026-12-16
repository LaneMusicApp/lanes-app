// PostgreSQL account-service adapter. Only call with the authenticated owner's
// ID, never with an arbitrary userId supplied by a client. No public leaderboard
// or raw history is exposed. Dates use UTC, and Dec 10 is inclusive.
export function wrappedWindow(year) {
  if (!Number.isInteger(year) || year < 2000 || year > 9998) throw new RangeError("Invalid Wrapped year");
  return { start: `${year}-01-01T00:00:00.000Z`, end: `${year}-12-11T00:00:00.000Z` };
}

export const wrappedSummarySql = `
WITH history AS (
  SELECT DISTINCT ON (playback_session_id)
         playback_session_id, listening_session_id, track_id, track, listened_at,
         GREATEST(played_duration_ms, 0) AS ms, completed, skipped, loop_count, context
  FROM playback_history
  WHERE user_id = $1 AND listened_at >= $2::timestamptz AND listened_at < $3::timestamptz
  ORDER BY playback_session_id, played_duration_ms DESC, completed DESC, listened_at ASC
), plays AS (
  SELECT * FROM history WHERE ms >= 30000 OR completed
), track_totals AS (
  SELECT track_id, COUNT(*) AS plays, SUM(ms) AS ms, (array_agg(track ORDER BY listened_at DESC))[1] AS track
  FROM plays GROUP BY track_id
), artist_candidates AS (
  SELECT p.playback_session_id, p.ms,
         lower(btrim(regexp_replace(artist->>'name', '[[:space:]]+', ' ', 'g'))) AS name_key,
         btrim(regexp_replace(artist->>'name', '[[:space:]]+', ' ', 'g')) AS name,
         CASE WHEN nullif(btrim(artist->>'id'), '') IS NOT NULL
                   AND lower(btrim(artist->>'id')) NOT IN ('unknown','undefined','null')
                   AND artist->>'id' NOT LIKE 'name:%'
              THEN artist->>'id' ELSE NULL END AS artist_id
  FROM plays p
  CROSS JOIN LATERAL jsonb_array_elements(
    CASE WHEN jsonb_typeof(p.track->'artists') = 'array'
         THEN p.track->'artists' ELSE '[]'::jsonb END
  ) AS artist
  WHERE nullif(btrim(artist->>'name'), '') IS NOT NULL
    AND lower(btrim(artist->>'name')) <> 'unknown artist'
), artist_plays AS (
  -- A single listen counts only once per normalized artist name even when
  -- the track contains both a provider ID and a name-only duplicate.
  SELECT playback_session_id, name_key, MIN(name) AS name,
         MIN(artist_id) AS artist_id, MAX(ms) AS ms
  FROM artist_candidates GROUP BY playback_session_id, name_key
), artist_totals AS (
  SELECT COALESCE(MIN(artist_id), 'name:' || name_key) AS artist_key,
         MIN(name) AS name, COUNT(*) AS plays, SUM(ms) AS ms
  FROM artist_plays GROUP BY name_key
), album_totals AS (
  SELECT track->'album'->>'id' AS album_id, MIN(track->'album'->>'title') AS title,
         COUNT(*) AS plays, SUM(ms) AS ms
  FROM plays WHERE nullif(track->'album'->>'id','') IS NOT NULL
  GROUP BY track->'album'->>'id'
), days AS (
  SELECT (listened_at AT TIME ZONE 'UTC')::date AS day, SUM(ms) AS ms
  FROM history WHERE ms > 0 GROUP BY 1
), months AS (
  SELECT to_char(listened_at AT TIME ZONE 'UTC','YYYY-MM') AS month, SUM(ms) AS ms
  FROM history GROUP BY 1
), hours AS (
  SELECT EXTRACT(HOUR FROM listened_at AT TIME ZONE 'UTC')::int AS hour, SUM(ms) AS ms
  FROM history GROUP BY 1
), contexts AS (
  SELECT COALESCE(NULLIF(context->>'type',''),'unknown') AS type, COUNT(*) AS plays, SUM(ms) AS ms
  FROM plays GROUP BY 1
)
SELECT jsonb_build_object(
  'totalPlayedMs', COALESCE((SELECT SUM(ms) FROM history),0),
  'qualifiedPlays', (SELECT COUNT(*) FROM plays),
  'uniqueTracks', (SELECT COUNT(*) FROM track_totals),
  'uniqueArtists', (SELECT COUNT(*) FROM artist_totals),
  'artistIdentityVersion', 2,
  'uniqueAlbums', (SELECT COUNT(*) FROM album_totals),
  'skips', (SELECT COUNT(*) FROM history WHERE skipped),
  'loops', COALESCE((SELECT SUM(GREATEST(loop_count,0)) FROM history),0),
  'listeningSessions', (SELECT COUNT(DISTINCT listening_session_id) FROM plays),
  'activeDays', (SELECT COUNT(*) FROM days),
  'longestDay', (SELECT to_jsonb(d) FROM (SELECT * FROM days ORDER BY ms DESC, day LIMIT 1) d),
  'topTracks', COALESCE((SELECT jsonb_agg(to_jsonb(t) ORDER BY t.plays DESC,t.ms DESC,t.track_id)
    FROM (SELECT * FROM track_totals ORDER BY plays DESC,ms DESC,track_id LIMIT 20) t),'[]'::jsonb),
  'topArtists', COALESCE((SELECT jsonb_agg(to_jsonb(t) ORDER BY t.plays DESC,t.ms DESC,t.artist_key)
    FROM (SELECT * FROM artist_totals ORDER BY plays DESC,ms DESC,artist_key LIMIT 20) t),'[]'::jsonb),
  'topAlbums', COALESCE((SELECT jsonb_agg(to_jsonb(t) ORDER BY t.ms DESC,t.plays DESC,t.album_id)
    FROM (SELECT * FROM album_totals ORDER BY ms DESC,plays DESC,album_id LIMIT 20) t),'[]'::jsonb),
  'byMonth', COALESCE((SELECT jsonb_agg(to_jsonb(m) ORDER BY m.month) FROM months m),'[]'::jsonb),
  'byHour', COALESCE((SELECT jsonb_agg(to_jsonb(h) ORDER BY h.hour) FROM hours h),'[]'::jsonb),
  'byContext', COALESCE((SELECT jsonb_agg(to_jsonb(c) ORDER BY c.ms DESC,c.type) FROM contexts c),'[]'::jsonb)
) AS summary
`;

export async function wrappedSummary(database, authenticatedUserId, year) {
  if (typeof authenticatedUserId !== "string" || !authenticatedUserId) throw new TypeError("Authenticated user required");
  const { start, end } = wrappedWindow(year);
  const result = await database.query(wrappedSummarySql, [authenticatedUserId, start, end]);
  return { year, start, endExclusive: end, ...result.rows[0].summary };
}
