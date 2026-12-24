# Results for every way to a store

`npm run routes` writes this page. One list of tests runs for every way, through the same tools that an agent calls. "pass" means that it works. "cannot" means that the way does not have it, and that the agent gets a clear answer and nothing is changed. "stand-in" is a small server in the test, and "live" is a real one. A file on this computer is always real.

|  | api (live) | api (stand-in) | api, hybrid (stand-in) | local (live) | local, hybrid (live) | local, real-model (live) | local, with-model (live) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Save, then find and read it | pass | pass | pass | pass | pass | pass | pass |
| Save the same text again: one note | pass | pass | pass | pass | pass | pass | pass |
| Two agents save the same text at the same moment: one note | pass | pass | pass | pass | pass | pass | pass |
| Search by a word that is only at the end of a long text | pass | pass | pass | pass | pass | pass | pass |
| Search by meaning, with other words | pass | not tested here | not tested here | cannot | cannot | pass | not tested here |
| Correct a short note, and one part of a long note | pass | pass | pass | pass | pass | pass | pass |
| Forget, and it is gone | pass | pass | pass | pass | pass | pass | pass |
| Move to another vault of the account | pass | pass | pass | pass | pass | pass | pass |
| Move to a vault of another account, and back | pass | pass | pass | pass | pass | pass | pass |
| List: the newest first, with the total | pass | pass | pass | pass | pass | pass | pass |
| Protected vault: reading works, and every change is refused | pass | pass | pass | pass | pass | pass | pass |
| Private to one agent: another agent does not see it | pass | pass | pass | pass | pass | pass | pass |
| Bring old memories of OpenBot twice: no second copy | pass | pass | pass | pass | pass | pass | pass |
| Sign-in limited to one vault: the server refuses the others | pass | pass | not tested here | not tested here | not tested here | not tested here | not tested here |
| The answer to a save is lost: the same save again makes no second note | not tested here | pass | pass | pass | pass | pass | pass |
| Without a network, a save fails and says so | not tested here | pass | not tested here | not tested here | not tested here | not tested here | not tested here |
| The sign-in ended: the failure names the command | not tested here | pass | not tested here | not tested here | not tested here | not tested here | not tested here |

## How well a search finds the right memory

`scripts/compare-search.ts` saves made-up facts and asks two questions about each: one that shares words with the fact, and one that has other words. The first number counts the questions where the right fact came first, the second those where it was among the first five.

| | Same words | Other words | Save, ms | Ready for a search by meaning, ms | Search, ms | |
| --- | --- | --- | --- | --- | --- | --- |
| local-meaning | 30 / 30 of 30 | 29 / 30 of 30 | 3 | 1820 | 40 | 2026-12-24, Qwen3-Embedding-4B on the same Mac |
| local-words | 30 / 30 of 30 | 2 / 6 of 30 | 3 | 5 | 2 | 2026-12-24 |

## Time in ms, and requests to the server

|  | api (live) | api (stand-in) | api, hybrid (stand-in) | local (live) | local, hybrid (live) | local, real-model (live) | local, with-model (live) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Save, then find and read it | 1206 | 329, 13 | 115, 13 | 71 | 160, 3 | 578 | 170, 2 |
| Save the same text again: one note | 400 | 94, 5 | 99, 5 | 18 | 85, 0 | 36 | 88, 0 |
| Two agents save the same text at the same moment: one note | 429 | 49, 7 | 80, 7 | 19 | 114, 0 | 88 | 71, 0 |
| Search by a word that is only at the end of a long text | 1181 | 177, 12 | 125, 12 | 20 | 83, 3 | 436 | 128, 4 |
| Search by meaning, with other words | 1709 |  |  | 104 | 111, 3 | 126 |  |
| Correct a short note, and one part of a long note | 2871 | 254, 14 | 94, 14 | 1779 | 208, 0 | 366 | 1002, 0 |
| Forget, and it is gone | 1749 | 170, 16 | 124, 16 | 1716 | 143, 3 | 839 | 637, 4 |
| Move to another vault of the account | 700 | 104, 7 | 62, 7 | 1159 | 20, 0 | 17 | 160, 0 |
| Move to a vault of another account, and back | 1662 | 187, 12 | 117, 12 | 1259 | 79, 8 | 2734 | 1493, 0 |
| List: the newest first, with the total | 5766 | 196, 17 | 128, 17 | 135 | 63, 0 | 67 | 216, 0 |
| Protected vault: reading works, and every change is refused | 886 | 85, 6 | 45, 6 | 142 | 43, 0 | 24 | 250, 0 |
| Private to one agent: another agent does not see it | 2500 | 223, 21 | 180, 21 | 57 | 89, 3 | 2344 | 304, 9 |
| Bring old memories of OpenBot twice: no second copy | 1486 | 54, 10 | 31, 10 | 1211 | 19, 0 | 52 | 50, 0 |
| Sign-in limited to one vault: the server refuses the others | 607 | 56, 5 |  |  |  |  |  |
| The answer to a save is lost: the same save again makes no second note |  | 485, 8 | 342, 8 | 430 | 18, 0 | 30 | 56, 0 |
| Without a network, a save fails and says so |  | 1041, 10 |  |  |  |  |  |
| The sign-in ended: the failure names the command |  | 43, 3 |  |  |  |  |  |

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

- api (live): version 0.5.0, Node v26.13.1, 2026-12-24, a Knowz server of 24 December 2026 on the same Mac, with Bedrock
- api (stand-in): version 0.4.1, Node v26.13.1, 2026-12-24
- api, hybrid (stand-in): version 0.5.0, Node v26.13.1, 2026-12-24
- local (live): version 0.5.0, Node v26.13.1, 2026-12-24
- local, hybrid (live): version 0.5.0, Node v26.13.1, 2026-12-24, stand-in for Knowz
- local, real-model (live): version 0.5.0, Node v26.13.1, 2026-12-24, qwen3-embedding-4b
- local, with-model (live): version 0.5.0, Node v26.13.1, 2026-12-24
