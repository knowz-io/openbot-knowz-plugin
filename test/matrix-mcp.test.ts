import { KnowzApi } from "../src/knowz-api.ts";
import { FakeKnowz } from "./fake-knowz.ts";
import { FakeMcp, openFrom, signInTo, throwawayFolder } from "./fake-mcp.ts";
import { testRoute } from "./matrix.ts";

testRoute("the way to Knowz by MCP", {
  route: "mcp",
  level: "stand-in",
  meaning: "stand-in",
  async setUp(t) {
    // The second account goes the direct way, because a move from there deletes the old copy, and no tool of MCP can do that.
    const [knowz, other] = [new FakeMcp(), new FakeKnowz()];
    const [, address] = await Promise.all([knowz.start(), other.start()]);
    t.after(() => Promise.all([knowz.stop(), other.stop()]));
    const folder = throwawayFolder(t);
    const profile = await signInTo(knowz);
    const vault = (name: string) => knowz.addVault(name);
    const servers = [knowz, other];
    return {
      vaults: { alpha: vault("a"), beta: vault("b"), team: vault("t"), rules: vault("r") },
      abroad: other.addVault("abroad"),
      open: (account) => (account === "test" ? openFrom(folder, profile) : new KnowzApi({ signIn: () => ({ apiUrl: address, key: other.key }) })),
      requests: () => knowz.requests.length,
      loseNextAnswer: () => knowz.faults.push({ match: "tools/call create_knowledge", times: 1, act: "drop-after" }),
      cutNetwork: () => servers.forEach((server) => server.faults.push({ match: "", times: Infinity, act: "drop-before" })),
      endSignIn: () => {
        for (const server of servers) server.faults = [];
        knowz.tokens = null;
        other.key = "ukz_new";
      },
    };
  },
});
