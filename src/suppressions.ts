/**
 * Inline and file-level diagnostic suppression comments.
 *
 * Supported directives (in JS/TS/JSX, HTML/Vue/Svelte/Astro, MDX, and CSS comments):
 *   tailwint-disable [targets...] [: reason]
 *   tailwint-enable [targets...] [: reason]
 *   tailwint-disable-next-line [targets...] [: reason]
 *   tailwint-disable-line [targets...] [: reason]
 *
 * Targets are space- or comma-separated class names (e.g. `rounded-[4px]`) or
 * diagnostic codes/aliases (`conflict` / `cssConflict`, `canonical` / `suggestCanonicalClasses`).
 * Omitting targets suppresses all diagnostics in that scope.
 */

export interface SuppressionRule {
  classes: Set<string>;
  codes: Set<string>;
}

export interface FileSuppressions {
  isSuppressed(line: number, className: string, code?: string): boolean;
}

interface LineIndex {
  lineOffsets: number[];
  lineLengths: number[];
  lineOfOffset(offset: number): number;
  sliceRange(range: DiagnosticRange | undefined): string;
}

interface DiagnosticPosition {
  line: number;
  character: number;
}

interface DiagnosticRange {
  start: DiagnosticPosition;
  end: DiagnosticPosition;
}

type DirectiveKind =
  | "tailwint-disable"
  | "tailwint-enable"
  | "tailwint-disable-next-line"
  | "tailwint-disable-line";

interface BlockDirective {
  line: number;
  kind: "disable" | "enable";
  rule: SuppressionRule;
}

interface CommentSpan {
  body: string;
  startOffset: number;
  endOffset: number;
}

const CODE_ALIASES: Record<string, string> = {
  conflict: "cssConflict",
  canonical: "suggestCanonicalClasses",
  cssConflict: "cssConflict",
  suggestCanonicalClasses: "suggestCanonicalClasses",
  invalidApply: "invalidApply",
  invalidScreen: "invalidScreen",
  invalidVariant: "invalidVariant",
  invalidConfigPath: "invalidConfigPath",
  invalidTailwindDirective: "invalidTailwindDirective",
  invalidSourceDirective: "invalidSourceDirective",
  recommendedVariantOrder: "recommendedVariantOrder",
  usedBlocklistedClass: "usedBlocklistedClass",
};

const NO_SUPPRESSIONS: FileSuppressions = {
  isSuppressed: () => false,
};

function buildLineIndex(content: string): LineIndex {
  const lineOffsets = [0];
  const lineLengths: number[] = [];
  let lineStart = 0;

  for (const match of content.matchAll(/\r\n|\r|\n/g)) {
    const idx = match.index!;
    lineLengths.push(idx - lineStart);
    lineStart = idx + match[0].length;
    lineOffsets.push(lineStart);
  }
  lineLengths.push(content.length - lineStart);

  function lineOfOffset(offset: number): number {
    let lo = 0;
    let hi = lineOffsets.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (lineOffsets[mid] <= offset) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }

  function toOffset(pos: DiagnosticPosition): number {
    if (pos.line >= lineOffsets.length) return content.length;
    return lineOffsets[pos.line] + Math.min(pos.character, lineLengths[pos.line]);
  }

  function sliceRange(range: DiagnosticRange | undefined): string {
    if (!range?.start || !range?.end) return "";
    const { start, end } = range;
    if (
      !Number.isInteger(start.line) || !Number.isInteger(start.character)
      || !Number.isInteger(end.line) || !Number.isInteger(end.character)
      || start.line < 0 || start.character < 0 || end.line < 0 || end.character < 0
    ) {
      return "";
    }
    const startOff = toOffset(start);
    const endOff = toOffset(end);
    return endOff > startOff ? content.slice(startOff, endOff) : "";
  }

  return { lineOffsets, lineLengths, lineOfOffset, sliceRange };
}

function isIdentChar(ch: string | undefined): boolean {
  return ch !== undefined && /[A-Za-z0-9_$]/.test(ch);
}

/**
 * Checks whether `targetCol` falls inside a same-line quoted literal, while
 * ignoring apostrophes inside prose/JSX text contractions like `It's`.
 */
