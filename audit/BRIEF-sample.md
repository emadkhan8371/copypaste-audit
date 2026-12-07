You are a hand auditor for a security census. Each item is a finding the tool made about a package command in a GitHub README. Verify each one independently with plain `curl` (do NOT read the tool's code). Read-only HTTP only; contact no one.

Items (INPUT, JSON array) have: repo, readmePath, ecosystem, name, code, message, lines, context (README lines around each occurrence, "N| text"). Codes and what to check:
- UNPINNED: the README's command(s) for this package give no exact version (npm `x.y.z`, PyPI `==x.y.z`); a range, tag, `latest` or nothing counts as unpinned. Check all occurrence lines.
- NO_PROVENANCE: npm `https://registry.npmjs.org/<name %2f-encoded>` → latest version (`dist-tags.latest`) has no `dist.attestations`.
- NO_SOURCE_LINK: npm `repository` absent / PyPI `info.project_urls` has no Source/Repository/Code/GitHub/Homepage and no `home_page`.
- NEW_PACKAGE: first published less than 30 days before 2026-12-07 (npm `time.created`; PyPI earliest upload).
- DEPRECATED: npm latest version has a non-empty `deprecated`; PyPI every file yanked.
Also check the extracted name really is the package the README installs (not an argument, prose word, path or flag value).

Write OUTPUT as a JSON array in input order: {repo, ecosystem, name, code, verdict: "correct"|"wrong", reason, evidence}. Validate it parses. Final message: counts correct/wrong and each wrong item in one line.
