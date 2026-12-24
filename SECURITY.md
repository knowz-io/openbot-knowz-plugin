# Security

Report a problem in private to security@knowz.io. Do not open a public issue for it.

## What the adapter does

- It listens on 127.0.0.1 only. It refuses requests with an unknown host name and requests from web pages.
- Every request needs the key of one agent. The key decides which vaults the request can use, and whether it can write there. The `bank_id` that OpenBot sends only selects between them, and it gives no access. No tool can change a vault or a rule.
- A protected vault is closed for every change by every agent key. The adapter checks the vault in which a note is at that moment, so a vault above it opens no way in.
- `connect` makes a different key for each agent, and limits the tools of an agent to that agent in OpenBot. The key of one agent is refused for another one.
- `connect` starts OpenBot once with a private pipe to change the memory setting, then opens it again in the normal way. No port is opened, and the pipe ends when that OpenBot closes. The keys go through the pipe and are never shown.
- It closes OpenBot only when no program of an agent runs below OpenBot in the list of processes, and OpenBot has written nothing for a minute. It never opens the database of OpenBot.
- When an agent works, `start` and `connect --later` leave one program in the background. It waits for up to two hours, connects the agents and ends. It does not start again at the next login.
- It reads each search result again by its ID and checks its vault and its deletion state before it returns it.
- It stores only a SHA-256 hash of each agent key. A Knowz key stays where the Knowz command line keeps it: the macOS keychain, or the encrypted file of the CLI. `account add` runs that command line with a settings folder of its own, so the account of your other Knowz programs does not change.
- It reads only the sign-ins that you chose for your agents. It shows the names of other Knowz sign-ins on this computer, and reads the key of one only when you choose it.
- It sends a Knowz key only to the address of its own sign-in, over HTTPS, and follows no redirects.
- The log has no memory text, search text or keys.
- Recalled text goes to the agent as data inside JSON, with a note that it is not an instruction. A model can still be misled by text that somebody else can write, so choose with care who can write to a vault that your agents read.

## The settings page

- It opens only with a link from `knowz-openbot settings`. The link works once, for two minutes, and an agent key does not open the page.
- It answers only on 127.0.0.1 and only to its own page, not to other websites or containers. It shows no key.
- The rule that you write for a vault goes to every agent that has the vault. A description from Knowz is only copied when you add a vault. If somebody changes it later in Knowz, your agents do not see that.

## What it cannot do

- **It does not protect against programs that run as you.** An OpenBot agent with shell access can use your keychain, your files, your Knowz sign-ins and the `knowz-openbot` command, as you can. The separation between agents and the protection of a vault hold for the memory tools. In a test, an agent that was refused a change to a protected vault tried the `knowz` command next. The refusal now says not to do that, but only an account without the right to change the vault makes it certain.
- **A Knowz sign-in can reach more than the vaults in the settings.** The adapter limits itself to those. For a harder limit, use a separate Knowz account for agents.
- OpenBot keeps the agent keys in its own settings.