function isInsideSameLineQuotes(line: string, targetCol: number): boolean {
  let quote: string | null = null;
  let startCol = -1;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote) {
      if (ch === "\\") {
        i++;
        continue;
      }
      if (ch === quote) {
        if (startCol < targetCol && targetCol < i) return true;
        quote = null;
        startCol = -1;
      }
    } else if (ch === '"' || ch === "`" || (ch === "'" && !isIdentChar(line[i - 1]))) {
      quote = ch;
      startCol = i;
    }
  }
  return false;
}

function extractCssComments(content: string, baseOffset = 0): CommentSpan[] {
  const spans: CommentSpan[] = [];
  let i = 0;
  let quote: string | null = null;

  while (i < content.length) {
    const ch = content[i];
    if (quote) {
      if (ch === "\\") {
        i += 2;
        continue;
      }
      if (ch === quote) quote = null;
      i++;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      i++;
      continue;
    }
    if (ch === "/" && content[i + 1] === "*") {
      const end = content.indexOf("*/", i + 2);
      const endOffset = end === -1 ? content.length : end + 2;
      const body = content.slice(i + 2, end === -1 ? content.length : end);
      spans.push({ body, startOffset: baseOffset + i, endOffset: baseOffset + endOffset });
      i = endOffset;
      continue;
    }
    i++;
  }
  return spans;
}

function extractJsLikeComments(
  content: string,
  lineIndex: LineIndex,
  baseOffset = 0,
): CommentSpan[] {
  const spans: CommentSpan[] = [];
  const pattern = /\/\*([\s\S]*?)\*\/|\/\/([^\r\n]*)/g;

  for (const match of content.matchAll(pattern)) {
    const relStart = match.index!;
    const absStart = baseOffset + relStart;
    const line = lineIndex.lineOfOffset(absStart);
    const lineStart = lineIndex.lineOffsets[line];
    const lineEnd = lineStart + lineIndex.lineLengths[line];
    const relLineStart = Math.max(0, lineStart - baseOffset);
    const relLineEnd = Math.max(relLineStart, lineEnd - baseOffset);
    const lineText = content.slice(relLineStart, relLineEnd);
    const col = relStart - relLineStart;

    if (isInsideSameLineQuotes(lineText, col)) continue;

    if (match[1] !== undefined) {
      spans.push({
        body: match[1],
        startOffset: absStart,
        endOffset: absStart + match[0].length,
      });
    } else {
      spans.push({
        body: match[2],
        startOffset: absStart,
        endOffset: absStart + match[0].length,
      });
    }
  }
  return spans;
}

function extractMdxComments(content: string): CommentSpan[] {
  const spans: CommentSpan[] = [];
  // Skip fenced code blocks (``` or ~~~) so documentation examples don't trigger directives.
  const pattern = /^([ \t]*(?:`{3,}|~{3,})[^\r\n]*[\r\n][\s\S]*?^[ \t]*(?:`{3,}|~{3,})[ \t]*$)|<!--([\s\S]*?)-->|\{\/\*([\s\S]*?)\*\/\}/gm;

  for (const match of content.matchAll(pattern)) {
    if (match[1] !== undefined) continue;
    const startOffset = match.index!;
    const endOffset = startOffset + match[0].length;
    const body = match[2] !== undefined ? match[2] : match[3];
    spans.push({ body, startOffset, endOffset });
  }
  return spans;
}

function extractHtmlComments(content: string, lineIndex: LineIndex): CommentSpan[] {
  const spans: CommentSpan[] = [];
  const pattern = /<script\b[^>]*>([\s\S]*?)<\/script>|<style\b[^>]*>([\s\S]*?)<\/style>|<!--([\s\S]*?)-->|\{\/\*([\s\S]*?)\*\/\}/gi;

  for (const match of content.matchAll(pattern)) {
    const startOffset = match.index!;
    if (match[1] !== undefined) {
      const innerStart = startOffset + match[0].indexOf(">") + 1;
      spans.push(...extractJsLikeComments(match[1], lineIndex, innerStart));
    } else if (match[2] !== undefined) {
      const innerStart = startOffset + match[0].indexOf(">") + 1;
      spans.push(...extractCssComments(match[2], innerStart));
    } else {
      const body = match[3] !== undefined ? match[3] : match[4];
      spans.push({ body, startOffset, endOffset: startOffset + match[0].length });
    }
  }
  return spans;
}

