# Security

Report a problem in private to security@knowz.io. Do not open a public issue for it.

## What the adapter does

- It listens on 127.0.0.1 only. It refuses requests with an unknown host name and requests from web pages.
- Every memory request needs the key of one agent. The key decides which vaults the request can use, and whether it can write there. The `bank_id` that OpenBot sends only selects between them, and it gives no access. No tool can change a vault or a rule.
- An access to a vault that includes the vaults below it is the same for all of them: an agent that can write there can also change and delete there. A vault below with a setting of its own follows that setting, also when it says no access.
- A protected vault is closed for every change by every agent key, and so are the vaults below it, except those with a setting of their own. The adapter checks the vault in which a note is at that moment, so a vault above it opens no way in.
- `connect` makes a different key for each agent, and limits the tools of an agent to that agent in OpenBot. That limit in OpenBot is the work of OpenBot. The adapter itself refuses the key of one agent for the memory form of another one.
- `connect` starts OpenBot once with a private pipe to change the memory setting, then opens it again in the normal way. No port is opened. The pipe has a name for a moment only, in a folder that only you can open, and it ends when that OpenBot closes. If that OpenBot stays open for an agent that works, only OpenBot itself still holds the pipe. The keys go through the pipe and are never shown.
- It closes your OpenBot only when no program of an agent runs below OpenBot in the list of processes, and OpenBot has written nothing for a minute. The OpenBot that it starts in between closes only when OpenBot says that no agent works in it. If one still works after two minutes, that OpenBot stays open. An OpenBot that never shows its window is closed after a minute. The plugin never opens the database of OpenBot.
- When an agent works, `start` and `connect --later` leave one program in the background. It waits for up to two hours, connects the agents and ends. It does not start again at the next login.
- It reads each search result again by its ID and checks its vault and its deletion state before it returns it.
- It stores only a SHA-256 hash of each agent key. A sign-in that you make here goes to the macOS keychain as `knowz-openbot`, or to a file on a computer without one. That file is encrypted, but its key is made from another file in the same folder, so somebody who copies the whole folder can open it. A sign-in of the Knowz command line stays where it is, and nothing here changes it.
- The keychain gives a key to the program that saved it, and that program is `node`. So every script that runs with the same `node` as you can read it too. The same is true for the Knowz command line, and for its key after you choose **Always Allow**.
- It reads only the sign-ins that you chose for your agents. It shows the names of other Knowz sign-ins on this computer, and reads the key of one only when you choose it.
- It sends a Knowz key only to the address of its own sign-in, over HTTPS, and follows no redirects. Plain HTTP works only for a Knowz server on this computer.
- By MCP, it sends the token of a sign-in only to that MCP server and to the server that gave the token, over HTTPS. The server limits that sign-in to its account and not to some vaults, so only the settings here limit the vaults.
- Memories of an account on this computer are in a file that only your user account can read. It is not encrypted. Forgotten text is overwritten in it. A model server for a search by meaning must be on this computer, and any other address is refused.
- The log has no memory text, search text or keys.
- Recalled text goes to the agent as data inside JSON, with a note that it is not an instruction. A model can still be misled by text that somebody else can write, so choose with care who can write to a vault that your agents read.

## The app from the Marketplace

- OpenBot starts `knowz-openbot marketplace` from npm and gives its four tools to every agent that may use the app. It holds no key and opens no port.
- One tool looks and changes nothing, and one opens the settings page. The other two change something: `knowz_memory_sign_in` adds a Knowz account to this computer, and `knowz_memory_connect` connects all agents. It makes a vault, or gives the agents write access to one that exists.
- The tools say that an agent may use those two only when the user asks, but a model can be misled. So neither step depends on the model of the agent: only you can approve a new sign-in, on the page of Knowz, and a window of macOS shows you the plan before `knowz_memory_connect` changes anything. Without your click on **Go on**, no agent is connected.
- `SETUP.md` tells an agent with a terminal to use the same window, with `start --ask`. An agent that may run commands could still run `start --yes`, as with every other program. OpenBot decides which agents may run commands.
- What limits the harm: no tool returns a memory or a key, or deletes a memory. When the memory is set up, the tools refuse to set it up again. `knowz-openbot disconnect` brings the memory of OpenBot back.
- For a sign-in and to connect, it installs this package with npm, in the same version, for the Node.js that your shell uses. The later steps are those of `knowz-openbot start`.
- After the setup, you can remove the app from OpenBot. The memory does not need it.

## The settings page

- It opens only with a link that works once, for two minutes. `knowz-openbot settings` makes one, and an agent can ask for the page with `knowz_memory_settings`. The page then opens in your browser, and the agent does not get the link. An agent key does not open the page.
- On a Mac where several people are signed in at the same time, another of them could see that link in the list of programs in the moment when the browser opens. The same is true for the link of a sign-in.
- It answers only on 127.0.0.1 and only to its own page, not to other websites or containers. It shows no key.
- It can restart OpenBot, connect agents, begin a sign-in and copy the old memories of OpenBot, each after a click. It shows those memories in the browser, and keeps them in the memory of the program only.
- The rule that you write for a vault goes to every agent that has the vault. A description from Knowz is only copied when you add a vault. If somebody changes it later in Knowz, your agents do not see that.

## What it cannot do

- **It does not protect against programs that run as you.** An OpenBot agent with shell access can use your keychain, your files, your Knowz sign-ins and the `knowz-openbot` command, as you can. The separation between agents and the protection of a vault hold for the memory tools. In a test, an agent that was refused a change to a protected vault tried the `knowz` command next. The refusal now says not to do that, but only an account without the right to change the vault makes it certain.
- **A Knowz sign-in can reach more than the vaults in the settings.** The adapter limits itself to those. For a harder limit, use a separate Knowz account for agents.
- OpenBot keeps the agent keys in its own settings.
