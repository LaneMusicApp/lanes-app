import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import ProfileTab from "./ProfileTab";
import ProfileStats from "./ProfileStats";
import { clearProfileCache, readProfileCache, type ProfileStatsSnapshot } from "../store/profileCache";
import profileStyles from "./profile.css?raw";

const mocks = vi.hoisted(() => ({
  request: vi.fn(), updateProfile: vi.fn(), navigate: vi.fn(),
  share: vi.fn(), toast: vi.fn(), getProfile: vi.fn(), getFollowers: vi.fn(), getFollowing: vi.fn(), getShare: vi.fn(),
  mobile: false,
  owner: "liner:listener",
  user: { id: "listener", username: "listener", displayName: "Listener", bio: "", isPublic: true },
}));
vi.mock("@/features/auth", () => ({ useAuthStore: Object.assign((selector: (state: unknown) => unknown) => selector({ user: mocks.user }), { getState: () => ({ updateProfile: mocks.updateProfile }) }) }));
vi.mock("@/shared/api", () => ({ api: {
  getUserProfile: mocks.getProfile,
  getShare: mocks.getShare,
  getUserFollowers: mocks.getFollowers,
  getUserFollowing: mocks.getFollowing,
} }));
vi.mock("react-router-dom", () => ({ useNavigate: () => mocks.navigate, Link: ({ to, children }: { to: string; children: React.ReactNode }) => <a href={to} onClick={event => { event.preventDefault(); mocks.navigate(to); }}>{children}</a> }));
vi.mock("@/languages", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@/shared/ui/UserAvatar", () => ({ default: () => <img src="/avatar.png" alt="Avatar" /> }));
vi.mock("@/shared/utils/share", () => ({ shareEntity: mocks.share, SHARE_BASE_URL: "https://lane-app.site" }));
vi.mock("@/shared/ui/Toast", () => ({ showToast: mocks.toast }));
vi.mock("@/shared/hooks/useIsMobile", () => ({ useIsMobile: () => mocks.mobile }));
vi.mock("@/shared/ui/Dialog", () => ({ default: ({ open, children }: { open: boolean; children: React.ReactNode }) =>
  open ? <div role="dialog">{children}</div> : null,
}));
vi.mock("@/features/covers/ui/CoverImage", () => ({ default: () => <span /> }));
vi.mock("@/features/player", () => ({ playerEngine: { playTrack: vi.fn() } }));
vi.mock("./ProfileMusicPicker", () => ({ default: (props: { onTrack: (track: unknown) => Promise<void>; onArtist: (artist: unknown) => Promise<void> }) => <div data-testid="music-picker">
  <button onClick={() => void props.onArtist({ id: "artist-1", name: "Artist", coverUrl: "" })}>select-artist</button>
  <button onClick={() => void props.onTrack({ id: "dQw4w9WgXcQ", title: "Favorite song", artists: "Artist", coverUrl: "", durationMs: 1000, playCount: 0 })}>select-track</button>
</div> }));
vi.mock("../store/profileCustomization", () => ({
  emptyProfile: { banner: null, links: [], artist: null, tracks: [] },
  profileOwner: () => mocks.owner, profileRequest: mocks.request,
}));
let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const button = (text: string) => [...container.querySelectorAll<HTMLButtonElement>("button")].find(item => item.textContent === text || item.getAttribute("aria-label") === text)!;
const click = (text: string) => act(async () => { button(text).click(); });
const type = (element: HTMLInputElement | HTMLTextAreaElement, value: string) => act(async () => {
  const prototype = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(element, value);
  element.dispatchEvent(new Event("input", { bubbles: true }));
});
const displayNameLabel = "settings.profile.display_name_label";
const usernameLabel = "settings.profile.username_label";
const bioLabel = "settings.profile.bio_label";
const input = (label: string) => container.querySelector<HTMLInputElement | HTMLTextAreaElement>(`input[aria-label="${label}"], textarea[aria-label="${label}"]`)!;
const press = (element: HTMLElement, key: string) => act(async () => {
  element.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
});
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.clearAllMocks();
  clearProfileCache();
  mocks.mobile = false;
  mocks.owner = "liner:listener";
  Object.assign(mocks.user, { displayName: "Listener", username: "listener", bio: "", isPublic: true });
  mocks.share.mockResolvedValue("copied");
  mocks.request.mockResolvedValue({ banner: null, links: [], artist: null, tracks: [] });
  mocks.updateProfile.mockReset().mockImplementation(async patch => Object.assign(mocks.user, patch));
  mocks.getProfile.mockReset().mockResolvedValue({ id: "listener", followersCount: 7, followingCount: 5, listenedDurationMs: 5400000, likedTracksCount: 42 });
  mocks.getShare.mockReset();
  mocks.getFollowers.mockReset().mockRejectedValue(new Error("not mocked"));
  mocks.getFollowing.mockReset().mockRejectedValue(new Error("not mocked"));
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); });

