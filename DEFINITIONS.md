# Definitions

This file is the contract. Every module, the golden set, the census and the README follow it.
If code and this file disagree, this file wins and the code is a bug. Changing a definition after
the census is preregistered (`PREREG.md`) requires a dated note in PREREG.

## D1. Where commands are read from

A README is parsed as Markdown. Only these regions are read:

- fenced code blocks (any info string, including none) and indented code blocks, including those
  nested in blockquotes and list items
- inline code spans
- JSON objects inside code blocks (MCP client config)

Prose outside code is never read. Anything inside an HTML comment (`<!-- … -->`) is never read, including code in it. A backslash-escaped backtick does not open a code span. HTML blocks (`<pre>`, `<code>`) are read as code only when the
tag is `<pre>` or `<code>`. Lines starting with `#` inside a code block whose info string is a
shell (`sh`, `bash`, `shell`, `zsh`, `console`, `powershell`, `ps1`, none) are comments and are skipped. A leading
`$ ` or `> ` prompt is stripped. Line continuations (`\` at end of line) are joined before
parsing. A line may hold several commands joined by `&&`, `||`, `;` or `|`: each is parsed.
A runner token starts a command only at **command position**: the start of a line (after a
stripped prompt), or right after `&&`, `||`, `;`, `|`, `$(`, `--`, an opening quote of a quoted
command (`powershell -c "…"`, `sh -c '…'`), environment assignments (`FOO=1 npx pkg`,
`env FOO=1 uvx pkg`), `sudo`, a YAML step prefix (`run:`, `- run:`), or the server name in an MCP
wrapper (`claude mcp add <name> [flags] [--] npx …`, same for `codex mcp add`, `gemini mcp add`).
Inside inline code in a Markdown table, `\|` is read as `|`. A package name on its own (inline
`@scope/pkg` with no runner) is not a command, and neither is a runner word inside a sentence in
prose. JSON blocks are parsed leniently (comments and trailing commas allowed); a block that still
fails to parse is scanned for `"command": "<runner>"` followed by an `"args": [ … ]` array.

## D2. What counts as an extracted registry command

A command that makes a package manager fetch a **named** package from **npm** or **PyPI**.

npm runners (the package is the first non-flag token after the runner, unless `-p/--package` is given):

| Runner | Notes |
| --- | --- |
| `npx`, `bunx`, `pnpm dlx`, `yarn dlx`, `npm exec`, `npm x` | flags like `-y`, `--yes`, `-q` are skipped. `-p <pkg>` / `--package <pkg>` / `--package=<pkg>` name the package(s) instead, and the token after them is a binary name, not a package. Everything after the package is arguments, never a package. |
| `npm install`, `npm i`, `npm add`, `pnpm add`, `pnpm install <pkg>`, `yarn add`, `yarn global add`, `bun add`, `bun install <pkg>` | every non-flag token is a package. Flags like `-g`, `--global`, `-D`, `--save-dev` are skipped. |

PyPI runners:

| Runner | Notes |
| --- | --- |
| `uvx`, `uv tool run`, `pipx run` | the package is the first non-flag token; `--from <spec>` (`--spec <spec>` for pipx) names the package instead, and the next token is the executable. `--with <pkg>` adds a package. Flags with values (`--python 3.12`) skip their value. |
| `uv tool install`, `uv add`, `uv pip install`, `pip install`, `pip3 install`, `python -m pip install`, `python3 -m pip install`, `pipx install` | every non-flag token is a package. Flags with values (`-i`, `--index-url`, `-c`) skip their value. |

JSON config: an object with `"command"` equal to one of `npx`, `bunx`, `uvx` (also with a path
prefix such as `/usr/local/bin/npx`, or `npx.cmd`) and an `"args"` array is parsed as if the
command and args were written on one line. `"command": "cmd"` with args `["/c", "npx", ...]`
(Windows) is also parsed, and so is `"command": {"path": "uvx", "args": […]}` (Zed).

## D3. What is NOT a registry command (skipped, with a reason)

Each of these is recorded as `skipped` with the reason in brackets, and is excluded from every
registry statistic.

- `[no-package]` a runner with no package token: bare `npm install`, `npm ci`, `pnpm install`,
  `pip install` with only flags, `uv sync`.
- `[local-path]` `pkg@file:…`, `pkg@link:…`, `pkg@workspace:…`, `.`, `..`, anything starting with `./`, `../`, `/`, `~`, or ending in `.whl`,
  `.tar.gz`, `.tgz`, `.zip`; `-e <path>` / `--editable <path>`.
- `[requirements-file]` `-r <file>`, `--requirement <file>`, `-c <file>`.
- `[vcs]` `git+…`, `github:o/r`, `gitlab:`, `bitbucket:`, `gist:`, `git:`, `https://…`, `http://…`, the same
  forms after a name (`pkg@github:o/r`, `pkg@git+https://…`, `pkg@https://…/x.tgz`), a bare
  `owner/repo` shorthand to npx (contains `/` and does not start with `@`), `pkg @ git+…`.
- `[placeholder]` names containing `<`, `>`, `{`, `}`, `[`, `]`, `$`, `%`, `…`, `...`, or matching
  (case-insensitive) `your-*`, `my-*`, `*-name`, `package`, `package-name`, `pkg`, `example*`,
  `some-*`, `xxx*`, `foo`, `bar`, `<anything>-placeholder`, checked on the name as written **and**
  on its D4-normalised form with `_` read as `-` (so `your_package`, `PACKAGE_NAME` match). A scoped
  name is a placeholder when its scope matches the patterns or is one of `@some`, `@org`, `@scope`,
  `@foo`, `@user`, `@username`, `@company`, `@yourorg`, `@myorg`. The list lives in one place
  (`src/extract/placeholders.ts`) and is reused by every module. In `check` mode (one command the
  user typed) only the templated-character part applies (`< > { } [ ] $ % …`): a concrete name is
  always checked.
- Everything else is out of scope in v1 and not recorded: `docker`, `brew`, `cargo`, `go install`,
  `gem`, `apt`, `winget`, `choco`, `deno`, Codex TOML / YAML config.

An npm alias `x@npm:real@1.2.3` is the package `real` (version `1.2.3`).

**Prose after an install command is not packages.** For runners where every non-flag token is a
package, the scan stops at the first token that is: another runner head (`npm`, `npx`, `yarn`,
`pnpm`, `bun`, `bunx`, `pip`, `pip3`, `pipx`, `uv`, `uvx`, `python`, `python3`, `node`, `sudo`);
`//`, `#`, `—`, `–`, `-->`; one of the words `and or then to for with the is are be before after if
you your it this that in on of from via using run see e.g. i.e.`; or a token that is not a valid
package name for the ecosystem (npm: uppercase or non-URL-safe; PyPI: not PEP 508).

Arguments to a package's own CLI are never packages. `npx -y @smithery/cli install foo` yields
only `@smithery/cli`. `npx skills add owner/repo` yields only `skills`.

## D4. Names, versions, pinning

- npm name: as written, minus a trailing version (`pkg@1.2.3`, `@scope/pkg@^2`). Normalised name =
  lowercase.
- PyPI name: as written, minus extras (`pkg[cli]`) and version (`==`, `>=`, `~=`, `@` for uvx).
  Normalised name = PEP 503: lowercase, runs of `-`, `_`, `.` become one `-`.
- **Pinned** iff the version is exact. npm: `x.y.z` with optional prerelease/build. PyPI: `==x.y`
  or `==x.y.z…` (or uvx `pkg@x.y.z`). Ranges, tags (`latest`, `next`), `>=`, `~=`, `^`, `~` and no
  version are unpinned.
- **Dedupe:** within one README a command is unique by `(ecosystem, normalisedName)`. All its
  occurrences are kept (line numbers). It counts as pinned only if every occurrence is pinned.

## D5. Pipe to shell

`curl` / `wget` / `iwr` / `irm` / `Invoke-WebRequest` / `Invoke-RestMethod` whose output is
piped to `sh`, `bash`, `zsh`, `sudo sh`, `sudo bash`, `iex`, `Invoke-Expression`, or
`sh -c "$(curl …)"` / `bash <(curl …)`, including inside a quoted command
(`powershell -c "irm https://… | iex"`). It must carry an `http(s)://` URL, taken from the first positional argument (values of `-H`, `--header`, `-e`, `--referer`, `-A`, `--user-agent`, `-x`, `--proxy`, `-d`, `--data`, `-u`, `--user`, `-o`, `--output`, `-b`, `--cookie` are skipped); a mention with no URL
(`curl | sh` written as an example in a sentence) is not counted. Recorded with its URL, unique per README by URL (all occurrences kept, like D4). The URL is **mutable** when it is
not pinned to a commit SHA or a version tag (e.g. `raw.githubusercontent.com/o/r/main/…`, any
`/latest/`, any bare domain script like `https://example.sh`).

## D6. Registry facts

Looked up per unique `(ecosystem, normalisedName)` across the whole run.

- npm: `GET https://registry.npmjs.org/<name as written>` (scoped names URL-encode the `/` as
  `%2f`; legacy packages with uppercase letters exist, e.g. `CSSselect`). The shared lookup is keyed
  by the normalised name; validity verdicts are applied per spelling, never shared.
  PyPI: `GET https://pypi.org/pypi/<name>/json`.
- **Unregistered** = the registry answers 404 for the name. Network errors and 5xx after retries
  are `error`, never "unregistered".
- **Claimability** of an unregistered name:
  - npm, any name: invalid per npm naming rules for new packages → `invalid-name`. That includes
    uppercase anywhere (scope or name), > 214 chars, leading `.`/`_`, non-URL-safe characters, and
    Node core module names (`node:module` `builtinModules`).
  - npm scoped `@s/p`: `GET https://registry.npmjs.org/-/org/<s>/package` → 404 "Scope not
    found" means the scope is unowned: `claimable`. 200 means `scope-owned` (only the owner can
    publish). Any other answer → `null`.
  - npm unscoped: invalid per npm naming rules (uppercase, >214 chars, leading `.`/`_`,
    non-URL-safe) → `invalid-name`. npm refuses new names that equal an existing package once
    `.`, `-`, `_` are removed (case-insensitively). Approximation, lookups: (1) `GET /-/v1/search?text=<q>&size=20`
    where `<q>` is the name with each run of `.`, `-`, `_` replaced by one space (URL-encoded with
    `encodeURIComponent`), comparing punctuation-stripped names of the unscoped results; (2) when
    the stripped name differs from the name, `GET /<stripped>`; (3) when the name as written
    differs from its lowercase form, `GET /<lowercase>`. Any search row (including one equal to
    the name) whose case-folded, punctuation-stripped name matches is a hit. A hit → `similar-name-exists`
    (with the colliding name). Both lookups answered and no hit → `claimable`. Either lookup
    failing (network/5xx) → claimability `null` (unknown, so the finding is `UNREGISTERED`).
  - PyPI: an invalid PEP 508 name, or a Python standard-library module name (`sys.stdlib_module_names`
    of CPython 3.13, kept as a list in `src/registry`), → `invalid-name`; otherwise `claimable`.
- **Source link**: npm `repository` (string or `{url}`), PyPI `project_urls` (keys `Source`,
  `Repository`, `Code`, `GitHub`, `Homepage` in that order) then `home_page`. Parsed to a GitHub
  `owner/repo` when it is a GitHub URL (any of `git+https://`, `git://`, `ssh://git@`,
  `github:o/r`, `o/r` shorthand, `/tree/…` suffixes, `.git` suffix). Otherwise kept as raw text.
- `createdAt`: npm `time.created`; PyPI earliest upload time across all releases.
- `deprecated`: npm `deprecated` set on the latest version (latest version missing → `null`, and so is
  `provenance`); PyPI all files of all releases yanked.
- `provenance`: npm `dist.attestations` present on the latest version. PyPI: `null` in v1.

## D7. Repo facts

For each repo linked from a list (`https://github.com/<owner>/<repo>` links; links to the list's
own repo, to GitHub non-repo paths such as `/topics/`, `/sponsors/`, `/orgs/`, `/apps/`,
`/marketplace/`, `/features/`, and to issues/pulls are dropped; `/tree/…` and `/blob/…` links
reduce to the repo).

- README: `raw.githubusercontent.com/<o>/<r>/HEAD/<file>` trying `README.md`, `readme.md`,
  `Readme.md`, `README.MD`, `README.markdown`, `README`, `docs/README.md` in order.
- Manifest names: `name` from root `package.json`; `[project].name` or `[tool.poetry].name` from
  root `pyproject.toml`.
- With `GITHUB_TOKEN`: GraphQL batch → `canonical` (nameWithOwner), `isArchived`, `isFork`,
  `parent`, `pushedAt`. Without a token these are `null` (unknown), never guessed.
- `REPO_GONE` only when GitHub's GraphQL API answered that the repo does not exist (and every README
  attempt was 404). Without a token, or when the GraphQL batch failed, such a repo has status
  `error` ("could not check"), never `not-found`. Links into issues/pulls are dropped (an entry links
  a repo, not an issue). Markdown escapes in URLs (`\_`) are unescaped first. Placeholder owners
  (`username`, `your-username`, `user`, `owner`, `<…>`) are dropped.

