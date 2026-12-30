import * as assert from 'assert';
import * as vscode from 'vscode';
import { DeclarationParser } from '../../core/DeclarationParser';
import { ImportManager } from '../../core/ImportManager';
import { NamespaceCache } from '../../core/NamespaceCache';
import { NamespaceResolver } from '../../core/NamespaceResolver';
import { PhpClassDetector } from '../../core/PhpClassDetector';
import { SortManager } from '../../core/SortManager';
import { PhpCodeActionProvider } from '../../features/CodeActionProvider';
import { ImportCommand } from '../../features/ImportCommand';
import { RemoveUnusedCommand } from '../../features/RemoveUnusedCommand';
import { SaveHandler } from '../../features/SaveHandler';
import { CacheEntry, DiagnosticCode } from '../../types';
import { createDocument, getText, openEditor } from './helper';

class StubCache extends NamespaceCache {
    constructor(private readonly names: Record<string, string[]>) { super(); }

    override lookup(className: string): CacheEntry[] {
        return (this.names[className] ?? []).map(fqcn => ({
            fqcn, className, uri: vscode.Uri.file(`/project/${fqcn.replace(/\\/g, '/')}.php`),
        }));
    }
}

suite('Regressions (VS Code Integration)', () => {
    const detector = new PhpClassDetector();
    const parser = new DeclarationParser();
    const sortManager = new SortManager(parser);
    const importManager = new ImportManager(parser, editor => sortManager.sortIfNeeded(editor));
    const removeCommand = new RemoveUnusedCommand(detector, parser);
    const config = () => vscode.workspace.getConfiguration('usewiselyPhpImportsAndNamespaces');

    async function applyEdits(document: vscode.TextDocument, edits: vscode.TextEdit[]): Promise<string> {
        const edit = new vscode.WorkspaceEdit();
        edit.set(document.uri, edits);
        assert.ok(await vscode.workspace.applyEdit(edit));
        return document.getText();
    }

    async function save(names: Record<string, string[]>, settings: string[], content: string): Promise<string> {
        for (const key of settings) { await config().update(key, true, vscode.ConfigurationTarget.Global); }
        try {
            const document = await createDocument(content);
            const handler = new SaveHandler(detector, parser, new StubCache(names), sortManager);
            return await applyEdits(document, handler.computeEdits(document));
        } finally {
            for (const key of settings) { await config().update(key, undefined, vscode.ConfigurationTarget.Global); }
        }
    }

    test('removing one name keeps the rest of a grouped import', async () => {
        const { editor } = await openEditor('<?php\n\nuse App\\{Foo, Bar};\n\nnew Bar();\n');
        assert.strictEqual(await removeCommand.removeUnused(editor), 1);
        assert.strictEqual(getText(editor), '<?php\n\nuse App\\{Bar};\n\nnew Bar();\n');
    });

    test('removing a multi-line grouped import removes all of it', async () => {
        const { editor } = await openEditor('<?php\n\nuse App\\{\n    Foo,\n    Bar,\n};\nuse App\\Baz;\n\nnew Baz();\n');
        assert.strictEqual(await removeCommand.removeUnused(editor), 2);
        assert.strictEqual(getText(editor), '<?php\n\nuse App\\Baz;\n\nnew Baz();\n');
    });

    test('a targeted removal leaves other unused imports alone', async () => {
        const { editor } = await openEditor('<?php\n\nuse App\\Foo;\nuse App\\Bar;\n');
        assert.strictEqual(await removeCommand.removeUnused(editor, { line: 3, name: 'Bar' }), 1);
        assert.strictEqual(getText(editor), '<?php\n\nuse App\\Foo;\n');
    });

    test('the quick fix acts on its diagnostic rather than the cursor or every import', async () => {
        const { editor, document } = await openEditor('<?php\n\nuse App\\Foo;\nuse App\\Bar;\n');
        editor.selection = new vscode.Selection(0, 0, 0, 0);
        const diagnostic = new vscode.Diagnostic(new vscode.Range(3, 8, 3, 11), 'unused');
        diagnostic.source = 'Usewisely - PHP Imports & Namespaces';
        diagnostic.code = DiagnosticCode.ClassNotUsed;

        const [action] = new PhpCodeActionProvider().provideCodeActions(document, diagnostic.range, {
            diagnostics: [diagnostic], triggerKind: vscode.CodeActionTriggerKind.Invoke, only: undefined,
        }, new vscode.CancellationTokenSource().token);
        await vscode.commands.executeCommand(action.command!.command, ...action.command!.arguments!);

        assert.strictEqual(getText(editor), '<?php\n\nuse App\\Foo;\n');
    });

    test('sorting keeps comments between imports and multi-line formatting', async () => {
        const { editor } = await openEditor(
            '<?php\n\nuse C\\C;\nuse B\\{\n    Y, // why\n    X,\n};\n// section\nuse D\\D;\nuse A\\A;\n');
        await sortManager.sort(editor);
        assert.strictEqual(getText(editor),
            '<?php\n\nuse B\\{\n    Y, // why\n    X,\n};\nuse C\\C;\n// section\nuse A\\A;\nuse D\\D;\n');
    });

    test('importing the first class does not fail in auto-sort', async () => {
        const { editor } = await openEditor('<?php\n\nnamespace App;\n\nclass Foo extends Base {}\n');
        await importManager.importClass(editor, 'Base', 'Lib\\Base');
        assert.ok(getText(editor).includes('use Lib\\Base;'));
    });

    test('import all continues past the first class and skips resolvable ones', async () => {
        const cache = new StubCache({
            Base: ['Lib\\Base'], Contract: ['Lib\\Contract'], Sibling: ['App\\Sibling'], Foo: ['App\\Foo'],
        });
        const command = new ImportCommand(detector, parser, new NamespaceResolver(cache), importManager);
        const { editor } = await openEditor(
            '<?php\n\nnamespace App;\n\nclass Foo extends Base implements Contract {\n    function a(Sibling $s) { Foo::b(); }\n}\n');
        await command.importAll();
        assert.deepStrictEqual(parser.getImportedClassNames(editor.document), ['Base', 'Contract']);
    });

    test('parser handles a namespace beside the opening tag and later PHP tags', async () => {
        const document = await createDocument('<?php namespace App;\n\necho 1;\n?>\n<p>\n<?php echo 2;\n');
        const { declarationLines } = parser.parse(document);
        assert.strictEqual(declarationLines.namespace, 1);
        assert.strictEqual(declarationLines.phpTag, 1);
    });

    test('commands see whole names containing underscores', async () => {
        const { editor } = await openEditor('<?php\n\nnew My_Class();\n');
        await importManager.changeSelectedClass(editor, new vscode.Selection(2, 5, 2, 5), 'Lib\\My_Class', true);
        assert.ok(getText(editor).includes('new \\Lib\\My_Class();'));
    });

    test('autoImportOnSave imports unambiguous classes only', async () => {
        const text = await save({ Foo: ['Lib\\Foo'], Bar: ['Lib\\Bar', 'Other\\Bar'] }, ['autoImportOnSave'],
            '<?php\n\nnamespace App;\n\nuse Lib\\Zed;\n\nnew Foo(); new Bar(); new Zed();\n');
        assert.strictEqual(text,
            '<?php\n\nnamespace App;\n\nuse Lib\\Foo;\nuse Lib\\Zed;\n\nnew Foo(); new Bar(); new Zed();\n');
    });

    test('all save actions combine', async () => {
        const text = await save({ Foo: ['Lib\\Foo'] }, ['autoImportOnSave', 'removeOnSave', 'sortOnSave'],
            '<?php\n\nnamespace App;\n\nuse Lib\\Old;\n\nnew Foo();\n');
        assert.strictEqual(text, '<?php\n\nnamespace App;\n\nuse Lib\\Foo;\n\nnew Foo();\n');
    });

    test('removeOnSave keeps used names of a group', async () => {
        const text = await save({}, ['removeOnSave'], '<?php\n\nuse App\\{Foo, Bar};\n\nnew Bar();\n');
        assert.strictEqual(text, '<?php\n\nuse App\\{Bar};\n\nnew Bar();\n');
    });
});
