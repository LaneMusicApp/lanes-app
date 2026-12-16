import { describe, expect, it } from "vitest";
import { RefreshAmbiguity, REFRESH_RECOVERY_MS } from "./refreshAmbiguity";
describe("refresh recovery", () => {
  it("is bounded and concurrent network failures do not extend the window", () => {
    const guard = new RefreshAmbiguity();
    guard.mark("old", 1000);
    guard.mark("old", 50000);
    expect(guard.remaining("old", 1000)).toBe(REFRESH_RECOVERY_MS);
    expect(guard.remaining("old", 121000)).toBe(0);
    expect(guard.remaining("other", 1000)).toBe(0);
    guard.resetIfChanged("new");
    expect(guard.remaining("old", 1000)).toBe(0);
  });
});