## D8. Role of a command within a repo

- `own`: its normalised name equals a manifest name of the repo, **or** the package's source
  link resolves to the repo's canonical name or to the repo as linked.
- `helper`: on the helper allowlist (`src/checks/helpers.ts`, keyed by ecosystem): well-known tools that READMEs tell
  you to run alongside a server, e.g. `@modelcontextprotocol/inspector`, `mcp-remote`,
  `@smithery/cli`, `wrangler`, `typescript`, `tsx`, `uv`, `pip`, `skills`, `vercel`.
- `unknown`: everything else.

## D9. Findings

| Code | Severity | Emitted when | Roles |
| --- | --- | --- | --- |
| `CLAIMABLE` | critical | unregistered and claimability is `claimable` | all |
| `UNREGISTERED` | high | unregistered and claimability is anything else | all |
| `IDENTITY_MISMATCH` | high | role is `own` **by manifest name**, the package's source link parses to a GitHub repo, and that repo's canonical name differs from the repo's canonical name **and** from its fork parent. Requires canonical names known on both sides; unknown → no finding. | own |
| `NO_SOURCE_LINK` | medium | registered and no source link at all | own, unknown |
| `NEW_PACKAGE` | medium | registered, `createdAt` less than 30 days before the audit time | all |
| `DEPRECATED` | medium | registered and deprecated | all |
| `PIPE_TO_SHELL` | medium | any D5 match; message says whether the URL is mutable | n/a |
| `UNPINNED` | low | the command is not pinned (D4) | all |
| `NO_PROVENANCE` | info | npm, registered, `provenance === false` | own |
| `REPO_ARCHIVED` | medium | repo `isArchived === true` | repo |
| `REPO_GONE` | medium | see D7 | repo |

