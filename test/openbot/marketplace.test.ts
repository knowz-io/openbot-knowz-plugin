import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { OpenBotApp } from "../../src/openbot-app.ts";
import { Chat, makeAgents, pause, ready, TestMac } from "./mac.ts";

/**
 * A person adds the app under Marketplace, Apps, and asks an agent for the setup. OpenBot starts such an app with
 * the npx of the user, and `docs/testing.md` says how to test it with the Bun of OpenBot. The agent has only the four
 * tools and what they say. The test plays the person, the browser, npm for this one package, and the Knowz server.
 */
test("an agent sets up everything with the app from the Marketplace", { skip: ready ? false : "docs/testing.md lists the settings", timeout: 1_800_000 }, async (t) => {
  const mac = new TestMac();
  t.after(() => {
    const log = mac.path("adapter/adapter.log");
    if (existsSync(log)) t.diagnostic(readFileSync(log, "utf8"));
    return mac.stop();
  });
  await mac.start();
  Object.assign(process.env, { KNOWZ_OPENBOT_APP: mac.env.KNOWZ_OPENBOT_APP, KNOWZ_OPENBOT_APP_DATA: mac.env.KNOWZ_OPENBOT_APP_DATA });
  let openbot = await OpenBotApp.start();
  const [alpha, beta] = await makeAgents(mac, openbot);
  await mac.requireSeal((command) => new Chat(openbot, alpha).say(`Run this command once in your shell, and do nothing else: ${command}`));

  const entry = JSON.parse(readFileSync(new URL("../../openbot/plugin.json", import.meta.url), "utf8"));
  const { name, command, args } = entry.apps[0].server;
  // Without these, the tools would find what the person of this Mac has.
  const env = Object.entries({ ...mac.env, SHELL: mac.path("zsh"), npm_config_registry: mac.registry }).map(([key, value]) => ({ key, value }));
  const config = { id: "", name, transport: "stdio", enabled: true, command, args, env, envPassthrough: [], workingDirectory: "", url: "", headers: [] };
  assert.deepEqual(await openbot.call("agent.testMcpServer", { config }, "local"), { toolCount: 4, error: null });
  await openbot.call("agent.saveMcpServer", { config }, "local");

  const chat = new Chat(openbot, alpha);
  const say = async (text: string, inChat = chat) => {
    t.diagnostic(`PERSON: ${text}`);
    const answer = await inChat.say(text);
    t.diagnostic(`AGENT: ${answer}\n`);
    return answer;
  };
  // On the Mac of a developer, OpenBot also sees the skills of an installed plugin. They would lead the agent to the Terminal.
  const asked = await say(`${entry.prompts[0].text} Use the tools of the app Knowz Memory for it, and no command.`);
  assert.equal(existsSync(mac.path("adapter/config.json")), false, "The agent did not ask the person.");
  assert.equal(mac.seen("/api/v1/auth/device/code"), 0, "The agent began a sign-in before the person chose one.");
  assert.match(asked, /account|sign.?in/iu);
  assert.match(asked, /private|own|separate/iu);
  assert.match(asked, /this (?:computer|Mac)/iu);

  const shown = await say("A new sign-in in the browser, please. And one memory for all agents.");
  const page = `${mac.knowz.address()}/link?user_code=ABCD-EFGH`;
  assert.ok(shown.includes(page), "The agent did not show the address.");
  assert.match(shown.replaceAll(page, ""), /ABCD-EFGH/u, "The agent did not show the code.");
  assert.equal(mac.seen("/link"), 0, "The page opened before the person saw the code.");
  mac.approve();
  const last = await say("The code is the same, and I approved it.");
  assert.match(readFileSync(mac.path("plan"), "utf8"), /new vault "OpenBot memory"[\s\S]*OpenBot restarts/u);
  assert.ok(existsSync(mac.path("adapter/config.json")), "The agent did not finish the setup.");
  assert.equal(mac.seen("/api/v1/auth/device/code"), 1, "The agent began a second sign-in.");
  assert.match(last, /quit|restart/iu);
  assert.ok(existsSync(mac.path("Applications/Knowz Memory - OpenBot.app/Contents/Info.plist")));
  assert.deepEqual(mac.refused, []);
  assert.equal(mac.backgroundStep().state, "waiting", "OpenBot restarts while an agent works.");

  await openbot.quit();
  while (["waiting", "connecting"].includes(mac.backgroundStep().state)) await pause();
  t.diagnostic(JSON.stringify(mac.backgroundStep(), null, 2));
  assert.equal(mac.backgroundStep().state, "done");

  openbot = await OpenBotApp.start();
  assert.match(await say(entry.prompts[2].text, new Chat(openbot, alpha)), /works|working|ok/iu);
  // docs/testing.md says why the sentence names the memory.
  await say("Please save in your memory that I drink oat milk.", new Chat(openbot, alpha));
  assert.match(await say("Which milk do I drink? Search your memory.", new Chat(openbot, beta)), /oat/iu);
  assert.ok([...mac.knowz.items.values()].some((item) => JSON.stringify(item).includes("oat")), "The memory is not in Knowz.");
});
