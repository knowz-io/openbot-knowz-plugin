import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { isSignedIn } from "../src/credentials.ts";
import { patiently } from "../src/errors.ts";

test("a question of macOS that nobody answers ends the wait with a message", async () => {
  await assert.rejects(patiently(new Promise(() => {}), 20, () => new Error("nobody answered")), /nobody answered/u);
  assert.equal(await patiently(Promise.resolve("key"), 1_000, () => new Error("late")), "key");
  await assert.rejects(patiently(Promise.reject(new Error("locked")), 1_000, () => new Error("late")), /locked/u);
});

test("a sign-in that does not exist is not there, and nobody is asked", (t) => {
  // Not the sign-ins of the person who runs the tests.
  const home = mkdtempSync(join(tmpdir(), "knowz-openbot-none-"));
  Object.assign(process.env, { KNOWZ_CONFIG_DIR: join(home, ".knowz"), KNOWZ_OPENBOT_DIR: join(home, "adapter") });
  t.after(() => rmSync(home, { recursive: true }));
  assert.equal(isSignedIn("no-such-knowz-profile"), false);
});
