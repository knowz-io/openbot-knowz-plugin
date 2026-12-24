import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkedApiUrl, type KnowzSignIn, readSignIn } from "../../src/credentials.ts";
import { KnowzApi } from "../../src/knowz-api.ts";
import { beginSignIn } from "../../src/sign-in.ts";
import { testRoute } from "../matrix.ts";

/** The test list of all ways, by the direct way to a real Knowz server. See docs/testing.md. */
const { KNOWZ_TEST_API_URL: url, KNOWZ_TEST_API_KEY: key, KNOWZ_TEST_API_KEY_2: second, KNOWZ_TEST_USER_TOKEN: token, KNOWZ_TEST_SERVER_NAME: server } = process.env;

testRoute(
  "the direct way to a real Knowz server",
  {
    route: "api",
    level: "live",
    meaning: "real",
    ...(server && { server }),
    async setUp() {
      const run = randomUUID().slice(0, 8);
      const open = (profile: "test" | "other") => new KnowzApi({ signIn: () => ({ apiUrl: checkedApiUrl(url!), key: profile === "other" ? (second ?? key!) : key! }) });
      const make = async (profile: "test" | "other", name: string) => (await open(profile).createVault(`openbot-live-${run}-${name}`, "Automatic test")).id;
      const [alpha, beta, team, rules, abroad] = await Promise.all([make("test", "alpha"), make("test", "beta"), make("test", "team"), make("test", "rules"), make("other", "abroad")]);
      const limited = token ? await signInFor(team!) : null;
      return {
        open,
        vaults: { alpha: alpha!, beta: beta!, team: team!, rules: rules! },
        abroad: abroad!,
        ...(limited && { openLimited: () => new KnowzApi({ signIn: () => limited }) }),
      };
    },
  },
  url && key ? false : "Set KNOWZ_TEST_API_URL and KNOWZ_TEST_API_KEY",
);

/** The sign-in in the browser, limited to one vault. The requests here are those of the Knowz page when the person looks at the code and approves. */
async function signInFor(vaultId: string): Promise<KnowzSignIn> {
  const folder = mkdtempSync(join(tmpdir(), "knowz-openbot-sign-in-"));
  Object.assign(process.env, { KNOWZ_OPENBOT_DIR: folder, KNOWZ_FORCE_FILE_KEYSTORE: "1" });
  const { code, done, cancel } = await beginSignIn(url);
  try {
    const page = new URL("/api/v1/auth/device/approve", url);
    const headers = { "Content-Type": "application/json", Authorization: `Bearer ${token}` };
    const shown = (await (await fetch(`${page}?user_code=${encodeURIComponent(code)}`, { headers })).json()) as { review?: object };
    const approved = await fetch(`${page}/cli`, {
      method: "POST",
      headers,
      body: JSON.stringify({ user_code: code, approve: true, vaultAccess: "selected", vaultIds: [vaultId], review: shown.review }),
    });
    assert.ok(approved.ok, `HTTP ${approved.status}: ${await approved.text()}`);
    return await readSignIn(await done);
  } finally {
    // After a failure, nothing may go on to ask Knowz for the answer.
    done.catch(() => undefined);
    cancel();
    rmSync(folder, { recursive: true, force: true });
  }
}
