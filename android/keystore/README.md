# Android release signing

Private signing material must never be committed or printed. Release signing is
separated from the unsigned Android build. Only the rotated key is available to
the signing step; files are temporary and restricted to the runner account.

Use `scripts/prepare-android-rotation.sh` on a trusted developer-owned machine,
with an offline copy of the previous signing key, the trusted installed APK,
Java, Android SDK build-tools, and authenticated GitHub CLI. The script creates
an encrypted new key and public proof of rotation, stores them in the developer's
local backup directory and, only after confirmation, configures the rotated key
in Actions Secrets. Never upload the previous private key to the runner.

The rotated release requires Android 13+. The workflow requires matching new
and previous public certificate fingerprints and a valid signing lineage; a
missing or mismatched secret blocks publication. Preserve an encrypted offline
backup and keep its passphrase separately.

Android 7–12 needs a separate migration to a freshly signed app. Do not delete
an existing installation until account-synced data has been checked and any
local-only data has been backed up. In-place installation and local data
retention are not guaranteed on these OS versions.
