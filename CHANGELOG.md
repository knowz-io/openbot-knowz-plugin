# Changelog

## 0.10.0

- **A search follows people and places.** In a vault with the graph, Knowz finds the people, places and events in each memory. When the best match names somebody who is not in your question, the search now also brings the memories about that person. In our test, it brought the answer to 18 of 18 questions that are one step away, and 6 of 18 without the graph. A search takes about 0.2 seconds longer. The answer says in `also_about` whose memories these are. It works with a Knowz account, not by MCP.
- **You choose from which length on a memory gets a summary**, on the settings page or with `--summary-from <characters>`. Without a choice it is 2,000 characters, because the summary of a shorter text was longer than the text itself in our tests. 0 is for every memory. A memory that grows over the length gets its summary then, and `vault process` uses the length too.
- The graph is now called what it is, **entity extraction and graph**, on the settings page, in the commands and in the guides. `--graph` is still its option.

## 0.9.0

- **You choose what Knowz makes from memories.** Each vault now has a choice for chunks and the search index, for a summary and for the graph. It is in the window of the vault on the settings page, and in `vault add` and `vault set` with `--summary`, `--graph` and `--no-index`. Before, every memory had chunks and the search index and nothing else, and no setting said so. Without a choice, that stays.
- **`vault process <name>`** does the same with the memories of agents that are there already. It shows how many there are and asks first. Notes that people wrote stay as they are.
- A memory that an agent moves to a vault with more steps gets those steps too.
- `knowz_memory_status` and `show` say what Knowz makes in each vault, so an agent does not guess why a memory has no summary.
- **An update of OpenBot does not stop the setup any more.** When OpenBot installed its own update at the moment of the restart, two copies of OpenBot opened at the same time, and the last step ended with "OpenBot closed before it was set up". Now this step waits until the update is done, and then goes on by itself.
- **The restart comes by itself again.** After somebody dragged something in its window, OpenBot keeps a small program for the taps of the trackpad. The setup took it for an agent that works, and waited until somebody quit OpenBot.

## 0.8.1

- **The sign-in page names this plugin.** It says "Knowz memory for OpenBot", and so does the key in your list of keys at Knowz. Before, both said "Knowz CLI". A Knowz server that does not know this sign-in yet gives the one from before.
- On that page you now always choose which vaults the plugin can open. Accounts that you added before stay as they are.

## 0.8.0

- **On npm.** The install command is now `npx --yes @knowzai/openbot-memory start`.
- **An icon in the Applications folder.** "Knowz Memory - OpenBot" opens the settings page, because OpenBot has no place where a plugin can show one. `start` puts it there, `uninstall` removes it, and `icon install` and `icon uninstall` do only that.
- **An app for OpenBot.** `marketplace` starts four tools with which an OpenBot agent sets up the memory, checks it and opens its settings. A window shows you the plan first, and nothing changes without your click. It needs no key. After the setup, a new chat has only the two tools that are still of use. Add it under Marketplace, Apps, and tell an agent: "Set up my Knowz memory."
- When an agent does the setup, a window on the Mac shows what happens, and nothing changes in OpenBot before you press **Go on**. That is the new option `start --ask`.
- Until an agent is connected, a new answer to the questions of `start --account` replaces the one before.
- Every agent now has the tools `knowz_memory_save` and `knowz_memory_search`, also with one vault. Some models did not find the tools of OpenBot, and said that nothing can be saved.
- After the sign-in to a new account, which has no vault yet, the message says that this is normal.
- `--version` is in the help.
- `uninstall` goes on when macOS does not let it remove the icon, and says what to delete. When npm may not write to its folder, the message says how to go on.
- The tools of this app do not count as an agent that works, so they do not hold up the restart of OpenBot.
- On a busy Mac, OpenBot can show its window before it takes every question. The setup now asks again and does not stop there.
- The guides begin with where to find everything, and say how to look after the memory.

## 0.7.0

- **One file for any AI agent:** say "go to this repository and follow SETUP.md". The agent installs the plugin, asks where your agents should remember, connects them and checks the result. For a new sign-in, it shows you the address and the code in the chat. Only you open the page and approve. `guide` prints the same file.
- **An OpenBot agent can do the setup too.** The restart waits in the background, for up to two hours, until you quit OpenBot or its agents have been idle for a while. `doctor` says how it ended. `start` does this by itself when an agent works. For later use there are `connect --later` and `connect --cancel`.
- OpenBot is not closed while an agent thinks or waits for a long command. Before, only a write to OpenBot's database in the last minute counted as work. Now OpenBot must also have ended the programs that run its agents, which it does 10 minutes after the last use (30 with Codex). This is true for `connect`, `disconnect`, `sync` and the settings page.
- OpenBot restarts in two steps, and somebody can begin a chat in between. Before, the second step stopped that agent. Now it waits for two minutes, and then OpenBot stays open. Ctrl+C and the end of the terminal do not close it any more either.
- When OpenBot is slow to close, it opens again as soon as it has closed. Before, it stayed closed.
- `sync` does not restart OpenBot while a background step is there to connect your agents.
- New command `install`, which installs or updates the command and changes nothing else.

