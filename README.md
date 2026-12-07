# copypaste-audit

Audits the install commands that awesome-lists tell people (and AI agents) to copy-paste.

`copypaste-audit` follows every GitHub repo an awesome-list links to, reads each README, pulls out
the `npx` / `uvx` / `pip install` / `curl | sh` commands, and checks each one against npm and PyPI:
does the package exist, could anyone register the name, does it point back to the repo, is it
pinned, deprecated, brand new.

**Status:** pre-release. The census of the largest MCP and agent-skill lists is preregistered in
[`PREREG.md`](PREREG.md) and has not been run yet. Definitions: [`DEFINITIONS.md`](DEFINITIONS.md).

```sh
pnpm install && pnpm build
node dist/cli.js check 'npx -y some-package@1.2.3'
node dist/cli.js punkpeye/awesome-mcp-servers --limit 50
```

The tool never installs or runs anything it reads.

MIT licensed.
