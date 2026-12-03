import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseSuppressions, filterDiagnostics } from '../src/suppressions.js';
import { run } from '../src/index.js';
import { diagnosticsReceived, fileUri } from '../src/lsp.js';

const repo = fileURLToPath(new URL('../', import.meta.url));

function diagOn(content: string, needle: string, occurrence = 1, code = 'suggestCanonicalClasses', severity = 2) {
  let idx = -1;
  let from = 0;
  for (let i = 0; i < occurrence; i++) {
    idx = content.indexOf(needle, from);
    assert.notEqual(idx, -1, `Expected to find ${needle} occurrence #${occurrence}`);
    from = idx + needle.length;
  }
  const before = content.slice(0, idx);
  const lines = before.split(/\r\n|\r|\n/);
  const line = lines.length - 1;
  const character = lines[line].length;
  return {
    code,
    severity,
    message: `Diagnostic for ${needle}`,
    range: {
      start: { line, character },
      end: { line, character: character + needle.length },
    },
  };
}

test('disable-next-line suppresses only the specified class and keeps reason after colon', () => {
  const content = [
    'const cls = [',
    '  // tailwint-disable-next-line rounded-[4px]: matches shadcn radius token',
    '  "rounded-[4px] flex-shrink-0",',
    '];',
  ].join('\n');

  const diags = [
    diagOn(content, 'rounded-[4px]', 2),
    diagOn(content, 'flex-shrink-0', 1),
  ];
  const filtered = filterDiagnostics(content, 'typescriptreact', diags);
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].message, 'Diagnostic for flex-shrink-0');
});

test('JSX {/* ... */} disable-next-line works even with contractions like It\'s in JSX text', () => {
  const content = [
    'export function Card() {',
    '  return (',
    '    <div>',
    "      <p>It's a card</p>",
    '      {/* tailwint-disable-next-line rounded-[4px]: matches shadcn radius token */}',
    '      <div className="rounded-[4px] z-[1]" />',
    '    </div>',
    '  );',
    '}',
  ].join('\n');

  const diags = [
    diagOn(content, 'rounded-[4px]', 2),
    diagOn(content, 'z-[1]', 1),
  ];
  const filtered = filterDiagnostics(content, 'typescriptreact', diags);
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].message, 'Diagnostic for z-[1]');
});

test('disable-line suppresses only diagnostics on the same line', () => {
  const content = [
    '<div className="rounded-[4px] z-[1]" /> // tailwint-disable-line rounded-[4px]: keep token',
    '<div className="rounded-[4px]" />',
  ].join('\n');

  const diags = [
    diagOn(content, 'rounded-[4px]', 1),
    diagOn(content, 'z-[1]', 1),
    diagOn(content, 'rounded-[4px]', 3),
  ];
  const filtered = filterDiagnostics(content, 'typescriptreact', diags);
  assert.equal(filtered.length, 2);
  assert.equal(filtered[0].message, 'Diagnostic for z-[1]');
  assert.equal(filtered[1].range.start.line, 1);
});

test('file-level tailwint-disable skips only that class across the whole file', () => {
  const content = [
    '/* tailwint-disable rounded-[4px]: matches shadcn radius token */',
    'export function Demo() {',
    '  return (',
    '    <>',
    '      <div className="rounded-[4px] flex-shrink-0" />',
    '      <span className="rounded-[4px]" />',
    '    </>',
    '  );',
    '}',
  ].join('\n');

  const diags = [
    diagOn(content, 'rounded-[4px]', 2),
    diagOn(content, 'flex-shrink-0', 1),
    diagOn(content, 'rounded-[4px]', 3),
  ];
  const filtered = filterDiagnostics(content, 'typescriptreact', diags);
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].message, 'Diagnostic for flex-shrink-0');
});

test('tailwint-disable and tailwint-enable handle scoped blocks and per-class re-enable', () => {
  const content = [
    '/* tailwint-disable rounded-[4px], z-[1]: temporary tokens */',
    '<div className="rounded-[4px] z-[1]" />',
    '/* tailwint-enable rounded-[4px] */',
    '<div className="rounded-[4px] z-[1]" />',
    '/* tailwint-enable */',
    '<div className="rounded-[4px] z-[1]" />',
  ].join('\n');

  const diags = [
    diagOn(content, 'rounded-[4px]', 2),
    diagOn(content, 'z-[1]', 2),
    diagOn(content, 'rounded-[4px]', 4),
    diagOn(content, 'z-[1]', 3),
    diagOn(content, 'rounded-[4px]', 5),
    diagOn(content, 'z-[1]', 4),
  ];
  const filtered = filterDiagnostics(content, 'typescriptreact', diags);
  assert.deepEqual(
    filtered.map(d => [d.range.start.line, d.message]),
    [
      [3, 'Diagnostic for rounded-[4px]'],
      [5, 'Diagnostic for rounded-[4px]'],
      [5, 'Diagnostic for z-[1]'],
    ],
  );
});

