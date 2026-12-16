# Oryva 1.8.21 → 2.0.0 rollout
The 1.8.21 Electron/Capacitor release is the final legacy bridge. The 2.0.0 Native release is separate; no 1.8.22 is planned.

## Activation (not automatic)
1. Build and verify signed installers for every supported channel, including Android Legacy and the installed existing package IDs. Exercise migration of the actual profile, keyring, account, library and settings. Publish the release assets under the existing verified updater feed. Never activate before successful install tests.
2. Deploy the sharing worker with the public /v1/client-policy route. Default: {"schema":1,"required":{},"announcement":null}. Version 1.8.21 keeps operating normally while this is empty.
3. Only after the Native release is published, configure ORYVA_CLIENT_POLICY on the worker, for example {"schema":1,"required":{"electron":"2.0.0","android":"2.0.0"},"announcement":null}. Add android-legacy and ios only after their signed/compatible releases exist. Old clients on 1.8.21 show the update-only screen and stop playback. To roll back, clear required to {}. Clients recheck at intervals and have a manual recheck action.
4. This is a client-side legacy gate, not server-wide authentication enforcement. Earlier legacy clients without a policy reader won't be blocked; API enforcement needs a separate account-server change and a rollback plan.
5. The public announcement object accepts {"id":"unique","title":"...","text":"..."}. Each client displays it once. No remote HTML.
6. Wrapped has a frozen listening period ending 2026-12-10 UTC; reveal is 2026-12-25 13:00 Europe/Moscow. The authenticated client fetches its owner-only summary and pre-renders a JPEG at startup (with local account-scoped cache). Clicking an already prepared card only opens the JPEG. Accounts whose backend has no summary route cannot be given invented statistics; enable the summary there separately.
7. Keep Android package IDs, old deep-link schemes, signed update checks, existing data namespace and compatible artifact names until the real cross-platform migration is validated.
