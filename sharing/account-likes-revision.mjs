export async function readLikesRevision(database, userId) {
  const { rows } = await database.query(
    `SELECT u.liked_tracks_revision::text AS revision,
            (SELECT description FROM user_playlists
             WHERE owner_id = u.id AND title = $2 ORDER BY updated_at DESC LIMIT 1) AS "localLikesDescription",
            CURRENT_TIMESTAMP AS observed_at
     FROM users u WHERE u.id = $1`,
    [userId, "\u2063lane:liked-files"],
  );
  const row = rows[0];
  if (!row) return null;
  return { revision: row.revision, localLikesDescription: row.localLikesDescription };
}
