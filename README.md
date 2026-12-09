# hijackable

**Find the install commands anyone could hijack to put malware, or just the wrong package, on your
machine. Before you run them.**

<p align="center"><img src="docs/demo.svg" width="790" alt="hijackable check flags `npx -y cpa-demo-unclaimed` as CLAIMABLE: no npm package by that name exists, and anyone can register it"></p>

## How it goes wrong

You're wiring up an AI agent. A popular awesome-list points you to an MCP server, and its README
says:

```sh
npx -y <package-name>
```

You paste it. Or your agent does, because it installs tools from lists on its own.

But the author never published `<package-name>`. Maybe they renamed the package, never got round to
the release, or made a typo. Now suppose someone else noticed first and published a package under
that exact name. No exploit, just a few minutes on npm. `npx` fetches their code and runs it with
your permissions: your files, your environment variables, your tokens.

That package could be malware: a credential stealer, a backdoor, a crypto miner. Or it could be
someone else's unrelated project that happened to take the name, and now you're running code you
never meant to install. Either way, you didn't choose it, and nothing warned you.

Nothing in that chain is a bug. The README, the list, npm and `npx` all do their jobs. A package name
in a README is a promise that nobody checks.

```mermaid
flowchart LR
    A["awesome-list"] --> B["README says<br/>npx -y name"]
    B --> C{"is 'name' on npm?"}
    C -- "yes, the author's" --> D["the author's code runs"]
    C -- "no, nobody owns it" --> E["anyone can publish 'name'"]
    E --> F["malware, or the wrong package,<br/>runs for everyone (and every agent)<br/>that copies the line"]
```

## We measured it

We took the ten awesome-lists with ≥ 5,000 stars for MCP servers, agent skills and Claude Code
extensions, plus the official `modelcontextprotocol/servers` list. We followed all 6,075 repos they
link to and checked every `npx` / `uvx` / `pip install` command in those READMEs (7,123 of them)
against npm and PyPI.

| Number | What it means |
| --- | --- |
| **92** | install commands pointed at a package name anyone could register, in 85 repos (58 npm, 34 PyPI) |
| **89** | still did two days later (live re-check, 9 Dec 2026). The other 3 were published by their own maintainer |
| **98%** | of all 7,123 commands are not pinned to a version, so whatever is published next is what runs |
| **441** | repos tell you to pipe a downloaded script straight into your shell |

The tool flagged 147 commands as claimable. We re-checked every one of them and kept only live
install instructions; the other 55 were "once published" notes, binaries of a package installed
earlier in the same README, "don't run this" warnings and examples.

Full results: [census page](https://emadkhan8371.github.io/hijackable/) ·
[raw JSON](census/results/2026-12-07/) · [method, fixed in advance](PREREG.md) ·
[definitions](DEFINITIONS.md)

## Why you can trust the numbers

- **We fixed the method before we looked.** The lists, metrics and denominators were committed
  ([`8b4aeb1`](https://github.com/emadkhan8371/hijackable/commit/8b4aeb1)) before the census ran.
  Everything we changed afterwards (two fixes, then runs 2 and 3) is dated in PREREG.md, and the
  published numbers are run 3's.
- **Every claimable and unregistered finding was re-checked independently.** The reviewers were AI
  agents (Claude) working without the tool's code: they re-queried the registries with plain `curl`
  and read each README line, and one more agent labelled every item under
  [one written rule](audit/RULE.md) ([briefs](audit/)). In run 1 the registry facts held for 189 of
  192; the misses were PyPI projects with zero releases. A full-index check then found 3 more PyPI
  names that PyPI would refuse as too similar to an existing project. The tool now checks both. A
  random 100 of the other 9,394 findings: 97 correct, 2 wrong, 1 disputed
  ([`audit.json`](census/results/2026-12-07/audit.json)).
- **The parser was tested on READMEs it had never seen.** 40 labelled READMEs (labelled
  independently by two AI agents, disagreements resolved against DEFINITIONS.md), 25 for
  development and 15 held out: precision and recall 1.000 on both. `pnpm golden:fetch` then
  `pnpm golden` reproduces it from READMEs pinned by commit and hash.
- **Unknown is never a finding.** A registry or network error is reported as "not checked", never
  as clean and never as claimable.

## Use it

Check one command before you run it (that's the demo above):

```sh
npx hijackable@0.1.1 check 'npx -y some-package'
```

Audit a single repo, or a whole awesome-list (every repo it links to, one hop):

```sh
npx hijackable@0.1.1 repo owner/name --fail-on high      # exit 1 in CI on high+ findings
npx hijackable@0.1.1 punkpeye/awesome-mcp-servers --limit 100
npx hijackable@0.1.1 owner/list --json > report.json     # or --md; --badge grade.svg writes a badge
```

Give it to your agent (MCP), so it checks before it installs:

```json
{
  "mcpServers": {
    "hijackable": { "command": "npx", "args": ["-y", "-p", "hijackable@0.1.1", "hijackable-mcp"] }
  }
}
```

Tools: `check_install_command`, `audit_repo`, `audit_list` (read-only). There's also a Claude skill
that tells the agent to check first, in [`skill/`](skill/).

Set `GITHUB_TOKEN` (or `GH_TOKEN`) to turn on the archived / gone / identity checks. hijackable never
installs or runs anything it reads; it only asks GitHub, npm and PyPI questions.

## What it checks

| Code | Meaning |
| --- | --- |
| `CLAIMABLE` | The package does not exist and nothing blocks the name (npm: unowned scope, no punctuation-equal name; PyPI: no project, not stdlib). Anyone can publish it. |
| `UNREGISTERED` | The package does not exist, but a stranger cannot claim the name (owned scope, colliding name). The instruction is still broken. |
| `IDENTITY_MISMATCH` | The repo's own package points at a different source repo on the registry. |
| `PIPE_TO_SHELL` | `curl … \| sh` style; flagged mutable unless pinned to a commit or version. |
| `UNPINNED`, `NO_PROVENANCE`, `NO_SOURCE_LINK`, `NEW_PACKAGE`, `DEPRECATED`, `REPO_ARCHIVED`, `REPO_GONE` | See [`DEFINITIONS.md`](DEFINITIONS.md) D9. |

## The full census, 7 Dec 2026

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

## Disclosure

The names of the claimable and unregistered packages, and of the repos whose READMEs contain them,
are withheld from the published data, so this page is not a shopping list. They appear as
`withheld repo #n`. Every count is published.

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

## Do one thing today

- **Maintain an MCP server or skill?** Run `npx hijackable@0.1.1 repo you/your-repo`. It takes
  seconds and tells you if your README points at a name you don't own.
- **Run an awesome-list?** `npx hijackable@0.1.1 you/your-list --badge grade.svg` grades every repo
  you link to. Put the badge on your list.
- **Building agents?** Add the MCP server above, or the Claude skill, so your agent checks before it
  installs.
- **Found a hijackable name?** Tell the maintainer. Don't register it.

## Development

Renamed from `copypaste-audit` on 9 Dec 2026. The census ran under that name with the same code;
`copypaste-audit@0.1.0` on npm is that build and is deprecated in favour of `hijackable`.

```sh
pnpm install && pnpm test && pnpm build
pnpm golden:fetch && pnpm golden && pnpm golden:holdout
npx tsx census/run.ts --date YYYY-MM-DD    # then census/publish.ts and site/build.ts
```

MIT licensed.
