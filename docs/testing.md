# Tests

| Command | What it uses | Time |
| --- | --- | --- |
| `npm run check` | The real adapter and command line, with a stand-in for the Knowz server that can fail in chosen ways | 20 s |
| `npm run routes` | One list of tests for every way to a store, with stand-ins for the Knowz servers and real files on this computer. It writes [route-results.md](route-results.md) | 1 min |
| `npm run test:live` | A real Knowz server | 1 min |
| `npm run test:openbot` | OpenBot 0.94.0 in a container and the OpenBot app of this Mac (0.96.3), a real model, and a real Knowz server for the container | 20 min |

The last two save made-up facts in new vaults. Use a test account, never your own. They delete no vaults.

```bash
export KNOWZ_TEST_API_URL=http://127.0.0.1:5050
export KNOWZ_TEST_API_KEY=...
npm run test:live
```

`processing.test.ts` waits for summaries and the graph, so its account needs a Knowz plan with AI. With `KNOWZ_TEST_API_KEY_2`, the key of a second account, one more test lets an agent use both accounts. With `KNOWZ_TEST_USER_TOKEN`, a signed-in session of the first account, the test signs in for one vault only and checks that the server refuses the others. It approves that sign-in itself, so use this only with a test server.

`ROUTE_RESULTS=1` before a run writes its results to `docs/route-results`, and `KNOWZ_TEST_SERVER_NAME` says there which server it was. Then `node scripts/route-results.ts` writes the page.

`scripts/compare-search.ts` measures how well a way finds a memory, with made-up facts and questions in other words:

```bash
node scripts/compare-search.ts --name local-words
node scripts/compare-search.ts --name local-meaning --embeddings http://127.0.0.1:1234/v1 --model <name of the model>
node scripts/compare-search.ts --name api --api $KNOWZ_TEST_API_URL
```

`scripts/compare-graph.ts` measures what the graph gives to a search: questions whose best match only names a person, while another memory has the answer. It asks each one without and with the graph, in five minutes, and the account needs a Knowz plan with AI:

```bash
node scripts/compare-graph.ts "<which server it is>"
node scripts/route-results.ts
```

`test:openbot` also needs Docker and a model with an OpenAI-compatible address. The address is used inside the container, so a model on this computer has the host name `host.docker.internal`.

```bash
export OPENBOT_TEST_MODEL_URL=http://host.docker.internal:8000/v1
export OPENBOT_TEST_MODEL=...
npm run test:openbot
```

The test in the container does not touch an OpenBot that is installed on this computer. It downloads the OpenBot image and the security profile of its container from the OpenBot project, starts a new container, and removes it at the end. The agents in it call their own `remember` and `search_memories`. The test reads the number of rows in OpenBot's memory tables, with the database opened read-only.

## The OpenBot app of this Mac

These tests need a Mac with OpenBot and a model address with `127.0.0.1`. A stand-in takes the place of the Knowz server. Run them alone:

```bash
export OPENBOT_TEST_MODEL_URL=http://127.0.0.1:8000/v1
node --test test/openbot/connect.test.ts
node --test test/openbot/sync.test.ts
node --test test/openbot/setup.test.ts
node --test test/openbot/marketplace.test.ts
OPENBOT_TEST_SLOW=1 node --test --test-name-pattern "by itself" test/openbot/setup.test.ts
```

They start OpenBot in a new profile that they remove at the end, also the folders that OpenBot makes for its agents in `~/OpenBot/Agents`. They have no access to your agents, and the plugin refuses to touch your OpenBot while a test runs.

`setup.test.ts` gives an agent the sentence from the README and nothing else, once in a terminal (opencode) and once in OpenBot. The Mac of the test has an empty home folder, no Knowz command line and no Knowz sign-in. The agent has to read `SETUP.md`, install the plugin, ask the person, show the address and the code of the sign-in, connect the agents and say what happens next. At the end, an agent in a new chat must know a fact. The slow test waits until OpenBot has ended the program of an idle agent, which takes OpenBot 10 minutes.

`marketplace.test.ts` adds `openbot/plugin.json` to OpenBot as an app, and says to an agent only what a person would say. OpenBot starts an app that you add by hand with the `npx` of your Mac, and one from its own list with its own Bun. The tools must work with both. To test them with Bun, take the one of your OpenBot or another: `OPENBOT_TEST_BUN=<path to bun> node --test test/marketplace.test.ts`.

The tests say "save in your memory" and not only "remember". With OpenBot 0.96.3 and a small model (Qwen3-Coder-Next), "Remember that …" got the answer "Got it" and no save, in 9 of 9 chats with Knowz and in 4 of 4 with the memory of OpenBot itself. For the same reason, a question ends with "Check your memory". The agents of these tests also read the instructions for all projects in your home folder, such as `~/.claude/CLAUDE.md`, because OpenBot and opencode do.

A small model does not do the same every time. With Qwen3-Coder-Next, 7 of 8 runs of `marketplace.test.ts` passed. In the other one, the agent did not look for the approval of the person. In 2 of 20 other chats, the agent said "saved", but its code did not wait for the answer of `remember`, so the call was stopped and nothing was saved. When a test fails, read what the agent said, and run it again.

The server of the app is called `knowz-setup` and not `knowz-memory`, because a small model that hears "memory" looks for a server with that name first.

What these tests play:

- **The person**: a few short answers, and quitting OpenBot. The person opens the page and approves the sign-in only after the address and the code are in the message of the agent.
- **npm**: `test/registry.ts` has this package as it is in this folder, and sends every other request to npm. So `setup.test.ts` needs the network, and it reads `SETUP.md` with the `guide` command or from GitHub.
- **Knowz**: `test/fake-knowz.ts`, also for the sign-in.
- **The keychain**: an encrypted file. So no test sees the question of macOS.
- **The window** that asks before OpenBot changes: a stand-in for `osascript` that keeps the text and presses **Go on**. The window itself is only checked by hand.
- **Opening OpenBot again** at the end, because the plugin does not do that for a separate profile. So this last step, with `open`, is only checked by hand.

The model decides what the agent runs, so its shell is sealed with `sandbox-exec`. It cannot read your home folder, use the keychain, or reach your own adapter. It starts login services only through a check that lets those of the test pass. The test tries all of that first, and stops if something is open.

## A new version

1. Change the version in `package.json`, `package-lock.json` and `openbot/plugin.json`, and write `CHANGELOG.md`. Then `npm run guides` and `npm run check`.
2. After the merge into `main`: `npm publish`, and a release on GitHub with the tag `v<version>`.
3. The entry in the OpenBot Marketplace names one version. A pull request to OpenBot changes it there.
