// @vitest-environment node
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSync } from "tar";
import { expect, it } from "vitest";
import { extractBundle, verifyBundleFiles } from "./bundle-archive";

it("extracts a regular signed-bundle layout and validates every installed file", () => {
  const temp = mkdtempSync(join(tmpdir(), "lane-bundle-"));
  try {
    const source = join(temp, "src"), target = join(temp, "dst");
    mkdirSync(join(source, "dist", "assets"), { recursive: true });
    mkdirSync(target);
    writeFileSync(join(source, "dist", "index.html"), "<html></html>");
    writeFileSync(join(source, "dist", "assets", "app.js"), "console.log('music')");
    const archive = Buffer.concat(Array.from(createSync({ cwd: source, gzip: true }, ["dist"])));
    extractBundle(archive, target);
    expect(readFileSync(join(target, "dist", "assets", "app.js"), "utf8")).toContain("music");
    expect(() => verifyBundleFiles(archive, target)).not.toThrow();
    writeFileSync(join(target, "dist", "assets", "app.js"), "modified");
    expect(() => verifyBundleFiles(archive, target)).toThrow("Modified");
    writeFileSync(join(target, "dist", "assets", "app.js"), "console.log('music')");
    writeFileSync(join(target, "dist", "unexpected.js"), "extra");
    expect(() => verifyBundleFiles(archive, target)).toThrow("Unexpected");
  } finally { rmSync(temp, { recursive: true, force: true }); }
});

it("rejects links and files outside the distribution", () => {
  const temp = mkdtempSync(join(tmpdir(), "lane-bundle-"));
  try {
    mkdirSync(join(temp, "dist"));
    mkdirSync(join(temp, "dst"));
    writeFileSync(join(temp, "dist", "index.html"), "index");
    writeFileSync(join(temp, "outside.txt"), "not part of dist");
    const archive = Buffer.concat(Array.from(createSync({ cwd: temp, gzip: true }, ["dist", "outside.txt"])));
    expect(() => extractBundle(archive, join(temp, "dst"))).toThrow("Invalid bundle path");
    if (process.platform !== "win32") {
      rmSync(join(temp, "dst"), { recursive: true });
      mkdirSync(join(temp, "dst"));
      symlinkSync("../outside.txt", join(temp, "dist", "link"));
      const linkArchive = Buffer.concat(Array.from(createSync({ cwd: temp, gzip: true }, ["dist"])));
      expect(() => extractBundle(linkArchive, join(temp, "dst"))).toThrow("Invalid bundle entry type");
    }
  } finally { rmSync(temp, { recursive: true, force: true }); }
});
