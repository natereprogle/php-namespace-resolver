import * as vscode from 'vscode';
import { UseStatement, DeclarationLines, DeclarationResult, InsertPosition } from '../types';
import { getInsertPosition as computeInsertPosition } from './insertPosition';
import { CLASS_DECLARATION, NAMED_CLASS_DECLARATION, NAMESPACE_DECLARATION } from './phpSyntax';
import { parseUseStatement } from './useStatements';

export class DeclarationParser {
    /** If `pickedClass` is provided, throws if it's already imported. */
    parse(document: vscode.TextDocument, pickedClass?: string): DeclarationResult {
        const useStatements: UseStatement[] = [];
        const declarationLines: DeclarationLines = {
            phpTag: 0,
            declare: null,
            namespace: null,
            firstUseStatement: null,
            lastUseStatement: null,
            classDeclaration: null,
        };

        const lines = getLines(document);

        for (let line = 0; line < lines.length; line++) {
            const text = lines[line];

            // The opening tag can share its line with a declare or namespace. Only the first
            // one counts: templates reopen PHP further down.
            if (declarationLines.phpTag === 0 && text.startsWith('<?php')) {
                declarationLines.phpTag = line + 1;
            }

            if (/^\s*(?:<\?php\s+)?declare\s*\(/.test(text)) {
                declarationLines.declare ??= line + 1;
            }

            if (NAMESPACE_DECLARATION.test(text)) {
                declarationLines.namespace ??= line + 1;
            } else if (/^\s*use\s+[^(\s]/.test(text)) {
                // 'use Foo\Bar;', 'use function ...', 'use const ...' but not 'use ($var)' (closure use)
                const { entries, endLine } = parseUseStatement(lines, line);
                if (entries.length === 0) { continue; }

                if (pickedClass && entries.some(stmt => stmt.kind === 'class' && stmt.fqcn === pickedClass)) {
                    throw new Error('The class is already imported.');
                }

                useStatements.push(...entries);
                declarationLines.firstUseStatement ??= line + 1;
                declarationLines.lastUseStatement = endLine + 1;
                line = endLine;
            } else if (CLASS_DECLARATION.test(text)) {
                // Any later `use` is a trait
                declarationLines.classDeclaration = line + 1;
                break;
            }
        }

        return { useStatements, declarationLines };
    }

    getInsertPosition(declarationLines: DeclarationLines): InsertPosition {
        return computeInsertPosition(declarationLines);
    }

    getImportedClassNames(document: vscode.TextDocument): string[] {
        return this.parse(document).useStatements
            .filter(stmt => stmt.kind === 'class')
            .map(stmt => stmt.className);
    }

    getNamespace(document: vscode.TextDocument): string | null {
        for (const text of getLines(document)) {
            const match = text.match(NAMESPACE_DECLARATION);
            if (match) { return match[1] ?? null; }
            if (CLASS_DECLARATION.test(text)) { break; }
        }
        return null;
    }

    getDeclaredClassNames(document: vscode.TextDocument): string[] {
        return getLines(document).flatMap(text => text.match(NAMED_CLASS_DECLARATION)?.[1] ?? []);
    }
}

function getLines(document: vscode.TextDocument): string[] {
    return document.getText().split(/\r?\n/);
}
