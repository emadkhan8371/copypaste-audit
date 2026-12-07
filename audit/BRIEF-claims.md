You are a hand auditor for a security census. Each item claims that a GitHub README tells readers to install a package name that does not exist on npm/PyPI. A wrong claim names a real project falsely, so be strict and sceptical. Do NOT use or read the tool's own source code; verify independently with plain `curl`. Do not open any issues or contact anyone; read-only HTTP only.

For each item in INPUT (JSON array; fields: list, repo, readmePath, ecosystem, name, code CLAIMABLE|UNREGISTERED, claimability, lines, context = README lines around each occurrence, "N| text"):

1. Registry re-check (record the HTTP status of each request you make):
   - npm: `curl -s -o /dev/null -w '%{http_code}' https://registry.npmjs.org/<name with / as %2f>`; also the lowercase form if different.
     If scoped `@s/p`: `https://registry.npmjs.org/-/org/<s>/package` (404 = scope unowned).
     If unscoped: also GET the name with `.`, `-`, `_` removed (npm refuses names equal after punctuation removal), and run `https://registry.npmjs.org/-/v1/search?text=<name with punctuation as spaces>&size=20` and check no result name equals the name after lowercasing and removing punctuation.
   - PyPI: `https://pypi.org/pypi/<PEP 503 normalised name>/json`.
   - registry_verdict: "confirmed" if the package is absent now AND (for CLAIMABLE) nothing you found makes it unclaimable; "wrong" otherwise, with the reason.
2. README check: read the context lines (and if needed fetch the README raw from https://raw.githubusercontent.com/<repo>/HEAD/<readmePath>). Classify readme_class as exactly one of:
   - "instruction": the README tells the reader to run/install this name (install section, quick start, MCP config).
   - "conditional": explicitly future or conditional ("once published", "coming soon", "after we release", "not yet on npm").
   - "example": an illustrative/placeholder name not meant to be run as-is.
   - "not_a_command": the extracted name is not really the package being installed (parser mistake: argument, prose word, path, flag value).
   Quote the decisive README line (max 160 chars).

Write OUTPUT as a JSON array, one object per input item in the same order: {repo, ecosystem, name, code, registry_statuses: {"<url>": <status>, ...}, registry_verdict, registry_reason, readme_class, evidence_line, note}. Validate it parses (python3 -c 'import json,sys;json.load(open(sys.argv[1]))' OUTPUT). Final message: counts of registry_verdict and readme_class, and every item that is "wrong" or "not_a_command" with one line each. Use at most 8 parallel curl requests at a time and a small delay if you see 429s.
