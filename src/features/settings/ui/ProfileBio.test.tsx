import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import ProfileBio from "./ProfileBio";
import { splitProfileBio, profileLinkIds } from "../../../../sharing/profile-links.mjs";
const mocks = vi.hoisted(() => ({ getShare: vi.fn(), getTrack: vi.fn(), playTrack: vi.fn() }));
vi.mock("@/shared/api", () => ({ api: { getShare: mocks.getShare, getTrack: mocks.getTrack }, toClientTrack: (track: unknown) => track }));
vi.mock("@/features/player", () => ({ playerEngine: { playTrack: mocks.playTrack } }));
vi.mock("@/languages", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@/shared/ui/Toast", () => ({ showToast: vi.fn() }));
vi.mock("@/shared/ui/UserAvatar", () => ({ default: ({ user }: { user: { avatarUrl: string } }) => <img src={user.avatarUrl} alt="" /> }));
const id = "abcdefghijklmnopqrstuv";
const url = `https://lane-app.site/s/${id}`;
let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mocks.getShare.mockReset();
  container = document.createElement("div");
  root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); vi.unstubAllGlobals(); });
it("preserves text and punctuation, recognizes repeated share URLs once, ignores spoofed URLs", () => {
  const parts = splitProfileBio(`Друг: (${url}), ${url}\nhttps://evil.site/s/${id}`);
  expect(profileLinkIds(parts)).toEqual([id]);
  expect(parts.filter(part => part.type === "link")).toHaveLength(2);
  expect(parts.map(part => part.type === "link" ? part.url : part.text).join("")).toBe(`Друг: (${url}), ${url}\nhttps://evil.site/s/${id}`);
});
it("replaces valid profile URLs with clickable avatar and name, requesting the repeated link only once", async () => {
  mocks.getShare.mockResolvedValue({ id, type: "profile", profile: { displayName: "Alice", username: "alice", avatarUrl: "https://example.test/a.jpg" } });
  await act(async () => root.render(<MemoryRouter><ProfileBio bio={`Друг: ${url} ${url}`} /></MemoryRouter>));
  expect(mocks.getShare).toHaveBeenCalledTimes(1);
  expect(container.querySelectorAll(".lane-bio-account")).toHaveLength(2);
  expect(container.querySelector("a")?.getAttribute("href")).toBe(`/user?share=${id}`);
  expect(container.textContent).toBe("Друг: Alice Alice");
  expect(container.querySelector("img")?.getAttribute("src")).toBe("https://example.test/a.jpg");
});
it("retains a plain link when the target is private or unavailable", async () => {
  mocks.getShare.mockRejectedValue(new Error("not available"));
  await act(async () => root.render(<MemoryRouter><ProfileBio bio={url} /></MemoryRouter>));
  expect(container.querySelector(".lane-bio-account")).toBeNull();
  expect(container.querySelector("a")?.getAttribute("href")).toBe(url);
});

it("resolves more than six unique links and plays a track preview without opening the browser", async () => {
  const ids = Array.from({ length: 8 }, (_, i) => String(i).padStart(22, "a"));
  const track = { id: "track1", title: "Song", artists: "Artist", coverUrl: "https://example.test/cover.jpg" };
  mocks.getTrack.mockResolvedValue(track);
  mocks.getShare.mockImplementation(async (id: string) => ({ id, type: "track", entityId: track.id, snapshot: { title: track.title, coverUrl: track.coverUrl } }));
  await act(async () => root.render(<MemoryRouter><ProfileBio bio={ids.map(id => `https://lane-app.site/s/${id}`).join(" ")} /></MemoryRouter>));
  expect(mocks.getShare).toHaveBeenCalledTimes(8);
  expect(container.querySelectorAll("button.lane-bio-account")).toHaveLength(8);
  await act(async () => container.querySelector("button")!.click());
  expect(mocks.getTrack).toHaveBeenCalledWith(track.id);
  expect(mocks.playTrack).toHaveBeenCalledWith(track, [track], track.artists, track.coverUrl);
});

it("navigates to a profile when an inline preview is activated", async () => {
  mocks.getShare.mockResolvedValue({ id, type: "profile", profile: { displayName: "Alice", username: "alice" } });
  await act(async () => root.render(<MemoryRouter><ProfileBio bio={url} /></MemoryRouter>));
  expect(container.querySelector(".lane-bio-account")?.textContent).toBe("Alice");
  expect(container.querySelector("a")?.getAttribute("href")).toBe(`/user?share=${id}`);
  expect(container.querySelector("button a")).toBeNull();
});

it("never displays the raw URL while a preview is pending", async () => {
  let finish!: (value: unknown) => void;
  mocks.getShare.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  await act(async () => root.render(<MemoryRouter><ProfileBio bio={url} /></MemoryRouter>));
  expect(container.querySelector(".lane-bio-pending")).not.toBeNull();
  expect(container.textContent).not.toContain(url);
  await act(async () => finish({ id, type: "profile", profile: { displayName: "Alice", username: "alice" } }));
  expect(container.querySelector(".lane-bio-pending")).toBeNull();
  expect(container.textContent).toBe("Alice");
});

it("renders server-prepared previews on first render without another lookup", async () => {
  await act(async () => root.render(<MemoryRouter><ProfileBio bio={url} initialPreviews={[{
    id, type: "profile", entityId: "liner:alice", snapshot: { title: "Alice" },
    profile: { displayName: "Alice", username: "alice", avatarUrl: "https://example.test/a.jpg" },
  }]} /></MemoryRouter>));
  expect(container.textContent).toBe("Alice");
  expect(container.querySelector(".lane-bio-pending")).toBeNull();
  expect(mocks.getShare).not.toHaveBeenCalled();
});
