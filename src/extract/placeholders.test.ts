import { describe, expect, it } from 'vitest';
import { isPlaceholder } from './placeholders.js';

describe('isPlaceholder (D3)', () => {
  it.each([
    '<package-name>',
    '{pkg}',
    '[name]',
    '$PKG',
    '%NAME%',
    'pkg…',
    'server...',
    'your-package',
    'YOUR-MCP',
    'my-server',
    'server-name',
    'package',
    'package-name',
    'pkg',
    'PKG',
    'example',
    'example-mcp',
    'some-mcp-server',
    'xxx',
    'xxx-tool',
    'foo',
    'bar',
    'thing-placeholder',
    '@your-org/server',
    '@my-company/mcp',
    '@example/tool',
  ])('%s is a placeholder', (name) => {
    expect(isPlaceholder(name)).toBe(true);
  });

  it.each([
    'mcp-remote',
    '@modelcontextprotocol/inspector',
    'archprint',
    'n24q02m-wet',
    'food',
    'barcode',
    'mypy',
    'placeholder',
    'name',
    'some',
    'packages',
    'pkgx',
    '',
  ])('%s is not a placeholder', (name) => {
    expect(isPlaceholder(name)).toBe(false);
  });

  it('never throws on odd input', () => {
    expect(isPlaceholder(undefined as unknown as string)).toBe(false);
    expect(isPlaceholder('\u0000'.repeat(10))).toBe(false);
  });
});
