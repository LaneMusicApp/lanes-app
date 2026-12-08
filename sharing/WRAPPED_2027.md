# Lane Wrapped 2027 — foundation

Period: 2027-01-01 00:00:00 UTC through 2027-12-10 inclusive.
The development summary can also be generated for 2026 using the same function.
No separate per-user telemetry dataset: use the existing PostgreSQL playback_history.

## Existing production schema verified (Hyprr, PostgreSQL 17)
The table has user_id, playback_session_id, listening_session_id, track_id,
track (JSONB snapshot), played_duration_ms, track_duration_ms, completion_rate,
completed, skipped, loop_count, has_seek_backward, context and listened_at.
Retention, upsert constraints and API implementation require separate verification.

## Client changes
- A persistent per-account/backend outbox stores cumulative snapshots before upload;
  checkpoints and final events share the existing playback session ID.
- Retries on reconnect, startup, foreground and auth change; bounded retries/backoff.
- Preserve the original UTC timestamp in the optional listenedAt request field.
- No new third-party services, no UI changes, no audio analysis during playback.

## Account API integration (not the sharing worker)
The deployed account API implementation is not present in this repository.
Before releasing the updated client, verify POST /v1/me/playback/events accepts
optional listenedAt, validates/clamps unreasonable client timestamps, preserves the
original date on conflict, and performs a monotonic upsert on the existing
(user_id, playback_session_id) key. A stale checkpoint must never replace a final
snapshot or decrease played_duration_ms, completed or loop_count. Existing clients
without listenedAt must continue to work. Verify behavior on both account backends.
Never take user_id from the request body.

Read-only audit in the account database:
```sql
SELECT count(*) AS events, count(DISTINCT user_id) AS users,
  count(DISTINCT track_id) AS tracks, min(listened_at) AS oldest,
  max(listened_at) AS newest,
  count(*) - count(DISTINCT (user_id, playback_session_id)) AS duplicate_sessions
FROM playback_history;
SELECT indexname, indexdef FROM pg_indexes
WHERE schemaname = 'public' AND tablename = 'playback_history';
```

Check automatic cleanup jobs and capacity before January 1; keep data through the
recap generation date and respect account deletion/history privacy. Configuration
of production retention and API deployment are intentionally not changed by this patch.

## Summary
Use account-wrapped.mjs from the account service with the authenticated user's ID.
The query is read-only and parameterized; total time includes short skips, while
ranking counts sessions that played at least 30 seconds or completed. Top artists
credit each explicitly listed contributor once per session. Dates currently use UTC;
sessions crossing boundaries are assigned to their original start time. No public
profile endpoint or sharing is added. A future endpoint such as
GET /v1/me/wrapped?year=2027 must authenticate before calling this adapter.

## Music characteristics
account-wrapped-track-features.sql is an optional additive migration for a catalog
shared by unique track IDs, not user accounts. Existing trackTags.ts gets genres
and BPM from Deezer locally; a future background enrichment job should match by
recording ID/verified artist/title/duration, cache successful metadata, store
per-field provenance, and leave unknown values NULL. Mood/energy/language may
require reliable audio/metadata sources. No fabricated values or automatic
inferences about the individual listener. This migration is not automatically
executed, and no catalog enrichment service is deployed yet.
