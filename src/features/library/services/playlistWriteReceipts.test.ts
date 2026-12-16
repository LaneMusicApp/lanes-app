import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ApiUserPlaylistItem } from "@/shared/contracts";
import { forgetPlaylistWriteReceipt, mergePlaylistWriteReceipts, rememberPlaylistWriteReceipt } from "./playlistWriteReceipts";
const row: ApiUserPlaylistItem = { id: "row", position: 0, addedAt: "2026-12-17", track: { id: "track", title: "Track", artists: [], durationMs: 1000 } };
beforeEach(() => { forgetPlaylistWriteReceipt("owner", "list"); forgetPlaylistWriteReceipt("other", "list"); });
afterEach(() => vi.useRealTimers());
it("merges actual server rows into stale reads and retires them once observed", () => {
  expect(rememberPlaylistWriteReceipt("owner", "list", row)).toBe(true);
  expect(mergePlaylistWriteReceipts("owner", "list", { items: [] }).items).toEqual([row]);
  expect(mergePlaylistWriteReceipts("owner", "list", { items: [row] }).items).toEqual([row]);
  expect(mergePlaylistWriteReceipts("owner", "list", { items: [] }).items).toEqual([]);
});
it("never exposes another account's receipts or accepts count-only acknowledgements", () => {
  expect(rememberPlaylistWriteReceipt("owner", "list", { added: 1 })).toBe(false);
  rememberPlaylistWriteReceipt("owner", "list", row);
  expect(mergePlaylistWriteReceipts("other", "list", { items: [] }).items).toEqual([]);
});
it("expires receipts and forgets explicit removals", () => {
  vi.useFakeTimers();
  rememberPlaylistWriteReceipt("owner", "list", row);
  forgetPlaylistWriteReceipt("owner", "list", row.id);
  expect(mergePlaylistWriteReceipts("owner", "list", { items: [] }).items).toEqual([]);
  rememberPlaylistWriteReceipt("owner", "list", row);
  vi.advanceTimersByTime(91_000);
  expect(mergePlaylistWriteReceipts("owner", "list", { items: [] }).items).toEqual([]);
});