it("keeps the inline draft after a failed save and retries only the edited field", async () => {
  await act(async () => root.render(<ProfileTab />));
  await click(displayNameLabel);
  await type(input(displayNameLabel), "New name");
  mocks.updateProfile.mockRejectedValueOnce(new Error("offline"));
  await press(input(displayNameLabel), "Enter");
  expect(input(displayNameLabel).value).toBe("New name");
  expect(input(displayNameLabel).getAttribute("aria-invalid")).toBe("true");
  expect(container.querySelector('[role="alert"]')?.textContent).toContain("settings.profile.save_failed");
  await press(input(displayNameLabel), "Enter");
  expect(mocks.updateProfile.mock.calls).toEqual([[{ displayName: "New name" }], [{ displayName: "New name" }]]);
  expect(input(displayNameLabel)).toBeNull();
  expect(button(displayNameLabel).textContent).toBe("New name");
  expect(mocks.navigate).not.toHaveBeenCalled();
});

it("validates the username inline and saves on blur without the leading @", async () => {
  await act(async () => root.render(<ProfileTab />));
  await click(usernameLabel);
  const field = input(usernameLabel);
  expect(document.activeElement).toBe(field);
  expect(container.querySelector('[role="dialog"]')).toBeNull();
  await type(field, "Bad name");
  await press(field, "Enter");
  expect(container.querySelector('[role="alert"]')?.textContent).toBe("settings.profile.username_hint");
  expect(mocks.updateProfile).not.toHaveBeenCalled();
  await type(field, "@new_username");
  await act(async () => field.blur());
  expect(mocks.updateProfile).toHaveBeenCalledExactlyOnceWith({ username: "new_username" });
  expect(button(usernameLabel).textContent).toBe("@new_username");
});

it("discards the draft on Escape even when the displayed name is a fallback", async () => {
  mocks.user.displayName = "";
  await act(async () => root.render(<ProfileTab />));
  await click(displayNameLabel);
  expect(input(displayNameLabel).value).toBe("");
  await type(input(displayNameLabel), "Do not save");
  await press(input(displayNameLabel), "Escape");
  expect(input(displayNameLabel)).toBeNull();
  expect(button(displayNameLabel).textContent).toBe("listener");
  expect(mocks.updateProfile).not.toHaveBeenCalled();
});

it("edits a multiline bio and saves it when focus leaves the field", async () => {
  mocks.mobile = true;
  await act(async () => root.render(<ProfileTab />));
  await click(bioLabel);
  const field = input(bioLabel);
  expect(field).toBeInstanceOf(HTMLTextAreaElement);
  expect(field.value).toBe("");
  await type(field, "My music\nMy second line");
  await act(async () => field.blur());
  expect(mocks.updateProfile).toHaveBeenCalledExactlyOnceWith({ bio: "My music\nMy second line" });
  expect(button(bioLabel).textContent).toBe("My music\nMy second line");
});

it("blocks customization after a failed read so existing remote data cannot be overwritten", async () => {
  mocks.request.mockRejectedValueOnce(new Error("offline"));
  await act(async () => root.render(<ProfileTab />));
  expect(container.querySelector<HTMLButtonElement>(".lane-profile-banner-upload")!.disabled).toBe(true);
  await click("settings.profile.retry");
  expect(container.querySelector<HTMLButtonElement>(".lane-profile-banner-upload")!.disabled).toBe(false);
});

