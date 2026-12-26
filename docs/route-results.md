# Results for every way to a store

`npm run routes` writes this page. One list of tests runs for every way, through the same tools that an agent calls. "pass" means that it works. "cannot" means that the way does not have it, and that the agent gets a clear answer and nothing is changed. "stand-in" is a small server in the test, and "live" is a real one. A file on this computer is always real.

|  | api (live) | api (stand-in) | api, hybrid (stand-in) | mcp (live) | mcp (stand-in) | local (live) | local, hybrid (live) | local, real-model (live) | local, with-model (live) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Save, then find and read it | pass | pass | pass | pass | pass | pass | pass | pass | pass |
| Save the same text again: one note | pass | pass | pass | pass | pass | pass | pass | pass | pass |
| Two agents save the same text at the same moment: one note | pass | pass | pass | pass | pass | pass | pass | pass | pass |
| Search by a word that is only at the end of a long text | pass | pass | pass | pass | pass | pass | pass | pass | pass |
| Search by meaning, with other words | pass | not tested here | not tested here | pass | not tested here | cannot | cannot | pass | not tested here |
| Correct a short note, and one part of a long note | pass | pass | pass | pass | pass | pass | pass | pass | pass |
| Forget, and it is gone | pass | pass | pass | cannot | cannot | pass | pass | pass | pass |
| Move to another vault of the account | pass | pass | pass | pass | pass | pass | pass | pass | pass |
| Move to a vault of another account, and back | pass | pass | pass | cannot | cannot | pass | pass | pass | pass |
| List: the newest first, with the total | pass | pass | pass | pass | pass | pass | pass | pass | pass |
| Protected vault: reading works, and every change is refused | pass | pass | pass | pass | pass | pass | pass | pass | pass |
| Private to one agent: another agent does not see it | pass | pass | pass | pass | pass | pass | pass | pass | pass |
| Bring old memories of OpenBot twice: no second copy | pass | pass | pass | cannot | cannot | pass | pass | pass | pass |
| Sign-in limited to one vault: the server refuses the others | pass | pass | not tested here | not tested here | not tested here | not tested here | not tested here | not tested here | not tested here |
| The answer to a save is lost: the same save again makes no second note | not tested here | pass | pass | pass | pass | pass | pass | pass | pass |
| Without a network, a save fails and says so | not tested here | pass | not tested here | pass | pass | not tested here | not tested here | not tested here | not tested here |
| The sign-in ended: the failure names the command | not tested here | pass | not tested here | not tested here | pass | not tested here | not tested here | not tested here | not tested here |

## How well a search finds the right memory

`scripts/compare-search.ts` saves made-up facts and asks two questions about each: one that shares words with the fact, and one that has other words. The first number counts the questions where the right fact came first, the second those where it was among the first five.

| | Same words | Other words | Save, ms | Ready for a search by meaning, ms | Search, ms | |
| --- | --- | --- | --- | --- | --- | --- |
| local-meaning | 30 / 30 of 30 | 29 / 30 of 30 | under 1 | 376 | 14 | 2026-12-24, Qwen3-Embedding-4B on the same Mac |
| api | 30 / 30 of 30 | 24 / 26 of 30 | 366 | 282 | 261 | 2026-12-24, a Knowz server on the same Mac, with Bedrock |
| mcp | 30 / 30 of 30 | 24 / 26 of 30 | 368 | 268 | 256 | 2026-12-24, the same server, by its MCP server |
| local-words | 30 / 30 of 30 | 2 / 6 of 30 | under 1 | 2 | 1 | 2026-12-24 |

## What the graph gives to a search

`scripts/compare-graph.ts` asks questions whose answer is one step away. "Which food must I leave out for the dinner guest on the second of April?" finds only who comes on that day. Another memory says what this person cannot eat, and eleven more say the same about others. With the graph, the search reads the names that Knowz found in the best match and searches once more with them.

