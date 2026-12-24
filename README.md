# Knowz memory for OpenBot

[OpenBot](https://github.com/openbot-hub/openbot) agents remember in [Knowz](https://knowz.io) instead of OpenBot's own database, whichever model runs the agent. You decide which Knowz accounts and vaults each agent can use, and what belongs in which vault.

- **One command** sets it up for all your agents.
- **Each agent is bound to its vaults.** An agent cannot reach any other vault, even if a chat or a memory tells it to.
- **You write the rules**, such as "Decisions and contacts of the customer Acme". The agent reads them before it saves or searches, so it goes to the right vault and does not have to search everything.
- **You can protect a vault.** Agents read it, and none of them can change it.
- **Several Knowz accounts** work side by side, for example one for work and one for home.
- A failed save is reported as failed. Nothing is queued, and nothing is saved in OpenBot instead.

Tested with OpenBot 0.94.0 and 0.95.0. OpenBot shows this memory under the name "Hindsight", because it has no place where a plugin can add a name of its own. No Hindsight account is used.

## Install

You need a Mac, Node.js 22.18 or later, OpenBot 0.94.0 or later, and a Knowz account.

```bash
npx --yes --allow-git=all github:knowz-io/openbot-knowz-plugin start
```

npm 12 needs `--allow-git=all`, because this package comes from GitHub and not from the npm registry. The command asks which Knowz account to use, and whether your agents share one memory or each have a private one. If you have no Knowz sign-in on this computer, it opens the browser for one. Then it installs itself, connects your agents and checks everything.

- **It restarts OpenBot once**, because OpenBot has no command for this setting. A restart stops agents that work, and nobody can see from outside if one does. So when an agent has worked a short time ago, the last step waits in the background. **Quit OpenBot when your agents are done**, and it opens again by itself with the new memory. Or do nothing: it happens about 10 minutes after the last agent has finished (30 minutes with Codex), because OpenBot then ends the program that ran the agent. It gives up after two hours.
- Memories that OpenBot saved before stay in OpenBot. They are not copied.
- An agent with memory off, or with another memory service, keeps its setting.

**Or let an AI agent do it.** Paste this into Claude Code or another agent with a terminal, or into a chat with an OpenBot agent that can run commands on your Mac:

> Set up Knowz as the memory of my OpenBot agents. Go to https://github.com/knowz-io/openbot-knowz-plugin and follow the instructions in the file SETUP.md. If you cannot open it there, this command prints it: `npx --yes --allow-git=all github:knowz-io/openbot-knowz-plugin guide`

The agent installs the plugin, asks which account to use and which kind of memory, and you sign in and approve in your browser. An OpenBot agent cannot restart OpenBot while it works. So it ends its turn and tells you to quit OpenBot, which then opens again by itself. Then ask an agent in a new chat to run `knowz-openbot doctor`, which says if it worked.

You do not need the Knowz command line. If you use it already, you can choose one of its sign-ins for your agents.

Try it: tell one agent "Remember that I drink oat milk", and then ask "What should I order for coffee?" in a new chat.

## Choose vaults for each agent

```bash
knowz-openbot settings
```

This opens a page in your browser. Each agent is one line, such as "Corporate saves to **work**, and also uses **acme** (read only)". Each vault has two rules:

| Rule | Example |
| --- | --- |
| What belongs here | Decisions, contacts and deadlines of the customer Acme |
| When to look here | Anything about Acme or its rollout |

Changes work from the next chat of an agent, without a restart.

You can also ask an AI agent, for example: "Let my Shopper agent use only my home vault, and let Corporate read the Acme vault." The skill `knowz-memory-setup` tells it how, and it shows you the plan first. Or use the commands:

```bash
knowz-openbot vaults
knowz-openbot vault add acme --vault <id> --save "Decisions, contacts and deadlines of the customer Acme"
knowz-openbot agent set Corporate --also acme
knowz-openbot show
```

### How an agent uses the rules

- **Saving.** A plain `remember` goes to the main vault of the agent. An agent with more vaults also has a tool to save to a vault by name, with your rules in its description. If something landed in the wrong vault, the agent can move it.
- **Searching.** A plain search covers up to four vaults: the main one, and those whose name and rules fit the question best. The answer names the vaults that were left out, and the agent can search a vault by name.
- **A customer with many vaults** needs only its top vault here. Switch on "Also search the vaults below it".
- The rules guide the model, and a model can choose wrong. Which vaults an agent can reach does not depend on the model.

### Protect a vault

Switch on **Protected** on the settings page, or run:

```bash
knowz-openbot vault set rulings --protect
```

Agents can then read the vault, and no agent can save, change, move or delete anything in it. Agents that could write to it become read only. The protection also covers the vaults below it, except those that have their own entry here. It also holds when an agent has a vault above the protected one. Use it for rules, contracts and other notes that only people should change.

Protection covers the memory tools. An agent that has a terminal can also run the `knowz` command with your sign-in, and Knowz then sees you. The plugin tells agents not to do that, but it cannot stop them. For a hard limit, sign in on this computer with a Knowz account that can only read the vault.

### Notes that people wrote

A vault can also have long notes that did not come from OpenBot. A search shows the part of a long note that fits the question, and the agent can read the rest. It changes a note of more than 1,500 characters one part at a time, so the rest stays as it was. Such a note keeps its title and its processing in Knowz. Knowz keeps the older versions.

### More than one Knowz account

```bash
knowz-openbot account add
```

This opens the browser, and the new account is then in the list on the settings page. It does not change the account that your other Knowz programs use.

### New agents

OpenBot has no setting for the memory of new agents. Run `knowz-openbot connect --later` after you make one. It restarts OpenBot in the same way as the setup, never while an agent works. On the settings page, you choose which vault such agents get.

## What happens by itself, and what does not

| | |
| --- | --- |
| **Always** | A `remember` or `search_memories` call of a connected agent goes to Knowz and never to OpenBot's memory. |
| **The model decides** | Whether to search or save at all, and in which of its vaults. OpenBot 0.94.0 loads nothing from an outside memory before a turn. |
| **Does not happen** | OpenBot's background memory review saves nothing while an outside memory is selected. |
| **Stays in OpenBot** | Chats, and the memory of group channels. A forgotten fact can still be in an old chat, and OpenBot can search old chats. |

## Limits

- One memory holds up to 4,000 characters. OpenBot cuts longer text before it sends it.
- Without a connection to Knowz, saving and searching fail with a message. There is no offline queue. If only one account fails, the others still answer, and the agent is told which vaults are missing.
- Knowz takes 300 requests a minute for one sign-in, and one search needs up to 13 for each vault that it covers. Knowz also takes 60, 120 or 300 searches by meaning a minute for the whole account, depending on the plan, and one search needs one for each vault.
- An agent that can write to a vault can also change and delete what is there, also notes that did not come from OpenBot. Use read only for one agent, or protect the vault, when that is not wanted.
- Anybody who can open a vault in Knowz can read its memories.
- Knowz marks a forgotten memory as deleted, and no search or list returns it. Knowz does not erase it at that moment.
- Knowz tidies some characters when it saves: long dashes, curly quotes and repeated spaces.

[SECURITY.md](SECURITY.md) says what the adapter protects and what it cannot protect.

## When something is wrong

`knowz-openbot doctor` names the broken part and the command that repairs it. `doctor --read-only` saves nothing. `knowz-openbot start` repairs most things, and keeps your settings.

| Message | What to do |
| --- | --- |
| Knowz did not accept the sign-in | `knowz-openbot account renew`. Sign in to the same Knowz account. A restart is not needed. |
| Nothing answers at http://127.0.0.1:8791 | `knowz-openbot service install`. Do this also after you change your Node.js version. |
| An agent of OpenBot works, or worked a short time ago | When your agents are done, quit OpenBot and run the command again. Or let it wait in the background: `knowz-openbot connect --later` |
| NOT FINISHED YET | Quit OpenBot when your agents are done, or wait: OpenBot restarts by itself later. `knowz-openbot doctor` shows the result, and `knowz-openbot connect --cancel` stops it. |
| The Knowz memory key is missing or not valid (401) | `knowz-openbot connect` |

The log is `~/.knowz/openbot-memory/adapter.log`. It has agent names, operations, results and times, and no memory text.

macOS can ask whether `node` may use the `knowz-cli` item of your keychain. Enter your login password there, and choose **Always Allow**. It asks once for each account that you choose here, and again after some Node.js updates. Until you answer, saving and searching in that account fail with a message.

## Update, go back, uninstall

| | |
| --- | --- |
| Update | Run the install command again. Agents, vaults and rules stay as they are. |
| Go back to OpenBot memory | `knowz-openbot disconnect`. The older OpenBot memories are there again. What was saved in Knowz stays in Knowz. |
| Uninstall | `knowz-openbot disconnect`, then `knowz-openbot uninstall`, then `npm uninstall -g @knowzai/openbot-memory` |

`uninstall` prints the vaults that stay in Knowz. To use one again later, give its ID to `start --vault <id>`.

Version 0.2 had other settings, without vault rules. The install command says which file to delete, and which option keeps your vault.

## OpenBot in a container, or on another system

`connect` works with the Mac app only. For everything else, write the settings, run the adapter yourself, and enter the address and key in OpenBot by hand:

```bash
knowz-openbot start --manual --allow-host host.docker.internal
knowz-openbot agent add helper
knowz-openbot serve
```

1. In OpenBot, open the agent. Under **Knows**, set **Memory** to **Hindsight**, and select **Local server**.
2. Enter the address of the adapter with `/mcp` at the end, such as `http://127.0.0.1:8791/mcp`, and paste the key. Leave **Memory bank** empty.
3. For the tools to correct, forget, list and move memories, open **Marketplace**, **Apps**, **Add custom**. Use the same address with `/tools` at the end, and the header `Authorization` with the value `Bearer `, a space, and the key.
4. Open the new server, and under **Agents** limit it to this one agent. Until you do that, every agent can use it with the rights of this one.

## Files

- `src/`: the adapter and the `knowz-openbot` command.
- `settings/page.html`: the settings page.
- `skills/knowz-memory/`: tells an agent when to search, save, correct, forget and move, and how to choose a vault.
- `SETUP.md`: tells an AI agent how to install this for you, step by step. `knowz-openbot guide` prints it.
- `skills/knowz-memory-setup/`: tells an AI agent how to change accounts, vaults and rules later.
- `openbot/plugin.json`: an entry for the OpenBot marketplace. It is not published, and it needs this package on npm.
- `docs/testing.md`: how to run the tests, also against a real Knowz server and a real OpenBot.

MIT license. OpenBot is a separate project with its own license.
