# Results for every way to a store

`npm run routes` writes this page. One list of tests runs for every way, through the same tools that an agent calls. "pass" means that it works. "cannot" means that the way does not have it, and that the agent gets a clear answer and nothing is changed. "stand-in" is a small server in the test, and "live" is a real one. A file on this computer is always real.

|  | api (stand-in) |
| --- | --- |
| Save, then find and read it | pass |
| Save the same text again: one note | pass |
| Two agents save the same text at the same moment: one note | pass |
| Search by a word that is only at the end of a long text | pass |
| Search by meaning, with other words | not tested here |
| Correct a short note, and one part of a long note | pass |
| Forget, and it is gone | pass |
| Move to another vault of the account | pass |
| Move to a vault of another account, and back | pass |
| List: the newest first, with the total | pass |
| Protected vault: reading works, and every change is refused | pass |
| Private to one agent: another agent does not see it | pass |
| Bring old memories of OpenBot twice: no second copy | pass |
| Sign-in limited to one vault: the server refuses the others | pass |
| The answer to a save is lost: the same save again makes no second note | pass |
| Without a network, a save fails and says so | pass |
| The sign-in ended: the failure names the command | pass |

## Time in ms, and requests to the server

|  | api (stand-in) |
| --- | --- |
| Save, then find and read it | 329, 13 |
| Save the same text again: one note | 94, 5 |
| Two agents save the same text at the same moment: one note | 49, 7 |
| Search by a word that is only at the end of a long text | 177, 12 |
| Search by meaning, with other words | 152, 15 |
| Correct a short note, and one part of a long note | 254, 14 |
| Forget, and it is gone | 170, 16 |
| Move to another vault of the account | 104, 7 |
| Move to a vault of another account, and back | 187, 12 |
| List: the newest first, with the total | 196, 17 |
| Protected vault: reading works, and every change is refused | 85, 6 |
| Private to one agent: another agent does not see it | 223, 21 |
| Bring old memories of OpenBot twice: no second copy | 54, 10 |
| Sign-in limited to one vault: the server refuses the others | 56, 5 |
| The answer to a save is lost: the same save again makes no second note | 485, 8 |
| Without a network, a save fails and says so | 1041, 10 |
| The sign-in ended: the failure names the command | 43, 3 |

A row has several operations, so compare the columns with each other only.

## Notes

- api (stand-in), "Search by meaning, with other words": not tested here. The stand-in only finds words.

## Runs

- api (stand-in): version 0.4.1, Node v26.13.1, 2026-12-24
