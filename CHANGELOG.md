# Changelog

## 0.5.0

- **One file for any AI agent:** say "go to this repository and follow SETUP.md". The agent installs the plugin, lets you sign in and choose, connects your agents and checks the result. `guide` prints the same file.
- **An OpenBot agent can do the setup too.** The restart waits in the background, for up to two hours, until you quit OpenBot or its agents have been idle for a while. `doctor` says how it ended. `start` does this by itself when an agent works. For later use there are `connect --later` and `connect --cancel`.
- OpenBot is not closed while an agent thinks or waits for a long command. Before, only a write to OpenBot's database in the last minute counted as work. Now OpenBot must also have ended the programs that run its agents, which it does 10 minutes after the last use (30 with Codex).
- After a restart, OpenBot opens again also when a second copy of it runs with another profile.
- New command `install`, which installs or updates the command and changes nothing else.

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
