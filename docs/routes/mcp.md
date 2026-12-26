# Knowz by MCP

This way uses the MCP server of Knowz (`https://mcp.knowz.io`) and a sign-in in the browser. It needs no API key. It is for testing: the direct way (`api`) can do more, with fewer requests.

## What works

Save, search by words and by meaning, read, list, correct, and move to another vault of the same account. Saving the same text again gives the same note, also after an answer was lost. A sign-in lasts 90 days at most. The program renews its token in this time. When the sign-in ends, agents hear that the user must run `knowz-openbot account renew`.

[The results](../route-results.md) are from one list of tests for all ways, with a stand-in and with a real server.

## What does not work

| Gap | Why | What would close it in Knowz |
| --- | --- | --- |
| Forget, and move to another account | No tool deletes a note. Both are refused, and nothing is changed | A tool `delete_knowledge` |
| Bring old memories of OpenBot | `create_knowledge` takes no mark that says where a note came from | A field for the path or an own id |
| A save that is safe to repeat | The same tool makes a second note when it is called again. The program does not repeat it, says that the save is not confirmed, and compares titles before the next save | The same field, with one note for each value |
| The day of the last change in a list | `list_matching_items` gives only the day of the first save, and that is the order | `updatedAt` in the answer, and an order by it |
| The reason of a change | `update_knowledge` takes none, so the versions in Knowz do not name the agent | A field for it |
| Only a summary, or only the graph | `create_knowledge` has one switch for both, and none for the search index | The plan with single steps that the direct way sends |
| A summary only for long memories | The same switch, so with the graph every memory gets a summary too | The same plan |
| A search that follows people and places | No tool gives the names that Knowz found in one note | The names in the answer of `get_knowledge_item` |
| Processing of notes that are there already | No tool starts it, and none lists the notes of this program | A tool for it, and the field for the path |
| Vaults that are only for reading | `list_vaults` does not say if the user can write. A save there is refused | A field for the access |
| A sign-in for some vaults only | The page has no choice of vaults. The program gets every vault of the user | The choice that the page of the direct way has |
| The name of the workspace | The sign-in gives only the user and the email, and no email that is not verified | A field for it |
| Titles with some signs | `search_by_title_pattern` gives `[`, `%` and `_` another meaning. The program asks without them and compares the titles itself | A way to write these signs |
| A sign-in that stays | When the user signs out of the Knowz web app, Knowz ends all sign-ins by MCP of this user too. | End them only from a page that lists them |
| The self-hosted edition | Its tools answer in another form, and refuse a save without processing | The same form as the platform. Until then, use the direct way there |

When the person cancels on the page, Knowz sends nothing back. The program then waits until it is stopped, or for 10 minutes. `account remove` deletes the sign-in from this computer only. Knowz has no page that shows or ends one sign-in of this kind.

## Requests

| Operation | Tool calls |
| --- | --- |
| Save | 3, or 4 when the vault has more than 100 notes |
| Save the same text again | 2 |
| Search | 2 for each vault, 2 more for an empty one, and 1 for each find |
| Read | 1 |
| List | 1, and 1 for each note |
| Correct | 5 |
| Move | 3 |

The first call needs 2 requests more for the session. Knowz allows 60, 120 or 300 tool calls a minute for a whole workspace, by its plan, and two searches at a time. The program waits up to 3 seconds when Knowz asks for it. After that the agent hears that a limit is reached.

## Try it

Use a test account. This command opens the browser for the sign-in, and then takes lines such as `save`, `search` and `list`:

```bash
node src/cli.ts try --route mcp
```

It uses a folder that goes away at the end, so your settings, your agents and the keychain stay as they are. The notes stay in Knowz, because nothing can be deleted by MCP. `--mcp-url http://127.0.0.1:18792` takes another server.

For the whole list of tests, make a sign-in in a folder for this only:

```bash
export KNOWZ_OPENBOT_DIR="$(mktemp -d)" KNOWZ_FORCE_FILE_KEYSTORE=1
export KNOWZ_CONFIG_DIR="$KNOWZ_OPENBOT_DIR/knowz"
node src/cli.ts account add --route mcp --mcp-url https://mcp.knowz.io

export KNOWZ_TEST_MCP_URL=https://mcp.knowz.io KNOWZ_TEST_MCP_DIR="$KNOWZ_OPENBOT_DIR"
node --test test/live/mcp.test.ts
```

It makes four vaults with names that start with `openbot-live-`, and about 170 requests. Delete the vaults in the Knowz app after that. A small plan has room for few vaults, and for 60 tool calls a minute. `KNOWZ_TEST_MCP_GAP_MS=1000` leaves a second between two calls. `KNOWZ_TEST_MCP_ACCOUNT` names another account of the folder than `openbot`. With `ROUTE_RESULTS=1`, the results go to `docs/route-results/mcp-live.json`, and `KNOWZ_TEST_SERVER_NAME` says there which server it was.
