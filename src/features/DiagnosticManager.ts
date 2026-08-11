import * as vscode from 'vscode';
import { PhpClassDetector, sanitizeForDiagnostics } from '../core/PhpClassDetector';
import { DeclarationParser } from '../core/DeclarationParser';
import { NamespaceCache } from '../core/NamespaceCache';
import { DiagnosticCode, UseStatement } from '../types';
import { builtInClasses } from '../data/builtInClasses';
import { getConfig } from '../utils/config';

const DIAGNOSTIC_SOURCE = 'PHP Namespace Resolver';

const EDIT_DEBOUNCE_MS = 400;

export class DiagnosticManager implements vscode.Disposable {
    private collection: vscode.DiagnosticCollection;
    private disposables: vscode.Disposable[] = [];
    private lastVersion = new Map<string, number>();
    private pendingEdits = new Map<string, ReturnType<typeof setTimeout>>();

    constructor(
        private detector: PhpClassDetector,
        private parser: DeclarationParser,
        private cache: NamespaceCache
    ) {
        this.collection = vscode.languages.createDiagnosticCollection('phpNamespaceResolver');

        this.disposables.push(
            // The index changed, so cached results are stale regardless of document version
            cache.onDidFinishIndexing(() => this.refreshVisible(true)),
            vscode.workspace.onDidOpenTextDocument(document => this.update(document)),
            vscode.window.onDidChangeVisibleTextEditors(() => this.refreshVisible()),
            vscode.workspace.onDidChangeTextDocument(event => this.scheduleUpdate(event.document)),
            vscode.workspace.onDidSaveTextDocument(document => {
                if (document.languageId !== 'php') { return; }
                this.update(document);
            }),
            vscode.workspace.onDidCloseTextDocument(document => {
                this.clear(document.uri);
            })
        );

        // Documents already open when the extension activated get no open event
        this.refreshVisible();
    }

    /** Coalesce keystrokes so diagnostics track edits without re-parsing on every character. */
    private scheduleUpdate(document: vscode.TextDocument): void {
        if (document.languageId !== 'php') { return; }

        const key = document.uri.toString();
        clearTimeout(this.pendingEdits.get(key));
        this.pendingEdits.set(key, setTimeout(() => {
            this.pendingEdits.delete(key);
            this.update(document);
        }, EDIT_DEBOUNCE_MS));
    }

    refreshVisible(force = false): void {
        for (const editor of vscode.window.visibleTextEditors) {
            if (editor.document.languageId === 'php') {
                this.update(editor.document, force);
            }
        }
    }

    update(document: vscode.TextDocument, force = false): void {
        if (document.languageId !== 'php') {
            this.collection.delete(document.uri);
            return;
        }

        // Skip if document hasn't changed since last update, unless the caller
        // knows the resolution inputs (i.e. the index) changed underneath us
        const key = document.uri.toString();
        const version = document.version;
        if (!force && this.lastVersion.get(key) === version) { return; }
        this.lastVersion.set(key, version);

        const text = document.getText();
        // Strings and non-PHPDoc comments blanked out, positions preserved
        const sanitized = sanitizeForDiagnostics(text);
        const ignoreList = getConfig('ignoreList');
        const detectedClasses = this.detector.detectAll(text).filter(cls => !ignoreList.includes(cls));
        const { useStatements } = this.parser.parse(document);
        const classUseStatements = useStatements.filter(s => s.kind === 'class');

        const diagnostics: vscode.Diagnostic[] = [];

        if (this.cache.indexed && getConfig('highlightNotImported')) {
            const importedClasses = classUseStatements.map(s => s.className);
            const currentNamespace = this.parser.getNamespace(document);
            const declaredClasses = this.parser.getDeclaredClassNames(document);
            diagnostics.push(...this.getNotImportedDiagnostics(document, sanitized, detectedClasses, importedClasses, currentNamespace, declaredClasses));
        }
        if (getConfig('highlightNotUsed')) {
            const filteredUseStatements = classUseStatements.filter(s => !ignoreList.includes(s.className));
            diagnostics.push(...this.getNotUsedDiagnostics(document, sanitized, detectedClasses, filteredUseStatements));
        }

        this.collection.set(document.uri, diagnostics);
    }

    getDiagnostics(uri: vscode.Uri): readonly vscode.Diagnostic[] {
        return this.collection.get(uri) ?? [];
    }

    clear(uri: vscode.Uri): void {
        const key = uri.toString();
        clearTimeout(this.pendingEdits.get(key));
        this.pendingEdits.delete(key);
        this.collection.delete(uri);
        this.lastVersion.delete(key);
    }

    clearAll(): void {
        for (const timer of this.pendingEdits.values()) { clearTimeout(timer); }
        this.pendingEdits.clear();
        this.collection.clear();
        this.lastVersion.clear();
    }

    dispose(): void {
        for (const timer of this.pendingEdits.values()) { clearTimeout(timer); }
        this.pendingEdits.clear();
        this.disposables.forEach(d => d.dispose());
        this.collection.dispose();
    }

