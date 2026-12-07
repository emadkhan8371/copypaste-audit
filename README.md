# copypaste-audit

**95 install commands in the biggest AI-agent awesome-lists tell you to run a package name that
does not exist, and that anyone could register today.** Hand-verified, 7 Dec 2026.

The ten awesome-lists with ≥ 5,000 stars for MCP servers, agent skills and Claude Code
extensions, plus the official `modelcontextprotocol/servers` list, link to 6,075 repos. Their READMEs contain 7,123 `npx` / `uvx` / `pip install` commands. The tool flags
151 that name an unregistered, claimable package. Hand-checking every one of them left **95 live
install instructions in 88 repos** (58 npm, 37 PyPI). The rest were "once published" notes,
binaries of a package installed earlier in the same README, "don't run this" warnings and
examples. Whoever registers one of those 95 names first gets their code run by everyone who
follows the README, and by every agent that installs MCP servers from a list.

Results: [census page](https://emadkhan8371.github.io/copypaste-audit/) ·
[`census/results/2026-12-07/`](census/results/2026-12-07/) ·
method fixed in advance in [`PREREG.md`](PREREG.md) · definitions in [`DEFINITIONS.md`](DEFINITIONS.md)

## Check a command before you run it

```console
$ npx copypaste-audit@0.1.0 check 'npx -y cpa-demo-unclaimed'
Findings
   CLAIMABLE  npm:cpa-demo-unclaimed  No npm package named cpa-demo-unclaimed exists,
              and no existing name blocks it: anyone can register it.  (L1)
   UNPINNED   npm:cpa-demo-unclaimed  The npm package cpa-demo-unclaimed is not pinned
              to an exact version: no version is given.  (L1)
```

Audit a whole awesome-list (every linked repo, one hop) or a single repo:

```sh
npx copypaste-audit@0.1.0 punkpeye/awesome-mcp-servers --limit 100
npx copypaste-audit@0.1.0 repo owner/name --fail-on high      # exit 1 in CI on high+ findings
npx copypaste-audit@0.1.0 owner/list --json > report.json     # or --md; --badge grade.svg writes a badge
```

Set `GITHUB_TOKEN` (or `GH_TOKEN`) to enable the archived / gone / identity checks. The tool never
installs or runs anything it reads; it only queries GitHub, npm and PyPI.

### For agents (MCP)

```json
{ "mcpServers": { "copypaste-audit": { "command": "npx", "args": ["-y", "-p", "copypaste-audit@0.1.0", "copypaste-audit-mcp"] } } }
```

Tools: `check_install_command`, `audit_repo`, `audit_list` (read-only). A Claude skill that tells
the agent to check before it installs is in [`skill/`](skill/).

## What it checks

| Code | Meaning |
| --- | --- |
| `CLAIMABLE` | The package does not exist and nothing blocks the name (npm: unowned scope, no punctuation-equal name; PyPI: no project, not stdlib). Anyone can publish it. |
| `UNREGISTERED` | The package does not exist, but a stranger cannot claim the name (owned scope, colliding name). The instruction is still broken. |
| `IDENTITY_MISMATCH` | The repo's own package points at a different source repo on the registry. |
| `PIPE_TO_SHELL` | `curl … \| sh` style; flagged mutable unless pinned to a commit or version. |
| `UNPINNED`, `NO_PROVENANCE`, `NO_SOURCE_LINK`, `NEW_PACKAGE`, `DEPRECATED`, `REPO_ARCHIVED`, `REPO_GONE` | See [`DEFINITIONS.md`](DEFINITIONS.md) D9. |

Unknown never produces a finding: a registry or network error is reported as "not checked", never
as clean and never as claimable.

## The census, 7 Dec 2026

| Metric (PREREG) | Result | n |
| --- | --- | --- |
| M1 claimable commands (tool) | 151 (2.1%) | 7,123 commands |
| … of which live install instructions (hand audit) | **95** in 88 repos | 151 checked by hand |
| M2 unregistered, not claimable (tool) | 34 (0.5%) | 7,123 commands |
| … of which live install instructions (hand audit) | 24 in 21 repos | 34 checked by hand |
| M3 not pinned to an exact version | 6,993 (98.2%) | 7,123 commands |
| M4 repos telling you to pipe a script into a shell | 441 (7.4%) | 5,966 repos with a README |
| M5 own package points at a different source repo | 18 (0.7%) | 2,686 own-package commands |

Per-list grades, counts and the raw JSON are on the [census page](https://emadkhan8371.github.io/copypaste-audit/).
Repos linked from several lists are counted once.

### How much to trust these numbers

- **Parser.** Scored against 40 hand-labelled READMEs (two independent labellers), 25 used for
  development and 15 held out: precision and recall 1.000 on both. `pnpm golden:fetch` then
  `pnpm golden` reproduces it from READMEs pinned by commit and hash.
- **Every claimable / unregistered finding was checked by hand** (registries re-queried with plain
  `curl`, README line read and labelled under [one written rule](audit/RULE.md)). Registry facts:
  189 of 192 held in run 1; the 3 misses were PyPI projects with zero releases, which the tool now
  checks. A random 100 of the other 9,394 findings: 97 correct, 2 wrong, 1 disputed. Counts:
  [`audit.json`](census/results/2026-12-07/audit.json).
- **Preregistered.** Lists, metrics and denominators were committed before the census ran. One
  dated change after run 1 (the two fixes above, then run 2) is recorded in PREREG.md.

## Disclosure

The names of the claimable and unregistered packages, and of the repos whose READMEs contain them,
are withheld from the published data until the disclosure date, so maintainers can fix their
READMEs first. They appear as `withheld repo #n`. Every count is published now. If you maintain an
MCP server or skill, run the tool on your own README: it takes a second.

Nothing in this project registers, reserves or squats any name it finds.

## Limitations

- One hop: the README of each repo a list links to. Docs sites, nested READMEs and install
  scripts are not read.
- npm and PyPI only (no Docker, Homebrew, cargo, go). GitHub links only.
- The tool cannot tell a live instruction from a "once published" note or a binary of a package
  installed earlier; that is why the headline is the hand-audited count. It flags; you judge.
- npm's punctuation-collision rule is approximated (registry search plus the stripped name).

## Development

```sh
pnpm install && pnpm test && pnpm build
pnpm golden:fetch && pnpm golden && pnpm golden:holdout
npx tsx census/run.ts --date YYYY-MM-DD    # then census/publish.ts and site/build.ts
```

MIT licensed.
