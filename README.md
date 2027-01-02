<picture>
<source media="(prefers-color-scheme: dark)" srcset="./assets/brand/knowz-wordmark-dark-blue.svg">
<img src="./assets/brand/knowz-wordmark-light.svg" alt="Knowz" width="190">
</picture>

# Knowz Memory for OpenBot

**Give your [OpenBot](https://github.com/openbot-hub/openbot) agents one memory that you control.** What they learn goes to [Knowz](https://knowz.io), or to a file on your Mac, and not to a database that only OpenBot can read. It works with whichever model runs the agent.

<picture>
<source media="(prefers-color-scheme: dark)" srcset="docs/guides/source/images/chart-dark.webp">
<img src="docs/guides/source/images/chart-light.webp" alt="The settings page: a chart with one row for each vault and one column for each agent. A mark shows what the agent can do in the vault." width="820">
</picture>

- **You decide who knows what.** Your shopping agent does not see your customers, and your sales agent does not see your family. The memory tools of an agent reach no other vault, even if a chat or a memory tells it to. [What this cannot stop](SECURITY.md#what-it-cannot-do)
- **You write the rules**, such as "Decisions and contacts of the customer Acme". The agent reads them before it saves or searches, so facts go to the right place.
- **You can protect a vault.** Agents read your standing rules or contracts, and none of them can change them.
- **A question can lead to the next memory.** With entity extraction and the graph, Knowz finds the people, places and events in what your agents save. Ask what to cook for Friday's guest: the search finds who comes, follows the name, and also brings what that person cannot eat. You [switch it on](#choose-what-knowz-makes-from-memories) for each vault.
- **You see and correct what they know**, in Knowz or by asking an agent. Your other programs with Knowz, such as Claude Code, can use it too.
- **Several accounts work side by side**, for example one for work and one for home. Or use no account at all, and keep the memories [on this computer only](#where-the-memories-are).
- **It says so when a save fails.** Nothing waits in a queue, and nothing is saved in OpenBot instead.

**New here?** The [guides](https://knowz-io.github.io/openbot-knowz-plugin/guides/) have a getting started page and a complete manual with pictures, to read, to look something up, or to print. They are also in the folder [docs/guides](docs/guides).

## Install

You need a Mac, Node.js 22.18 or later, and OpenBot 0.94.0 or later. Most people use it with a Knowz account, and you can make one on the way.

```bash
npx --yes @knowzai/openbot-memory start
```

The command asks where your agents should remember, and whether they share one memory or each have a private one. For a new sign-in, it opens the browser. Then it says what it will do, asks if it may go on, connects your agents and checks everything.

**Or let an AI agent do it.** Paste this into Claude Code or another agent with a terminal, or into a chat with an OpenBot agent that can run commands on your Mac:

> Set up Knowz as the memory of my OpenBot agents. Go to https://github.com/knowz-io/openbot-knowz-plugin and follow the instructions in the file SETUP.md. If you cannot open it there, this command prints it: `npx --yes @knowzai/openbot-memory guide`

**Or add it to OpenBot as an app.** Open **Marketplace**, **Apps**, **Add custom**. Choose **STDIO**, the command `npx`, and three arguments, each in its own row: `-y`, `@knowzai/openbot-memory` and `marketplace`. Then tell an agent: "Set up my Knowz memory." It needs no key.

An agent asks you the same questions. For a new sign-in, it shows you the address of a Knowz page and a code. Open the page, compare the code with the one there, and approve it yourself. The agent never does that for you, and it never needs a password or a key. Then a window on your Mac shows what happens. Your agents change only when you press **Go on** there.

### What the installation does

- **It restarts OpenBot**, because OpenBot has no command for this setting. OpenBot opens, closes once more, and opens again. Wait for the second time. A restart stops agents that work, and nobody can see from outside if one does. So when an agent has worked a short time ago, the last step waits in the background. **Quit OpenBot when your agents are done**, and it opens again by itself with the new memory. Or do nothing: it happens about 10 minutes after the last agent has finished (30 minutes with some agents such as Codex), because OpenBot then ends the program that ran the agent. Another program that an agent has left running holds it up too. It gives up after two hours.
- If you begin a chat before OpenBot closes the second time, it waits for that agent for two minutes. Then it stays open, and the command tells you to quit OpenBot and open it again when the agent is done.
- A small program starts at each login and runs in the background. Your agents reach their memory through it.
- The icon **Knowz Memory - OpenBot** goes to your Applications folder. It opens the settings.
- Memories that OpenBot saved before stay in OpenBot, and connected agents do not use them. [You can copy them to Knowz](#bring-the-old-memories-of-openbot).
- An agent with memory off, or with another memory service, keeps its setting.

You do not need the Knowz command line. If you use it already, you can choose one of its sign-ins for your agents.

Try it: tell one agent "Save in your memory that I drink oat milk", and then ask "Which milk do I drink? Check your memory." in a new chat. `knowz-openbot doctor` checks every part.

### Where to find it in OpenBot

OpenBot has no place where a plugin can show a page or its name. So the settings open with the icon in your Applications folder, with `knowz-openbot settings`, or when you ask an agent to "open the memory settings". In OpenBot itself, an agent has **Hindsight** as its memory service under **Knows**, because Knowz Memory connects in the place that OpenBot has for that. No Hindsight account is used.

## Choose vaults for each agent

```bash
knowz-openbot settings
```

This opens a page in your browser with all your vaults and all your agents. The icon **Knowz Memory - OpenBot** in your Applications folder does the same, and you can also ask an agent to open it for you. Click where a vault and an agent meet, and choose what the agent can do there:

| | |
| --- | --- |
| **No access** | The agent cannot find or see the vault. |
| **Read** | It can search it, and change nothing. |
| **Read and write** | It can also save, change and delete there, by the name of the vault. |
| **Main vault** | A plain "remember this" goes here. Each agent has one. |

- **Many agents at once:** choose agents at the top of the chart, and one click changes all of them. "Copy access from" gives one agent the access of another.
- **Vaults made later:** the row with this name says what an agent gets when somebody makes a new vault at the top of that account. It begins with no access. The column **New agents** says what an agent gets that you connect later.
- **Vaults below a vault:** switch on "Include the vaults below it", and an agent has the same access to all of them, also to those made later. A vault below that has a setting of its own follows that instead.
- **Two rules for each vault** tell the agent when to use it. Click the name of the vault to write them. "What belongs here" can be "Decisions, contacts and deadlines of the customer Acme", and "When to look here" can be "Anything about Acme or its rollout".

Changes work from the next chat of an agent, without a restart.

You can also ask an AI agent, for example: "Let my Shopper agent use only my home vault, and let Corporate read the Acme vault." The skill `knowz-memory-setup` tells it how, and it shows you the plan first. Or use the commands:

```bash
knowz-openbot vaults
knowz-openbot vault add acme --vault <id> --save "Decisions, contacts and deadlines of the customer Acme"
knowz-openbot agent set Corporate Helper --also acme
knowz-openbot agent set --all --read rulings
knowz-openbot agent set Helper --like Corporate
knowz-openbot agent set Corporate --new-vaults read
knowz-openbot new-agents --also acme
knowz-openbot show
```

### How an agent uses the rules

- **Saving.** A plain `remember` goes to the main vault of the agent. An agent with more vaults also has a tool to save to a vault by name, with your rules in its description. If something landed in the wrong vault, the agent can move it.
- **Searching.** A plain search covers up to four vaults: the main one, and those whose name and rules fit the question best. The answer names the vaults that were left out, and the agent can search a vault by name.
- The rules guide the model, and a model can choose wrong. Which vaults an agent can reach does not depend on the model.

### Protect a vault

Switch on **Protected** on the settings page, or run:

```bash
knowz-openbot vault set rulings --protect
```

Agents can then read the vault, and no agent can save, change, move or delete anything in it. Agents that could write to it become read only. The protection also covers the vaults below it, except those that have their own entry here. It also holds when an agent has a vault above the protected one. Use it for rules, contracts and other notes that only people should change.

Protection covers the memory tools. An agent that has a terminal can also run the `knowz` command with your sign-in, and Knowz then sees you. The plugin tells agents not to do that, but it cannot stop them. For a hard limit, sign in on this computer with a Knowz account that can only read the vault.

### Choose what Knowz makes from memories

| Step | What it gives | Without a choice |
| --- | --- | --- |
| Chunks and search index | Agents find a memory by its meaning, and not only by its words | On |
| Entity extraction and graph | Knowz finds the people, places and events in each memory, and links what belongs together. A search follows the people and places from one memory to the next | Off |
| Summary | A shorter text about a long memory, and tags. You choose from which length on | Off, and from 2,000 characters |

You choose this for each vault, in its window on the settings page, or with a command:

```bash
knowz-openbot vault set acme --graph --summary-from 2000
knowz-openbot vault process acme
```

The first line is for new memories. The second one does the same with the memories of agents that are there already, and asks first. Entities, the graph and summaries use the AI of your Knowz plan, and a plan without AI leaves them out. `--no-graph`, `--no-summary` and `--no-index` switch a step off. Notes that people wrote stay as they are.

**Why the graph helps.** We asked 18 questions whose answer was one step away, such as "Which food must I leave out for the dinner guest on the second of April?". Without the graph, the search brought the answer for 6 of them, and with it for all 18. A search took about 0.2 seconds longer. [The numbers](docs/route-results.md#what-the-graph-gives-to-a-search)

**Why a summary has a shortest length.** In our tests, the summary of a text below 2,000 characters was longer than the text itself. Most memories are one or two sentences, so a summary only pays for long ones. `--summary-from 0` makes one for every memory.

### Notes that people wrote

A vault can also have long notes that did not come from OpenBot. A search shows the part of a long note that fits the question, and the agent can read the rest. It changes a note of more than 1,500 characters one part at a time, so the rest stays as it was. Such a note keeps its title and its processing in Knowz. Knowz keeps the older versions.

### More than one Knowz account

```bash
knowz-openbot account add
```

This opens the browser, and the new account is then in the list on the settings page. That page can do it too. The Knowz page says "Knowz memory for OpenBot" ("Knowz CLI" on an older Knowz server), and you can limit the sign-in to some of your vaults there. It does not change the account that your other Knowz programs use, and you do not need the Knowz command line for it.

`knowz-openbot account remove <account>` removes such a sign-in from this computer.

### Where the memories are

Each account on this computer has one of three ways, and an agent can use vaults of all of them at the same time:

| | |
| --- | --- |
| **Knowz account** | The usual way. Everything works, and your other programs with Knowz see the memories too. |
| **Knowz account by MCP** | The same vaults through the MCP server of Knowz, for testing. An agent cannot forget a memory there, because that server has no tool for it. |
| **This computer only** | A file on this computer. It needs no account, no sign-in and no network. It finds memories by their words, or by meaning when you run a model for embeddings yourself. |

```bash
knowz-openbot account add --route local
knowz-openbot vault add home --account local --create "Home" --save "Private things that must not leave this computer"
knowz-openbot agent set Shopper --also home
```

The settings page has the same under **Add an account**. A vault is always in one place. Nothing is copied between the ways, and an agent can move a memory from one to another. What an agent finds still goes to the model that runs the agent.

To try a way by hand, without OpenBot and without a change to your settings, run `knowz-openbot try --route local`. [docs/routes.md](docs/routes.md) compares the ways and has steps for this, and [docs/route-results.md](docs/route-results.md) has the results of the tests.

### Bring the old memories of OpenBot

What OpenBot remembered before stays in OpenBot, and connected agents do not see it. To bring it into Knowz, run:

```bash
knowz-openbot sync
```

The settings page has the same under **What OpenBot remembered before**. OpenBot restarts as in the installation, because only its own window can read its memories. Then you see the list, and nothing is copied before you say yes.

- Each memory goes to the main vault of its agent, with the date that it had in OpenBot. OpenBot keeps its own copy.
- A memory that is in Knowz already is not copied again, however often you run it. That is also true for one that was corrected or moved in Knowz after the copy, and for a fact that two agents of one vault share. This computer also remembers what was forgotten in Knowz, until you run `uninstall`.
- A memory that says nearly the same as a note is shown next to that note and left out. `--similar` copies these too.
- Memories that you archived in OpenBot, and the memory of group channels, are not in the list.

### New agents

OpenBot has no setting for the memory of new agents. After you make one, press "Connect new agents" on the settings page, or run `knowz-openbot connect --later`. Both close and open OpenBot, and never while an agent works: the page then asks you to try again, and the command waits in the background. The column **New agents** on the page says which vaults such agents get.

## What happens by itself, and what does not

| | |
| --- | --- |
| **Always** | A `remember` or `search_memories` call of a connected agent goes to Knowz and never to OpenBot's memory. |
| **The model decides** | Whether to search or save at all, and in which of its vaults. OpenBot loads nothing from an outside memory before a turn. |
| **Does not happen** | OpenBot's background memory review saves nothing while an outside memory is selected. |
| **Stays in OpenBot** | Chats, and the memory of group channels. A forgotten fact can still be in an old chat, and OpenBot can search old chats. |

## Limits

- A plain `remember` holds up to 4,000 characters, because OpenBot cuts longer text before it sends it. The tool that saves to a vault by name takes 8,000.
- Without a connection to Knowz, saving and searching fail with a message. There is no offline queue. If only one account fails, the others still answer, and the agent is told which vaults are missing.
- Knowz takes 300 requests a minute for one sign-in, and one search needs up to 13 for each vault that it covers. A save needs about three, and a list of memories one, and one more for each memory that it shows. Knowz also takes 60, 120 or 300 searches by meaning a minute for the whole account, depending on the plan, and one search needs one for each vault.
- An agent that can write to a vault can also change and delete what is there, also notes that did not come from OpenBot. Use read only for one agent, or protect the vault, when that is not wanted.
- Anybody who can open a vault in Knowz can read its memories.
- Knowz marks a forgotten memory as deleted, and no search or list returns it. Knowz does not erase it at that moment.
- Knowz tidies some characters when it saves: long dashes, curly quotes and repeated spaces. It also leaves out some lines, such as "Page 2". The plugin reads each new memory again, and refuses one that lost words, so nothing is lost without a message.

[SECURITY.md](SECURITY.md) says what the adapter protects and what it cannot protect.

## When something is wrong

`knowz-openbot doctor` names the broken part and the command that repairs it. `doctor --read-only` saves nothing. `knowz-openbot start` repairs most things, and keeps your settings.

| Message | What to do |
| --- | --- |
| Knowz did not accept the sign-in | `knowz-openbot account renew`. Sign in to the same Knowz account. A restart is not needed. |
| Nothing answers at http://127.0.0.1:8791 | `knowz-openbot service install`. Do this also after you change your Node.js version. |
| An agent works in OpenBot, or worked a short time ago | Quit OpenBot when your agents are done. After NOT FINISHED YET, the rest happens by itself, then or later: `knowz-openbot doctor` shows the result, and `knowz-openbot connect --cancel` stops it. After any other message, run the command again. |
| The Knowz memory key is missing or not valid (401) | `knowz-openbot connect` |

The log is `~/.knowz/openbot-memory/adapter.log`. It has agent names, operations, results and times, and no memory text.

If you chose a sign-in of the Knowz command line, macOS can ask whether `node` may use the `knowz-cli` item of your keychain. Enter your login password there, and choose **Always Allow**. It asks once for each such account, and again after some Node.js updates. A sign-in that you made with this plugin does not have this question. Until you answer, saving and searching in that account fail with a message.

## Update, go back, uninstall

| | |
| --- | --- |
| Update | `npx --yes @knowzai/openbot-memory@latest start`. Agents, vaults and rules stay as they are. |
| Go back to OpenBot memory | `knowz-openbot disconnect`. The older OpenBot memories are there again, also those that `sync` copied. What was saved in Knowz stays in Knowz. |
| Uninstall | `knowz-openbot disconnect`, then `knowz-openbot uninstall`, then `npm uninstall -g @knowzai/openbot-memory` |

`uninstall` also removes the Knowz sign-ins that this plugin made, and prints the vaults that stay in Knowz. To use one again later, give its ID to `start --vault <id>`.

Version 0.2 had other settings, without vault rules. The install command says which file to delete, and which option keeps your vault.

## OpenBot in a container, or on another system

`connect` works with the Mac app only. For everything else, write the settings, run the adapter yourself, and enter the address and key in OpenBot by hand:

```bash
knowz-openbot start --manual --allow-host host.docker.internal
knowz-openbot agent add helper
knowz-openbot serve
```

1. In OpenBot, open the agent. Under **Knows**, set **Memory** to **Hindsight**, and select **Local server**.
2. Enter the address of the adapter with `/mcp` at the end, and paste the key. The address is `http://127.0.0.1:8791/mcp` on the same computer, and `http://host.docker.internal:8791/mcp` for OpenBot in a container. Leave **Memory bank** empty.
3. For the tools to correct, forget, list and move memories, open **Marketplace**, **Apps**, **Add custom**. Use the same address with `/tools` at the end, and the header `Authorization` with the value `Bearer `, a space, and the key.
4. Open the new server, and under **Agents** limit it to this one agent. Until you do that, every agent can use it with the rights of this one.

## Files

- `src/`: the adapter and the `knowz-openbot` command.
- `settings/`: the settings page.
- `skills/knowz-memory/`: tells an agent when to search, save, correct, forget and move, and how to choose a vault.
- `SETUP.md`: tells an AI agent how to install this for you, step by step. `knowz-openbot guide` prints it.
- `skills/knowz-memory-setup/`: tells an AI agent how to change accounts, vaults and rules later.
- `openbot/plugin.json`: the entry for the OpenBot Marketplace. It starts `knowz-openbot marketplace`, the tools with which an agent sets this up.
- `docs/routes.md`: where memories can be, with a page for each way and the results of the tests.
- `docs/guides/`: the guides as HTML files that need no network. The texts are in `docs/guides/source`, and `npm run guides` makes the files from them.
- `docs/testing.md`: how to run the tests, also against a real Knowz server and a real OpenBot.

## Help and ideas

Ask or report in the [issues](https://github.com/knowz-io/openbot-knowz-plugin/issues). `knowz-openbot doctor` says most of what we need to know: remove names that are private before you paste it. Report a security problem in private, as [SECURITY.md](SECURITY.md) says. Pull requests are welcome. `npm run check` runs the tests.

MIT license, © Rapid Venture Group LLC, which makes Knowz. This project is not part of OpenBot or Hindsight, and neither of them has checked or approved it. OpenBot has its own license, PolyForm Noncommercial when this was written. Read it before you use OpenBot at work.
