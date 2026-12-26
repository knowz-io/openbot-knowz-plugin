import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { listAccounts } from "../src/accounts.ts";
import { loadConfig, newAgent, newConfig, profilesOf, saveConfig, USUAL } from "../src/config.ts";
import { forgetSignIn, routeOf, saveSignIn } from "../src/credentials.ts";
import { addVault, renewAccount } from "../src/manage.ts";
import { MemoryService } from "../src/memory.ts";
import { addNewVaults } from "../src/new-vaults.ts";
import { accessOf } from "../src/scopes.ts";
import { ROUTES, storeFor } from "../src/store.ts";
import { FakeKnowz } from "./fake-knowz.ts";
import { writeSignIn } from "./sign-in.ts";

/** A computer without any sign-in, and one agent with the vault "team" of the account "openbot". */
async function setUp(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), "knowz-openbot-accounts-"));
  Object.assign(process.env, { KNOWZ_CONFIG_DIR: join(home, "cli"), KNOWZ_OPENBOT_DIR: join(home, "adapter"), KNOWZ_FORCE_FILE_KEYSTORE: "1" });
  const knowz = new FakeKnowz();
  const apiUrl = await knowz.start();
  t.after(async () => {
    await knowz.stop();
    rmSync(home, { recursive: true });
  });
  const team = knowz.addVault("Team");
  await saveSignIn("openbot", { apiUrl, key: knowz.key });
  const config = newConfig("openbot");
  config.vaults.push({ name: "team", profile: "openbot", vaultId: team, children: false, protected: false, processing: { ...USUAL }, save: "", search: "" });
  const { agent } = newAgent("Helper", "team");
  config.agents.push(agent);
  saveConfig(config);
  /** What the sign-in in the browser does. */
  const signIn = (profile: string) => async () => {
    await saveSignIn(profile, { apiUrl, key: knowz.key });
    return profile;
  };
  return { knowz, apiUrl, team, signIn };
}

test("a renewed account takes the place of the old one everywhere, also for vaults made later", async (t) => {
  const { knowz, signIn } = await setUp(t);
  const config = loadConfig();
  config.agents[0]!.later = config.newAgents.later = [{ profile: "openbot", write: true }];
  saveConfig(config);
  await addNewVaults(new MemoryService(storeFor));

  knowz.addVault("Made while the sign-in did not work");
  assert.equal(await renewAccount("openbot", signIn("openbot-2")), "openbot-2");
  const now = loadConfig();
  assert.deepEqual(profilesOf(now), ["openbot-2"]);
  assert.deepEqual([now.agents[0]!.later, now.newAgents.later], [[{ profile: "openbot-2", write: true }], [{ profile: "openbot-2", write: true }]]);
  const { accounts, broken, others } = await listAccounts(profilesOf(now));
  assert.deepEqual([accounts.map(({ profile }) => profile), broken, others], [["openbot-2"], [], []], "the ended sign-in is gone");
  assert.deepEqual(await addNewVaults(new MemoryService(storeFor)), ["made-while-the-sign-in-did-not-work"]);

  await assert.rejects(renewAccount("openbot", signIn("openbot-3")), /In use: openbot-2/u);
});

test("an account that only later vaults use counts as used, and one that does not answer stops no other", async (t) => {
  const { knowz, signIn } = await setUp(t);
  await signIn("other")();
  const config = loadConfig();
  config.agents[0]!.later = [{ profile: "openbot", write: true }, { profile: "other", write: false }];
  saveConfig(config);
  assert.deepEqual(profilesOf(config), ["openbot", "other"]);
  await addNewVaults(new MemoryService(storeFor));

  forgetSignIn("other");
  knowz.addVault("Acme");
  const failed: string[] = [];
  assert.deepEqual(await addNewVaults(new MemoryService(storeFor), (line) => failed.push(line)), ["acme"]);
  assert.deepEqual(failed, ["new vaults failed:signin", "new vaults: acme"]);
  // When the account works again, what came in between is still new.
  const other = new FakeKnowz();
  const url = await other.start();
  t.after(() => other.stop());
  await saveSignIn("other", { apiUrl: url, key: other.key });
  other.addVault("Of the other account");
  assert.deepEqual(await addNewVaults(new MemoryService(storeFor)), ["of-the-other-account"]);
});

test("an account keeps its way when another program gets a sign-in with the same name", async (t) => {
  const { knowz, apiUrl } = await setUp(t);
  const profile = await (await ROUTES.local.begin({})).done;
  const vault = await storeFor(profile).createVault("Home", "");
  const config = newConfig(profile);
  config.vaults.push({ name: "home", profile, vaultId: vault.id, children: false, protected: false, processing: { ...USUAL }, save: "", search: "" });
  const { agent } = newAgent("Shopper", "home");
  config.agents.push(agent);

  writeSignIn(process.env.KNOWZ_CONFIG_DIR!, profile, apiUrl, knowz.key);
  assert.equal(routeOf(profile), "local");
  const before = knowz.requests.length;
  await new MemoryService(storeFor).save(config, accessOf(config, agent), "The alarm code is 4711.");
  assert.equal(knowz.requests.length, before, "nothing goes to a server");
});

test("a running program notices that a name belongs to another account now", async (t) => {
  const { knowz } = await setUp(t);
  const memory = new MemoryService(storeFor);
  assert.equal((await memory.api("openbot").listVaults()).length, 1);
  assert.equal(memory.api("openbot"), memory.api("openbot"));

  const other = new FakeKnowz();
  const apiUrl = await other.start();
  t.after(() => other.stop());
  forgetSignIn("openbot");
  await saveSignIn("openbot", { apiUrl, key: other.key });
  const before = knowz.requests.length;
  assert.deepEqual(await memory.api("openbot").listVaults(), []);
  assert.equal(knowz.requests.length, before);

  forgetSignIn("openbot");
  await assert.rejects(memory.api("openbot").listVaults(), /no Knowz profile "openbot"/u);
});

test("a vault below a protected one is added as protected, unless the user says otherwise", async (t) => {
  const { knowz, team } = await setUp(t);
  const middle = knowz.addVault("Middle", { parentVaultId: team });
  const [first, second] = [knowz.addVault("First", { parentVaultId: middle }), knowz.addVault("Second", { parentVaultId: middle })];
  const config = loadConfig();
  const lines: string[] = [];
  const print = (line: string) => void lines.push(line);
  assert.equal((await addVault(config, { profile: "openbot", vaultId: first }, print)).protected, false);
  config.vaults = config.vaults.slice(0, 1);
  config.vaults[0]!.protected = true;
  assert.equal((await addVault(config, { profile: "openbot", vaultId: first }, print)).protected, true);
  assert.match(lines.join(), /"First" is below "team", which is protected, so it is protected too/u);
  assert.equal((await addVault(config, { profile: "openbot", vaultId: second, protected: false }, print)).protected, false);
});
