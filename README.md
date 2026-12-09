# hijackable

## The problem

READMEs tell you to install things by name:

```sh
npx -y <package-name>
```

`npx`, `uvx` and `pip install` fetch whatever is registered under that name and run it. If nobody
has published that name (the author renamed the package, never released it, or typed it wrong), the
name is free. Whoever registers it first gets their code run by everyone who copies that line, and
by every AI agent that installs tools from an awesome-list. No exploit needed: registering the name
is enough.

## How common it is

On 7 Dec 2026, **92 install commands in the biggest AI-agent awesome-lists pointed at a package
name anyone could register**, in 85 repos (58 npm, 34 PyPI). Every one was independently
re-checked. Checked again live on 9 Dec: 89 still do.

The ten awesome-lists with ≥ 5,000 stars for MCP servers, agent skills and Claude Code extensions,
plus the official `modelcontextprotocol/servers` list, link to 6,075 repos. Their READMEs contain
7,123 `npx` / `uvx` / `pip install` commands. The tool flags 147 that name an unregistered,
claimable package. Re-checking every one left the 92 live install instructions; the rest were
"once published" notes, binaries of a package installed earlier in the same README, "don't run
this" warnings and examples.

Results: [census page](https://emadkhan8371.github.io/hijackable/) ·
[`census/results/2026-12-07/`](census/results/2026-12-07/) ·
method fixed in advance in [`PREREG.md`](PREREG.md) · definitions in [`DEFINITIONS.md`](DEFINITIONS.md)

## Check a command before you run it

```console
$ npx hijackable@0.1.1 check 'npx -y cpa-demo-unclaimed'
Findings
   CLAIMABLE  npm:cpa-demo-unclaimed  No npm package named cpa-demo-unclaimed exists,
              and no existing name blocks it: anyone can register it.  (L1)
   UNPINNED   npm:cpa-demo-unclaimed  The npm package cpa-demo-unclaimed is not pinned
              to an exact version: no version is given.  (L1)
```

Audit a whole awesome-list (every linked repo, one hop) or a single repo:

```sh
npx hijackable@0.1.1 punkpeye/awesome-mcp-servers --limit 100
npx hijackable@0.1.1 repo owner/name --fail-on high      # exit 1 in CI on high+ findings
npx hijackable@0.1.1 owner/list --json > report.json     # or --md; --badge grade.svg writes a badge
```

Set `GITHUB_TOKEN` (or `GH_TOKEN`) to enable the archived / gone / identity checks. The tool never
installs or runs anything it reads; it only queries GitHub, npm and PyPI.

### For agents (MCP)

```json
{ "mcpServers": { "hijackable": { "command": "npx", "args": ["-y", "-p", "hijackable@0.1.1", "hijackable-mcp"] } } }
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
| M1 claimable commands (tool) | 147 (2.1%) | 7,123 commands |
| … of which live install instructions (re-check) | **92** in 85 repos | all 147 re-checked |
| M2 unregistered, not claimable (tool) | 38 (0.5%) | 7,123 commands |
| … of which live install instructions (re-check) | 27 in 24 repos | all 38 re-checked |
| M3 not pinned to an exact version | 6,993 (98.2%) | 7,123 commands |
| M4 repos telling you to pipe a script into a shell | 441 (7.4%) | 5,966 repos with a README |
| M5 own package points at a different source repo | 18 (0.7%) | 2,686 own-package commands |

Live re-check, 9 Dec 2026: 89 of the 92 are still open, in 84 repos. The other 3 had been published
by their own maintainer, and none by anyone else. The 27 unregistered are unchanged. The census numbers
above stay as measured on 7 Dec.

Per-list grades, counts and the raw JSON are on the [census page](https://emadkhan8371.github.io/hijackable/).
Repos linked from several lists are counted once.

### How much to trust these numbers

- **Parser.** Scored against 40 labelled READMEs (labelled independently by two AI agents, the
  few disagreements resolved against DEFINITIONS.md), 25 used for development and 15 held out:
  precision and recall 1.000 on both. `pnpm golden:fetch` then
  `pnpm golden` reproduces it from READMEs pinned by commit and hash.
- **Every claimable / unregistered finding was re-checked independently.** The reviewers were AI
  agents (Claude) working without the tool's code: they re-queried the registries with plain `curl`
  and read each README line, and one more agent labelled every item under
  [one written rule](audit/RULE.md) ([briefs](audit/)). In run 1 the registry facts held for 189 of
  192; the misses were PyPI projects with zero releases. A full-index check then found 3 more PyPI
  names that PyPI would refuse as too similar to an existing project. The tool now checks both, and
  run 3 is the published one. A random 100 of the other 9,394 findings: 97 correct, 2 wrong,
  1 disputed. Counts: [`audit.json`](census/results/2026-12-07/audit.json).
- **Preregistered.** Lists, metrics and denominators were committed before the census ran. The
  changes made after run 1 (the fixes above, then runs 2 and 3) are dated in PREREG.md.

## Disclosure

The names of the claimable and unregistered packages, and of the repos whose READMEs contain them,
are withheld from the published data, so this page is not a shopping list. They appear as
`withheld repo #n`. Every count is published. If you maintain an MCP server or skill, run the tool
on your own README: it takes a second.

Nothing in this project registers, reserves or squats any name it finds. If you find one of these
names yourself, don't be stupid: publishing under a name someone else's README points at is
squatting, it breaks npm's and PyPI's rules, and it puts your code on the machine of everyone who
follows that README. Tell the maintainer instead.

## Limitations

- One hop: the README of each repo a list links to. Docs sites, nested READMEs and install
  scripts are not read.
- npm and PyPI only (no Docker, Homebrew, cargo, go). GitHub links only.
- The tool cannot tell a live instruction from a "once published" note or a binary of a package
  installed earlier; that is why the headline is the re-checked count. It flags; you judge.
- npm's punctuation-collision rule is approximated (registry search plus the stripped name).

## Development

Renamed from `copypaste-audit` on 9 Dec 2026. The census ran under that name with the same code;
`copypaste-audit@0.1.0` on npm is that build and is deprecated in favour of `hijackable`.

```sh
pnpm install && pnpm test && pnpm build
pnpm golden:fetch && pnpm golden && pnpm golden:holdout
npx tsx census/run.ts --date YYYY-MM-DD    # then census/publish.ts and site/build.ts
```

MIT licensed.