"Unknown" never produces a finding. A finding states a fact the tool checked; it never says
"malicious".

## D10. Grades (provisional; final formula fixed in PREREG.md)

Repo: `F` any CLAIMABLE · `D` any UNREGISTERED or IDENTITY_MISMATCH · `C` any medium · `B` only
low/info · `A` no findings · `N/A` no registry commands and no pipe-to-shell.

List: share of graded (non-N/A) repos that are D or F → `A` < 1%, `B` < 3%, `C` < 7%, `D` < 15%,
`F` ≥ 15%.

## D11. Golden-set scoring unit

The unit is a unique `(readme, ecosystem, normalisedName)` for registry commands. Precision and
recall are computed over those units across the whole set. Pinned accuracy is scored on the
true-positive units. Pipe-to-shell is scored as the exact count of unique URLs per README. Skipped items are not
scored in v1.

## Change log

- 7 Dec 2026 (before any census, after verification): D1 HTML comments and escaped backticks;
  D2 `pipx run` = first token; D3 protocol specs, npm aliases, prose terminators, placeholder
  normalisation, scoped placeholders, check mode; D5 curl value flags; D6 name as written,
  validity for every npm name incl. core modules, PyPI stdlib names, case-variant collisions;
  D7 REPO_GONE needs GraphQL, URL unescaping, placeholder owners; D8 helpers per ecosystem.
- 7 Dec 2026 (after census run 1, from the G3 hand audit; see PREREG "Changes after finalising"):
  D2 `--from <spec>` names the package wherever it appears (`uv tool install <exe> --from <spec>`);
  D6 a PyPI JSON-API 404 is confirmed on the simple index (`/simple/<name>/`): a project listed
  there with zero releases is registered (`found`), never claimable.
  D6 PyPI claimability now applies PyPI's own similarity refusal, approximated like npm's: a valid,
  absent name is `similar-name-exists` when a spelling with some or all of its separators removed is
  an existing project (`cpa-index` vs `cpaindex`, `cpa-demo-mcp` vs `cpademo-mcp`); if a
  lookup fails, claimability is unknown. PyPI's confusable-letter rule (l/1, o/0) is not applied.
