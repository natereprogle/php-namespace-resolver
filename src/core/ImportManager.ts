import * as vscode from 'vscode';
import { UseStatement, DeclarationLines } from '../types';
import { DeclarationParser } from './DeclarationParser';
import { getConfig } from '../utils/config';
import { showStatusMessage } from '../utils/statusBar';
import { WORD_WITH_NAMESPACE } from '../utils/editor';
import { renderUseStatement } from './useStatements';

export class ImportManager {
    constructor(
        private parser: DeclarationParser,
        private sortCallback: (editor: vscode.TextEditor) => void | Thenable<boolean>
    ) {}

    async importClass(
        editor: vscode.TextEditor,
        selection: vscode.Selection | string,
        fqcn: string,
        replaceClassAfterImport: boolean = false
    ): Promise<void> {
        let result: { useStatements: UseStatement[]; declarationLines: DeclarationLines };

        try {
            result = this.parser.parse(editor.document, fqcn);
        } catch (error: any) {
            showStatusMessage(error.message);
            return;
        }

        const classBaseName = fqcn.match(/(\w+)/g)?.pop();
        if (!classBaseName) { return; }

        if (this.hasConflict(result.useStatements, classBaseName)) {
            await this.insertAsAlias(editor, selection, fqcn, result.useStatements, result.declarationLines);
        } else if (replaceClassAfterImport) {
            await this.importAndReplaceSelectedClass(editor, selection, classBaseName, fqcn, result.declarationLines);
        } else {
            await this.insert(editor, fqcn, result.declarationLines);
        }
    }

    async insert(
        editor: vscode.TextEditor,
        fqcn: string,
        declarationLines: DeclarationLines,
        alias: string | null = null
    ): Promise<void> {
        const pos = this.parser.getInsertPosition(declarationLines);
        const aliasStr = alias ? ` as ${alias}` : '';
        const statement = `${pos.prepend}use ${fqcn}${aliasStr};${pos.append}`;

        await editor.edit(textEdit => {
            textEdit.replace(new vscode.Position(pos.line, 0), statement);
        });

        if (getConfig('autoSort')) {
            await this.sortCallback(editor);
        }

        showStatusMessage('$(check) The class is imported.');
    }

    hasConflict(useStatements: UseStatement[], className: string): boolean {
        return useStatements.some(stmt => stmt.kind === 'class' && stmt.className === className);
    }

    private async insertAsAlias(
        editor: vscode.TextEditor,
        selection: vscode.Selection | string,
        fqcn: string,
        useStatements: UseStatement[],
        declarationLines: DeclarationLines
    ): Promise<void> {
        const alias = await vscode.window.showInputBox({
            placeHolder: 'Enter an alias or leave it empty to replace',
        });

        if (alias === undefined) {
            return;
        }

        if (this.hasConflict(useStatements, alias)) {
            showStatusMessage('This alias is already in use.');
            return this.insertAsAlias(editor, selection, fqcn, useStatements, declarationLines);
        }

        if (alias !== '') {
            await this.importAndReplaceSelectedClass(editor, selection, alias, fqcn, declarationLines, alias);
        } else {
            await this.replaceUseStatement(editor, fqcn, useStatements);
        }
    }

    private async replaceUseStatement(
        editor: vscode.TextEditor,
        fqcn: string,
        useStatements: UseStatement[]
    ): Promise<void> {
        const baseName = fqcn.split('\\').pop();
        const existing = useStatements.find(stmt => stmt.kind === 'class' && stmt.className === baseName);

        if (!existing) { return; }

        // Keep the other names when the replaced one is part of a grouped import
        const lines = editor.document.getText().split(/\r?\n/);
        const siblings = useStatements.filter(stmt => stmt.line === existing.line);
        const remaining = renderUseStatement(lines, siblings, siblings.filter(stmt => stmt !== existing));
        const endLine = existing.endLine ?? existing.line;

        await editor.edit(textEdit => {
            textEdit.replace(
                new vscode.Range(existing.line, 0, endLine, lines[endLine].length),
                `${remaining === null ? '' : remaining + '\n'}use ${fqcn};`
            );
        });

        if (getConfig('autoSort')) {
            await this.sortCallback(editor);
        }
    }

    private async importAndReplaceSelectedClass(
        editor: vscode.TextEditor,
        selection: vscode.Selection | string,
        replacingClassName: string,
        fqcn: string,
        declarationLines: DeclarationLines,
        alias: string | null = null
    ): Promise<void> {
        if (typeof selection !== 'string') {
            await this.changeSelectedClass(editor, selection, replacingClassName, false);
        }
        await this.insert(editor, fqcn, declarationLines, alias);
    }

    async changeSelectedClass(
        editor: vscode.TextEditor,
        selection: vscode.Selection,
        fqcn: string,
        prependBackslash: boolean
    ): Promise<void> {
        const wordRange = editor.document.getWordRangeAtPosition(
            selection.active,
            WORD_WITH_NAMESPACE
        );

        if (!wordRange) { return; }

        const prefix = prependBackslash && getConfig('leadingSeparator') ? '\\' : '';

        await editor.edit(textEdit => {
            textEdit.replace(wordRange, prefix + fqcn);
        });

        const endCol = wordRange.start.character + (prefix + fqcn).length;
        const newPos = new vscode.Position(wordRange.start.line, endCol);
        editor.selection = new vscode.Selection(newPos, newPos);
    }

    async changeMultipleSelectedClasses(
        editor: vscode.TextEditor,
        replacements: { selection: vscode.Selection; fqcn: string }[],
        prependBackslash: boolean
    ): Promise<void> {
        const prefix = prependBackslash && getConfig('leadingSeparator') ? '\\' : '';

        const edits: { range: vscode.Range; text: string }[] = [];
        for (const { selection, fqcn } of replacements) {
            const wordRange = editor.document.getWordRangeAtPosition(
                selection.active,
                WORD_WITH_NAMESPACE
            );
            if (wordRange) {
                edits.push({ range: wordRange, text: prefix + fqcn });
            }
        }

        if (edits.length === 0) { return; }

        await editor.edit(textEdit => {
            for (const { range, text } of edits) {
                textEdit.replace(range, text);
            }
        });
    }
}