function extractComments(content: string, languageId: string, lineIndex: LineIndex): CommentSpan[] {
  if (languageId === "css") return extractCssComments(content);
  if (languageId === "html") return extractHtmlComments(content, lineIndex);
  if (languageId === "mdx") return extractMdxComments(content);
  return extractJsLikeComments(content, lineIndex);
}

/**
 * Split target list from optional `: reason` suffix.
 * A colon starts the reason only at bracket/paren/quote depth 0 when followed
 * by whitespace or end-of-string, so Tailwind variants like `hover:rounded-[4px]`
 * and arbitrary values like `supports-[display:grid]:grid` stay intact.
 */
function splitTargetsPart(remainder: string): string {
  const text = remainder.trimStart();
  let bracketDepth = 0;
  let parenDepth = 0;
  let quote: string | null = null;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === "\\") {
        i++;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
    } else if (ch === "[") {
      bracketDepth++;
    } else if (ch === "]") {
      if (bracketDepth > 0) bracketDepth--;
    } else if (ch === "(") {
      parenDepth++;
    } else if (ch === ")") {
      if (parenDepth > 0) parenDepth--;
    } else if (
      ch === ":"
      && bracketDepth === 0
      && parenDepth === 0
      && (i + 1 === text.length || /\s/.test(text[i + 1]))
    ) {
      return text.slice(0, i);
    }
  }
  return text;
}

/**
 * Split target tokens on whitespace or top-level commas without splitting commas
 * inside arbitrary values like `bg-[rgb(0,0,0)]` or `grid-cols-[1fr,2fr]`.
 */
function splitTargetTokens(targetsText: string): string[] {
  const tokens: string[] = [];
  let bracketDepth = 0;
  let parenDepth = 0;
  let quote: string | null = null;
  let tokenStart = -1;

  for (let i = 0; i <= targetsText.length; i++) {
    const ch = i < targetsText.length ? targetsText[i] : "";
    const atTopLevel = bracketDepth === 0 && parenDepth === 0 && !quote;
    const isSeparator = i === targetsText.length || (atTopLevel && (ch === "," || /\s/.test(ch)));

    if (isSeparator) {
      if (tokenStart !== -1) {
        tokens.push(targetsText.slice(tokenStart, i));
        tokenStart = -1;
      }
      continue;
    }

    if (tokenStart === -1) tokenStart = i;

    if (quote) {
      if (ch === "\\") {
        i++;
        continue;
      }
      if (ch === quote) quote = null;
    } else if (ch === "'" || ch === '"') {
      quote = ch;
    } else if (ch === "[") {
      bracketDepth++;
    } else if (ch === "]") {
      if (bracketDepth > 0) bracketDepth--;
    } else if (ch === "(") {
      parenDepth++;
    } else if (ch === ")") {
      if (parenDepth > 0) parenDepth--;
    }
  }

  return tokens;
}

function parseRule(remainder: string): SuppressionRule {
  const targetsText = splitTargetsPart(remainder);
  const tokens = splitTargetTokens(targetsText);
  const classes = new Set<string>();
  const codes = new Set<string>();

  for (const token of tokens) {
    if (Object.hasOwn(CODE_ALIASES, token)) {
      codes.add(CODE_ALIASES[token]);
    } else {
      classes.add(token);
    }
  }
  return { classes, codes };
}

function parseDirective(body: string): { kind: DirectiveKind; rule: SuppressionRule } | null {
  const normalized = body
    .split(/\r\n|\r|\n/)
    .map((line, i) => (i === 0 ? line : line.replace(/^\s*\*(?!\/)\s?/, " ")))
    .join(" ")
    .trim();

  const match = normalized.match(
    /^(tailwint-disable-next-line|tailwint-disable-line|tailwint-disable|tailwint-enable)(?=$|[\s:])(.*)$/,
  );
  if (!match) return null;

  return {
    kind: match[1] as DirectiveKind,
    rule: parseRule(match[2]),
  };
}

function ruleMatches(rule: SuppressionRule, className: string, code?: string): boolean {
  if (rule.classes.size === 0 && rule.codes.size === 0) return true;
  if (className && rule.classes.has(className)) return true;
  if (code && rule.codes.has(code)) return true;
  return false;
}

