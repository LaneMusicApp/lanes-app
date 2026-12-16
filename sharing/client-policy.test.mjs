import { test } from "node:test";
import assert from "node:assert/strict";
import { clientPolicy } from "./client-policy.mjs";
test("mandatory rollout fails open until explicitly configured, and only stable versions qualify", () => {
  const empty = { schema: 1, required: {}, announcement: null };
  assert.deepEqual(clientPolicy(undefined), empty);
  assert.deepEqual(clientPolicy("broken"), empty);
  assert.deepEqual(clientPolicy(JSON.stringify({ schema: 1, required: { android: "2.0.0-beta.1" }})), empty);
  assert.deepEqual(clientPolicy(JSON.stringify({ schema: 1, required: { electron: "2.0.0" }, announcement: { id: "news", title: "Oryva", text: "New release" }})),
    { schema: 1, required: { electron: "2.0.0" }, announcement: { id: "news", title: "Oryva", text: "New release" } });
});
