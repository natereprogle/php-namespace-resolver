import * as vscode from 'vscode';

import { PhpClassDetector } from './core/PhpClassDetector';
import { DeclarationParser } from './core/DeclarationParser';
import { NamespaceCache } from './core/NamespaceCache';
import { NamespaceResolver } from './core/NamespaceResolver';
import { ImportManager } from './core/ImportManager';
import { SortManager } from './core/SortManager';
import { NamespaceGenerator } from './core/NamespaceGenerator';
import { ImportCommand } from './features/ImportCommand';
import { ExpandCommand } from './features/ExpandCommand';
import { SortCommand } from './features/SortCommand';
import { GenerateNamespaceCommand } from './features/GenerateNamespaceCommand';

import { RemoveUnusedCommand } from './features/RemoveUnusedCommand';
import { DiagnosticManager } from './features/DiagnosticManager';
import { PhpCodeActionProvider } from './features/CodeActionProvider';
import { SaveHandler } from './features/SaveHandler';
import { asCommandTarget, resolveCommandEditor } from './utils/editor';
import { showStatusMessage, disposeStatusBar } from './utils/statusBar';

export function activate(context: vscode.ExtensionContext): void {
    const detector = new PhpClassDetector();
    const parser = new DeclarationParser();
    const cache = new NamespaceCache(context.storageUri);
    const resolver = new NamespaceResolver(cache);
    const sortManager = new SortManager(parser);
    const importManager = new ImportManager(parser, editor => sortManager.sortIfNeeded(editor));
    const generator = new NamespaceGenerator(parser);

    const importCommand = new ImportCommand(detector, parser, resolver, importManager);
    const expandCommand = new ExpandCommand(resolver, importManager);
    const sortCommand = new SortCommand(sortManager);
    const generateNsCommand = new GenerateNamespaceCommand(generator);
    const removeUnusedCommand = new RemoveUnusedCommand(detector, parser);
    const saveHandler = new SaveHandler(detector, parser, cache, sortManager);

    // Started first so that diagnostics know the index is not ready yet
    void cache.initialize();
    const diagnosticManager = new DiagnosticManager(detector, parser, cache);

    context.subscriptions.push(
        vscode.commands.registerCommand('usewiselyPhpImportsAndNamespaces.import', async (arg?: unknown) => {
            const target = asCommandTarget(arg);
            const editor = await resolveCommandEditor(target);
            if (!editor) { return; }
            if (target) {
                const position = new vscode.Position(target.line, target.character);
                await importCommand.importSingle(new vscode.Selection(position, position));
            } else if (editor.selections.length === 1) {
                await importCommand.importSingle(editor.selections[0]);
            } else {
                await importCommand.importMultiple(editor.selections);
            }
        }),

        vscode.commands.registerCommand('usewiselyPhpImportsAndNamespaces.importAll', () => {
            return importCommand.importAll();
        }),

        vscode.commands.registerCommand('usewiselyPhpImportsAndNamespaces.expand', async (arg?: unknown) => {
            const target = asCommandTarget(arg);
            const editor = await resolveCommandEditor(target);
            if (!editor) { return; }
            if (target) {
                const position = new vscode.Position(target.line, target.character);
                await expandCommand.expand(new vscode.Selection(position, position));
            } else if (editor.selections.length === 1) {
                await expandCommand.expand(editor.selections[0]);
            } else {
                await expandCommand.expandMultiple(editor.selections);
            }
        }),

        vscode.commands.registerCommand('usewiselyPhpImportsAndNamespaces.sort', () => {
            return sortCommand.execute();
        }),

        vscode.commands.registerCommand('usewiselyPhpImportsAndNamespaces.generateNamespace', () => {
            return generateNsCommand.execute();
        }),

        vscode.commands.registerCommand('usewiselyPhpImportsAndNamespaces.removeUnused', async (arg?: unknown) => {
            const target = asCommandTarget(arg);
            await resolveCommandEditor(target);
            return removeUnusedCommand.execute(target);
        }),

        vscode.commands.registerCommand('usewiselyPhpImportsAndNamespaces.rebuildIndex', async () => {
            await cache.rebuild();
            showStatusMessage('$(check) Usewisely - PHP Imports & Namespaces: Index rebuilt.');
        }),
    );

    context.subscriptions.push(
        vscode.languages.registerCodeActionsProvider(
            { language: 'php', scheme: 'file' },
            new PhpCodeActionProvider(),
            { providedCodeActionKinds: PhpCodeActionProvider.providedCodeActionKinds }
        )
    );

    context.subscriptions.push(
        vscode.workspace.onWillSaveTextDocument(event => {
            if (!event || event.document.languageId !== 'php') { return; }

            event.waitUntil(Promise.resolve(saveHandler.computeEdits(event.document)));
        })
    );

    context.subscriptions.push(
        vscode.workspace.onDidChangeConfiguration(event => {
            if (event.affectsConfiguration('usewiselyPhpImportsAndNamespaces.exclude')) {
                void cache.rebuild();
            } else if (event.affectsConfiguration('usewiselyPhpImportsAndNamespaces')) {
                diagnosticManager.refreshVisible(true);
            }
        })
    );

    context.subscriptions.push(cache, diagnosticManager);
}

export function deactivate(): void {
    disposeStatusBar();
}
