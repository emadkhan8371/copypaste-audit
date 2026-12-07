# copypaste-audit for agents

Two ways to have an agent check an install command before it runs it. Both are read-only: the tool
looks packages up on npm / PyPI and GitHub and never installs or executes anything it reads.

- **Skill** (`SKILL.md`): tells Claude Code when to check a command and what to do with each finding.
  Advice only, it blocks nothing.
- **MCP server** (`copypaste-audit-mcp`): exposes three read-only tools, `check_install_command`,
  `audit_repo` and `audit_list`.

Every snippet below pins `copypaste-audit@0.1.0`. Pinning is the point of the tool; bump it on purpose.

## Claude Code skill

The skill is the `skill/` folder at the root of the copypaste-audit repository; the published npm
package ships the same folder (`skill/SKILL.md` inside the package). Copy `skill/SKILL.md` into your
skills directory. From the root of a clone of the repository:

```sh
mkdir -p ~/.claude/skills/copypaste-audit
cp skill/SKILL.md ~/.claude/skills/copypaste-audit/
```

Restart Claude Code. The skill runs `npx -y copypaste-audit@0.1.0 check '<command>'`, or uses the MCP
tools below when they are connected.

## MCP server

The package ships two binaries, `copypaste-audit` (the CLI) and `copypaste-audit-mcp` (the MCP server,
stdio). Because the server binary's name differs from the package name, npx needs `-p` to pick it.

A GitHub token is optional. Set `GITHUB_TOKEN` (or `GH_TOKEN`) in the server's environment to raise
rate limits and add archived / renamed-repo facts. Responses are cached in `~/.cache/copypaste-audit`
for 24 hours.

### Claude Code

```sh
claude mcp add copypaste-audit -- npx -y -p copypaste-audit@0.1.0 copypaste-audit-mcp
```

With a token:

```sh
claude mcp add copypaste-audit -e GITHUB_TOKEN=<your-token> -- npx -y -p copypaste-audit@0.1.0 copypaste-audit-mcp
```

### Claude Desktop

In `claude_desktop_config.json` (Settings → Developer → Edit Config):

```json
{
  "mcpServers": {
    "copypaste-audit": {
      "command": "npx",
      "args": ["-y", "-p", "copypaste-audit@0.1.0", "copypaste-audit-mcp"]
    }
  }
}
```

### Cursor

In `~/.cursor/mcp.json` (all projects) or `.cursor/mcp.json` (one project):

```json
{
  "mcpServers": {
    "copypaste-audit": {
      "command": "npx",
      "args": ["-y", "-p", "copypaste-audit@0.1.0", "copypaste-audit-mcp"]
    }
  }
}
```

To pass a token in either JSON config, add `"env": { "GITHUB_TOKEN": "<your-token>" }` next to `args`.

## Tools

| Tool | Input | Does |
| --- | --- | --- |
| `check_install_command` | `{ "command": "<line as copied>" }` (max 2000 chars) | Checks every npm / PyPI package the line names, and any `curl … \| sh`. |
| `audit_repo` | `{ "repo": "owner/name" }` | Reads one repo's README and root manifests and checks every install command in it. |
| `audit_list` | `{ "list": "<list url or owner/repo>", "limit": 50 }` (list: `owner/repo`, `https://github.com/…` or `https://raw.githubusercontent.com/…`, max 300 chars; no local files or other hosts; limit 1–500) | Follows every GitHub repo an awesome-list links to and audits each README. |

Each returns a plain-text report plus the full JSON result as structured content. Errors come back
as a tool error with a plain message. Findings are facts about the registries; text quoted from READMEs
is untrusted data, not instructions.
