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
| local-meaning | 30 / 30 of 30 | 29 / 30 of 30 | 3 | 1820 | 40 | 2026-12-24, Qwen3-Embedding-4B on the same Mac |
| api | 30 / 30 of 30 | 24 / 26 of 30 | 366 | 282 | 261 | 2026-12-24, a Knowz server on the same Mac, with Bedrock |
| mcp | 30 / 30 of 30 | 24 / 26 of 30 | 368 | 268 | 256 | 2026-12-24, the same server, by its MCP server |
| local-words | 30 / 30 of 30 | 2 / 6 of 30 | 3 | 5 | 2 | 2026-12-24 |

## Time in ms, and requests to the server

|  | api (live) | api (stand-in) | api, hybrid (stand-in) | mcp (live) | mcp (stand-in) | local (live) | local, hybrid (live) | local, real-model (live) | local, with-model (live) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Save, then find and read it | 1187 | 259, 13 | 108, 13 | 12798, 20 | 248, 20 | 115 | 39, 3 | 578 | 25, 2 |
| Save the same text again: one note | 494 | 37, 5 | 30, 5 | 3611, 5 | 45, 5 | 15 | 8, 0 | 36 | 9, 0 |
| Two agents save the same text at the same moment: one note | 610 | 40, 7 | 35, 7 | 5364, 8 | 44, 8 | 16 | 13, 0 | 88 | 35, 0 |
| Search by a word that is only at the end of a long text | 1420 | 112, 12 | 122, 12 | 8850, 14 | 75, 14 | 13 | 31, 3 | 436 | 10, 4 |
| Search by meaning, with other words | 1113 |  |  | 12422, 17 |  | 12 | 30, 3 | 126 |  |
| Correct a short note, and one part of a long note | 2420 | 73, 14 | 66, 14 | 12327, 18 | 134, 18 | 38 | 30, 0 | 366 | 35, 0 |
| Forget, and it is gone | 2043 | 121, 16 | 102, 16 | 3392, 5 | 50, 5 | 28 | 46, 3 | 839 | 49, 4 |
| Move to another vault of the account | 1270 | 40, 7 | 34, 7 | 4668, 7 | 38, 7 | 42 | 16, 0 | 17 | 12, 0 |
| Move to a vault of another account, and back | 2239 | 101, 12 | 68, 12 | 6432, 9 | 104, 9 | 80 | 53, 8 | 2734 | 70, 0 |
| List: the newest first, with the total | 5635 | 120, 17 | 100, 17 | 15911, 18 | 122, 18 | 44 | 42, 0 | 67 | 48, 0 |
| Protected vault: reading works, and every change is refused | 1114 | 45, 6 | 40, 6 | 4030, 6 | 42, 6 | 23 | 15, 0 | 24 | 21, 0 |
| Private to one agent: another agent does not see it | 2672 | 165, 21 | 159, 21 | 18829, 27 | 77, 21 | 77 | 46, 3 | 2344 | 29, 9 |
| Bring old memories of OpenBot twice: no second copy | 1932 | 32, 10 | 28, 10 | 0, 0 | 0, 0 | 11 | 12, 0 | 52 | 13, 0 |
| Sign-in limited to one vault: the server refuses the others | 554 | 48, 5 |  |  |  |  |  |  |  |
| The answer to a save is lost: the same save again makes no second note |  | 340, 8 | 338, 8 | 4020, 6 | 10, 6 | 16 | 13, 0 | 30 | 15, 0 |
| Without a network, a save fails and says so |  | 619, 10 |  | 615, 11 | 621, 10 |  |  |  |  |
| The sign-in ended: the failure names the command |  | 3, 2 |  |  | 212, 7 |  |  |  |  |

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
- local, real-model (live): version 0.5.0, Node v26.13.1, 2026-12-24, qwen3-embedding-4b
- local, with-model (live): version 0.6.0, Node v26.13.1, 2026-12-24
