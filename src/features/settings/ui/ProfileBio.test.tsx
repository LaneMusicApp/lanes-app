import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import ProfileBio from "./ProfileBio";
import { splitProfileBio, profileLinkIds } from "../../../../sharing/profile-links.mjs";
const mocks = vi.hoisted(() => ({ getShare: vi.fn() }));
vi.mock("@/shared/api", () => ({ api: { getShare: mocks.getShare } }));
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
