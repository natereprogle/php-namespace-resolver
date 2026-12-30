import { ComposerAutoload, PsrMapping } from '../types';

export function parseAutoload(composerJson: any): ComposerAutoload {
    const sections = [composerJson.autoload ?? {}, composerJson['autoload-dev'] ?? {}];

    return {
        psr4: collectMappings(sections.map(section => section['psr-4'])),
        psr0: collectMappings(sections.map(section => section['psr-0'])),
    };
}

/** Composer combines the paths when autoload and autoload-dev both map the same namespace. */
function collectMappings(configs: (Record<string, string | string[]> | undefined)[]): PsrMapping[] {
    const mappings = new Map<string, string[]>();

    for (const config of configs) {
        for (const [prefix, paths] of Object.entries(config ?? {})) {
            const namespace = prefix.replace(/\\$/, '');
            const existing = mappings.get(namespace) ?? [];
            existing.push(...[paths].flat().map(normalizePath));
            mappings.set(namespace, existing);
        }
    }

    return Array.from(mappings, ([namespace, paths]) => ({ namespace, paths }));
}

/** `./src/` -> `src`; the project root (`""`, `.` or `./`) becomes an empty string. */
function normalizePath(path: string): string {
    return path.replace(/^\.(?:\/+|$)/, '').replace(/\/+$/, '');
}

/** `relativePath` is the file's directory relative to the one holding composer.json. */
export function resolveNamespace(relativePath: string, autoload: ComposerAutoload): string | null {
    const directory = relativePath.replace(/^\/+|\/+$/g, '');

    const psr4 = findMapping(directory, autoload.psr4);
    if (psr4) {
        return [psr4.namespace, psr4.suffix].filter(Boolean).join('\\') || null;
    }

    const psr0 = findMapping(directory, autoload.psr0);
    if (psr0) {
        return psr0.suffix || psr0.namespace || null;
    }

    return null;
}

/** The mapping with the longest base path containing `directory`, as nested mappings are more specific. */
function findMapping(directory: string, mappings: PsrMapping[]): { namespace: string; suffix: string } | null {
    let best: { namespace: string; suffix: string } | null = null;
    let bestLength = -1;

    for (const { namespace, paths } of mappings) {
        for (const path of paths) {
            const base = path ? `${path}/` : '';
            if (path.length > bestLength && `${directory}/`.startsWith(base)) {
                bestLength = path.length;
                best = { namespace, suffix: directory.substring(base.length).replace(/\//g, '\\') };
            }
        }
    }
    return best;
}
