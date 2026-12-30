import * as vscode from 'vscode';
import { ResolvedNamespace } from '../types';
import { builtInClasses } from '../data/builtInClasses';
import { getConfig } from '../utils/config';
import { NamespaceCache } from './NamespaceCache';
import { extractNamespace } from './phpSyntax';

/** True when PHP finds the class without a `use`: same namespace, or global code using a built-in. */
export function isResolvableWithoutImport(
    cache: Pick<NamespaceCache, 'lookup'>,
    className: string,
    currentNamespace: string | null
): boolean {
    if (!currentNamespace && builtInClasses.has(className)) { return true; }

    const expectedFqcn = currentNamespace ? `${currentNamespace}\\${className}` : className;
    return cache.lookup(className).some(entry => entry.fqcn === expectedFqcn);
}

export class NamespaceResolver {
    constructor(private cache: NamespaceCache) {}

    isResolvableWithoutImport(className: string, currentNamespace: string | null): boolean {
        return isResolvableWithoutImport(this.cache, className, currentNamespace);
    }

    async resolve(className: string): Promise<ResolvedNamespace[]> {
        const results: ResolvedNamespace[] = [];

        const cached = this.cache.lookup(className);
        if (cached.length > 0) {
            for (const entry of cached) {
                const source = entry.uri.fsPath.replace(/\\/g, '/').includes('/vendor/') ? 'vendor' : 'project';
                results.push({ fqcn: entry.fqcn, source });
            }
        } else {
            const found = await this.searchFiles(className);
            results.push(...found);
        }

        if (builtInClasses.has(className)) {
            results.unshift({ fqcn: className, source: 'builtin' });
        }

        if (results.length === 0) {
            const files = await this.findFiles(className);
            if (files.length > 0) {
                results.push({ fqcn: className, source: 'global' });
            }
        }

        const priority: Record<string, number> = { builtin: 0, global: 1, project: 2, vendor: 3 };
        results.sort((a, b) => priority[a.source] - priority[b.source]);

        // The same class can be indexed twice, e.g. from two workspace folders
        const seen = new Set<string>();
        return results.filter(({ fqcn }) => !seen.has(fqcn) && seen.add(fqcn));
    }

    async pickNamespace(namespaces: ResolvedNamespace[]): Promise<string | undefined> {
        if (namespaces.length === 0) {
            return undefined;
        }

        if (namespaces.length === 1) {
            return namespaces[0].fqcn;
        }

        const items = namespaces.map(ns => ns.fqcn);
        return vscode.window.showQuickPick(items, {
            placeHolder: 'Select the namespace to import',
        });
    }

    /**
     * Find PHP files matching the given class name.
     * Scopes search to the workspace folder containing the active file
     * for multi-root workspace support.
     */
    private async findFiles(className: string): Promise<vscode.Uri[]> {
        const exclude = getConfig('exclude');
        const editor = vscode.window.activeTextEditor;

        if (editor) {
            const folder = vscode.workspace.getWorkspaceFolder(editor.document.uri);
            if (folder) {
                const pattern = new vscode.RelativePattern(folder, `**/${className}.php`);
                return vscode.workspace.findFiles(pattern, exclude);
            }
        }

        return vscode.workspace.findFiles(`**/${className}.php`, exclude);
    }

    private async searchFiles(className: string): Promise<ResolvedNamespace[]> {
        const files = await this.findFiles(className);
        const results: ResolvedNamespace[] = [];
        const seen = new Set<string>();

        for (const file of files) {
            const fileName = file.fsPath.replace(/^.*[\\/]/, '').split('.')[0];
            if (fileName !== className) { continue; }

            try {
                const raw = await vscode.workspace.fs.readFile(file);
                const text = Buffer.from(raw).toString('utf8');
                const namespace = extractNamespace(text);

                if (namespace) {
                    const fqcn = `${namespace}\\${className}`;
                    if (!seen.has(fqcn)) {
                        seen.add(fqcn);
                        const source = file.fsPath.replace(/\\/g, '/').includes('/vendor/') ? 'vendor' : 'project';
                        results.push({ fqcn, source });
                    }
                }
            } catch {}
        }

        return results;
    }
}
