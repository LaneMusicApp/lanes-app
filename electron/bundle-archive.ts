import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import * as tar from "tar";

export const MAX_BUNDLE_BYTES = 64 * 1024 * 1024;
const MAX_UNPACKED_BYTES = 256 * 1024 * 1024;

/** Only regular files in dist/ are allowed; no link or platform-specific paths. */
function readBundle(archive: Buffer, visit: (name: string, bytes: Uint8Array) => void): Set<string> {
  const files = new Set<string>();
  let total = 0;
  if (archive.length > MAX_BUNDLE_BYTES) throw new Error("Bundle too large");
  tar.listSync({
    input: archive,
    strict: true,
    onEntry: entry => {
      const name = entry.path.replace(/^\.\//, "").replace(/\/$/, "");
      if ((name === "" || name === ".") && entry.type === "Directory") return;
      if (!(name === "dist" || name.startsWith("dist/")) ||
          name.split("/").some(part => !part || part === "." || part === ".." ||
            /[\\:\x00-\x1f<>|?*"]/.test(part) || /[. ]$/.test(part))) {
        throw new Error("Invalid bundle path");
      }
      if (entry.type === "Directory") return;
      if (entry.type !== "File" && entry.type !== "OldFile") throw new Error("Invalid bundle entry type");
      if (name === "dist" || files.has(name)) throw new Error("Duplicate or invalid bundle file");
      total += entry.size;
      if (total > MAX_UNPACKED_BYTES) throw new Error("Expanded bundle too large");
      files.add(name);
      const bytes = entry.bytes();
      if (bytes.length !== entry.size) throw new Error("Truncated bundle file");
      visit(name, bytes);
    },
  });
  if (!files.has("dist/index.html")) throw new Error("Bundle index missing");
  return files;
}

export function extractBundle(archive: Buffer, root: string): void {
  readBundle(archive, (name, bytes) => {
    const target = path.join(root, ...name.split("/"));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, bytes, { flag: "wx" });
  });
}

export function verifyBundleFiles(archive: Buffer, root: string): void {
  const expected = new Map<string, string>();
  readBundle(archive, (name, bytes) => {
    expected.set(name, crypto.createHash("sha256").update(bytes).digest("hex"));
  });
  const walk = (dir: string, relative: string) => {
    if (!fs.lstatSync(dir).isDirectory()) throw new Error("Invalid bundle directory");
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      const name = relative + "/" + entry.name;
      if (entry.isDirectory()) walk(file, name);
      else if (entry.isFile() && expected.has(name)) {
        const hash = crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
        if (hash !== expected.get(name)) throw new Error("Modified bundle file");
        expected.delete(name);
      } else throw new Error("Unexpected bundle file");
    }
  };
  walk(path.join(root, "dist"), "dist");
  if (expected.size) throw new Error("Missing bundle files");
}