| | The answer is among the memories found | Memories in a result | Search, ms |
| --- | --- | --- | --- |
| Without the graph | 6 of 18 | 8 | 263 |
| With the graph | 18 of 18 | 12 | 460 |

2026-12-26, 114 memories, 0.50.352, a Knowz server on the same Mac, with Bedrock. The time is the middle one of all searches.

## Time in ms, and requests to the server

|  | api (live) | api (stand-in) | api, hybrid (stand-in) | mcp (live) | mcp (stand-in) | local (live) | local, hybrid (live) | local, real-model (live) | local, with-model (live) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Save, then find and read it | 1159 | 148, 13 | 109, 13 | 12535, 20 | 154, 20 | 47 | 37, 3 | 56 | 23, 2 |
| Save the same text again: one note | 455 | 38, 5 | 32, 5 | 3828, 5 | 36, 5 | 9 | 13, 0 | 8 | 6, 0 |
| Two agents save the same text at the same moment: one note | 458 | 43, 7 | 48, 7 | 6376, 8 | 44, 8 | 18 | 10, 0 | 12 | 13, 0 |
| Search by a word that is only at the end of a long text | 1114 | 105, 12 | 101, 12 | 9828, 14 | 57, 14 | 13 | 28, 3 | 102 | 9, 4 |
| Search by meaning, with other words | 1131 |  |  | 10685, 17 |  | 15 | 32, 3 | 42 |  |
| Correct a short note, and one part of a long note | 1615 | 67, 14 | 61, 14 | 15792, 18 | 122, 18 | 42 | 32, 0 | 35 | 38, 0 |
| Forget, and it is gone | 1482 | 108, 16 | 104, 16 | 6432, 5 | 34, 5 | 31 | 46, 3 | 229 | 32, 4 |
| Move to another vault of the account | 589 | 36, 7 | 32, 7 | 4755, 7 | 38, 7 | 19 | 11, 0 | 7 | 11, 0 |
| Move to a vault of another account, and back | 1650 | 88, 12 | 70, 12 | 7302, 9 | 94, 9 | 43 | 52, 8 | 31 | 35, 0 |
| List: the newest first, with the total | 6135 | 115, 17 | 107, 17 | 16456, 18 | 125, 18 | 43 | 37, 0 | 37 | 45, 0 |
| Protected vault: reading works, and every change is refused | 428 | 39, 6 | 35, 6 | 4905, 6 | 40, 6 | 18 | 8, 0 | 9 | 17, 0 |
| Private to one agent: another agent does not see it | 1842 | 159, 21 | 155, 21 | 18070, 27 | 71, 21 | 26 | 39, 3 | 143 | 26, 9 |
| Bring old memories of OpenBot twice: no second copy | 2724 | 32, 10 | 29, 10 | 1, 0 | 0, 0 | 23 | 14, 0 | 12 | 13, 0 |
| Sign-in limited to one vault: the server refuses the others | 382 | 48, 5 |  |  |  |  |  |  |  |
| The answer to a save is lost: the same save again makes no second note |  | 339, 8 | 335, 8 | 4301, 6 | 11, 6 | 13 | 10, 0 | 12 | 12, 0 |
| Without a network, a save fails and says so |  | 615, 10 |  | 617, 11 | 615, 10 |  |  |  |  |
| The sign-in ended: the failure names the command |  | 5, 2 |  |  | 210, 7 |  |  |  |  |

A row has several operations, so compare the columns with each other only.

## Notes

