import { randomUUID } from "node:crypto";
import type { TestContext } from "node:test";
import { checkedApiUrl, serverOf } from "../../src/credentials.ts";
import { KnowzApi } from "../../src/knowz-api.ts";
import { FakeKnowz } from "../fake-knowz.ts";
import { openFrom } from "../fake-mcp.ts";
import { testRoute } from "../matrix.ts";

/**
 * The test list of all ways, by MCP to a real Knowz server. A person signs in before, in a folder for this test
 * only. See docs/routes/mcp.md. It leaves its vaults there, because nothing can be deleted by MCP.
 */
const { KNOWZ_TEST_MCP_DIR: folder, KNOWZ_TEST_MCP_ACCOUNT: account = "openbot", KNOWZ_TEST_MCP_URL: url, KNOWZ_TEST_MCP_GAP_MS: gap = "0", KNOWZ_TEST_SERVER_NAME: server } = process.env;

testRoute(
  "the way by MCP to a real Knowz server",
  {
    route: "mcp",
    level: "live",
    meaning: "real",
    ...(server && { server }),
    async setUp(t) {
      Object.assign(process.env, { KNOWZ_OPENBOT_DIR: folder, KNOWZ_CONFIG_DIR: `${folder}/knowz`, KNOWZ_FORCE_FILE_KEYSTORE: "1" });
      // The second account is a stand-in, because a move from there deletes the old copy, and no tool of MCP can do that.
      const other = new FakeKnowz();
      const address = await other.start();
      t.after(() => other.stop());
      if (serverOf(account) !== checkedApiUrl(url!)) throw new Error(`The account "${account}" in ${folder} is not one of ${url}.`);
      const store = openFrom(folder!, account);
      const net = watchedNetwork(t, new URL(url!).origin);
      const run = randomUUID().slice(0, 8);
      const make = async (name: string) => (await store.createVault(`openbot-live-${run}-${name}`, "Automatic test")).id;
      const [alpha, beta, team, rules] = await Promise.all([make("alpha"), make("beta"), make("team"), make("rules")]);
      return {
        vaults: { alpha: alpha!, beta: beta!, team: team!, rules: rules! },
        abroad: other.addVault("abroad"),
        ...net,
        cutNetwork: () => {
          net.cutNetwork();
          other.faults.push({ match: "", times: Infinity, act: "drop-before" });
        },
        open: (profile) => (profile === "test" ? openFrom(folder!, account) : new KnowzApi({ signIn: () => ({ apiUrl: address, key: other.key }) })),
      };
    },
  },
  url && folder ? false : "Set KNOWZ_TEST_MCP_URL and KNOWZ_TEST_MCP_DIR",
);

/** Counts the requests to the server, and can lose an answer or the network on this side. The server does its work. */
function watchedNetwork(t: TestContext, origin: string) {
  const real = globalThis.fetch;
  t.after(() => void (globalThis.fetch = real));
  let [requests, lose, cut] = [0, false, false];
  // A small plan of Knowz allows few calls a minute, and this list makes about 170.
  let last = Promise.resolve();
  globalThis.fetch = async (input, init) => {
    if (new URL(input instanceof Request ? input.url : input).origin !== origin) return real(input, init);
    requests++;
    if (cut) throw new TypeError("fetch failed");
    if (Number(gap) > 0) await (last = last.then(() => new Promise((resolve) => setTimeout(resolve, Number(gap)))));
    const answer = await real(input, init);
    if (!lose || !String(init?.body).includes('"create_knowledge"')) return answer;
    lose = false;
    await answer.text();
    throw new TypeError("fetch failed");
  };
  return { requests: () => requests, loseNextAnswer: () => void (lose = true), cutNetwork: () => void (cut = true) };
}
