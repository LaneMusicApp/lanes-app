# Android release signing

Private signing material must never be committed. The release workflow reads the
keystore and password from repository Actions secrets `LANE_KEYSTORE_B64` and
`LANE_KEYSTORE_PASSWORD`, writes the keystore to a temporary runner file with
restricted permissions, and removes it after signing. Local unsigned builds
remain available.

Test signer continuity and install/upgrade behavior on supported Android versions
before publishing an APK with a different signing certificate.
