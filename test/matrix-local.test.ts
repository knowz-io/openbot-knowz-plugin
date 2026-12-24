import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import type { Embeddings } from "../src/credentials.ts";
import { MemoryError } from "../src/errors.ts";
import { KnowzApi } from "../src/knowz-api.ts";
import { begin, localFile, LocalStore } from "../src/store-local.ts";
import { FakeKnowz } from "./fake-knowz.ts";
import { FakeModel } from "./fake-model.ts";
import { testRoute } from "./matrix.ts";

/** The accounts "local" and "local-2", made in the way that `account add` makes them. */
async function twoFiles(t: TestContext): Promise<{ test: string; other: string }> {
  const directory = mkdtempSync(join(tmpdir(), "knowz-openbot-local-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  Object.assign(process.env, { KNOWZ_OPENBOT_DIR: directory, KNOWZ_CONFIG_DIR: join(directory, "cli"), KNOWZ_FORCE_FILE_KEYSTORE: "1" });
  const file = async () => localFile(await (await begin({})).done);
  // The adapter of the test gets a folder of its own later, so the paths are taken now.
  return { test: await file(), other: await file() };
}

const names = ["alpha", "beta", "team", "rules"] as const;
type Vaults = Record<(typeof names)[number], string>;

async function vaultsIn(store: LocalStore): Promise<Vaults> {
  const made = await Promise.all(names.map(async (name) => [name, (await store.createVault(name, "")).id]));
  return Object.fromEntries(made) as Vaults;
}

/** A store whose next save can end after the note is in the file, as when the program stops before its answer. */
function forgetful(open: () => LocalStore) {
  let lost = false;
  return {
    loseNextAnswer: () => void (lost = true),
    open: () => {
      const store = open();
      const create = store.createItem.bind(store);
      store.createItem = async (...note) => {
        const id = await create(...note);
        if (!lost) return id;
        lost = false;
        throw new MemoryError("timeout", "The answer is lost.");
      };
      return store;
    },
  };
}

const withFiles = (embeddings?: (t: TestContext) => Promise<{ embeddings: Embeddings; requests?: () => number }>) => async (t: TestContext) => {
  const files = await twoFiles(t);
  const model = await embeddings?.(t);
  const store = (file: string) => new LocalStore(file, () => model?.embeddings);
  const test = forgetful(() => store(files.test));
  return {
    vaults: await vaultsIn(store(files.test)),
    abroad: (await store(files.other).createVault("abroad", "")).id,
    open: (profile: "test" | "other") => (profile === "test" ? test.open() : store(files.other)),
    loseNextAnswer: test.loseNextAnswer,
    ...(model?.requests && { requests: model.requests }),
  };
};

async function standIn(t: TestContext) {
  const model = new FakeModel();
  const url = await model.start();
  t.after(() => model.stop());
  let requests = 0;
  model.before = () => void (requests += 1);
  return { embeddings: { url, model: "stand-in" }, requests: () => requests };
}

testRoute("a file on this computer, searched by words", { route: "local", level: "live", meaning: "none", setUp: withFiles() });

testRoute("a file on this computer, with a stand-in for the model", { route: "local", level: "live", variant: "with-model", meaning: "stand-in", setUp: withFiles(standIn) });

/** A model server that runs on this computer, such as LM Studio. The test starts none and downloads nothing. */
const { KNOWZ_TEST_EMBEDDINGS_URL: url, KNOWZ_TEST_EMBEDDINGS_MODEL: model } = process.env;
testRoute(
  "a file on this computer, with a real model",
  { route: "local", level: "live", variant: "real-model", ...(model && { server: model }), meaning: "real", setUp: withFiles(async () => ({ embeddings: { url: url!, model: model! } })) },
  !(url && model) && "set KNOWZ_TEST_EMBEDDINGS_URL and KNOWZ_TEST_EMBEDDINGS_MODEL",
);

testRoute("hybrid: the memories are in a file, and one vault is in Knowz", {
  route: "local",
  level: "live",
  variant: "hybrid",
  server: "stand-in for Knowz",
  meaning: "none",
  async setUp(t) {
    const { test: file } = await twoFiles(t);
    const knowz = new FakeKnowz();
    const apiUrl = await knowz.start();
    t.after(() => knowz.stop());
    const test = forgetful(() => new LocalStore(file));
    return {
      vaults: await vaultsIn(new LocalStore(file)),
      abroad: knowz.addVault("abroad"),
      open: (profile) => (profile === "test" ? test.open() : new KnowzApi({ signIn: () => ({ apiUrl, key: knowz.key }) })),
      loseNextAnswer: test.loseNextAnswer,
      requests: () => knowz.requests.length,
    };
  },
});

testRoute("hybrid the other way: the memories are in Knowz, and one vault is in a file", {
  route: "api",
  level: "stand-in",
  variant: "hybrid",
  meaning: "stand-in",
  async setUp(t) {
    const { test: file } = await twoFiles(t);
    const { embeddings } = await standIn(t);
    const knowz = new FakeKnowz();
    const apiUrl = await knowz.start();
    t.after(() => knowz.stop());
    const local = () => new LocalStore(file, () => embeddings);
    return {
      vaults: Object.fromEntries(names.map((name) => [name, knowz.addVault(name)])) as Vaults,
      abroad: (await local().createVault("abroad", "")).id,
      open: (profile) => (profile === "test" ? new KnowzApi({ signIn: () => ({ apiUrl, key: knowz.key }) }) : local()),
      loseNextAnswer: () => knowz.faults.push({ match: "POST /api/v1/knowledge", times: 1, act: "drop-after" }),
      requests: () => knowz.requests.length,
    };
  },
});
