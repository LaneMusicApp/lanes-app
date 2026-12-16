import { test } from "node:test";
import assert from "node:assert/strict";
import { wrappedWindow, wrappedSummary, wrappedSummarySql } from "./account-wrapped.mjs";

test("Wrapped ends at midnight after Dec 10, UTC", () => {
  assert.deepEqual(wrappedWindow(2027), {
    start: "2027-01-01T00:00:00.000Z",
    end: "2027-12-11T00:00:00.000Z",
  });
  assert.throws(() => wrappedWindow("2027"));
  assert.throws(() => wrappedWindow(2027.5));
});

test("summary uses the authenticated owner and parameterized dates", async () => {
  const summary = await wrappedSummary({ query: async (sql, params) => {
    assert.equal(sql, wrappedSummarySql);
    assert.deepEqual(params, ["owner", "2027-01-01T00:00:00.000Z", "2027-12-11T00:00:00.000Z"]);
    return { rows: [{ summary: { totalPlayedMs: 42, uniqueTracks: 1 } }] };
  } }, "owner", 2027);
  assert.equal(summary.totalPlayedMs, 42);
  await assert.rejects(() => wrappedSummary(null, "", 2027), /Authenticated user/);
});

test("artist stats deduplicate at the listen level and use the same ordering as displayed counts", () => {
  assert.match(wrappedSummarySql, /GROUP BY playback_session_id, name_key/);
  assert.match(wrappedSummarySql, /FROM artist_plays GROUP BY name_key/);
  assert.match(wrappedSummarySql, /artistIdentityVersion', 2/);
  assert.match(wrappedSummarySql, /FROM artist_totals ORDER BY plays DESC,ms DESC,artist_key/);
});
