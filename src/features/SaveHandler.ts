import * as vscode from 'vscode';
import { DeclarationParser } from '../core/DeclarationParser';
import { NamespaceCache } from '../core/NamespaceCache';
import { isResolvableWithoutImport } from '../core/NamespaceResolver';
import { PhpClassDetector } from '../core/PhpClassDetector';
import { SortManager } from '../core/SortManager';
import { findUnusedImports } from '../core/unusedImports';
import { builtInClasses } from '../data/builtInClasses';
import { UseStatement } from '../types';
import { getConfig } from '../utils/config';

/** Computes the edits for the `autoImportOnSave`, `removeOnSave` and `sortOnSave` settings. */
export class SaveHandler {
    constructor(
        private detector: PhpClassDetector,
        private parser: DeclarationParser,
        private cache: NamespaceCache,
        private sortManager: SortManager
    ) {}

    computeEdits(document: vscode.TextDocument): vscode.TextEdit[] {
        const { useStatements, declarationLines } = this.parser.parse(document);

        const added = getConfig('autoImportOnSave') ? this.findImports(document, useStatements) : [];
        const unused = getConfig('removeOnSave')
            ? findUnusedImports(document.getText(), useStatements, this.detector, getConfig('ignoreList'))
            : [];
        const kept = useStatements.filter(stmt => !unused.includes(stmt));

        const shouldSort = getConfig('sortOnSave') || (added.length > 0 && getConfig('autoSort'));
        if (shouldSort && kept.length > 0 && kept.length + added.length > 1) {
            return this.sortManager.computeSortEdits(document, kept, added);
        }

        const edits = this.sortManager.computeRemovalEdits(document, useStatements, unused);
        if (added.length > 0) {
            const pos = this.parser.getInsertPosition(declarationLines);
            const lines = added.map(fqcn => `use ${fqcn};`).sort();
            edits.push(vscode.TextEdit.insert(
                new vscode.Position(pos.line, 0),
                pos.prepend + lines.join('\n') + pos.append
            ));
        }
        return edits;
    }

    /** Saving must not prompt, so only classes with exactly one candidate are imported. */
    private findImports(document: vscode.TextDocument, useStatements: UseStatement[]): string[] {
        if (!this.cache.indexed) { return []; }

        const namespace = this.parser.getNamespace(document);
        const skip = new Set([
            ...getConfig('ignoreList'),
            ...this.parser.getDeclaredClassNames(document),
            ...useStatements.filter(s => s.kind === 'class').map(s => s.className),
        ]);

        const imports: string[] = [];
        for (const name of this.detector.detectAll(document.getText())) {
            if (skip.has(name) || isResolvableWithoutImport(this.cache, name, namespace)) { continue; }

            const candidates = new Set(this.cache.lookup(name).map(entry => entry.fqcn));
            if (builtInClasses.has(name)) { candidates.add(name); }
            if (candidates.size === 1) { imports.push(...candidates); }
        }
        return imports;
    }
}
