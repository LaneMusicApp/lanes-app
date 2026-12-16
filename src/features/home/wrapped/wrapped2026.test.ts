import { describe, expect, it, vi } from "vitest";
vi.mock("@/shared/api", () => ({ api: {}, getAuthSession: () => null, mediaUrl: (path: string) => path }));
import { wrappedReleased, WRAPPED_RELEASE_AT } from "./wrapped2026";
describe("Wrapped 2026 launch", () => {
  it("uses 25 December at 13:00 Moscow time in the release build", () => {
    expect(WRAPPED_RELEASE_AT).toBe(Date.parse("2026-12-25T13:00:00+03:00"));
    expect(wrappedReleased(WRAPPED_RELEASE_AT - 1, false)).toBe(false);
    expect(wrappedReleased(WRAPPED_RELEASE_AT, false)).toBe(true);
    expect(wrappedReleased(WRAPPED_RELEASE_AT + 1, false)).toBe(true);
  });
  it("allows the dedicated preview build to display Wrapped immediately", () => {
    expect(wrappedReleased(Date.parse("2026-12-16T00:00:00Z"), true)).toBe(true);
  });
});

import { rankWrappedArtists } from "./artistRanking";
describe("Wrapped artist ranking", () => {
  it("merges provider and name-only rows, selects the usable cover ID, and ranks by displayed play count", () => {
    const rows = [
      {artist_key:"name:buba corelli",name:"Buba Corelli",plays:64,ms:200000},
      {artist_key:"provider:buba",name:"  BUBA  Corelli ",plays:116,ms:300000},
      {artist_key:"name:badcurt",name:"badCurt",plays:54,ms:300000},
      {artist_key:"provider:badcurt",name:"badCurt",plays:43,ms:100000},
      {artist_key:"provider:ana",name:"Ana Kokic",plays:36,ms:800000},
    ];
    const result = rankWrappedArtists(rows);
    expect(result.map(a=>[a.artist_key,a.plays,a.estimated])).toEqual([
      ["provider:buba",180,true], ["provider:badcurt",97,true], ["provider:ana",36,false],
    ]);
    expect(rows[0].plays).toBe(64);
  });
  it("does not sum a repeated provider row twice or merge unrelated artist names", () => {
    const a = {artist_key:"provider:one",name:"Artist One",plays:10,ms:100};
    const result = rankWrappedArtists([a,a,{...a,artist_key:"provider:two",name:"Artist Two"}]);
    expect(result).toHaveLength(2);
    expect(result.map(row=>row.plays)).toEqual([10,10]);
    expect(result.every(row=>!row.estimated)).toBe(true);
  });
});
