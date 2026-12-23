# Knowz memory for OpenBot

[OpenBot](https://github.com/openbot-hub/openbot) agents remember in [Knowz](https://knowz.io) instead of OpenBot's own database, whichever model runs the agent. When an agent calls `remember` or `search_memories`, OpenBot sends the call to a small adapter on your computer, and the adapter saves to or searches your Knowz vaults.

- One command gives all your agents one memory, in place of OpenBot's own. Or give each agent a private memory, and choose what they share.
- Search is by meaning, so other words find the same fact.
- An agent can correct, forget, list and share memories with five extra tools.
- A failed save is reported as failed. Nothing is queued, and nothing is saved in OpenBot instead.

Tested with OpenBot 0.94.0. OpenBot shows this memory under the name "Hindsight", because it has no place where a plugin can add a name of its own. No Hindsight account is used.

## Install

You need a Mac, Node.js 22.18 or later, OpenBot 0.94.0 or later, and a Knowz account.

1. Sign in to Knowz with its command line. The key goes to your macOS keychain.

   ```bash
   npm install -g @knowzai/cli
   knowz login --sso --profile openbot
   ```

2. Install the adapter.

   ```bash
   git clone https://github.com/knowz-io/openbot-knowz-plugin.git
   cd openbot-knowz-plugin
   npm ci
   npm install -g "./$(npm pack --silent | tail -1)"
   ```

3. Set it up.

   ```bash
   knowz-openbot setup --profile openbot
   knowz-openbot service install
   knowz-openbot skill install
   ```

## Switch it on for all agents

```bash
knowz-openbot connect
knowz-openbot doctor
```

`connect` makes the Knowz vault "OpenBot memory", and every OpenBot agent then saves to it and searches it. To use a vault that you have, add `--vault <id>`.

- **It restarts OpenBot**, because OpenBot has no command for this setting. It does not start while an agent works. Your chats and the OpenBot app are not changed.
- **All agents see all memories.** That includes an agent that other people can write to, for example in a messaging app. Use private memories if you do not want that.
- An agent with memory off, or with another memory service, keeps its setting.
- Run `connect` again after you make a new agent. OpenBot has no setting for the memory of new agents.

Try it: tell one agent "Remember that I drink oat milk", and ask another one "What should I order for coffee?"

## Or: a private memory for each agent

Do this in place of `connect`, for each agent. Give each agent its own `agent add` and its own key. `agent add` makes a new Knowz vault and puts the key on the clipboard. The key is not shown again. `knowz-openbot agent key helper` makes a new one.

```bash
knowz-openbot agent add helper --create-vault
```

**Memory**

1. Open the settings of the agent. Under **Knows**, set **Memory** to **Hindsight**.
2. Select the **Local server** tab.
3. **Server address**: `http://127.0.0.1:8791/mcp`
4. **API key (optional)**: paste the key. It is not optional here.
5. Leave **Memory bank (optional)** empty, and select **Connect**.

**Tools to correct, forget, list and share**

1. Open **Marketplace**, then **Apps**, and select **Add custom**.
2. Enter a name such as `knowz-memory-helper`, choose HTTP, and use the server URL `http://127.0.0.1:8791/tools`.
3. Add a header with the key `Authorization` and the value `Bearer `, a space, and the pasted key. Save.
4. Open the new server. Under **Agents**, limit it to this one agent.

> OpenBot lets every agent use a new server until you do step 4. An agent that can use this server can read and change the private memories of the agent that owns the key.

Then run `knowz-openbot doctor`. It saves, finds and deletes one test memory for each key.

## Share a private memory between agents

```bash
knowz-openbot shared add team --create-vault
knowz-openbot shared grant team helper
knowz-openbot shared grant team researcher --read-only
```

Ask the first agent to "share the memory about our release day with team". The second agent then finds it in its normal search. `shared revoke` ends the access at once.

## What happens by itself, and what does not

| | |
| --- | --- |
| **Always** | A `remember` or `search_memories` call of a connected agent goes to Knowz and never to OpenBot's memory. |
| **The model decides** | Whether to search or save at all. OpenBot 0.94.0 loads nothing from an outside memory before a turn. Its prompt tells the agent to search when a past fact could help, and the skill says when to save, correct and forget. |
| **Does not happen** | OpenBot's background memory review saves nothing while an outside memory is selected. |
| **Stays in OpenBot** | Chats, and the memory of group channels. A forgotten fact can still be in an old chat, and OpenBot can search old chats. |
| **Not moved** | Memories that OpenBot saved before. They stay in OpenBot, and the agent uses them again when you set **Memory** back to **OpenBot**. |

## Limits

- One memory holds up to 4,000 characters. OpenBot cuts longer text before it sends it.
- Without a connection to Knowz, saving and searching fail with a message. There is no offline queue. The agent is told not to write the fact to a file instead, but an agent with file access can still do that.
- Knowz takes 300 requests a minute for one sign-in, and one search needs up to 13 for each vault that it covers. Knowz also takes 60, 120 or 300 searches by meaning a minute for the whole account, depending on the plan, and one search needs one for each vault. Above a limit, a save or search fails with a message.
- Knowz marks a forgotten memory as deleted, and no search or list returns it. Knowz does not erase it at that moment.
- Anybody who can open a vault in Knowz can read its memories. The new vaults belong to the account that you signed in with.
- Knowz tidies some characters when it saves: long dashes, curly quotes and repeated spaces.

[SECURITY.md](SECURITY.md) says what the adapter protects and what it cannot protect.

## When something is wrong

`knowz-openbot doctor` names the broken part and the command that repairs it. `doctor --read-only` saves nothing.

| Message | What to do |
| --- | --- |
| Knowz did not accept the sign-in | `knowz login --sso --profile openbot`. A restart is not needed. |
| Nothing answers at http://127.0.0.1:8791 | `knowz-openbot service install`. Do this also after you change your Node.js version. |
| OpenBot was busy in the last minute | Wait until its agents finish, or quit OpenBot, then run the command again. |
| This key is in use by a different OpenBot agent | Add a second agent with `agent add`, and use its own key. |
| The Knowz memory key is missing or not valid (401) | Make a new key with `agent key <name>`, and enter it in both places in OpenBot. After `connect`, run `connect` again instead. |

The log is `~/.knowz/openbot-memory/adapter.log`. It has agent names, operations, results and times, and no memory text.

macOS can ask once whether `node` may use the `knowz-cli` item of your keychain. Choose **Always Allow**. It can ask again after a Node.js update.

## Update

```bash
cd openbot-knowz-plugin
git pull
npm ci
npm install -g "./$(npm pack --silent | tail -1)"
knowz-openbot service install
knowz-openbot skill install
```

Agents, keys and memories stay as they are.

## Go back to OpenBot memory

```bash
knowz-openbot disconnect
```

This restarts OpenBot and undoes `connect` for all agents. For one agent, open its settings and set **Memory** to **OpenBot**. The older OpenBot memories are there again. What was saved in Knowz stays in Knowz.

## Uninstall

1. Run `knowz-openbot disconnect`. For private memories, set **Memory** back to **OpenBot** for each agent, and remove the custom servers in **Marketplace**.
2. Remove the adapter. This prints the vaults that stay in Knowz.

   ```bash
   knowz-openbot uninstall
   npm uninstall -g @knowzai/openbot-memory
   ```

3. To delete the memories too, delete those vaults in Knowz. To use them again after a new install, add `--vault <id>` to `connect` or `agent add`.

## Files

- `src/`: the adapter and the `knowz-openbot` command.
- `skills/knowz-memory/`: the skill that tells an agent when to search, save, correct, forget and share.
- `openbot/plugin.json`: an entry for the OpenBot marketplace. It passes the marketplace build of OpenBot 0.94.0, and it is not published. It needs this package on npm.
- `docs/testing.md`: how to run the tests, also against a real Knowz server and a real OpenBot.

MIT license. OpenBot is a separate project with its own license.
