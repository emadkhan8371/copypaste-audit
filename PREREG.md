# Preregistration: copypaste-audit census v1

Status: **FINAL** (7 Dec 2026), committed and pushed before the first census run. Any later change
gets a dated note under "Changes after finalising", and the README says so.

## What is measured

For each list below, every GitHub repo it links to (one hop), each repo's README, and every
install command in it, as defined in `DEFINITIONS.md` at the commit that finalises this file.
Each command is checked against npm or PyPI on the census date.

We publish whatever comes out, including a result that turns out boring.

## Lists (selection rule fixed before looking at any results)

Rule: on 7 Dec 2026, the GitHub repos with ≥ 5,000 stars that are English-language curated
lists whose entries are MCP servers, agent skills or Claude Code extensions (client/app lists
excluded), plus the official `modelcontextprotocol/servers` README as the reference list.
Found with `gh search repos` for "awesome mcp servers", "awesome claude skills",
"awesome claude code", "awesome agent skills", "awesome mcp", sorted by stars.

| Slug | List | Stars on 7 Dec |
| --- | --- | --- |
| punkpeye-mcp | punkpeye/awesome-mcp-servers | 98,914 |
| composio-skills | ComposioHQ/awesome-claude-skills | 81,196 |
| awesome-claude-code | hesreallyhim/awesome-claude-code | 59,570 |
| voltagent-skills | VoltAgent/awesome-agent-skills | 37,891 |
| voltagent-subagents | VoltAgent/awesome-claude-code-subagents | 26,989 |
| travisvn-skills | travisvn/awesome-claude-skills | 16,029 |
| behisecc-skills | BehiSecc/awesome-claude-skills | 10,538 |
| heilcheng-skills | heilcheng/awesome-agent-skills | 6,472 |
| appcypher-mcp | appcypher/awesome-mcp-servers | 5,854 |
| libukai-skills | libukai/awesome-agent-skills | 5,238 |
| official-mcp | modelcontextprotocol/servers | (reference) |

Excluded by the rule: yzfly/Awesome-MCP-ZH (not English), punkpeye/awesome-mcp-clients
(clients), wong2/awesome-mcp-servers (4,421 stars).

## Data seen before finalising

Stated so the reader can judge what this preregistration could have been tuned to:

1. **Design spike (7 Dec).** 150 random repos linked from `punkpeye/awesome-mcp-servers`, read with a
   crude regex. It shaped the design (audit one hop into each repo's README; give each command a
   role; "claimable" as the likely headline) and supplied the pool for the labelled test set.
2. **Test set (7 Dec).** 40 READMEs from that pool, labelled by two independent labellers (100%
   agreement), split 25 dev / 15 held out. The parser was built against the dev set only; the
   held-out set was scored after each build and never shown to the builders.
3. **Pilot (7 Dec).** The tool on the first 150 repos of `punkpeye/awesome-mcp-servers`, before and
   after the repair pass. Every CLAIMABLE / UNREGISTERED result was checked by hand. One rule came
   from it: scoped placeholder names such as `@some/mcp-server` are placeholders (DEFINITIONS D3).
   The rest of the repair pass came from independent verification on synthetic inputs.

No other list was audited before finalising. The list selection rule and every metric below were
written before the pilot.

## Metrics and denominators

Unit definitions are DEFINITIONS.md D4 (command = unique package per README) and D5.
"Repos with commands" = repos whose README has ≥ 1 registry command.

| ID | Metric | Numerator | Denominator |
| --- | --- | --- | --- |
| M1 | Claimable commands | commands with `CLAIMABLE` | all registry commands |
| M1b | Repos telling readers to run a claimable name | repos with ≥ 1 `CLAIMABLE` | repos with commands |
| M1c | Unique claimable package names | distinct `(ecosystem, name)` with `CLAIMABLE` | — |
| M2 | Unregistered, not claimable | commands with `UNREGISTERED` | all registry commands |
| M3 | Unpinned | commands with `UNPINNED` | all registry commands |
| M4 | Pipe-to-shell | repos with ≥ 1 `PIPE_TO_SHELL` | repos with a README |
| M4b | Mutable pipe-to-shell | pipe URLs flagged mutable | all pipe URLs |
| M5 | Identity mismatch | `own`-by-manifest commands with `IDENTITY_MISMATCH` | `own`-by-manifest commands with known canonical names on both sides |
| M6 | No source link | `NO_SOURCE_LINK` | registered `own` + `unknown` commands |
| M7 | Deprecated / new | `DEPRECATED`, `NEW_PACKAGE` | registered commands |

