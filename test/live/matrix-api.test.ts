import { randomUUID } from "node:crypto";
import { checkedApiUrl } from "../../src/credentials.ts";
import { KnowzApi } from "../../src/knowz-api.ts";
import { testRoute } from "../matrix.ts";

/** The test list of all ways, by the direct way to a real Knowz server. See docs/testing.md. */
const { KNOWZ_TEST_API_URL: url, KNOWZ_TEST_API_KEY: key, KNOWZ_TEST_API_KEY_2: second, KNOWZ_TEST_SERVER_NAME: server } = process.env;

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
      return { open, vaults: { alpha: alpha!, beta: beta!, team: team!, rules: rules! }, abroad: abroad! };
    },
  },
  url && key ? false : "Set KNOWZ_TEST_API_URL and KNOWZ_TEST_API_KEY",
);
