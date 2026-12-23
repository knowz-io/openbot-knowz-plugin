# Changelog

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
