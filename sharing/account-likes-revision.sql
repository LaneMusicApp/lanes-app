BEGIN;

SET LOCAL lock_timeout = '5s';
ALTER TABLE users ADD COLUMN IF NOT EXISTS liked_tracks_revision bigint NOT NULL DEFAULT 0;

CREATE OR REPLACE FUNCTION bump_liked_tracks_revision() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    UPDATE users SET liked_tracks_revision = liked_tracks_revision + 1 WHERE id = OLD.user_id;
  ELSE
    UPDATE users SET liked_tracks_revision = liked_tracks_revision + 1 WHERE id = NEW.user_id;
    IF TG_OP = 'UPDATE' AND NEW.user_id <> OLD.user_id THEN
      UPDATE users SET liked_tracks_revision = liked_tracks_revision + 1 WHERE id = OLD.user_id;
    END IF;
  END IF;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS liked_tracks_revision_changed ON liked_tracks;
CREATE TRIGGER liked_tracks_revision_changed
AFTER INSERT OR UPDATE OR DELETE ON liked_tracks
FOR EACH ROW EXECUTE FUNCTION bump_liked_tracks_revision();

COMMIT;
