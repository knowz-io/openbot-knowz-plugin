import { KnowzApi } from "../src/knowz-api.ts";
import { FakeKnowz } from "./fake-knowz.ts";
import { testRoute } from "./matrix.ts";

testRoute("the direct way to Knowz", {
  route: "api",
  level: "stand-in",
  meaning: "stand-in",
  async setUp(t) {
    const [knowz, other] = [new FakeKnowz(), new FakeKnowz()];
    const addresses = { test: await knowz.start(), other: await other.start() };
    t.after(() => Promise.all([knowz.stop(), other.stop()]));
    const vault = (name: string) => knowz.addVault(name);
    const vaults = { alpha: vault("a"), beta: vault("b"), team: vault("t"), rules: vault("r") };
    knowz.limited = { key: "ukz_limited", vaults: [vaults.team] };
    const servers = { knowz, other };
    return {
      vaults,
      abroad: other.addVault("abroad"),
      open: (profile) => new KnowzApi({ signIn: () => ({ apiUrl: addresses[profile], key: "ukz_test" }) }),
      requests: () => knowz.requests.length,
      loseNextAnswer: () => knowz.faults.push({ match: "POST /api/v1/knowledge", times: 1, act: "drop-after" }),
      openLimited: () => new KnowzApi({ signIn: () => ({ apiUrl: addresses.test, key: "ukz_limited" }) }),
      cutNetwork: () => Object.values(servers).forEach((server) => server.faults.push({ match: "", times: Infinity, act: "drop-before" })),
      endSignIn: () =>
        Object.values(servers).forEach((server) => {
          server.faults = [];
          server.key = "ukz_new";
        }),
    };
  },
});
