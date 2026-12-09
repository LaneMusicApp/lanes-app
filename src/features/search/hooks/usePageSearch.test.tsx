import { act } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { usePageSearch, userSearchRows } from "./usePageSearch";
const mocks = vi.hoisted(() => ({ lookup: vi.fn() }));
vi.mock("@/shared/api", () => ({
  api: { getPublicProfileByUsername: mocks.lookup },
  ApiError: class extends Error {},
}));
vi.mock("@/shared/media/innertube", () => ({ searchCatalog: vi.fn(), searchYoutubeVideos: vi.fn() }));
vi.mock("@/shared/media/soundcloud/soundcloudCatalog", () => ({ soundcloudCatalog: { search: vi.fn() } }));
let root: ReturnType<typeof createRoot>;
let container: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mocks.lookup.mockReset();
  root = createRoot(container = document.createElement("div"));
});
afterEach(async () => { await act(async () => root.unmount()); vi.unstubAllGlobals(); });
it("retains matches from both account services, using distinct row identities", async () => {
  mocks.lookup.mockImplementation(async (_name, backend) => ({ profile: { id: "same-id", username: "test", displayName: backend } }));
  let search!: ReturnType<typeof usePageSearch>;
  function Probe() { search = usePageSearch("test", "user", "hyprr"); return null; }
  await act(async () => root.render(<Probe />));
  await act(async () => search.runNow());
  expect(userSearchRows(search.items).map(row => row.id)).toEqual(["user:hyprr:same-id", "user:liner:same-id"]);
});
it("does not hide a matching public profile because the other service failed", async () => {
  mocks.lookup.mockImplementation(async (_name, backend) => {
    if (backend === "hyprr") throw new Error("offline");
    return { profile: { id: "test-id", username: "test", displayName: "Test" } };
  });
  let search!: ReturnType<typeof usePageSearch>;
  function Probe() { search = usePageSearch("test", "user", "hyprr"); return null; }
  await act(async () => root.render(<Probe />));
  await act(async () => search.runNow());
  expect(userSearchRows(search.items).map(row => row.id)).toEqual(["user:liner:test-id"]);
  expect(search.error).toBe(false);
});
