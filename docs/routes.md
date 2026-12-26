# Where the memories are

Each account on this computer has one way to its memories. An agent can use vaults of several accounts at the same time, so the ways work together.

| | Knowz account (`api`) | Knowz account by MCP (`mcp`) | This computer only (`local`) |
| --- | --- | --- | --- |
| Needs | A sign-in in the browser | A sign-in in the browser | Nothing |
| Memories are | In your Knowz vaults | In your Knowz vaults | In a file on this computer |
| Save, search, correct, list | Yes | Yes | Yes |
| Search by meaning | Yes | Yes | With a model server of your own, else by words |
| Entity extraction with the graph, and summaries | You choose each one, and the shortest length for a summary | Both or none | No |
| Search follows the people and places in the best match | Yes, with the graph | No | No |
| Forget a memory | Yes | No | Yes |
| Bring old memories of OpenBot | Yes | No | Yes |
| You choose the vaults at the sign-in | Yes | No | |
| Other programs with Knowz see the memories | Yes | Yes | No |

`api` is the usual one. `mcp` is there to compare the two, and it needs no key that lasts. Details: [mcp](routes/mcp.md), [local](routes/local.md). What the tests found: [route-results.md](route-results.md).

**All of Knowz on your own computer.** The `local` way is a small store. If you want the search, the graph and the language model of Knowz without the cloud, run the Portable edition of Knowz on your computer. It has the same interface as the cloud, so the `api` way works with it: `knowz-openbot account add --api-url http://127.0.0.1:<port>`.

**Both together.** Give an agent a vault on this computer and a vault in Knowz. Each vault has one place, and nothing is copied between them by itself. An agent can move a memory from one to the other, and then it is only in the new place.

```bash
knowz-openbot account add --route local
knowz-openbot vault add home --account local --create "Home" --save "Facts about the house and the family"
knowz-openbot agent set "Chief of Staff" --also home
```

## Try it by hand

`knowz-openbot try` saves and searches as an agent would, without OpenBot. It leaves your settings, agents and vaults alone, and at the end it deletes the memories that you saved. In a Knowz account, the empty vault "OpenBot try-out" stays for the next time. By MCP it cannot delete anything, so there it names the vault for you.

```bash
knowz-openbot try --route local
```

In a checkout of this repository, `node src/cli.ts try --route local` does the same. Use `api` or `mcp` in place of `local` for a Knowz account. The browser then opens for the sign-in.

Do the same steps for each way, so that you can compare them:

1. `save Marisol cannot eat cashews: they close up her throat.`
2. `save The harbor ferry leaves at a quarter past nine.`
3. `search which food allergies matter for dinner guests?` The first memory should come, although no word is the same. On this computer that needs a model, with `--embeddings <address> --model <name>`. Without one, nothing is found, and the answer says why.
4. `search ferry`
5. `correct 2 The harbor ferry leaves at half past nine.` Then search again. The new time should come.
6. `forget 1` Then search again. It should be gone.
7. `add local`, or `add api`, for a second place. Then `move 2 <vault>` with the name that it shows, and `search ferry`.
8. `end`

With `--log <file>`, one line with the times, the failures and your remark goes to the file. It has no text of a memory.
