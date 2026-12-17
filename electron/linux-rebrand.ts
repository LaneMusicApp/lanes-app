import fs from "node:fs";
import path from "node:path";
import { isStoredAuthSession } from "./auth-session-store.js";

export type CredentialNamespace = "Lane" | "Oryva";
export const NAMESPACE_ARG = "--oryva-credential-namespace=";
export type SessionProbe = "absent" | "readable" | "unreadable" | "unavailable";

function namespace(value: unknown): CredentialNamespace | undefined {
  return value === "Lane" || value === "Oryva" ? value : undefined;
}

const marker = (profile: string) => path.join(profile, "auth", "credential-namespace");

export function selectCredentialNamespace(profile: string, args: readonly string[]): { name: CredentialNamespace; retry: boolean } {
  const override = namespace(args.find(a => a.startsWith(NAMESPACE_ARG))?.slice(NAMESPACE_ARG.length));
  if (override) return { name: override, retry: true };
  try {
    return { name: namespace(fs.readFileSync(marker(profile), "utf8").trim()) ?? "Lane", retry: false };
  } catch {
    return { name: "Lane", retry: false };
  }
}

export function rememberCredentialNamespace(profile: string, name: CredentialNamespace): void {
  const file = marker(profile);
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const temp = file + "." + process.pid + ".tmp";
    try {
      fs.writeFileSync(temp, name, { mode: 0o600 });
      fs.renameSync(temp, file);
    } finally { fs.rmSync(temp, { force: true }); }
  } catch { /* The marker is only a hint; never change the encrypted session. */ }
}

export function probeCredentialSession(
  profile: string,
  cipher: { available: () => boolean; decrypt: (data: Buffer) => string },
): SessionProbe {
  let raw: string;
  try { raw = fs.readFileSync(path.join(profile, "auth", "session.json"), "utf8"); }
  catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? "absent" : "unavailable";
  }
  try {
    const envelope = JSON.parse(raw) as { encrypted?: unknown; data?: unknown };
    if (typeof envelope.data !== "string") return "unavailable";
    if (envelope.encrypted !== true) return "unavailable"; // legacy plaintext handling belongs to AuthSessionStore
    if (!cipher.available()) return "unavailable";
    const decoded: unknown = JSON.parse(cipher.decrypt(Buffer.from(envelope.data, "base64")));
    return isStoredAuthSession(decoded) ? "readable" : "unreadable";
  } catch {
    return "unreadable";
  }
}

export function alternateCredentialNamespace(name: CredentialNamespace): CredentialNamespace {
  return name === "Lane" ? "Oryva" : "Lane";
}

export function linuxIconNames(packagedName: string): string[] {
  // Desktop entries and pinned launchers created before/after rebranding must
  // resolve the same artwork; never treat an arbitrary path as an icon name.
  const valid = /^[a-zA-Z0-9._-]+$/.test(packagedName) && packagedName !== "." && packagedName !== "..";
  return [...new Set([...(valid ? [packagedName] : []), "Oryva", "oryva", "Lane", "lane"])];
}