test('supports Tailwind variants with colons, arbitrary commas, multiple targets, and reason-only wildcards', () => {
  const content = [
    '// tailwint-disable-next-line hover:rounded-[4px], bg-[rgb(0,0,0)] supports-[display:grid]:grid: keep custom',
    '<div className="hover:rounded-[4px] bg-[rgb(0,0,0)] supports-[display:grid]:grid z-[1]" />',
    '// tailwint-disable-next-line: ignore everything here',
    '<div className="rounded-[4px] z-[1]" />',
  ].join('\n');

  const diags = [
    diagOn(content, 'hover:rounded-[4px]', 2),
    diagOn(content, 'bg-[rgb(0,0,0)]', 2),
    diagOn(content, 'supports-[display:grid]:grid', 2),
    diagOn(content, 'z-[1]', 1),
    diagOn(content, 'rounded-[4px]', 3),
    diagOn(content, 'z-[1]', 2),
  ];
  const filtered = filterDiagnostics(content, 'typescriptreact', diags);
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].range.start.line, 1);
  assert.equal(filtered[0].message, 'Diagnostic for z-[1]');
});

test('supports rule codes and friendly aliases (canonical, conflict)', () => {
  const content = [
    '// tailwint-disable-next-line canonical: allow legacy utilities',
    '<div className="flex-shrink-0 w-full w-auto" />',
    '// tailwint-disable-next-line cssConflict: intentional override',
    '<div className="w-full w-auto flex-shrink-0" />',
  ].join('\n');

  const diags = [
    diagOn(content, 'flex-shrink-0', 1, 'suggestCanonicalClasses'),
    diagOn(content, 'w-full', 1, 'cssConflict'),
    diagOn(content, 'w-full', 2, 'cssConflict'),
    diagOn(content, 'flex-shrink-0', 2, 'suggestCanonicalClasses'),
  ];
  const filtered = filterDiagnostics(content, 'typescriptreact', diags);
  assert.deepEqual(
    filtered.map(d => [d.range.start.line, d.code]),
    [
      [1, 'cssConflict'],
      [3, 'suggestCanonicalClasses'],
    ],
  );
});

test('supports multi-line block comments and CRLF line endings', () => {
  const content = [
    '/*',
    ' * tailwint-disable-next-line',
    ' *   rounded-[4px]: matches shadcn radius token',
    ' */',
    '<div className="rounded-[4px] z-[1]" />',
  ].join('\r\n');

  const diags = [
    diagOn(content, 'rounded-[4px]', 2),
    diagOn(content, 'z-[1]', 1),
  ];
  const filtered = filterDiagnostics(content, 'typescriptreact', diags);
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].message, 'Diagnostic for z-[1]');
});

test('ignores directives inside JS string literals', () => {
  const content = [
    'const example = "// tailwint-disable-next-line rounded-[4px]: doc string";',
    '<div className="rounded-[4px]" />',
  ].join('\n');

  const diags = [diagOn(content, 'rounded-[4px]', 2)];
  const filtered = filterDiagnostics(content, 'typescriptreact', diags);
  assert.equal(filtered.length, 1);
});

