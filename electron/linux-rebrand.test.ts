import { afterEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { alternateCredentialNamespace, linuxIconNames, NAMESPACE_ARG, probeCredentialSession, rememberCredentialNamespace, selectCredentialNamespace } from "./linux-rebrand.js";

const profiles: string[] = [];
function profile() { const dir = fs.mkdtempSync(path.join(os.tmpdir(), "oryva-rebrand-")); profiles.push(dir); return dir; }
afterEach(() => { for (const dir of profiles.splice(0)) fs.rmSync(dir, { recursive: true, force: true }); });
const session = JSON.stringify({ accessToken: "test-access", refreshToken: "test-refresh" });
const good = { available: () => true, decrypt: () => session };
describe("Linux rebrand compatibility", () => {
  it("uses Lane for pre-rebrand profiles and never replaces an existing namespace marker", () => {
    const dir = profile();
    expect(selectCredentialNamespace(dir, [])).toEqual({ name: "Lane", retry: false });
    rememberCredentialNamespace(dir, "Oryva");
    expect(selectCredentialNamespace(dir, [])).toEqual({ name: "Oryva", retry: false });
    expect(selectCredentialNamespace(dir, [NAMESPACE_ARG + "Lane"])).toEqual({ name: "Lane", retry: true });
    expect(selectCredentialNamespace(dir, [NAMESPACE_ARG + "../../bad"])).toEqual({ name: "Oryva", retry: false });
    expect(alternateCredentialNamespace("Oryva")).toBe("Lane");
  });
  it("probes encrypted sessions without changing the file even if decryption fails", () => {
    const dir = profile(), file = path.join(dir, "auth", "session.json");
    expect(probeCredentialSession(dir, good)).toBe("absent");
    fs.mkdirSync(path.dirname(file));
    const contents = JSON.stringify({ encrypted: true, data: Buffer.from("test-cipher").toString("base64") });
    fs.writeFileSync(file, contents);
    expect(probeCredentialSession(dir, good)).toBe("readable");
    expect(probeCredentialSession(dir, { ...good, decrypt: () => { throw Error("wrong namespace"); } })).toBe("unreadable");
    expect(probeCredentialSession(dir, { ...good, available: () => false })).toBe("unavailable");
    expect(fs.readFileSync(file, "utf8")).toBe(contents);
  });
  it("updates both old and new Linux desktop icon names", () => {
    expect(linuxIconNames("Oryva")).toEqual(["Oryva", "oryva", "Lane", "lane"]);
    expect(linuxIconNames("../evil")).toEqual(["Oryva", "oryva", "Lane", "lane"]);
  });
});