it.each([true, false])("keeps the avatar opaque while switching from isPublic=%s", async isPublic => {
  let finishSaving!: () => void;
  mocks.user.isPublic = isPublic;
  mocks.updateProfile.mockImplementationOnce(() => new Promise(resolve => {
    finishSaving = () => {
      mocks.user.isPublic = !isPublic;
      resolve(mocks.user);
    };
  }));
  const style = document.createElement("style");
  style.textContent = profileStyles;
  document.head.append(style);

  try {
    await act(async () => root.render(<ProfileTab />));
    const privacy = button("settings.profile.public_profile.title");
    const avatar = button("settings.profile.change_avatar");
    const picture = avatar.querySelector("img");
    expect(picture).not.toBeNull();
    await act(async () => privacy.click());
    expect(mocks.updateProfile).toHaveBeenCalledWith({ isPublic: !isPublic });
    expect(privacy.disabled).toBe(true);
    expect(avatar.disabled).toBe(true);
    expect(getComputedStyle(avatar).opacity).toBe("1");
    expect(avatar.querySelector("img")).toBe(picture);
    if (isPublic) {
      const share = button("common.share");
      expect(share.disabled).toBe(true);
      expect(getComputedStyle(share).opacity).toBe("1");
    }

    await act(async () => finishSaving());
    expect(privacy.getAttribute("aria-pressed")).toBe(String(!isPublic));
    expect(avatar.disabled).toBe(false);
    expect(avatar.querySelector("img")).toBe(picture);
  } finally {
    style.remove();
  }
});

it("opens the banner file picker when the banner is clicked", async () => {
  await act(async () => root.render(<ProfileTab />));
  const input = container.querySelector<HTMLInputElement>('input[type="file"]')!;
  const spy = vi.spyOn(input, "click");
  await act(async () => container.querySelector<HTMLButtonElement>(".lane-profile-banner-upload")!.click());
  expect(spy).toHaveBeenCalledOnce();
});

it("shares the signed-in profile and confirms copying the link", async () => {
  await act(async () => root.render(<ProfileTab />));
  await click("common.share");
  expect(mocks.share).toHaveBeenCalledWith("profile", "liner:listener", { title: "Listener" });
  expect(mocks.toast).toHaveBeenCalledWith("sharing.copied", "checkmark");
});

it("hides sharing for a private profile and leaves its privacy control available", async () => {
  mocks.user.isPublic = false;
  await act(async () => root.render(<ProfileTab />));
  expect(button("common.share")).toBeUndefined();
  expect(mocks.share).not.toHaveBeenCalled();
  expect(mocks.updateProfile).not.toHaveBeenCalled();
  expect(container.querySelector('[role="dialog"]')).toBeNull();
  const privacy = button("settings.profile.public_profile.title");
  expect(privacy.disabled).toBe(false);
  expect(privacy.getAttribute("aria-pressed")).toBe("false");
});

it("reports a share failure and allows retrying", async () => {
  mocks.share.mockRejectedValueOnce(new Error("offline"));
  await act(async () => root.render(<ProfileTab />));
  await click("common.share");
  expect(mocks.toast).toHaveBeenCalledWith("sharing.failed", "error");
  expect(button("common.share").disabled).toBe(false);
  await click("common.share");
  expect(mocks.share).toHaveBeenCalledTimes(2);
});

it.each(["track", "artist"])("saves selected favorite %s to the account", async kind => {
  await act(async () => root.render(<ProfileTab />));
  expect(button("settings.profile.choose_artist")).toBeUndefined();
  expect(button("settings.profile.add_song")).toBeUndefined();
  expect(button("settings.profile.favorites").getAttribute("aria-haspopup")).toBe("dialog");
  await click("settings.profile.favorites");
  expect(container.querySelector('[data-testid="music-picker"]')).not.toBeNull();
  await click(`select-${kind}`);
  expect(mocks.request).toHaveBeenLastCalledWith("liner:listener", kind === "artist"
    ? { artist: { id: "artist-1", name: "Artist", coverUrl: "" }, tracks: [] }
    : { tracks: [{ id: "dQw4w9WgXcQ", title: "Favorite song", artists: "Artist", coverUrl: "", durationMs: 1000, playCount: 0 }], artist: null });
});

