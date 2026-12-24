# Results for every way to a store

`npm run routes` writes this page. One list of tests runs for every way, through the same tools that an agent calls. "pass" means that it works. "cannot" means that the way does not have it, and that the agent gets a clear answer and nothing is changed. "stand-in" is a small server in the test, and "live" is a real one. A file on this computer is always real.

|  | api (live) | api (stand-in) |
| --- | --- | --- |
| Save, then find and read it | pass | pass |
| Save the same text again: one note | pass | pass |
| Two agents save the same text at the same moment: one note | pass | pass |
| Search by a word that is only at the end of a long text | pass | pass |
| Search by meaning, with other words | pass | not tested here |
| Correct a short note, and one part of a long note | pass | pass |
| Forget, and it is gone | pass | pass |
| Move to another vault of the account | pass | pass |
| Move to a vault of another account, and back | pass | pass |
| List: the newest first, with the total | pass | pass |
| Protected vault: reading works, and every change is refused | pass | pass |
| Private to one agent: another agent does not see it | pass | pass |
| Bring old memories of OpenBot twice: no second copy | pass | pass |
| Sign-in limited to one vault: the server refuses the others | not tested here | pass |
| The answer to a save is lost: the same save again makes no second note | not tested here | pass |
| Without a network, a save fails and says so | not tested here | pass |
| The sign-in ended: the failure names the command | not tested here | pass |

## Time in ms, and requests to the server

|  | api (live) | api (stand-in) |
| --- | --- | --- |
| Save, then find and read it | 59925 | 329, 13 |
| Save the same text again: one note | 3398 | 94, 5 |
| Two agents save the same text at the same moment: one note | 988 | 49, 7 |
| Search by a word that is only at the end of a long text | 2442 | 177, 12 |
| Search by meaning, with other words | 1914 | 152, 15 |
| Correct a short note, and one part of a long note | 15037 | 254, 14 |
| Forget, and it is gone | 5307 | 170, 16 |
| Move to another vault of the account | 2147 | 104, 7 |
| Move to a vault of another account, and back | 2635 | 187, 12 |
| List: the newest first, with the total | 5996 | 196, 17 |
| Protected vault: reading works, and every change is refused | 1167 | 85, 6 |
| Private to one agent: another agent does not see it | 3947 | 223, 21 |
| Bring old memories of OpenBot twice: no second copy | 1007 | 54, 10 |
| Sign-in limited to one vault: the server refuses the others | 0 | 56, 5 |
| The answer to a save is lost: the same save again makes no second note | 0 | 485, 8 |
| Without a network, a save fails and says so | 0 | 1041, 10 |
| The sign-in ended: the failure names the command | 0 | 43, 3 |

A row has several operations, so compare the columns with each other only.

## Notes

- api (live), "Sign-in limited to one vault: the server refuses the others": not tested here. This run has no such sign-in.
- api (live), "The answer to a save is lost: the same save again makes no second note": not tested here. This run cannot lose an answer.
- api (live), "Without a network, a save fails and says so": not tested here. This run cannot cut the network.
- api (live), "The sign-in ended: the failure names the command": not tested here. This run cannot end the sign-in.
- api (stand-in), "Search by meaning, with other words": not tested here. The stand-in only finds words.

## Runs

- api (live): version 0.4.1, Node v26.13.1, 2026-12-24, a Knowz server of 24 December 2026 on the same Mac, with Bedrock
- api (stand-in): version 0.4.1, Node v26.13.1, 2026-12-24
