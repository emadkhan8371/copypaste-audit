# Adjudication rule (one rule for every item)

You re-label 192 census claims. Each claims a GitHub README tells readers to install a package NAME that is absent from npm/PyPI. Earlier auditors (whose notes are attached) disagreed on similar cases; your job is ONE consistent label per item under this rule. Fetch the README (https://raw.githubusercontent.com/<repo>/HEAD/<readmePath>) whenever the context lines are not enough. Read-only; contact no one; do not read the tool's source code.

Label (`label`), exactly one:
- **counted**: following the README as written makes npx / bunx / pnpm dlx / uvx / pip / pipx / npm install fetch THIS EXACT NAME from the public registry. Includes: a standalone `npx <bin>` / `uvx <bin>` with no earlier step in the same flow that installs the parent package; an MCP JSON config `"command": "npx", "args": ["<name>"]`; a pinned version of an absent name; a typo of a real package.
- **bin_after_install**: the name is a command (bin) of a differently-named package that the SAME flow installs first (global or local install, `npm create`, clone + `npm install`), so npx/uvx would find it locally. Use this the same way for every passbaton-style hook binary.
- **conditional**: explicitly future/conditional ("once published", "coming soon", "not yet on npm", roadmap table, "when available", "after the maintainer publishes").
- **prohibition**: the README tells readers NOT to run it, or says it does not exist / will not resolve.
- **example**: an illustrative or placeholder name, sample output, diagram label, prose example inside a sentence.
- **other_registry**: README configures that scope/name to come from a different registry (e.g. GitHub Packages via .npmrc).
- **disputed**: `uvx install X` / `uvx run X` style typos where the extracted name is the verb (`install`) — fetchable in principle, but PyPI's blocked-name list can't be checked from outside. Use for all such items.
- **parser_wrong**: the extracted name is not a package token at all for any other reason (argument, path, flag value).

Also set `registry_ok`: false if the earlier registry_verdict was "wrong" (name exists, e.g. PyPI project with zero releases), else true.

Output: JSON array in input order: {id, repo, ecosystem, name, code, label, registry_ok, reason (one sentence), evidence_line (≤160 chars, the decisive README line)}. Validate it parses. Final message: counts per label, counts per label split by code (CLAIMABLE / UNREGISTERED), and every item where your label differs from what the earlier auditor note implies, one line each.
