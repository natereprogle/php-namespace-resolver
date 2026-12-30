import * as vscode from 'vscode';
import { ImportKind, UseStatement, SortMode } from '../types';
import { DeclarationParser } from './DeclarationParser';
import { getConfig } from '../utils/config';
import { groupByStatement, renderUseStatement } from './useStatements';

export class SortManager {
    constructor(private parser: DeclarationParser) {}

    sort(editor: vscode.TextEditor): Thenable<boolean> {
        const edits = this.computeSortEdits(editor.document);

        if (edits.length === 0) {
            throw new Error('Nothing to sort.');
        }

        return editor.edit(textEdit => {
            for (const edit of edits) {
                textEdit.replace(edit.range, edit.newText);
            }
        });
    }

    /** Sort when there is something to sort; unlike `sort`, a single import is not an error. */
    async sortIfNeeded(editor: vscode.TextEditor): Promise<boolean> {
        return this.computeSortEdits(editor.document).length > 0 && await this.sort(editor);
    }

    /**
     * Compute sort edits as TextEdit[] without applying them.
     * Returns empty array if nothing to sort.
     *
     * `kept` limits the result to those statements (e.g. after removing unused ones) and
     * `added` lists class names to import as part of the same edit.
     *
     * Code or comments between imports split them into sections that are sorted
     * separately, so that nothing but imports and blank lines is ever replaced.
     */
    computeSortEdits(document: vscode.TextDocument, kept?: UseStatement[], added: string[] = []): vscode.TextEdit[] {
        const { useStatements } = this.parser.parse(document);
        // Match by position, as `kept` may come from an earlier parse of the same document
        const id = (s: UseStatement) => `${s.line}:${s.kind}:${s.className}`;
        const keptIds = kept && new Set(kept.map(id));

        if ((kept ?? useStatements).length + added.length <= 1) { return []; }

        const lines = document.getText().split(/\r?\n/);
        const sections = this.splitSections(groupByStatement(useStatements), lines);
        const mode = getConfig('sortMode');

        return sections.map((section, index) => {
            const items: SortItem[] = [];
            for (const entries of section) {
                const text = renderUseStatement(lines, entries, entries.filter(e => !keptIds || keptIds.has(id(e))));
                if (text !== null) { items.push({ text: text.trimStart(), kind: entries[0].kind }); }
            }
            if (index === sections.length - 1) {
                items.push(...added.map(fqcn => ({ text: `use ${fqcn};`, kind: 'class' as const })));
            }

            const sorted = (['class', 'function', 'const'] as const)
                .map(kind => this.sortStatements(items.filter(item => item.kind === kind), mode))
                .filter(group => group.length > 0)
                .map(group => group.map(item => item.text).join('\n'))
                .join('\n\n');

            // Replace the entire section (eliminates blank line gaps)
            const firstLine = section[0][0].line;
            const lastLine = endLineOf(section[section.length - 1]);
            return sorted
                ? vscode.TextEdit.replace(new vscode.Range(firstLine, 0, lastLine, lines[lastLine].length), sorted)
                : vscode.TextEdit.delete(wholeLines(document, firstLine, lastLine));
        });
    }

    /** Edits deleting `removed`, keeping the other names of any grouped import they belong to. */
    computeRemovalEdits(
        document: vscode.TextDocument,
        useStatements: UseStatement[],
        removed: UseStatement[]
    ): vscode.TextEdit[] {
        const lines = document.getText().split(/\r?\n/);
        const edits: vscode.TextEdit[] = [];

        for (const entries of groupByStatement(useStatements)) {
            const kept = entries.filter(entry => !removed.includes(entry));
            if (kept.length === entries.length) { continue; }

            const { line } = entries[0];
            const endLine = endLineOf(entries);
            const text = renderUseStatement(lines, entries, kept);
            edits.push(text === null
                ? vscode.TextEdit.delete(wholeLines(document, line, endLine))
                : vscode.TextEdit.replace(new vscode.Range(line, 0, endLine, lines[endLine].length), text));
        }
        return edits;
    }

    private splitSections(statements: UseStatement[][], lines: string[]): UseStatement[][][] {
        const sections: UseStatement[][][] = [];
        let previousEnd = -1;

        for (const entries of statements) {
            const { line } = entries[0];
            const isAdjacent = sections.length > 0
                && lines.slice(previousEnd + 1, line).every(text => text.trim() === '');
            if (isAdjacent) {
                sections[sections.length - 1].push(entries);
            } else {
                sections.push([entries]);
            }
            previousEnd = endLineOf(entries);
        }
        return sections;
    }

    private sortStatements(statements: SortItem[], mode: SortMode): SortItem[] {
        const sorted = [...statements];

        switch (mode) {
            case 'alphabetical':
                sorted.sort((a, b) => {
                    return a.text.toLowerCase().localeCompare(b.text.toLowerCase());
                });
                break;

            case 'natural':
                sorted.sort((a, b) => {
                    return naturalCompare(a.text, b.text);
                });
                break;

            case 'length':
            default:
                sorted.sort((a, b) => {
                    if (a.text.length === b.text.length) {
                        return a.text.toLowerCase().localeCompare(b.text.toLowerCase());
                    }
                    return a.text.length - b.text.length;
                });
                break;
        }

        return sorted;
    }
}

interface SortItem {
    text: string;
    kind: ImportKind;
}

function endLineOf(entries: UseStatement[]): number {
    return entries[0].endLine ?? entries[0].line;
}

function wholeLines(document: vscode.TextDocument, first: number, last: number): vscode.Range {
    return new vscode.Range(new vscode.Position(first, 0), document.lineAt(last).rangeIncludingLineBreak.end);
}

function naturalCompare(a: string, b: string): number {
    const aParts = a.split(/(\d+)/);
    const bParts = b.split(/(\d+)/);

    for (let i = 0; i < Math.min(aParts.length, bParts.length); i++) {
        const aPart = aParts[i];
        const bPart = bParts[i];

        if (aPart === bPart) { continue; }

        const aNum = parseInt(aPart, 10);
        const bNum = parseInt(bPart, 10);

        if (!isNaN(aNum) && !isNaN(bNum)) {
            return aNum - bNum;
        }

        return aPart.localeCompare(bPart);
    }

    return aParts.length - bParts.length;
}
