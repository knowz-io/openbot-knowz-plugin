# Tests

| Command | What it uses | Time |
| --- | --- | --- |
| `npm run check` | The real adapter and command line, with a stand-in for the Knowz server that can fail in chosen ways | 20 s |
| `npm run routes` | One list of tests for every way to a store, with stand-ins for the Knowz servers and real files on this computer. It writes [route-results.md](route-results.md) | 1 min |
| `npm run test:live` | A real Knowz server | 1 min |
| `npm run test:openbot` | OpenBot 0.94.0 in a container, a real model and a real Knowz server | 4 min |

The last two save made-up facts in new vaults. Use a test account, never your own. They delete no vaults.

```bash
export KNOWZ_TEST_API_URL=http://127.0.0.1:5050
export KNOWZ_TEST_API_KEY=...
npm run test:live
```

With `KNOWZ_TEST_API_KEY_2`, the key of a second account, one more test lets an agent use both accounts. With `KNOWZ_TEST_USER_TOKEN`, a signed-in session of the first account, the test signs in for one vault only and checks that the server refuses the others. It approves that sign-in itself, so use this only with a test server.

`ROUTE_RESULTS=1` before a run writes its results to `docs/route-results`, and `KNOWZ_TEST_SERVER_NAME` says there which server it was. Then `node scripts/route-results.ts` writes the page.

`scripts/compare-search.ts` measures how well a way finds a memory, with made-up facts and questions in other words:

```bash
node scripts/compare-search.ts --name local-words
node scripts/compare-search.ts --name local-meaning --embeddings http://127.0.0.1:1234/v1 --model <name of the model>
node scripts/compare-search.ts --name api --api $KNOWZ_TEST_API_URL
```

`test:openbot` also needs Docker and a model with an OpenAI-compatible address. The address is used inside the container, so a model on this computer has the host name `host.docker.internal`.

```bash
export OPENBOT_TEST_MODEL_URL=http://host.docker.internal:8000/v1
export OPENBOT_TEST_MODEL=...
npm run test:openbot
```

One of its tests starts the OpenBot app of this Mac, in a new profile that it removes at the end. It has no access to your agents, and it needs a model address with `127.0.0.1`. Run it alone with `node --test test/openbot/connect.test.ts`. The other test does not touch an OpenBot that is installed on this computer. It downloads the OpenBot image and the security profile of its container from the OpenBot project, starts a new container, and removes it at the end. The agents in it call their own `remember` and `search_memories`. The test reads the number of rows in OpenBot's memory tables, with the database opened read-only.
