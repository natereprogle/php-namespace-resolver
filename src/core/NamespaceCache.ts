import * as vscode from 'vscode';
import { CacheEntry, PersistedIndex } from '../types';
import { getConfig } from '../utils/config';
import { showStatusMessage } from '../utils/statusBar';
import { extractDeclarations } from './phpSyntax';

export class NamespaceCache implements vscode.Disposable {
    private static readonly INDEX_VERSION = 3;
    private static readonly INDEX_FILE_NAME = 'namespace-index.json';

    private cache = new Map<string, CacheEntry[]>();
    private fileIndex = new Map<string, { mtime: number; entries: { fqcn: string; className: string }[] }>();
    private watcher: vscode.FileSystemWatcher | undefined;
    private initialized = false;
    private _indexed = true;
    private building: Promise<void> | undefined;
    private persistTimer: ReturnType<typeof setTimeout> | undefined;
    private pendingChanges = new Map<string, ReturnType<typeof setTimeout>>();

    private readonly _onDidFinishIndexing = new vscode.EventEmitter<void>();
    readonly onDidFinishIndexing = this._onDidFinishIndexing.event;

    constructor(private readonly storageUri?: vscode.Uri) {}

    get indexed(): boolean {
        return this._indexed;
    }

    async initialize(): Promise<void> {
        if (this.initialized) { return; }
        this.initialized = true;
        // Nothing can be resolved until the index is loaded
        this._indexed = false;

        const loaded = await this.loadPersistedIndex();

        if (loaded) {
            this._indexed = true;
            this._onDidFinishIndexing.fire();
            await this.incrementalUpdate();
            await this.persistIndex();
        } else {
            await this.buildIndex();
            await this.persistIndex();
        }

        this.watcher = vscode.workspace.createFileSystemWatcher('**/*.php');
        this.watcher.onDidCreate(uri => this.onFileChange(uri));
        this.watcher.onDidChange(uri => this.onFileChange(uri));
        this.watcher.onDidDelete(uri => this.onFileDelete(uri));
    }

    lookup(className: string): CacheEntry[] {
        return this.cache.get(className) ?? [];
    }

    async rebuild(): Promise<void> {
        // Clearing the maps under a running build would lose the files it already indexed
        await this.building;
        this.cache.clear();
        this.fileIndex.clear();
        await this.buildIndex();
        await this.persistIndex();
    }

    has(className: string): boolean {
        return this.cache.has(className) && this.cache.get(className)!.length > 0;
    }

    dispose(): void {
        clearTimeout(this.persistTimer);
        for (const timer of this.pendingChanges.values()) { clearTimeout(timer); }
        this.pendingChanges.clear();
        this.watcher?.dispose();
        this._onDidFinishIndexing.dispose();
        this.cache.clear();
        this.fileIndex.clear();
    }

    private buildIndex(): Promise<void> {
        this.building ??= this.runBuild().finally(() => { this.building = undefined; });
        return this.building;
    }

    private async runBuild(): Promise<void> {
        this._indexed = false;

        showStatusMessage('$(sync~spin) Usewisely - PHP Imports & Namespaces: Indexing...', 60000);

        try {
            const exclude = getConfig('exclude');
            const files = await vscode.workspace.findFiles('**/*.php', exclude);

            const BATCH_SIZE = 64;
            for (let i = 0; i < files.length; i += BATCH_SIZE) {
                const batch = files.slice(i, i + BATCH_SIZE);
                await Promise.all(batch.map(uri => this.indexFile(uri)));
            }
        } finally {
            showStatusMessage('$(check) Usewisely - PHP Imports & Namespaces: Indexing complete.', 3000);
            this._indexed = true;
            this._onDidFinishIndexing.fire();
        }
    }

    private async loadPersistedIndex(): Promise<boolean> {
        if (!this.storageUri) { return false; }

        try {
            const indexUri = vscode.Uri.joinPath(this.storageUri, NamespaceCache.INDEX_FILE_NAME);
            const raw = await vscode.workspace.fs.readFile(indexUri);
            const json: PersistedIndex = JSON.parse(Buffer.from(raw).toString('utf8'));

            if (json.version !== NamespaceCache.INDEX_VERSION) { return false; }

            for (const [uriString, fileData] of Object.entries(json.files)) {
                const uri = vscode.Uri.parse(uriString);
                this.fileIndex.set(uriString, { mtime: fileData.mtime, entries: fileData.entries });

                for (const entry of fileData.entries) {
                    const cacheEntry: CacheEntry = { fqcn: entry.fqcn, uri, className: entry.className };
                    if (!this.cache.has(entry.className)) {
                        this.cache.set(entry.className, []);
                    }
                    this.cache.get(entry.className)!.push(cacheEntry);
                }
            }

            return true;
        } catch {
            return false;
        }
    }