function isBlockSuppressed(
  blocks: BlockDirective[],
  line: number,
  className: string,
  code?: string,
): boolean {
  let allDisabled = false;
  const disabledClasses = new Set<string>();
  const disabledCodes = new Set<string>();
  const enabledClassesAfterAll = new Set<string>();
  const enabledCodesAfterAll = new Set<string>();

  for (const b of blocks) {
    if (b.line > line) break;
    const isWildcard = b.rule.classes.size === 0 && b.rule.codes.size === 0;

    if (b.kind === "disable") {
      if (isWildcard) {
        allDisabled = true;
        enabledClassesAfterAll.clear();
        enabledCodesAfterAll.clear();
      } else {
        for (const cls of b.rule.classes) {
          disabledClasses.add(cls);
          enabledClassesAfterAll.delete(cls);
        }
        for (const c of b.rule.codes) {
          disabledCodes.add(c);
          enabledCodesAfterAll.delete(c);
        }
      }
    } else {
      if (isWildcard) {
        allDisabled = false;
        disabledClasses.clear();
        disabledCodes.clear();
        enabledClassesAfterAll.clear();
        enabledCodesAfterAll.clear();
      } else {
        for (const cls of b.rule.classes) {
          disabledClasses.delete(cls);
          if (allDisabled) enabledClassesAfterAll.add(cls);
        }
        for (const c of b.rule.codes) {
          disabledCodes.delete(c);
          if (allDisabled) enabledCodesAfterAll.add(c);
        }
      }
    }
  }

  if (allDisabled) {
    const explicitlyEnabled =
      (className !== "" && enabledClassesAfterAll.has(className))
      || (code !== undefined && enabledCodesAfterAll.has(code));
    if (!explicitlyEnabled) return true;
  }

  if (className !== "" && disabledClasses.has(className)) return true;
  if (code !== undefined && disabledCodes.has(code)) return true;
  return false;
}

export function parseSuppressions(
  content: string,
  languageId: string,
): { suppressions: FileSuppressions; lineIndex: LineIndex } {
  const lineIndex = buildLineIndex(content);
  if (!content.includes("tailwint-")) {
    return { suppressions: NO_SUPPRESSIONS, lineIndex };
  }

  const lineRules = new Map<number, SuppressionRule[]>();
  const blocks: BlockDirective[] = [];
  const comments = extractComments(content, languageId, lineIndex);

  for (const comment of comments) {
    const parsed = parseDirective(comment.body);
    if (!parsed) continue;

    const startLine = lineIndex.lineOfOffset(comment.startOffset);
    const endLine = lineIndex.lineOfOffset(Math.max(comment.startOffset, comment.endOffset - 1));

    if (parsed.kind === "tailwint-disable-line") {
      const list = lineRules.get(endLine) ?? [];
      list.push(parsed.rule);
      lineRules.set(endLine, list);
    } else if (parsed.kind === "tailwint-disable-next-line") {
      const targetLine = endLine + 1;
      const list = lineRules.get(targetLine) ?? [];
      list.push(parsed.rule);
      lineRules.set(targetLine, list);
    } else if (parsed.kind === "tailwint-disable") {
      blocks.push({ line: endLine, kind: "disable", rule: parsed.rule });
    } else {
      blocks.push({ line: startLine, kind: "enable", rule: parsed.rule });
    }
  }

  if (lineRules.size === 0 && blocks.length === 0) {
    return { suppressions: NO_SUPPRESSIONS, lineIndex };
  }

  return {
    lineIndex,
    suppressions: {
      isSuppressed(line: number, className: string, code?: string): boolean {
        const rules = lineRules.get(line);
        if (rules?.some((rule) => ruleMatches(rule, className, code))) {
          return true;
        }
        return blocks.length > 0 && isBlockSuppressed(blocks, line, className, code);
      },
    },
  };
}

/** Filter raw LSP diagnostics to actionable (error/warning), unsuppressed issues. */
export function filterDiagnostics(
  content: string,
  languageId: string,
  diagnostics: any[],
): any[] {
  const actionable = diagnostics.filter(
    (d: any) => d.severity === 1 || d.severity === 2,
  );
  if (actionable.length === 0 || !content.includes("tailwint-")) {
    return actionable;
  }

  const { suppressions, lineIndex } = parseSuppressions(content, languageId);
  return actionable.filter((d: any) => {
    const line = d.range?.start?.line;
    if (!Number.isInteger(line) || line < 0) return true;
    const className = lineIndex.sliceRange(d.range);
    return !suppressions.isSuppressed(line, className, d.code);
  });
}
