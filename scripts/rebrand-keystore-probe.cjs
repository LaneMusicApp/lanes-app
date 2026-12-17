// Real Electron OS keyring smoke test. Uses synthetic credentials and an isolated profile.
const { app, safeStorage } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const [profile, namespace, action] = process.argv.slice(-3);
if (!["Lane", "Oryva"].includes(namespace) || !["write", "read", "try-read"].includes(action)) process.exit(2);
fs.mkdirSync(profile, { recursive: true });
app.setName(namespace);
app.setPath("userData", profile);
const file = path.join(profile, "test-rebrand-session.enc");
const expected = JSON.stringify({ accessToken: "synthetic-access", refreshToken: "synthetic-refresh" });
app.whenReady().then(() => {
  try {
    console.log("App name:", app.getName(), "same sessionData/userData:", app.getPath("sessionData") === app.getPath("userData"));
    if (!safeStorage.isEncryptionAvailable()) throw Error("OS encryption unavailable");
    if (process.platform === "linux") {
      const backend = safeStorage.getSelectedStorageBackend();
      if (backend === "basic_text" || backend === "unknown") throw Error("Secure Linux keyring unavailable: " + backend);
      console.log("Linux backend:", backend);
    }
    if (action === "write") {
      fs.writeFileSync(file, safeStorage.encryptString(expected), { mode: 0o600 });
      console.log(namespace + " encrypted synthetic session");
    } else {
      let valid = false;
      try { valid = safeStorage.decryptString(fs.readFileSync(file)) === expected; } catch {}
      console.log(namespace + " can decrypt the synthetic session: " + valid);
      if (action === "read" && !valid) throw Error("Expected readable session");
    }
    // Chromium persists its Windows DPAPI key in Local State asynchronously.
    // Give the normal pref writer a chance to flush and quit gracefully.
    setTimeout(() => app.quit(), 3500);
  } catch (error) {
    console.error("Credential smoke:", error.message);
    app.exit(1);
  }
});
