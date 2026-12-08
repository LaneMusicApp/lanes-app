# Android release signing

This public repository must not contain a private signing key or its password.
The old Android signer was exposed in Git history; treat it as compromised.
Removing it from the current tree does not revoke it or remove copies already
downloaded. Do not copy it back into this repository.

Release CI requires repository Actions secrets `LANE_KEYSTORE_B64` and
`LANE_KEYSTORE_PASSWORD`. The keystore is written only to a temporary runner
file (removed after the job). Local unsigned builds remain available.

Before publishing another signed APK, plan and test key migration. An unrelated
new key cannot update older installations of the same application ID. Android
signing-certificate rotation with a verified signing lineage may support newer
Android releases; older devices need a deliberate compatibility and data export/
restore plan. Verify the supported Android versions, release signatures and
upgrade behavior on test devices before distributing an update. Do not claim a
secure rotation solely because CI secrets have been configured.
