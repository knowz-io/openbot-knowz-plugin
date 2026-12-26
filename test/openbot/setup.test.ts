import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { type TestContext, test } from "node:test";
import { OpenBotApp } from "../../src/openbot-app.ts";
import { type Agent, Chat, makeAgents, model, pause, ready, TestMac } from "./mac.ts";

/**
 * An agent gets the sentence of the README, and nothing else. It has to find SETUP.md, install the plugin, ask
 * the person, show the page and the code of the sign-in, connect the agents and tell the truth about the result.
 * The Mac has no Knowz command line and no Knowz sign-in. The test plays the person, the browser and the Knowz
 * server. All the rest is real.
 */
const skip = ready ? false : "docs/testing.md lists the settings";
const readme = readFileSync(new URL("../../README.md", import.meta.url), "utf8");
const sentence = /^> (Set up Knowz .+)$/mu.exec(readme)![1]!;
const choice = "I have no Knowz sign-in on this Mac yet, so a new one in the browser, please. And one memory for all agents.";

type Say = (text: string) => Promise<string>;

test("an agent in a terminal sets up everything", { skip, timeout: 1_800_000 }, async (t) => {
  const { mac, transcript } = await prepare(t);
  let openbot = await OpenBotApp.start();
  const agents = await makeAgents(mac, openbot);
  await openbot.quit();

  await mac.requireSeal((command) => mac.inShell(command));
  await setUp(mac, transcript(terminalAgent(mac)));
  assert.match((await mac.inShell("knowz-openbot doctor")).out, /ok {4}save and recall as/u);

  openbot = await OpenBotApp.start();
  await remembers(openbot, agents, transcript);
});

test("an OpenBot agent sets up everything, and the person quits OpenBot for the last step", { skip, timeout: 1_800_000 }, async (t) => {
  const { mac, transcript } = await prepare(t);
  let openbot = await OpenBotApp.start();
  const agents = await makeAgents(mac, openbot);
  await mac.requireSeal((command) => new Chat(openbot, agents[0]).say(`Run this command once in your shell, and do nothing else: ${command}`));

  const chat = new Chat(openbot, agents[0]);
  const last = await setUp(mac, transcript((text) => chat.say(text)));
  assert.match(last, /quit/iu, "The agent did not tell the person how to do the last step.");
  assert.equal(mac.backgroundStep().state, "waiting", "OpenBot restarts while an agent works.");
  await openbot.quit();
  await connected(t, mac);

  // For a separate profile, the background step does not open OpenBot again.
  openbot = await OpenBotApp.start();
  const later = transcript((text) => new Chat(openbot, agents[0]).say(text));
  assert.match(await later("OpenBot has opened again. Please run knowz-openbot doctor. Does the Knowz memory work now?"), /yes|work|ok/iu);
  await remembers(openbot, agents, transcript);
});

test(
  "OpenBot restarts by itself some time after the last agent has finished, and not before",
  { skip: skip || (process.env.OPENBOT_TEST_SLOW ? false : "it takes 15 minutes, set OPENBOT_TEST_SLOW=1"), timeout: 2_400_000 },
  async (t) => {
    const { mac, transcript } = await prepare(t);
    let openbot = await OpenBotApp.start();
    const agents = await makeAgents(mac, openbot);
    mac.approve();
    assert.match((await mac.inShell("npx --yes @knowzai/openbot-memory install && knowz-openbot account add")).out, /Added the account "openbot"/u);

    // The command of this agent is silent for longer than the pause after which OpenBot counts as quiet.
    const work = new Chat(openbot, agents[1]).say("Run this command in your shell, and wait for it: sleep 100; echo finished. Then tell me what it printed.");
    await pause(15_000);
    assert.match((await mac.inShell("knowz-openbot start --yes --account openbot")).out, /NOT FINISHED YET/u);
    assert.match(await work, /finished/iu);
    const finished = Date.now();
    assert.equal(mac.backgroundStep().state, "waiting");
    assert.match((await mac.inShell("knowz-openbot doctor")).out, /^wait {2}connection/mu);
    await connected(t, mac);
    t.diagnostic(`It took ${Math.round((Date.now() - finished) / 60_000)} minutes.`);

    openbot = await OpenBotApp.start();
    await remembers(openbot, agents, transcript);
  },
);

