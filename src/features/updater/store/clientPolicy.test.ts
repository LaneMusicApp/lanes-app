import { expect, it, vi } from "vitest";
vi.mock("@capacitor/core", () => ({ registerPlugin: () => ({}) }));
vi.mock("@/shared/platform/native", () => ({ nativePlatform: () => null }));
import { parseClientPolicy, requiredUpdate, EMPTY_POLICY, stableVersionCompare } from "./clientPolicy";
it("defaults to unlocked and requires an explicit stable native release per platform", () => {
  expect(requiredUpdate(EMPTY_POLICY, "electron", "1.8.21")).toBeNull();
  const p = parseClientPolicy({ schema: 1, required: { electron: "2.0.0" }, announcement: null })!;
  expect(requiredUpdate(p, "electron", "1.8.21")).toBe("2.0.0");
  expect(requiredUpdate(p, "android", "1.8.21")).toBeNull();
  expect(requiredUpdate(p, "electron", "2.0.0")).toBeNull();
  expect(requiredUpdate(p, "electron", "2.1.0")).toBeNull();
  expect(parseClientPolicy({ schema: 1, required: { electron: "2.0.0-beta.1" } })).toBeNull();
  expect(parseClientPolicy({ schema: 1, required: { electron: "1.8.21" } })).toBeNull();
  expect(stableVersionCompare("2.0.10", "2.0.9")).toBe(1);
});