    private async incrementalUpdate(): Promise<void> {
        showStatusMessage('$(sync~spin) Usewisely - PHP Imports & Namespaces: Updating index...', 60000);

        try {
            const exclude = getConfig('exclude');
            const files = await vscode.workspace.findFiles('**/*.php', exclude);

            const STAT_BATCH = 256;
            const toIndex: vscode.Uri[] = [];
            const seenUris = new Set<string>();
            let removed = false;

            for (let i = 0; i < files.length; i += STAT_BATCH) {
                const batch = files.slice(i, i + STAT_BATCH);
                const results = await Promise.all(batch.map(async (uri) => {
                    const uriString = uri.toString();
                    seenUris.add(uriString);
                    const existing = this.fileIndex.get(uriString);

                    if (!existing) { return uri; }

                    try {
                        const stat = await vscode.workspace.fs.stat(uri);
                        if (stat.mtime !== existing.mtime) { return uri; }
                    } catch {
                        this.removeFile(uri);
                    }
                    return null;
                }));
                for (const uri of results) {
                    if (uri) { toIndex.push(uri); }
                }
            }

            for (const uriString of this.fileIndex.keys()) {
                if (!seenUris.has(uriString)) {
                    this.removeFile(vscode.Uri.parse(uriString));
                    removed = true;
                }
            }

            const INDEX_BATCH = 64;
            for (let i = 0; i < toIndex.length; i += INDEX_BATCH) {
                const batch = toIndex.slice(i, i + INDEX_BATCH);
                await Promise.all(batch.map(uri => this.indexFile(uri)));
            }

            const changed = removed || toIndex.length > 0;

            if (changed) {
                this._onDidFinishIndexing.fire();
            }
        } finally {
            showStatusMessage('$(check) Usewisely - PHP Imports & Namespaces: Index up to date.', 3000);
        }
    }

    /**
     * (Re)index a single file. Returns true when the file's declarations changed,
     * so callers can notify listeners whose results depend on them.
     */
    private async indexFile(uri: vscode.Uri): Promise<boolean> {
        try {
            const [raw, stat] = await Promise.all([
                vscode.workspace.fs.readFile(uri),
                vscode.workspace.fs.stat(uri),
            ]);
            const text = Buffer.from(raw).toString('utf8');

            const uriString = uri.toString();
            const previous = this.fileIndex.get(uriString)?.entries ?? [];

            this.removeFile(uri);

            const entries = extractDeclarations(text);
            for (const { fqcn, className } of entries) {
                const cached = this.cache.get(className);
                if (cached) {
                    cached.push({ fqcn, uri, className });
                } else {
                    this.cache.set(className, [{ fqcn, uri, className }]);
                }
            }

            this.fileIndex.set(uriString, { mtime: stat.mtime, entries });

            return !NamespaceCache.sameDeclarations(previous, entries);
        } catch {
            return false;
        }
    }

    /** Compare declaration sets by FQCN — the FQCN carries both namespace and class name. */
    private static sameDeclarations(
        a: { fqcn: string }[],
        b: { fqcn: string }[]
    ): boolean {
        if (a.length !== b.length) { return false; }
        const seen = new Set(a.map(e => e.fqcn));
        return b.every(e => seen.has(e.fqcn));
    }

    private removeFile(uri: vscode.Uri): void {
        const uriStr = uri.toString();
        const existing = this.fileIndex.get(uriStr);
        this.fileIndex.delete(uriStr);

        if (!existing || existing.entries.length === 0) { return; }

        for (const entry of existing.entries) {
            const cached = this.cache.get(entry.className);
            if (!cached) { continue; }
            const filtered = cached.filter(e => e.uri.toString() !== uriStr);
            if (filtered.length === 0) {
                this.cache.delete(entry.className);
            } else {
                this.cache.set(entry.className, filtered);
            }
        }
    }

    private async persistIndex(): Promise<void> {
        if (!this.storageUri) { return; }

        try {
            await vscode.workspace.fs.createDirectory(this.storageUri);

            const data: PersistedIndex = {
                version: NamespaceCache.INDEX_VERSION,
                files: {},
            };

            for (const [uriString, fileData] of this.fileIndex) {
                data.files[uriString] = { mtime: fileData.mtime, entries: fileData.entries };
            }

            const indexUri = vscode.Uri.joinPath(this.storageUri, NamespaceCache.INDEX_FILE_NAME);
            const content = Buffer.from(JSON.stringify(data), 'utf8');
            await vscode.workspace.fs.writeFile(indexUri, content);
        } catch {}
    }

    private onFileChange(uri: vscode.Uri): void {
        const key = uri.toString();
        // Debounce per-file so rapid saves don't re-index the same file repeatedly
        if (this.pendingChanges.has(key)) {
            clearTimeout(this.pendingChanges.get(key));
        }
        this.pendingChanges.set(key, setTimeout(async () => {
            this.pendingChanges.delete(key);
            const changed = await this.indexFile(uri);
            // Other files resolve against these declarations, so let listeners
            // re-evaluate when a namespace or class name moved
            if (changed) {
                this._onDidFinishIndexing.fire();
            }
            this.debouncedPersist();
        }, 1000));
    }

    private async onFileDelete(uri: vscode.Uri): Promise<void> {
        const had = (this.fileIndex.get(uri.toString())?.entries.length ?? 0) > 0;
        this.removeFile(uri);
        if (had) {
            this._onDidFinishIndexing.fire();
        }
        this.debouncedPersist();
    }

    private debouncedPersist(): void {
        clearTimeout(this.persistTimer);
        this.persistTimer = setTimeout(() => this.persistIndex(), 2000);
    }
}
