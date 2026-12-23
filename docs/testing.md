# Tests

| Command | What it uses | Time |
| --- | --- | --- |
| `npm run check` | The real adapter and command line, with a stand-in for the Knowz server that can fail in chosen ways | 20 s |
| `npm run test:live` | A real Knowz server | 15 s |
| `npm run test:openbot` | OpenBot 0.94.0 in a container, a real model and a real Knowz server | 4 min |

The last two save made-up facts in new vaults. Use a test account, never your own. They delete no vaults.

```bash
export KNOWZ_TEST_API_URL=http://127.0.0.1:5050
export KNOWZ_TEST_API_KEY=...
npm run test:live
```

With `KNOWZ_TEST_API_KEY_2`, the key of a second account, one more test lets an agent use both accounts.

`test:openbot` also needs Docker and a model with an OpenAI-compatible address. The address is used inside the container, so a model on this computer has the host name `host.docker.internal`.

```bash
export OPENBOT_TEST_MODEL_URL=http://host.docker.internal:8000/v1
export OPENBOT_TEST_MODEL=...
npm run test:openbot
```

One of its tests starts the OpenBot app of this Mac, in a new profile that it removes at the end. It has no access to your agents, and it needs a model address with `127.0.0.1`. Run it alone with `node --test test/openbot/connect.test.ts`. The other test does not touch an OpenBot that is installed on this computer. It downloads the OpenBot image and the security profile of its container from the OpenBot project, starts a new container, and removes it at the end. The agents in it call their own `remember` and `search_memories`. The test reads the number of rows in OpenBot's memory tables, with the database opened read-only.
