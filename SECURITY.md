# Security

Report a problem in private to security@knowz.io. Do not open a public issue for it.

## What the adapter does

- It listens on 127.0.0.1 only. It refuses requests with an unknown host name and requests from web pages.
- Every request needs the key of one agent. The key decides which vaults the request can use. The `bank_id` that OpenBot sends only selects between them, and it gives no access.
- The first automatic `bank_id` that arrives with a key stays with that key. When the same key is used in a second OpenBot agent, that agent is refused, so that two private memories do not mix. The key of `connect` is made for all agents, so it has one memory for all of them and no such limit.
- `connect` starts OpenBot once with a private pipe to change the memory setting, then opens it again in the normal way. No port is opened, and the pipe ends when that OpenBot closes. The key goes through the pipe and is never shown.
- It reads each search result again by its ID and checks its vault and its deletion state before it returns it.
- It stores only a SHA-256 hash of each agent key. The Knowz key stays where the Knowz command line keeps it: the macOS keychain, or the encrypted file of the CLI.
- It sends the Knowz key only to the address of your Knowz profile, over HTTPS, and follows no redirects.
- The log has no memory text, search text or keys.
- Recalled text goes to the agent as data inside JSON, with a note that it is not an instruction. A model can still be misled by text that somebody else can write, so share vaults with care.

## What it cannot do

- **It does not protect against programs that run as you.** An OpenBot agent with shell access can use your keychain, your files and your Knowz sign-in, as you can. The separation between agents holds for the memory tools.
- **Your Knowz sign-in reaches more than the agent vaults.** The adapter limits itself to the vaults in its settings. For a harder limit, use a separate Knowz account for agents.
- **It cannot see which agent uses the `/tools` server.** OpenBot does not send that. Limit the server to one agent in OpenBot, as the README says.
- OpenBot keeps the agent key in its own settings.
