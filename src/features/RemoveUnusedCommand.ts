import * as vscode from 'vscode';
import { PhpClassDetector } from '../core/PhpClassDetector';
import { DeclarationParser } from '../core/DeclarationParser';
import { SortManager } from '../core/SortManager';
import { findUnusedImports } from '../core/unusedImports';
import { CLASS_DECLARATION } from '../core/phpSyntax';
import { CommandTarget } from '../types';
import { requireActiveEditor } from '../utils/editor';
import { showStatusMessage } from '../utils/statusBar';
import { getConfig } from '../utils/config';

export class RemoveUnusedCommand {
    constructor(
        private detector: PhpClassDetector,
        private parser: DeclarationParser
    ) {}

    async execute(target?: CommandTarget): Promise<void> {
        try {
            const editor = requireActiveEditor();
            const removed = await this.removeUnused(editor, target);
            if (removed > 0) {
                showStatusMessage(`$(check) Removed ${removed} unused import${removed > 1 ? 's' : ''}.`);
            } else {
                showStatusMessage('$(check) No unused imports found.');
            }
        } catch (error: any) {
            showStatusMessage(error.message);
        }
    }

    /** Remove every unused import, or only the one `target` points at. */
    async removeUnused(editor: vscode.TextEditor, target?: Pick<CommandTarget, 'line' | 'name'>): Promise<number> {
        const { document } = editor;
        const { useStatements } = this.parser.parse(document);
        const unusedStatements = findUnusedImports(
            document.getText(), useStatements, this.detector, getConfig('ignoreList')
        ).filter(stmt => !target || (stmt.nameLine === target.line && stmt.className === target.name));

        if (unusedStatements.length === 0) {
            return 0;
        }

        const edits = new SortManager(this.parser).computeRemovalEdits(document, useStatements, unusedStatements);
        await editor.edit(textEdit => {
            for (const edit of edits) {
                textEdit.replace(edit.range, edit.newText);
            }
        });

        await this.cleanupBlankLines(editor);

        return unusedStatements.length;
    }

    private async cleanupBlankLines(editor: vscode.TextEditor): Promise<void> {
        const document = editor.document;
        const linesToDelete: number[] = [];

        let inUseArea = false;
        let prevBlank = false;

        for (let line = 0; line < document.lineCount; line++) {
            const text = document.lineAt(line).text.trim();

            if (CLASS_DECLARATION.test(text)) { break; }

            if (text.startsWith('use ')) {
                inUseArea = true;
                prevBlank = false;
            } else if (inUseArea && text === '') {
                if (prevBlank) {
                    linesToDelete.push(line);
                }
                prevBlank = true;
            } else if (inUseArea && text !== '') {
                break;
            }
        }

        if (linesToDelete.length > 0) {
            await editor.edit(textEdit => {
                for (const line of linesToDelete.reverse()) {
                    textEdit.delete(document.lineAt(line).rangeIncludingLineBreak);
                }
            });
        }
    }
}
