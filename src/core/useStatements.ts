import { ImportKind, UseStatement } from '../types';

/** Drop comments so a trailing `// note` cannot end up inside a joined statement. */
function stripComments(line: string): string {
    return line.replace(/\/\*.*?\*\//g, ' ').replace(/(?:\/\/|#|\/\*).*$/, '');
}

/**
 * Read the `use` statement starting at `line`, following grouped or comma-separated
 * imports onto later lines. Falls back to the single line when it is never terminated.
 */
export function readUseStatement(lines: readonly string[], line: number): { text: string; endLine: number } {
    let text = stripComments(lines[line]).trim();
    let endLine = line;

    while (!text.includes(';') && (/\{[^}]*$/.test(text) || text.endsWith(',') || text.endsWith('}'))) {
        endLine++;
        if (endLine >= lines.length) {
            return { text: lines[line].trim(), endLine: line };
        }
        text += ' ' + stripComments(lines[endLine]).trim();
    }
    return { text, endLine };
}

/** Expand a `use` statement into one entry per imported name. */
export function parseUseStatement(lines: readonly string[], line: number): { entries: UseStatement[]; endLine: number } {
    const { text, endLine } = readUseStatement(lines, line);
    const match = text.match(/^use\s+(?:(function|const)\s+)?([^;]+);/);
    if (!match) { return { entries: [], endLine: line }; }

    const kind = (match[1] ?? 'class') as ImportKind;
    const group = match[2].match(/^(.*?)\\?\s*\{(.*)\}\s*$/);
    const prefix = group ? group[1].trim().replace(/^\\/, '') + '\\' : '';

    const entries = (group ? group[2] : match[2])
        .split(',')
        .map(entry => entry.trim())
        .filter(entry => entry)
        .map((entry): UseStatement => {
            // `use App\{Foo, function bar}` sets the kind per entry
            const parts = entry.match(/^(?:(function|const)\s+)?(.+?)(?:\s+as\s+(\w+))?$/)!;
            const fqcn = prefix + (group ? parts[2] : parts[2].replace(/^\\/, ''));
            const alias = parts[3] ?? null;
            return {
                text,
                line,
                fqcn,
                alias,
                className: alias ?? fqcn.split('\\').pop()!,
                kind: (parts[1] as ImportKind) ?? kind,
                endLine,
                nameLine: findEntryLine(lines, line, endLine, entry),
                entry,
            };
        });

    return { entries, endLine };
}

function findEntryLine(lines: readonly string[], line: number, endLine: number, entry: string): number {
    for (let i = line; i <= endLine; i++) {
        const parts = stripComments(lines[i]).replace(/^.*\{|^\s*use\s+(?:(?:function|const)\s+)?|[};].*$/g, '').split(',');
        if (parts.some(part => part.trim() === entry)) { return i; }
    }
    return line;
}

/**
 * Source of a `use` statement with only `kept` of its entries, or null when none are left.
 * `entries` are all entries of that one statement.
 */
export function renderUseStatement(
    lines: readonly string[],
    entries: readonly UseStatement[],
    kept: readonly UseStatement[]
): string | null {
    if (kept.length === 0) { return null; }

    const { line, text } = entries[0];
    const endLine = entries[0].endLine ?? line;
    const source = lines.slice(line, endLine + 1);
    if (kept.length === entries.length) { return source.join('\n'); }

    const removed = entries.filter(entry => !kept.includes(entry));
    const isGroup = text.includes('{');

    // Entries on a line of their own can be dropped without touching the rest of the group
    const removedLines = new Set(removed.map(entry => entry.nameLine));
    const ownLine = removed.every(entry =>
        stripComments(lines[entry.nameLine ?? line]).trim().replace(/\s*,$/, '') === entry.entry
    );
    if (isGroup && ownLine) {
        return source.filter((_, i) => !removedLines.has(line + i)).join('\n');
    }

    const indent = lines[line].match(/^\s*/)![0];
    const names = kept.map(entry => entry.entry);
    const tail = lines[endLine].substring(lines[endLine].indexOf(';') + 1);
    const head = text.match(isGroup ? /^[^{]*\{/ : /^use\s+(?:(?:function|const)\s+)?/)![0];
    if (!isGroup) { return `${indent}${head}${names.join(', ')};${tail}`; }
    return endLine === line
        ? `${indent}${head}${names.join(', ')}};${tail}`
        : `${indent}${head}\n${names.map(name => `${indent}    ${name},`).join('\n')}\n${indent}};${tail}`;
}

/** Group entries by the statement they came from, in document order. */
export function groupByStatement(statements: readonly UseStatement[]): UseStatement[][] {
    const groups = new Map<number, UseStatement[]>();
    for (const stmt of statements) {
        const group = groups.get(stmt.line);
        if (group) { group.push(stmt); } else { groups.set(stmt.line, [stmt]); }
    }
    return Array.from(groups.values()).sort((a, b) => a[0].line - b[0].line);
}