    private isInSameNamespace(className: string, currentNamespace: string | null): boolean {
        const expectedFqcn = currentNamespace ? `${currentNamespace}\\${className}` : className;

        if (!currentNamespace && builtInClasses.has(className)) {
            return true;
        }

        const entries = this.cache.lookup(className);
        return entries.some(e => e.fqcn === expectedFqcn);
    }

    /**
     * True when the class name is used as a namespace prefix, e.g. `use App\Models;`
     * followed by `Models\User::query()`.
     *
     * Import lines are skipped, otherwise an import whose class name repeats one of
     * its own namespace segments (`use Carbon\Carbon;`) would always count as used.
     * Occurrences preceded by a backslash are skipped too: in `\App\Models\User` the
     * prefix is fully qualified and does not rely on the import.
     */
    private isUsedAsNamespacePrefix(
        document: vscode.TextDocument,
        sanitized: string,
        className: string
    ): boolean {
        const regex = new RegExp(`(?<![a-zA-Z0-9_\\\\])${escapeRegex(className)}\\\\`, 'g');
        let match: RegExpExecArray | null;

        while ((match = regex.exec(sanitized)) !== null) {
            const lineText = document.lineAt(document.positionAt(match.index)).text;
            // Top-level imports only; indented `use SomeTrait;` inside a class body is real usage
            if (/^(?:namespace|use)\s/.test(lineText)) { continue; }
            return true;
        }

        return false;
    }

    private getNotImportedDiagnostics(
        document: vscode.TextDocument,
        sanitized: string,
        detectedClasses: string[],
        importedClasses: string[],
        currentNamespace: string | null,
        declaredClasses: string[]
    ): vscode.Diagnostic[] {
        const notImported = detectedClasses.filter(cls =>
            !importedClasses.includes(cls) &&
            !declaredClasses.includes(cls) &&
            !this.isInSameNamespace(cls, currentNamespace)
        );

        const diagnostics: vscode.Diagnostic[] = [];

        for (const className of notImported) {
            const regex = new RegExp(
                `(?<![a-zA-Z0-9_\\\\])${escapeRegex(className)}(?![a-zA-Z0-9_\\\\])`,
                'g'
            );
            let match: RegExpExecArray | null;

            // Scan sanitized text so matches inside strings/comments are already blanked out
            while ((match = regex.exec(sanitized)) !== null) {

                const startPos = document.positionAt(match.index);
                const textLine = document.lineAt(startPos);

                if (/^(?:namespace|use)\s/.test(textLine.text)) {
                    continue;
                }

                // Defense-in-depth: skip lines that are clearly comment-only
                const trimmedLine = textLine.text.trimStart();
                if (
                    trimmedLine.startsWith('//') ||
                    (trimmedLine.startsWith('/*') && !trimmedLine.startsWith('/**')) ||
                    (trimmedLine.startsWith('#') && !trimmedLine.startsWith('#['))
                ) {
                    continue;
                }
                // Skip PHPDoc description lines (e.g., "* Returns a Logger based on config")
                // but keep @tag lines (e.g., "* @param Logger $logger")
                if (trimmedLine.startsWith('*') && !/@[a-z]/.test(trimmedLine)) {
                    continue;
                }
                const textBeforeMatch = textLine.text.substring(0, startPos.character);
                if (textBeforeMatch.includes('//')) {
                    continue;
                }

                const charBefore = textLine.text.charAt(startPos.character - 1);
                if (/\w/.test(charBefore)) {
                    continue;
                }

                const endPos = document.positionAt(match.index + match[0].length);
                const range = new vscode.Range(startPos, endPos);

                const diag = new vscode.Diagnostic(
                    range,
                    `Class '${className}' is not imported.`,
                    vscode.DiagnosticSeverity.Warning
                );
                diag.code = DiagnosticCode.ClassNotImported;
                diag.source = DIAGNOSTIC_SOURCE;
                diagnostics.push(diag);
            }
        }

        return diagnostics;
    }

    private getNotUsedDiagnostics(
        document: vscode.TextDocument,
        sanitized: string,
        detectedClasses: string[],
        useStatements: UseStatement[]
    ): vscode.Diagnostic[] {

        const diagnostics: vscode.Diagnostic[] = [];

        for (const stmt of useStatements) {
            if (!detectedClasses.includes(stmt.className) &&
                !this.isUsedAsNamespacePrefix(document, sanitized, stmt.className)) {
                const lineText = document.lineAt(stmt.line).text;
                const startChar = lineText.lastIndexOf(stmt.className);
                const range = new vscode.Range(
                    stmt.line, Math.max(0, startChar),
                    stmt.line, Math.max(0, startChar) + stmt.className.length
                );

                const diag = new vscode.Diagnostic(
                    range,
                    `Imported class '${stmt.className}' is not used.`,
                    vscode.DiagnosticSeverity.Warning
                );
                diag.code = DiagnosticCode.ClassNotUsed;
                diag.source = DIAGNOSTIC_SOURCE;
                diag.tags = [vscode.DiagnosticTag.Unnecessary];
                diagnostics.push(diag);
            }
        }

        return diagnostics;
    }
}

function escapeRegex(str: string): string {
    return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