## 0.6.0

- **You choose where memories are.** `account add --route local` keeps them in a file on this computer, without an account and without a network. `account add --route mcp` uses the MCP server of Knowz. The usual way has not changed. One agent can use vaults of all three.
- **Search by meaning on this computer,** when you run a model for embeddings yourself: `account set local --embeddings <address> --model <name>`. Without one, a search finds words, and the agent is told so.
- **`try`** lets you save, search, correct and forget by hand in any of the ways, without OpenBot and without a change to your settings.
- An agent gets a clear answer when a way cannot do something, and then nothing is changed.
- After `account renew`, the sign-in that ended is gone, and access to vaults made later goes on with the new one.
- An account keeps its way and its server when the Knowz command line gets a sign-in with the same name later.
- `vault add` protects a vault that is below a protected one. Use `--no-protect` for one that agents may change.
- The settings page no longer reports a saved change as failed when an account does not answer.
- One list of tests runs for every way. [docs/route-results.md](docs/route-results.md) has the results.

## 0.5.0

- **`sync` brings the old memories of OpenBot into Knowz.** It shows the list first. A second run adds only what is new, and does not bring back what was corrected, moved or forgotten in Knowz.
- **A new settings page.** It shows all vaults and all agents in one chart, and one click gives an agent no access, read, or read and write. You can change many agents at once, copy the access of an agent, make a vault, bring the old memories, connect new agents and sign in to an account. An agent can open the page for you when you ask for it.
- **Access to vaults that somebody makes later,** for each agent and for new agents: none, read, or read and write.
- A vault below another one can have a setting of its own, which then counts, also when it says no access. Before, an agent with the vault above kept its access.
- `agent set` takes several agents or `--all`, and has `--like`, `--new-vaults` and `--drop`. A word too many is refused.
- **The Knowz command line is not needed.** `account add` has its own sign-in in the browser, and `account remove` removes one. `uninstall` removes them all, and names the agents that are still connected.
- OpenBot shows the memory server of an agent as "Knowz memory of <agent>".
- A save that Knowz took but did not confirm is reported as not confirmed. A text that Knowz would change is refused, and no part of it stays.
- When `connect` fails in the middle, the old keys of the agents go on working.
- `connect` and `sync` do not wait without an end when OpenBot does not answer. They ask again while it starts, and close it when it stays silent.
- A save looks for the same text with fewer requests to Knowz.

## 0.4.1

- A change just after a save works. Knowz can still work on the note then and refuses the change (HTTP 409), so the plugin now tries again for a few seconds.
- After a plain `remember`, the answer names the better vault and the next step when the words of the fact fit another vault. Before, it gave general advice, and a small model could leave the fact in the main vault.

## 0.4.0

- **Protected vaults:** agents can read them, and no agent can change them. Use the settings page, or `vault set <name> --protect`.
- **Long notes work.** A search shows the part of a long note that fits, so one long note does not hide the others, and the new tool `knowz_memory_read` gives all of it.
- **Safe changes to notes that people wrote.** `knowz_memory_correct` changes one part of a long note with `old_text`. It keeps the title of a note, and also its summary and other processing in Knowz. Before, it replaced the title and switched that processing off.
- A command that gave up on the question of the macOS keychain now ends. Before, it stayed open until somebody answered.
- A sign-in that is limited to some vaults searches without an answer that nobody reads. This needs Knowz 0.50.321.

## 0.3.1

- `start` and the settings page read only the Knowz sign-ins that you choose. In 0.3.0 they read all of them, and macOS asked about each one.
- When macOS asks for permission to read a sign-in, a command says so, and the memory program goes on with the other accounts. Before, everything waited without a message.

## 0.3.0

- **One command to install:** `start` asks for the account and the kind of memory, and does the rest. A second run updates and repairs. An AI agent can do it with `guide`.
- **Each agent is bound to its own vaults**, with its own key: one main vault, and others to read or also to write. `connect` limits the tools of an agent to that agent.
- **Rules for each vault** say what belongs there and when to look there. Agents see them in the new tools `knowz_memory_save` and `knowz_memory_search`.
- **Several Knowz accounts** at the same time, with `account add`.
- **A settings page** for agents, vaults and rules, with `settings`. The same changes work with `vault`, `agent set` and `new-agents`.
- A vault can include the vaults below it.
- A search covers up to four vaults, and names the others. If one account does not answer, the others still do.
- `knowz_memory_move` takes the place of `knowz_memory_share`, also between accounts.
- The settings of 0.2 are not taken over. The README says how to update.

## 0.2.0

- `connect` gives all OpenBot agents one Knowz memory in place of OpenBot's own, and `disconnect` undoes it.

## 0.1.0

First version, for OpenBot 0.94.0.

- `/mcp` with retain and recall, which OpenBot calls for `remember` and `search_memories`.
- `/tools` with correct, forget, list, share and status, also as the local command `knowz-openbot tools`.
- One private vault for each agent, and shared memories with read or write grants.
- Commands for setup, the login service, the skill, the doctor and uninstall.