Per list and in aggregate. The aggregate deduplicates repos linked from several lists (a repo
counts once, audited once).

## Grades

As DEFINITIONS.md D10 at the finalising commit (the commit that adds this file in the public repo). Grades are a summary for badges; the README
headline uses the metrics above, never a grade.

## Quality gates before anything is published

1. G1 golden set: dev and held-out sets both meet precision ≥ 0.97, recall ≥ 0.90. Met at
   finalising: both 1.000 (dev 34 units, held-out 10 units).
2. G3: every `CLAIMABLE` and `UNREGISTERED` command in the results is checked by hand (registry
   URL opened, README line read). A random sample of 100 other findings is checked too. The error
   rate found is published next to the numbers. False positives found are fixed in the parser,
   the census is re-run, and both runs are kept.
3. Every published number carries n, the census date and a link to the JSON it came from.

## Run conditions

The census runs with a GitHub token (identity, archived and gone checks need it) and the HTTP
cache, at concurrency 8. A list where more than 5% of linked repos could not be fetched is flagged
on the results page, and its numbers are reported with that caveat.

## Disclosure

Package names behind `CLAIMABLE` / `UNREGISTERED` findings are withheld from published results
until the disclosure date chosen at launch, and so are the names of the repos whose READMEs contain
them (a repo name next to such a finding points straight at the README line). Those repos appear as
`withheld repo #n`. Every count, and every other repo name, is published at launch.

## Changes after finalising

- **7 Dec 2026, after census run 1 (quality gate 2).** The hand audit of every `CLAIMABLE` /
  `UNREGISTERED` command in run 1 found two mechanical faults, fixed in DEFINITIONS (change log):
  PyPI answers 404 on its JSON API for a project that exists with zero releases (3 names were
  wrongly called claimable; the tool now confirms on the simple index), and `uv tool install <exe>
  --from <spec>` read the executable as the package (1 name). Run 2 used the same code otherwise,
  the same date and the same HTTP cache (under 24 hours old), so it differs from run 1 only by these
  fixes: its `CLAIMABLE` / `UNREGISTERED` set is run 1's minus those 4, with nothing added. Both runs'
  raw files are kept.
- **7 Dec 2026, run 3.** A check of the remaining PyPI claims against the full PyPI project index
  found names PyPI would refuse as too similar to an existing project (same name once some or all
  of `-` `.` `_` are removed). The tool now applies that rule (DEFINITIONS D6 change log). Run 3 is
  run 2 with that fix, same date and cache: 4 commands moved from `CLAIMABLE` to `UNREGISTERED`, none
  added. The published numbers are run 3's.
- The re-check's README classification (is each flagged line a live install instruction, a
  conditional "once published" note, a binary of a package installed earlier, a prohibition, or an
  example) is published next to M1 / M1b / M1c and M2 as their precision. The parser was not tuned
  to those classes: the audited data is what gets published. The README leads with the re-checked
  count of live install instructions and shows M1 beside it; the results page leads with M1 and
  shows the re-checked count beside it. The re-check was done by AI agents (Claude), not people;
  their briefs and the labelling rule are in `audit/`.
- **Correction (7 Dec 2026).** Wherever this file says "labellers", "checked by hand" or "hand
  audit", the work was done by AI agents (Claude) working independently of the tool's code, not by
  people: the two test-set labellers, the pilot check and the G3 re-check. The original wording above
  is left as finalised.
- **9 Dec 2026, disclosure.** Maintainers are not notified individually. No disclosure date was set
  at launch: the withheld names stay withheld until a date is added here. The live re-check of
  8 Dec (89 of 92 claimable still open) is recorded in `census/results/2026-12-07/audit.json`; the
  census numbers above are unchanged.
- **9 Dec 2026, rename.** The tool is now called `hijackable` (npm package and GitHub repo). The
  census ran as `copypaste-audit` 0.1.0, which is the same code under the old name; the results JSON
  keeps the name it ran under. Nothing about the method, lists or metrics changed.