it("shows only one legacy track, prevents adding anything else and clears the selection", async () => {
  const tracks = ["a", "b", "c"].map(id => ({ id, title: id, artists: "Artist", coverUrl: "", durationMs: 1000, playCount: 0 }));
  mocks.request.mockResolvedValue({ banner: null, links: [], artist: null, tracks });
  await act(async () => root.render(<ProfileTab />));
  expect(button("settings.profile.add_song")).toBeUndefined();
  expect(button("settings.profile.choose_artist")).toBeUndefined();
  expect(container.querySelectorAll(".lane-profile-music-item")).toHaveLength(1);
  expect(container.querySelector(".lane-profile-music-trigger")).toBeNull();
  const remove = container.querySelector<HTMLButtonElement>('[aria-label="settings.profile.remove_song"]')!;
  await act(async () => remove.click());
  expect(remove.classList.contains("lane-profile-remove")).toBe(true);
  expect(mocks.request).toHaveBeenLastCalledWith("liner:listener", { tracks: [], artist: null });
});

it("does not allow adding a track or second artist when an artist is selected", async () => {
  mocks.request.mockResolvedValue({ banner: null, links: [], tracks: [], artist: { id: "artist-1", name: "Artist", coverUrl: "" } });
  await act(async () => root.render(<ProfileTab />));
  expect(button("settings.profile.add_song")).toBeUndefined();
  expect(button("settings.profile.choose_artist")).toBeUndefined();
  await click("settings.profile.remove_artist");
  expect(mocks.request).toHaveBeenLastCalledWith("liner:listener", { tracks: [], artist: null });
});

it("places share by the avatar and makes each editable profile field a button", async () => {
  await act(async () => root.render(<ProfileTab />));
  expect(button("common.share").closest(".lane-profile-avatar-wrap")).not.toBeNull();
  expect(button(displayNameLabel).closest(".lane-profile-account")).not.toBeNull();
  expect(button(usernameLabel).closest(".lane-profile-account")).not.toBeNull();
  expect(button(bioLabel).closest(".lane-profile-bio")).not.toBeNull();
  expect(button("settings.profile.edit")).toBeUndefined();
});

