#!/usr/bin/env bash
# Run on a trusted developer-owned machine, never on a public/shared runner.
set -euo pipefail
umask 077
repo=therikky-lk/lanes-app
for c in keytool gh base64 sha256sum; do
  command -v "$c" >/dev/null || { echo "Missing required tool: $c" >&2; exit 1; }
done
if command -v apksigner >/dev/null; then
  APK_SIGNER=$(command -v apksigner)
elif [[ -n ${ANDROID_SDK_ROOT:-${ANDROID_HOME:-}} ]]; then
  SDK=${ANDROID_SDK_ROOT:-${ANDROID_HOME:-}}
  APK_SIGNER=$(find "$SDK/build-tools" -mindepth 2 -maxdepth 2 -type f -name apksigner | sort -V | tail -1)
else
  echo 'Android SDK build-tools (apksigner) are required on this machine.' >&2
  exit 1
fi
[[ -x "$APK_SIGNER" ]] || { echo 'apksigner was not found.' >&2; exit 1; }
gh auth status --hostname github.com >/dev/null 2>&1 || { echo 'Sign into GitHub CLI locally first: gh auth login' >&2; exit 1; }
[[ $(gh api user --jq .login) == therikky-lk ]] || { echo 'Wrong GitHub account.' >&2; exit 1; }
read -r -p 'Path to your own trusted offline copy of the OLD Lane keystore: ' old
[[ -f "$old" ]] || { echo 'Old local keystore not found; do not recover private keys from a public repository.' >&2; exit 1; }
read -r -p 'Old signing alias [lane]: ' old_alias
old_alias=${old_alias:-lane}
read -r -p 'Path to the official 1.8.17 APK you already trust: ' old_apk
[[ -f "$old_apk" ]] || { echo 'Official APK not found.' >&2; exit 1; }
old_cert=$("$APK_SIGNER" verify --print-certs "$old_apk" | awk '/Signer #1 certificate SHA-256 digest:/ {print tolower($NF); exit}')
[[ "$old_cert" =~ ^[0-9a-f]{64}$ ]] || { echo 'Could not verify the official APK certificate.' >&2; exit 1; }
backup_dir="$HOME/.local/share/lane-release-signing/rotation-$(date -u +%Y%m%d-%H%M%S)"
mkdir -p "$(dirname "$backup_dir")"
mkdir -m 700 "$backup_dir"
# Export only the public certificate from the old developer-owned keystore.
keytool -exportcert -keystore "$old" -alias "$old_alias" -file "$backup_dir/old-public.der"
actual_old=$(sha256sum "$backup_dir/old-public.der" | awk '{print $1}')
[[ "$actual_old" == "$old_cert" ]] || { echo 'The old key does not match the official APK.' >&2; exit 1; }
read -r -s -p 'Choose a NEW strong keystore password (save in your password manager): ' LANE_NEW_PASSWORD; echo
read -r -s -p 'Repeat the new password: ' confirmation; echo
[[ ${#LANE_NEW_PASSWORD} -ge 16 && "$LANE_NEW_PASSWORD" == "$confirmation" ]] || { echo 'Passwords differ or password is too short.' >&2; exit 1; }
unset confirmation
export LANE_NEW_PASSWORD
trap 'unset LANE_NEW_PASSWORD' EXIT
new="$backup_dir/lane-new.p12"
lineage="$backup_dir/lane-signing-lineage"
keytool -genkeypair -storetype PKCS12 -keystore "$new" -alias lane -keyalg RSA -keysize 3072 -validity 10000 -dname 'CN=Lane Release' -storepass:env LANE_NEW_PASSWORD -keypass:env LANE_NEW_PASSWORD
keytool -exportcert -keystore "$new" -alias lane -storepass:env LANE_NEW_PASSWORD -file "$backup_dir/new-public.der"
new_cert=$(sha256sum "$backup_dir/new-public.der" | awk '{print $1}')
[[ "$new_cert" != "$old_cert" ]]
# One-time proof of rotation, not a production APK signature using the old key.
"$APK_SIGNER" rotate --out "$lineage" --old-signer --ks "$old" --ks-key-alias "$old_alias" --set-installed-data true --set-shared-uid false --set-permission false --set-rollback false --set-auth false --new-signer --ks "$new" --ks-key-alias lane --ks-pass env:LANE_NEW_PASSWORD
printf 'New certificate SHA-256: %s\n' "$new_cert"
printf 'Offline backup directory: %s\n' "$backup_dir"
echo 'Make an additional encrypted offline backup before continuing. Never commit the keystore or password.'
read -r -p 'Type UPLOAD to place the NEW key and public lineage in GitHub Actions Secrets: ' answer
[[ "$answer" == UPLOAD ]] || { echo 'Nothing uploaded. Backup remains on this machine.'; exit 0; }
# Only new private key, its password and public lineage/digest are sent to the repo secret store.
base64 -w0 "$new" | gh secret set LANE_ROTATED_KEYSTORE_B64 -R "$repo"
printf '%s' "$LANE_NEW_PASSWORD" | gh secret set LANE_ROTATED_KEYSTORE_PASSWORD -R "$repo"
base64 -w0 "$lineage" | gh secret set LANE_ROTATED_LINEAGE_B64 -R "$repo"
printf '%s' "$new_cert" | gh secret set LANE_ROTATED_CERT_SHA256 -R "$repo"
printf '%s' "$old_cert" | gh secret set LANE_PREVIOUS_CERT_SHA256 -R "$repo"
echo 'New signing material configured. No APK has been released.'
