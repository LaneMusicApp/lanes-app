-- Optional shared catalog, independent of user history.
-- Apply only to the account PostgreSQL database, not the sharing Worker D1.
-- Missing features stay NULL; no inferred personal characteristics are stored.
BEGIN;
CREATE TABLE IF NOT EXISTS wrapped_track_features (
  track_id text PRIMARY KEY,
  canonical_recording_id text,
  genres text[],
  release_year smallint CHECK (release_year BETWEEN 1000 AND 9999),
  bpm real CHECK (bpm > 0 AND bpm <= 400),
  language text,
  mood text[],
  energy real CHECK (energy BETWEEN 0 AND 1),
  musical_key text,
  provenance jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now()
);
COMMIT;
