// Slice A owns this file. D3 placeholder rule, reused by every module.
// This is the one place the rule lives (DEFINITIONS.md D3 `[placeholder]`).

/** Characters (or sequences) whose presence anywhere in a name marks it as a placeholder. */
const PLACEHOLDER_CHARS = /[<>{}[\]$%…]|\.\.\./;

/** Whole-name patterns, matched case-insensitively against the bare name (and, for `@scope/name`, the scope). */
const PLACEHOLDER_PATTERNS: readonly RegExp[] = [
  /^your-/i,
  /^my-/i,
  /-name$/i,
  /^package$/i,
  /^package-name$/i,
  /^pkg$/i,
  /^example/i,
  /^some-/i,
  /^xxx/i,
  /^foo$/i,
  /^bar$/i,
  /^.+-placeholder$/i,
];

/** D3: placeholder scopes matched exactly (case-insensitively, `_` read as `-`), in addition to the patterns above. */
const PLACEHOLDER_SCOPES: ReadonlySet<string> = new Set(['some', 'org', 'scope', 'foo', 'user', 'username', 'company', 'yourorg', 'myorg']);

/** D3/D4: the name lowercased with `_` read as `-` (so `your_package`, `PACKAGE_NAME` meet the patterns). */
function normalisedForm(part: string): string {
  return part.toLowerCase().replace(/_/g, '-');
}

function matchesPattern(part: string): boolean {
  const norm = normalisedForm(part);
  return PLACEHOLDER_PATTERNS.some((re) => re.test(part) || re.test(norm));
}

/**
 * D3 check mode (one command the user typed): only the templated-character part applies (`< > { } [ ] $ % …`, `...`).
 * A concrete name such as `your-package` is always checked. Never throws.
 */
export function isTemplatedPlaceholder(name: string): boolean {
  if (typeof name !== 'string') return false;
  return PLACEHOLDER_CHARS.test(name.trim());
}

/**
 * D3: true when `name` is a placeholder (`<name>`, `your-package`, `example-mcp`, `@your-org/pkg`, …).
 * Pass the bare package name (no version, no extras). Never throws.
 */
export function isPlaceholder(name: string): boolean {
  if (typeof name !== 'string') return false;
  const n = name.trim();
  if (n === '') return false;
  if (PLACEHOLDER_CHARS.test(n)) return true;
  if (matchesPattern(n)) return true;
  // Scoped npm names: the scope alone can be the placeholder (`@your-org/server`, `@example/mcp`, `@org/pkg`).
  // The part after the scope is not checked on its own: `@scope/pkg` is a real-looking name, not `pkg`.
  const scoped = /^@([^/]+)\//.exec(n);
  if (scoped && (matchesPattern(scoped[1]!) || PLACEHOLDER_SCOPES.has(normalisedForm(scoped[1]!)))) return true;
  return false;
}
