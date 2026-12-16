import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Track } from "@/shared/types";
import { ArtistSelectButton, ArtistSelectableRow, ArtistSelectionToolbar, useArtistTrackSelection } from "./ArtistTrackSelection";
const mocks = vi.hoisted(() => ({ open: vi.fn(), add: vi.fn(), toast: vi.fn() }));
vi.mock("@/features/library/store/modalStore", () => ({ useModalStore: { getState: () => ({ openAddSelectionToPlaylist: mocks.open }) } }));
vi.mock("@/features/player/engine/playerEngine", () => ({ playerEngine: { addToQueue: mocks.add } }));
vi.mock("@/shared/api", () => ({ toTrackSnapshot: (track: Track) => ({ id: track.id, title: track.title, artists: [], durationMs: track.durationMs }) }));
vi.mock("@/shared/ui", () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock("@/languages", () => ({ useTranslation: () => ({ t: (key: string, vars?: { count: number }) => vars ? key + ":" + vars.count : key }) }));
const track = (id: string, unavailable = false): Track => ({ id, title: id, artists: "Artist", durationMs: 1000, coverUrl: "", playCount: 0, catalogUnavailable: unavailable });
const tracks = [track("one"), track("two"), track("disabled", true), track("one")];
let root: ReturnType<typeof createRoot>, el: HTMLDivElement;
function App() {
  const selection = useArtistTrackSelection(tracks);
  return <><ArtistSelectButton selection={selection} /><ArtistSelectionToolbar selection={selection} />
    {tracks.slice(0, 3).map(track => <ArtistSelectableRow key={track.id} track={track} selection={selection}><div>{track.title}</div></ArtistSelectableRow>)}</>;
}
const button = (label: string) => el.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!;
async function click(label: string) { await act(async () => button(label).click()); }
beforeEach(async () => {
  vi.clearAllMocks(); vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  el = document.createElement("div"); document.body.append(el); root = createRoot(el);
  await act(async () => root.render(<App />));
});
afterEach(async () => { await act(async () => root.unmount()); el.remove(); });
it("starts selection, supports two tracks, selects all eligible tracks, and avoids duplicates", async () => {
  await click("playlist.select_tracks");
  expect(button("common.add_to_playlist").disabled).toBe(true);
  await click("one"); expect(button("one").getAttribute("aria-pressed")).toBe("true");
  expect(button("disabled").disabled).toBe(true);
  await click("import.select_all");
  expect(el.querySelector("[role=status]")?.textContent).toBe("common.tracks:2");
  await click("import.deselect_all");
  expect(button("common.add_to_playlist").disabled).toBe(true);
});
it("passes real snapshots and preserves the selection until the playlist is saved", async () => {
  await click("playlist.select_tracks"); await click("import.select_all"); await click("common.add_to_playlist");
  expect(mocks.open.mock.calls[0][0].map((t: { id: string }) => t.id)).toEqual(["one", "two"]);
  expect(button("one").getAttribute("aria-pressed")).toBe("true");
  await act(async () => mocks.open.mock.calls[0][1]());
  expect(button("playlist.select_tracks")).not.toBeNull();
});
it("queues selected songs in the right insertion order, and exits selection", async () => {
  await click("playlist.select_tracks"); await click("import.select_all"); await click("common.add_to_queue");
  expect(mocks.add.mock.calls.map(args => args[0].id)).toEqual(["two", "one"]);
  expect(button("playlist.select_tracks")).not.toBeNull();
});