it("shows four own-profile statistics on mobile, including following", async () => {
  mocks.mobile = true;
  await act(async () => root.render(<ProfileTab />));
  expect(mocks.getProfile).toHaveBeenCalledWith("listener");
  const stats = container.querySelector(".lane-profile-stats")!;
  expect(stats.textContent).toContain("settings.profile.followers7");
  expect(stats.textContent).toContain("settings.profile.liked_tracks42");
  expect(stats.textContent).toContain("settings.profile.following5");
  expect(stats.querySelectorAll("dd")).toHaveLength(4);
  expect(stats.classList.contains("has-following")).toBe(true);
  expect(stats.querySelector("dd")!.textContent).not.toBe("—");
  expect(button(bioLabel).compareDocumentPosition(stats) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

it("uses the actual follow-list sizes when they differ from the aggregate profile counts", async () => {
  mocks.getProfile.mockResolvedValue({
    id: "listener", followersCount: 2, followingCount: 3,
    listenedDurationMs: 5400000, likedTracksCount: 42,
  });
  mocks.getFollowers.mockResolvedValue([{ id: "follower" }]);
  mocks.getFollowing.mockResolvedValue([{ id: "1" }, { id: "2" }, { id: "3" }, { id: "4" }]);

  await act(async () => root.render(<ProfileTab />));

  const stats = container.querySelector(".lane-profile-stats")!;
  expect(stats.textContent).toContain("settings.profile.followers1");
  expect(stats.textContent).toContain("settings.profile.following4");
  expect(stats.querySelectorAll("dd")).toHaveLength(4);
  await act(async () => container.querySelector<HTMLElement>('[aria-label="settings.profile.following 4"]')!.click());
  expect(container.querySelector("[role=dialog]")?.textContent).toContain("settings.profile.following");
  expect(mocks.getFollowing).toHaveBeenCalledWith("listener");
});

it("styles the profile placeholder only while the uncached profile is loading", async () => {
  const profile = { banner: "https://example.test/banner.jpg", links: [], artist: null, tracks: [] };
  let resolveProfile!: (value: typeof profile) => void;
  mocks.request.mockImplementationOnce(() => new Promise(resolve => { resolveProfile = resolve; }));

  await act(async () => root.render(<ProfileTab />));
  const card = container.querySelector(".lane-profile-card")!;
  expect(card.hasAttribute("data-profile-loading")).toBe(true);
  await act(async () => resolveProfile(profile));
  expect(card.hasAttribute("data-profile-loading")).toBe(false);
  expect(card.querySelector<HTMLElement>(".lane-profile-banner")!.style.backgroundImage).toContain(profile.banner);
});

it("shows the cached profile on reopen and replaces it when the background requests finish", async () => {
  const previous = {
    banner: "https://example.test/banner.jpg", links: [], artist: null,
    tracks: [{ id: "old", title: "Cached favorite", artists: "Artist", coverUrl: "", durationMs: 1000, playCount: 0 }],
  };
  mocks.request.mockResolvedValueOnce(previous);
  await act(async () => root.render(<ProfileTab />));
  await act(async () => root.render(<div>Other tab</div>));

  let resolveProfile!: (value: typeof previous) => void;
  let resolveStats!: (value: ProfileStatsSnapshot) => void;
  mocks.request.mockImplementationOnce(() => new Promise(resolve => { resolveProfile = resolve; }));
  mocks.getProfile.mockImplementationOnce(() => new Promise(resolve => { resolveStats = resolve; }));
  await act(async () => root.render(<ProfileTab />));

  const banner = container.querySelector<HTMLButtonElement>(".lane-profile-banner-upload")!;
  expect(banner.style.backgroundImage).toContain(previous.banner);
  expect(container.querySelector("[data-profile-loading]")).toBeNull();
  expect(banner.disabled).toBe(true);
  expect(container.textContent).toContain("Cached favorite");
  expect(container.textContent).toContain("settings.profile.followers7");
  expect(container.querySelector('[role="status"]')).toBeNull();
  expect(mocks.request).toHaveBeenCalledTimes(2);
  expect(mocks.getProfile).toHaveBeenCalledTimes(2);

  await act(async () => {
    resolveProfile({ ...previous, tracks: [] });
    resolveStats({ followersCount: 0, listenedDurationMs: 0, likedTracksCount: 0 });
  });
  expect(container.textContent).not.toContain("Cached favorite");
  expect(container.textContent).toContain("settings.profile.followers0");
  expect(banner.disabled).toBe(false);
  expect(readProfileCache(mocks.owner, "customization")?.tracks).toEqual([]);
});

it("keeps the cached banner and stats if a refresh fails without showing them to a different account", async () => {
  const bannerUrl = "https://example.test/offline-banner.jpg";
  mocks.request.mockResolvedValueOnce({ banner: bannerUrl, links: [], artist: null, tracks: [] });
  await act(async () => root.render(<ProfileTab />));
  await act(async () => root.render(null));
  mocks.request.mockRejectedValueOnce(new Error("offline"));
  mocks.getProfile.mockRejectedValueOnce(new Error("offline"));
  await act(async () => root.render(<ProfileTab />));

  expect(container.querySelector<HTMLElement>(".lane-profile-banner-upload")!.style.backgroundImage).toContain(bannerUrl);
  expect(container.textContent).toContain("settings.profile.followers7");
  expect(readProfileCache(mocks.owner, "customization")?.banner).toBe(bannerUrl);
  expect(readProfileCache(mocks.owner, "stats")?.followersCount).toBe(7);

  mocks.owner = "hyprr:listener";
  mocks.request.mockImplementationOnce(() => new Promise(() => {}));
  mocks.getProfile.mockImplementationOnce(() => new Promise(() => {}));
  await act(async () => root.render(<ProfileTab />));
  expect(container.querySelector<HTMLElement>(".lane-profile-banner-upload")!.style.backgroundImage).toBe("");
  expect([...container.querySelectorAll(".lane-profile-stats dd")].map(node => node.textContent)).toEqual(["—", "—", "—", "—"]);
});

it("retries a stats failure without blocking profile editing or fabricating zero counts", async () => {
  mocks.getProfile.mockRejectedValueOnce(new Error("offline"));
  await act(async () => root.render(<ProfileTab />));
  expect([...container.querySelectorAll(".lane-profile-stats dd")].map(node => node.textContent)).toEqual(["—", "—", "—", "—"]);
  expect(button(displayNameLabel).disabled).toBe(false);
  await click("settings.profile.retry");
  expect(container.querySelector(".lane-profile-stats")!.textContent).toContain("settings.profile.followers7");
  expect(container.querySelector('[role="alert"]')).toBeNull();
});

it("refreshes stats when returning to the app without resetting the editor", async () => {
  await act(async () => root.render(<ProfileTab />));
  await click(displayNameLabel);
  const field = input(displayNameLabel);
  await type(field, "Unsaved draft");
  mocks.getProfile.mockResolvedValue({ id: "listener", followersCount: 8, likedTracksCount: 43 });
  await act(async () => window.dispatchEvent(new Event("focus")));
  expect(container.querySelector(".lane-profile-stats")!.textContent).toContain("settings.profile.followers8");
  expect(input(displayNameLabel)).toBe(field);
  expect(field.value).toBe("Unsaved draft");
  expect(mocks.updateProfile).not.toHaveBeenCalled();
  expect(mocks.request).toHaveBeenCalledTimes(1);
});

it("ignores a stats response after leaving the profile", async () => {
  let resolve!: (value: unknown) => void;
  mocks.getProfile.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
  await act(async () => root.render(<ProfileTab />));
  await act(async () => root.render(<div>Other page</div>));
  await act(async () => resolve({ followersCount: 100 }));
  expect(container.textContent).toBe("Other page");
});

it("edits a linked bio by tapping it without a separate pencil button", async () => {
  const id = "abcdefghijklmnopqrstuv";
  const bio = `Друг https://lane-app.site/s/${id}`;
  mocks.user.bio = bio;
  mocks.getShare.mockResolvedValue({ id, type: "profile", profile: { displayName: "Alice", username: "alice" } });
  await act(async () => root.render(<ProfileTab />));
  const bioGroup = container.querySelector<HTMLElement>(`[role="group"][aria-label="${bioLabel}"]`)!;
  const link = bioGroup.querySelector("a")!;
  expect(link.textContent).toBe("Alice");
  expect(container.querySelector(".lane-bio-edit")).toBeNull();
  await act(async () => link.querySelector("img")!.click());
  expect(mocks.navigate).toHaveBeenCalledWith(`/user?share=${id}`);
  expect(input(bioLabel)).toBeNull();
  await act(async () => bioGroup.querySelector<HTMLElement>(".lane-profile-bio-content > span")!.click());
  expect(input(bioLabel).value).toBe(bio);
});

it("allows 500 characters and uses Enter for multiline bio on mobile, saving only on blur", async () => {
  mocks.mobile = true;
  await act(async () => root.render(<ProfileTab />));
  await click(bioLabel);
  const field = input(bioLabel) as HTMLTextAreaElement;
  expect(field.maxLength).toBe(500);
  expect(field.getAttribute("enterkeyhint")).toBe("enter");
  const text = "a".repeat(250) + "\n" + "b".repeat(249);
  await type(field, text);
  const enter = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
  await act(async () => field.dispatchEvent(enter));
  expect(enter.defaultPrevented).toBe(false);
  expect(mocks.updateProfile).not.toHaveBeenCalled();
  expect(container.querySelector(".lane-profile-bio-counter")?.textContent).toBe("500 / 500");
  await act(async () => field.blur());
  expect(mocks.updateProfile).toHaveBeenCalledExactlyOnceWith({ bio: text });
});


it("keeps public profiles at three stats even if following data exists", async () => {
  await act(async () => root.render(<ProfileStats followersCount={4} followingCount={5} listenedDurationMs={0} likedTracksCount={12} />));
  const stats = container.querySelector(".lane-profile-stats")!;
  expect(stats.querySelectorAll("dd")).toHaveLength(3);
  expect(stats.textContent).not.toContain("settings.profile.following");
  expect(stats.classList.contains("has-following")).toBe(false);
});

it("allows editing a link-only bio from its surrounding area or keyboard instead of activating the link", async () => {
  const id = "abcdefghijklmnopqrstuv";
  mocks.user.bio = `https://lane-app.site/s/${id}`;
  mocks.getShare.mockResolvedValue({ id, type: "profile", profile: { displayName: "Alice", username: "alice" } });
  await act(async () => root.render(<ProfileTab />));
  const group = container.querySelector<HTMLElement>(".lane-profile-bio-editable")!;
  await act(async () => group.querySelector("a")!.click());
  expect(mocks.navigate).toHaveBeenCalledWith(`/user?share=${id}`);
  expect(input(bioLabel)).toBeNull();
  await press(group, "Enter");
  expect(input(bioLabel).value).toBe(mocks.user.bio);
});