- api (live), "The answer to a save is lost: the same save again makes no second note": not tested here. This run cannot lose an answer.
- api (live), "Without a network, a save fails and says so": not tested here. This run cannot cut the network.
- api (live), "The sign-in ended: the failure names the command": not tested here. This run cannot end the sign-in.
- api (stand-in), "Search by meaning, with other words": not tested here. The stand-in only finds words.
- api, hybrid (stand-in), "Search by meaning, with other words": not tested here. The stand-in only finds words.
- api, hybrid (stand-in), "Sign-in limited to one vault: the server refuses the others": not tested here. This run has no such sign-in.
- api, hybrid (stand-in), "Without a network, a save fails and says so": not tested here. This run cannot cut the network.
- api, hybrid (stand-in), "The sign-in ended: the failure names the command": not tested here. This run cannot end the sign-in.
- mcp (live), "Forget, and it is gone": cannot. Refused, and the note is still there.
- mcp (live), "Move to a vault of another account, and back": cannot. A move out is refused before anything is saved. A move in works.
- mcp (live), "Bring old memories of OpenBot twice: no second copy": cannot. Refused before the first one.
- mcp (live), "Sign-in limited to one vault: the server refuses the others": not tested here. This run has no such sign-in.
- mcp (live), "The sign-in ended: the failure names the command": not tested here. This run cannot end the sign-in.
- mcp (stand-in), "Search by meaning, with other words": not tested here. The stand-in only finds words.
- mcp (stand-in), "Forget, and it is gone": cannot. Refused, and the note is still there.
- mcp (stand-in), "Move to a vault of another account, and back": cannot. A move out is refused before anything is saved. A move in works.
- mcp (stand-in), "Bring old memories of OpenBot twice: no second copy": cannot. Refused before the first one.
- mcp (stand-in), "Sign-in limited to one vault: the server refuses the others": not tested here. This run has no such sign-in.
- local (live), "Search by meaning, with other words": cannot. The answer says that the vault is searched by words only.
- local (live), "Sign-in limited to one vault: the server refuses the others": not tested here. There is no sign-in.
- local (live), "Without a network, a save fails and says so": not tested here. It needs no network.
- local (live), "The sign-in ended: the failure names the command": not tested here. There is no sign-in.
- local, hybrid (live), "Search by meaning, with other words": cannot. The answer says that the vault is searched by words only.
- local, hybrid (live), "Sign-in limited to one vault: the server refuses the others": not tested here. There is no sign-in.
- local, hybrid (live), "Without a network, a save fails and says so": not tested here. It needs no network.
- local, hybrid (live), "The sign-in ended: the failure names the command": not tested here. There is no sign-in.
- local, real-model (live), "Sign-in limited to one vault: the server refuses the others": not tested here. There is no sign-in.
- local, real-model (live), "Without a network, a save fails and says so": not tested here. It needs no network.
- local, real-model (live), "The sign-in ended: the failure names the command": not tested here. There is no sign-in.
- local, with-model (live), "Search by meaning, with other words": not tested here. The stand-in only finds words.
- local, with-model (live), "Sign-in limited to one vault: the server refuses the others": not tested here. There is no sign-in.
- local, with-model (live), "Without a network, a save fails and says so": not tested here. It needs no network.
- local, with-model (live), "The sign-in ended: the failure names the command": not tested here. There is no sign-in.

## Runs

- api (live): version 0.6.0, Node v26.13.1, 2026-12-24, a Knowz server of 24 December 2026 on the same Mac, with Bedrock
- api (stand-in): version 0.6.0, Node v26.13.1, 2026-12-24
- api, hybrid (stand-in): version 0.6.0, Node v26.13.1, 2026-12-24
- mcp (live): version 0.6.0, Node v26.13.1, 2026-12-24, the MCP server of the same Knowz server, with 0.6 s between two calls
- mcp (stand-in): version 0.6.0, Node v26.13.1, 2026-12-24
- local (live): version 0.6.0, Node v26.13.1, 2026-12-24
- local, hybrid (live): version 0.6.0, Node v26.13.1, 2026-12-24, stand-in for Knowz
- local, real-model (live): version 0.6.0, Node v26.13.1, 2026-12-24, Qwen3-Embedding-4B
- local, with-model (live): version 0.6.0, Node v26.13.1, 2026-12-24
