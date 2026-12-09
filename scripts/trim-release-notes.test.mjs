import { test } from "node:test";
import assert from "node:assert/strict";
import { trimReleaseNotes, RELEASE_NOTES_LIMIT } from "./trim-release-notes.mjs";

const entry = (version, flags = "") => `<details${flags}>\n<summary><strong>${version}</strong> — changes</summary>\n\n- ${version}\n\n</details>`;
const versions = (text) => Array.from(text.matchAll(/<summary><strong>(\d+\.\d+\.\d+)<\/strong>/g), m => m[1]);

test("keeps newest five semantic versions in descending order", () => {
  const text = "# Lane\n\n" + ["1.8.9", "1.8.18", "1.8.14", "2.0.0", "1.8.10", "1.8.17", "1.8.16"].map(v => entry(v, " open")).join("\n\n") + "\n";
  const result = trimReleaseNotes(text);
  assert.deepEqual(versions(result), ["2.0.0", "1.8.18", "1.8.17", "1.8.16", "1.8.14"]);
  assert.equal(versions(result).length, RELEASE_NOTES_LIMIT);
  assert.equal((result.match(/<details open>/g) ?? []).length, 1);
  assert.ok(result.startsWith("# Lane\n\n"));
  assert.equal(trimReleaseNotes(result), result);
});

test("preserves nested content and footer", () => {
  const text = "# Notes\n\n" + entry("1.8.18").replace("- 1.8.18", "- 1.8.18\n<details><summary>More</summary>nested</details>") + "\n\nFooter\n";
  const result = trimReleaseNotes(text);
  assert.ok(result.includes("<details><summary>More</summary>nested</details>"));
  assert.ok(result.endsWith("Footer\n"));
});

test("refuses duplicate or malformed versions", () => {
  assert.throws(() => trimReleaseNotes(entry("1.8.18") + "\n" + entry("1.8.18")), /Duplicate release version/);
  assert.throws(() => trimReleaseNotes("<details><summary>No version</summary></details>"), /Every release summary/);
});
