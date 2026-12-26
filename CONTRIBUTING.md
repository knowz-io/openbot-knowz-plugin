# Contributing

Ideas, questions and bug reports are welcome as an [issue](https://github.com/knowz-io/openbot-knowz-plugin/issues). For a problem with security, write to security@knowz.io instead.

For a bug, add your versions of OpenBot, Node.js and this plugin, and the output of `knowz-openbot doctor`. Look at it first: it can have the names of your agents and vaults.

To change the code:

1. For more than a small fix, open an issue first, so that nobody works for nothing.
2. `npm ci`, and then `npm run check`. It needs no account, no OpenBot and no Mac.
3. Add a test that fails without your change. The tests use made-up names, accounts and memories. Keep it that way, also in pictures.
4. If the guides change, edit `docs/guides/source` and run `npm run guides`.

[docs/testing.md](docs/testing.md) has the tests with a real OpenBot, a real model or a real Knowz account.

Your change is under the [MIT license](LICENSE) of this repository.
