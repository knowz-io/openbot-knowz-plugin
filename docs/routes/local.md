# Memories in a file on this computer

An account of this kind has no sign-in, no server and no network. Its vaults are in one file, and agents use them with the same tools and rules as Knowz vaults.

```bash
knowz-openbot account add --route local
knowz-openbot vault add home --account local --create "Home" --save "Preferences and shopping"
knowz-openbot agent set Shopper --also home
```

For a setup without any Knowz account, run `knowz-openbot start --account local` after the first line.

## What works, and what does not

| | |
| --- | --- |
| **Works** | Save, search, read, correct, forget, list and move. Vaults, rules, protected vaults, and vaults that only one agent sees. Bringing the old memories of OpenBot. All of it without a network. |
| **Search by words** | The usual way. The more words of a question a note has, the earlier it comes, and a rare word counts more than "the". Accents and capital letters do not matter, and English endings hardly do ("leaves" and "leave"). A note with other words is not found, and the agent hears that. Chinese, Japanese and Thai are written without spaces, so there only a whole run of characters is found. |
| **Search by meaning** | Only with a model server of your own, see below. |
| **Does not work** | Vaults below other vaults, older versions of a note, other computers and your phone, and everything that Knowz makes from notes, such as summaries, the graph and research. |

## The file

It is `~/.knowz/openbot-memory/local/local.db`, a SQLite database. A second account has `local-2.db`. Only your user account can read it. It is not encrypted, so FileVault is a good idea.

- `account remove` and `uninstall` leave the file and print where it is. The next `account add --route local` opens it again.
- **Forgotten is gone.** The text of a deleted memory, or the old text of a corrected one, is overwritten in the file. In a large file, the first letters of one of its words can stay in the word index. Backups and disk snapshots keep what they have.
- A damaged file, a missing file or a full disk is reported. The program never begins with an empty file in its place. `knowz-openbot doctor` reads the whole file and says if it is damaged.

**Nobody makes a backup.** While the program runs, the newest memories can be in a second file, so do not copy only `local.db`. This makes a complete copy at any time:

```bash
(umask 077; sqlite3 ~/.knowz/openbot-memory/local/local.db ".backup 'openbot-memories.db'")
```

To put a copy back: `knowz-openbot service uninstall`, delete `local.db` and the files `local.db-wal` and `local.db-shm` if they are there, copy the backup to `local.db`, then `knowz-openbot service install`.

## Hybrid: this computer and Knowz side by side

One agent can have vaults on this computer and vaults in Knowz. Each vault is in exactly one place, so there is no copy, no sync and no queue. Give each vault a rule that says what belongs in it, for example "Private things that must not leave this computer".

- A search asks both and says which vault each memory comes from. Without a network, the vaults on this computer still answer, and the agent hears which ones did not.
- "Move this memory to the vault acme" moves one memory. It is saved in the new place first, read back, and only then deleted in the old one. It gets a new ID. If the new place does not answer, nothing changes.
- What an agent finds goes to the model that runs the agent. With a model in the cloud, that text leaves the computer, also from a vault that is only here.

## Search by meaning with your own model server

LM Studio, Ollama, oMLX and llama.cpp can run a model for embeddings and have the address that this needs. Load such a model there, then:

```bash
knowz-openbot account set local --embeddings http://127.0.0.1:1234/v1 --model <name of the model>
knowz-openbot account set local     # back to words only
```

- Tried with llama.cpp: `llama-server -m <model>.gguf --embeddings --pooling last --host 127.0.0.1 --port 1234`. The right `--pooling` is in the description of the model.
- The address must be on this computer. Any other one is refused, and redirects and proxies are not followed.
- A save never waits for the model. The first search after it does the missing work, for at most 8 seconds. The rest goes on in the background, and until it is done, the agent hears that something can be missing.
- When the server does not answer, a search gives the matches by words and says so. Nothing is lost.
- Another model begins again with all notes. The numbers of two models are never compared.
- The program sends the plain text. Some models find more with a prefix such as `search_query:`, and it does not add one.

## Measured

An M5 Ultra with 30 cores that was busy with other work (load 40 to 80), 5,050 short notes in one vault, median of 15 to 100 calls inside the program:

| | Node.js 26.13.1 | Node.js 22.23.2 |
| --- | --- | --- |
| Save | under 3 ms | under 3 ms |
| Search by words, a question | 10 to 29 ms | 33 ms |
| Search by meaning, 768 numbers for each note | 56 to 215 ms | 334 ms |
| Correct or forget | 15 to 41 ms | 24 to 33 ms |
| Size of the file, with vectors | 25 MB | 25 MB |

The time of the model comes on top. These numbers used a stand-in that answers at once.

With a real model, Qwen3-Embedding-4B in llama-server on the same Mac, the whole test list passes. In a comparison with 30 made-up facts and questions in other words, the right fact came first for 29 of them. By words alone it was 2. See [route-results.md](../route-results.md).

## Try it, away from your own setup

```bash
export KNOWZ_CONFIG_DIR=$(mktemp -d) KNOWZ_FORCE_FILE_KEYSTORE=1
knowz-openbot account add --route local
knowz-openbot start --manual --account local --port 8799
knowz-openbot agent add tester --print-key
knowz-openbot serve &
knowz-openbot doctor
kill %1; rm -r "$KNOWZ_CONFIG_DIR"
```

In a trial, do not run `start` without `--manual`, `connect`, `service`, `skill` or `uninstall`. They change the real program and OpenBot.

The test list with a real model: `KNOWZ_TEST_EMBEDDINGS_URL=http://127.0.0.1:1234/v1 KNOWZ_TEST_EMBEDDINGS_MODEL=<name> node --test test/matrix-local.test.ts`. It uses throwaway files. Add `ROUTE_RESULTS=1` to write the results down.

## All of Knowz on your own computer

For the graph, a language model and research without the cloud, run the Portable edition of Knowz on this computer and use the direct way: `knowz-openbot account add --api-url http://127.0.0.1:<port>`. This was not tried with this program.