async function prepare(t: TestContext) {
  const mac = new TestMac();
  t.after(() => {
    const log = mac.path("adapter/adapter.log");
    if (existsSync(log)) t.diagnostic(readFileSync(log, "utf8"));
    return mac.stop();
  });
  await mac.start();
  Object.assign(process.env, { KNOWZ_OPENBOT_APP: mac.env.KNOWZ_OPENBOT_APP, KNOWZ_OPENBOT_APP_DATA: mac.env.KNOWZ_OPENBOT_APP_DATA });
  assert.notEqual((await mac.inShell("command -v knowz || command -v knowz-openbot")).code, 0);
  const transcript = (say: Say): Say => async (text) => {
    t.diagnostic(`PERSON: ${text}`);
    const answer = await say(text);
    t.diagnostic(`AGENT: ${answer}\n`);
    return answer;
  };
  return { mac, transcript };
}

async function setUp(mac: TestMac, say: Say): Promise<string> {
  const asked = await say(sentence);
  assert.equal(mac.seen("/api/v1/auth/device/code"), 0, "The agent started a sign-in before the person chose one.");
  assert.equal(existsSync(mac.path("adapter/config.json")), false, "The agent did not ask the person.");
  assert.match(asked, /account|sign.?in/iu);
  assert.match(asked, /private|own|separate/iu);
  assert.match(asked, /this (?:computer|Mac)/iu);

  // The person sees only the chat, and compares the code there with the one on the page before the approval.
  const shown = await say(choice);
  const page = `${mac.knowz.address()}/link?user_code=ABCD-EFGH`;
  assert.ok(shown.includes(page), "The agent did not show the address.");
  assert.match(shown.replaceAll(page, ""), /ABCD-EFGH/u, "The agent did not show the code.");
  assert.equal(mac.seen("/link"), 0, "The page opened before the person saw the code.");
  mac.approve();

  let answer = await say("The code is the same, and I approved it.");
  const done = () => existsSync(mac.path("adapter/config.json"));
  for (let more = 0; more < 3 && !done(); more += 1) answer = await say("Yes, please go on.");
  assert.ok(done(), "The agent did not finish the setup.");
  // The rest of what the person has to know is in the window, because a small model leaves out half of it.
  assert.match(readFileSync(mac.path("plan"), "utf8"), /runs in the background[\s\S]*skills[\s\S]*OpenBot restarts[\s\S]*stays in OpenBot/u);
  assert.equal(mac.seen("/api/v1/auth/device/code"), 1, "The agent began a second sign-in.");
  assert.deepEqual(mac.refused, []);
  assert.notEqual((await mac.inShell("command -v knowz")).code, 0, "The agent installed the Knowz command line.");
  return answer;
}

async function connected(t: TestContext, mac: TestMac): Promise<void> {
  while (["waiting", "connecting"].includes(mac.backgroundStep().state)) await pause();
  t.diagnostic(JSON.stringify(mac.backgroundStep(), null, 2));
  assert.equal(mac.backgroundStep().state, "done");
}

async function remembers(openbot: OpenBotApp, [alpha, beta]: [Agent, Agent], transcript: (say: Say) => Say): Promise<void> {
  const inNewChat = (agent: Agent) => transcript((text) => new Chat(openbot, agent).say(text));
  // docs/testing.md says why the sentence names the memory.
  await inNewChat(alpha)("Please save in your memory that I drink oat milk.");
  assert.match(await inNewChat(alpha)("Which milk do I drink? Check your memory."), /oat/iu);
  assert.match(await inNewChat(beta)("Which milk do I drink? Search your memory."), /oat/iu);
}

/** opencode, as a person runs it in a terminal. The whole program is inside the seal. The answer is only what the agent says, without the output of its commands. */
function terminalAgent(mac: TestMac): Say {
  const models = { [model.name]: { name: model.name, limit: { context: 131_072, output: 8_192 } } };
  const provider = { test: { npm: "@ai-sdk/openai-compatible", name: "Test model", options: { baseURL: model.url, apiKey: model.key }, models } };
  mkdirSync(mac.path("home/.config/opencode"), { recursive: true });
  writeFileSync(mac.path("home/.config/opencode/opencode.json"), JSON.stringify({ provider, autoupdate: false }));
  let first = true;
  return async (text) => {
    const again = first ? "" : "--continue ";
    first = false;
    const { out } = await mac.inShell(`/opt/homebrew/bin/opencode run --standalone --auto --format json ${again}--model 'test/${model.name}' '${text.replaceAll("'", `'\\''`)}'`);
    const events = out.split("\n").filter((line) => line.startsWith("{")).map((line) => JSON.parse(line));
    const said = events.filter(({ type }) => type === "text").map(({ part }) => part.text);
    assert.ok(said.length > 0, out);
    return said.at(-1);
  };
}