test('supports HTML/Vue/Svelte, CSS, and MDX comment formats', () => {
  const html = [
    '<template>',
    '  <!-- tailwint-disable-next-line rounded-[4px]: matches shadcn -->',
    '  <div class="rounded-[4px] z-[1]"></div>',
    '</template>',
    '<script>',
    '// tailwint-disable-next-line flex-shrink-0',
    'const x = "flex-shrink-0 z-[1]";',
    '</script>',
    '<style>',
    '/* tailwint-disable-next-line rounded-[4px]: keep token */',
    '.box { @apply rounded-[4px] z-[1]; }',
    '</style>',
  ].join('\n');
  const htmlDiags = [
    diagOn(html, 'rounded-[4px]', 2),
    diagOn(html, 'z-[1]', 1),
    diagOn(html, 'flex-shrink-0', 2),
    diagOn(html, 'z-[1]', 2),
    diagOn(html, 'rounded-[4px]', 4),
    diagOn(html, 'z-[1]', 3),
  ];
  assert.deepEqual(
    filterDiagnostics(html, 'html', htmlDiags).map(d => d.range.start.line),
    [2, 6, 10],
  );

  const css = [
    '// tailwint-disable-next-line rounded-[4px]',
    '.a { @apply rounded-[4px]; }',
    '/* tailwint-disable-next-line rounded-[4px]: valid css comment */',
    '.b { @apply rounded-[4px]; }',
  ].join('\n');
  const cssDiags = [
    diagOn(css, 'rounded-[4px]', 2),
    diagOn(css, 'rounded-[4px]', 4),
  ];
  assert.deepEqual(
    filterDiagnostics(css, 'css', cssDiags).map(d => d.range.start.line),
    [1],
  );

  const mdx = [
    '```tsx',
    '{/* tailwint-disable rounded-[4px] */}',
    '```',
    '',
    '{/* tailwint-disable-next-line rounded-[4px]: mdx card */}',
    '<div className="rounded-[4px] z-[1]" />',
  ].join('\n');
  const mdxDiags = [
    diagOn(mdx, 'rounded-[4px]', 3),
    diagOn(mdx, 'z-[1]', 1),
  ];
  assert.deepEqual(
    filterDiagnostics(mdx, 'mdx', mdxDiags).map(d => d.message),
    ['Diagnostic for z-[1]'],
  );
});

test('parseSuppressions fast-path returns inactive suppressions when no directive exists', () => {
  const { suppressions } = parseSuppressions('<div className="rounded-[4px]" />', 'typescriptreact');
  assert.equal(suppressions.isSuppressed(0, 'rounded-[4px]', 'suggestCanonicalClasses'), false);
});

