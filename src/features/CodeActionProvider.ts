import * as vscode from 'vscode';
import { CommandTarget, DiagnosticCode } from '../types';

export class PhpCodeActionProvider implements vscode.CodeActionProvider {
    static readonly providedCodeActionKinds = [
        vscode.CodeActionKind.QuickFix,
    ];

    provideCodeActions(
        document: vscode.TextDocument,
        range: vscode.Range | vscode.Selection,
        context: vscode.CodeActionContext,
        _token: vscode.CancellationToken
    ): vscode.CodeAction[] {
        const actions: vscode.CodeAction[] = [];

        for (const diagnostic of context.diagnostics) {
            if (diagnostic.source !== 'Usewisely - PHP Imports & Namespaces') {
                continue;
            }

            const target: CommandTarget = {
                uri: document.uri.toString(),
                line: diagnostic.range.start.line,
                character: diagnostic.range.start.character,
                name: document.getText(diagnostic.range),
            };

            if (diagnostic.code === DiagnosticCode.ClassNotImported) {
                actions.push(...this.createImportActions(diagnostic, target));
            }

            if (diagnostic.code === DiagnosticCode.ClassNotUsed) {
                actions.push(...this.createRemoveActions(diagnostic, target));
            }
        }

        return actions;
    }

    private createImportActions(diagnostic: vscode.Diagnostic, target: CommandTarget): vscode.CodeAction[] {
        const actions: vscode.CodeAction[] = [];

        const importAction = new vscode.CodeAction(
            `Import class`,
            vscode.CodeActionKind.QuickFix
        );
        importAction.command = {
            command: 'usewiselyPhpImportsAndNamespaces.import',
            title: 'Import Class',
            arguments: [target],
        };
        importAction.diagnostics = [diagnostic];
        importAction.isPreferred = true;
        actions.push(importAction);

        const expandAction = new vscode.CodeAction(
            `Expand to fully qualified name`,
            vscode.CodeActionKind.QuickFix
        );
        expandAction.command = {
            command: 'usewiselyPhpImportsAndNamespaces.expand',
            title: 'Expand Class',
            arguments: [target],
        };
        expandAction.diagnostics = [diagnostic];
        actions.push(expandAction);

        return actions;
    }

    private createRemoveActions(diagnostic: vscode.Diagnostic, target: CommandTarget): vscode.CodeAction[] {
        const actions: vscode.CodeAction[] = [];

        const removeOneAction = new vscode.CodeAction(
            `Remove unused import`,
            vscode.CodeActionKind.QuickFix
        );
        removeOneAction.command = {
            command: 'usewiselyPhpImportsAndNamespaces.removeUnused',
            title: 'Remove Unused Import',
            arguments: [target],
        };
        removeOneAction.diagnostics = [diagnostic];
        removeOneAction.isPreferred = true;
        actions.push(removeOneAction);

        return actions;
    }
}