test('real language server skips suppressed class during scan and --fix across passes', { timeout: 30_000 }, async t => {
  const root = mkdtempSync(join(tmpdir(), 'tailwint-suppress-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, 'package.json'), '{"private":true}');
  symlinkSync(process.env.TAILWINT_TEST_NODE_MODULES || join(repo, 'node_modules'), join(root, 'node_modules'), 'junction');
  writeFileSync(join(root, 'app.css'), '@import "tailwindcss";');

  const tsxPath = join(root, 'Card.tsx');
  writeFileSync(tsxPath, [
    'export function Card() {',
    '  return (',
    '    <div>',
    '      {/* tailwint-disable-next-line rounded-[4px]: matches shadcn radius token */}',
    '      <div className="rounded-[4px] flex-shrink-0" />',
    '    </div>',
    '  );',
    '}',
  ].join('\n'));

  // Scan reports only flex-shrink-0 (rounded-[4px] is suppressed); --fix fixes only flex-shrink-0 and exits 0.
  assert.equal(await run({ cwd: root, patterns: ['*.tsx'], timeoutMs: 15_000 }), 1);
  const rawDiags = diagnosticsReceived.get(fileUri(tsxPath)) ?? [];
  assert.ok(rawDiags.some(d => d.code === 'suggestCanonicalClasses' && d.message.includes('rounded-[4px]')));
  assert.ok(rawDiags.some(d => d.code === 'suggestCanonicalClasses' && d.message.includes('flex-shrink-0')));

  assert.equal(await run({ cwd: root, patterns: ['*.tsx'], fix: true, timeoutMs: 15_000 }), 0);
  const updated = readFileSync(tsxPath, 'utf8');
  assert.ok(updated.includes('rounded-[4px]'), `Expected rounded-[4px] to remain untouched, got:\n${updated}`);
  assert.ok(updated.includes('shrink-0'), `Expected flex-shrink-0 to be autofixed to shrink-0, got:\n${updated}`);
  assert.ok(!updated.includes('flex-shrink-0'));

  // Subsequent clean scan passes with exit 0.
  assert.equal(await run({ cwd: root, patterns: ['*.tsx'], timeoutMs: 15_000 }), 0);
});

test('real language server respects file-level disable for a single class while fixing others', { timeout: 30_000 }, async t => {
  const root = mkdtempSync(join(tmpdir(), 'tailwint-suppress-file-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, 'package.json'), '{"private":true}');
  symlinkSync(process.env.TAILWINT_TEST_NODE_MODULES || join(repo, 'node_modules'), join(root, 'node_modules'), 'junction');
  writeFileSync(join(root, 'app.css'), '@import "tailwindcss";');

  const tsxPath = join(root, 'Button.tsx');
  writeFileSync(tsxPath, [
    '/* tailwint-disable rounded-[4px]: matches shadcn radius token */',
    'export function Button() {',
    '  return (',
    '    <button className="rounded-[4px] z-[1]">',
    '      <span className="rounded-[4px]" />',
    '    </button>',
    '  );',
    '}',
  ].join('\n'));

  assert.equal(await run({ cwd: root, patterns: ['*.tsx'], fix: true, timeoutMs: 15_000 }), 0);
  const updated = readFileSync(tsxPath, 'utf8');
  assert.ok(updated.includes('<button className="rounded-[4px] z-1">'), `Expected z-[1] fixed and rounded-[4px] kept, got:\n${updated}`);
  assert.ok(updated.includes('<span className="rounded-[4px]" />'));
  assert.ok(!updated.includes('z-[1]'));
  assert.equal(await run({ cwd: root, patterns: ['*.tsx'], timeoutMs: 15_000 }), 0);
});

test('real language server exercises all suppression modes in TSX with cn/cva, conflicts, variants, and scoped blocks', { timeout: 30_000 }, async t => {
  const root = mkdtempSync(join(tmpdir(), 'tailwint-suppress-all-tsx-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, 'package.json'), '{"private":true}');
  symlinkSync(process.env.TAILWINT_TEST_NODE_MODULES || join(repo, 'node_modules'), join(root, 'node_modules'), 'junction');
  mkdirSync(join(root, '.vscode'));
  writeFileSync(join(root, '.vscode', 'settings.json'), JSON.stringify({
    'tailwindCSS.classFunctions': ['cva', 'cn'],
  }));
  writeFileSync(join(root, 'app.css'), [
    '@import "tailwindcss";',
    '@theme { --radius-lg: 4px; }',
  ].join('\n'));

  const tsxPath = join(root, 'AllCases.tsx');
  writeFileSync(tsxPath, [
    'const cn = (...xs: unknown[]) => xs.filter(Boolean).join(" ");',
    'const cva = (base: string, opts?: unknown) => base;',
    'const cardVariants = cva(',
    '  // tailwint-disable-next-line hover:z-[1], min-w-[200px]: keep variant and min width',
    '  "hover:z-[1] min-w-[200px] flex-shrink-0",',
    ');',
    'export function AllCases() {',
    '  return (',
    '    <div>',
    '      <div',
    '        className={cn(',
    '          // tailwint-disable-next-line rounded-[4px]: matches shadcn radius token',
    '          "rounded-[4px] flex-shrink-0"',
    '        )}',
    '      />',
    '      <div className="z-[1] flex-shrink-0" /> // tailwint-disable-line z-[1]: keep exact z',
    '      {/* tailwint-disable-next-line: wildcard line skip */}',
    '      <div className="z-[1] flex-shrink-0 w-full w-auto" />',
    '      {/* tailwint-disable-next-line conflict: intentional cascade override */}',
    '      <div className="w-full w-auto flex-shrink-0" />',
    '      {/* tailwint-disable z-[1], rounded-[4px]: scoped block */}',
    '      <span className="z-[1] rounded-[4px] flex-shrink-0" />',
    '      {/* tailwint-enable z-[1]: re-enable z-[1] only */}',
    '      <span className="z-[1] rounded-[4px]" />',
    '      {/* tailwint-enable */}',
    '      <span className="z-[1]" />',
    '    </div>',
    '  );',
    '}',
  ].join('\n'));

  // Before fix: flex-shrink-0 (x3), z-[1] (line 24 & line 26) should be reported; suppressed items should not prevent --fix from cleaning everything unsuppressed.
  assert.equal(await run({ cwd: root, patterns: ['*.tsx'], fix: true, timeoutMs: 15_000 }), 0);
  const updated = readFileSync(tsxPath, 'utf8').split('\n');

  // Line 5 (idx 4): hover:z-[1] and min-w-[200px] kept; flex-shrink-0 fixed
  assert.equal(updated[4], '  "hover:z-[1] min-w-[200px] shrink-0",');
  // Line 13 (idx 12): rounded-[4px] kept; flex-shrink-0 fixed
  assert.equal(updated[12], '          "rounded-[4px] shrink-0"');
  // Line 16 (idx 15): z-[1] kept via disable-line; flex-shrink-0 fixed
  assert.equal(updated[15], '      <div className="z-[1] shrink-0" /> // tailwint-disable-line z-[1]: keep exact z');
  // Line 18 (idx 17): wildcard disable-next-line kept everything untouched
  assert.equal(updated[17], '      <div className="z-[1] flex-shrink-0 w-full w-auto" />');
  // Line 20 (idx 19): conflict suppressed, flex-shrink-0 fixed
  assert.equal(updated[19], '      <div className="w-full w-auto shrink-0" />');
  // Line 22 (idx 21): z-[1] and rounded-[4px] kept, flex-shrink-0 fixed
  assert.equal(updated[21], '      <span className="z-[1] rounded-[4px] shrink-0" />');
  // Line 24 (idx 23): z-[1] re-enabled and fixed to z-1; rounded-[4px] still disabled
  assert.equal(updated[23], '      <span className="z-1 rounded-[4px]" />');
  // Line 26 (idx 25): all re-enabled, z-[1] fixed to z-1
  assert.equal(updated[25], '      <span className="z-1" />');

  // Re-scan must now be completely clean (exit 0).
  assert.equal(await run({ cwd: root, patterns: ['*.tsx'], timeoutMs: 15_000 }), 0);
});

test('real language server supports canonical rule suppression while still catching conflict on same line', { timeout: 30_000 }, async t => {
  const root = mkdtempSync(join(tmpdir(), 'tailwint-suppress-canonical-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, 'package.json'), '{"private":true}');
  symlinkSync(process.env.TAILWINT_TEST_NODE_MODULES || join(repo, 'node_modules'), join(root, 'node_modules'), 'junction');
  writeFileSync(join(root, 'app.css'), '@import "tailwindcss";');

  const tsxPath = join(root, 'ConflictOnly.tsx');
  writeFileSync(tsxPath, [
    'export function ConflictOnly() {',
    '  return (',
    '    <div>',
    '      {/* tailwint-disable-next-line canonical: allow legacy utilities */}',
    '      <div className="flex-shrink-0 w-full w-auto" />',
    '    </div>',
    '  );',
    '}',
  ].join('\n'));

  // Scan catches only the 2 conflict diagnostics (canonical flex-shrink-0 is suppressed).
  assert.equal(await run({ cwd: root, patterns: ['*.tsx'], timeoutMs: 15_000 }), 1);
  // --fix resolves the conflict while leaving canonical flex-shrink-0 untouched.
  assert.equal(await run({ cwd: root, patterns: ['*.tsx'], fix: true, timeoutMs: 15_000 }), 0);
  const updated = readFileSync(tsxPath, 'utf8');
  assert.ok(updated.includes('flex-shrink-0'), `Expected flex-shrink-0 to remain untouched, got:\n${updated}`);
  assert.ok(!(updated.includes('w-full') && updated.includes('w-auto')), `Expected conflict to be resolved, got:\n${updated}`);
});

test('real language server respects suppressions in HTML, CSS, and MDX files during scan and --fix', { timeout: 30_000 }, async t => {
  const root = mkdtempSync(join(tmpdir(), 'tailwint-suppress-langs-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, 'package.json'), '{"private":true}');
  symlinkSync(process.env.TAILWINT_TEST_NODE_MODULES || join(repo, 'node_modules'), join(root, 'node_modules'), 'junction');

  const cssPath = join(root, 'app.css');
  writeFileSync(cssPath, [
    '@import "tailwindcss";',
    '.keep {',
    '  /* tailwint-disable-next-line !mt-0: keep legacy important prefix */',
    '  @apply !mt-0 z-[1];',
    '}',
    '.same-line { @apply z-[1]; } /* tailwint-disable-line z-[1] */',
  ].join('\n'));

  const htmlPath = join(root, 'index.html');
  writeFileSync(htmlPath, [
    '<!-- tailwint-disable-next-line z-[1]: keep layer -->',
    '<div class="z-[1] flex-shrink-0"></div>',
  ].join('\n'));

  const mdxPath = join(root, 'doc.mdx');
  writeFileSync(mdxPath, [
    '{/* tailwint-disable-next-line z-[1]: mdx demo */}',
    '<div className="z-[1] flex-shrink-0" />',
  ].join('\n'));

  assert.equal(await run({ cwd: root, fix: true, timeoutMs: 15_000 }), 0);

  const cssOut = readFileSync(cssPath, 'utf8');
  assert.ok(cssOut.includes('@apply !mt-0 z-1;'), `CSS output:\n${cssOut}`);
  assert.ok(cssOut.includes('.same-line { @apply z-[1]; }'), `CSS output:\n${cssOut}`);

  const htmlOut = readFileSync(htmlPath, 'utf8');
  assert.equal(htmlOut, [
    '<!-- tailwint-disable-next-line z-[1]: keep layer -->',
    '<div class="z-[1] shrink-0"></div>',
  ].join('\n'));

  const mdxOut = readFileSync(mdxPath, 'utf8');
  assert.equal(mdxOut, [
    '{/* tailwint-disable-next-line z-[1]: mdx demo */}',
    '<div className="z-[1] shrink-0" />',
  ].join('\n'));

  assert.equal(await run({ cwd: root, timeoutMs: 15_000 }), 0);
});
