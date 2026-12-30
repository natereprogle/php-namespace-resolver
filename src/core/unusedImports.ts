import { UseStatement } from '../types';
import { PhpClassDetector, sanitizeForDiagnostics, sanitizePhpCode } from './PhpClassDetector';

/**
 * Class imports that nothing in the file refers to. This is the single definition of
 * "unused" for diagnostics, the remove command and remove-on-save.
 *
 * Because the result is used to delete code, any bare mention in code counts as usage,
 * even where the detector does not recognise the surrounding syntax. That also covers
 * lowercase classes such as `stdClass`, which the detector ignores.
 */
export function findUnusedImports(
    text: string,
    statements: readonly UseStatement[],
    detector: PhpClassDetector,
    ignoreList: readonly string[]
): UseStatement[] {
    const candidates = statements.filter(s => s.kind === 'class' && !ignoreList.includes(s.className));
    if (candidates.length === 0) { return []; }

    const withoutImports = (source: string) => {
        const lines = source.split('\n');
        for (const { line, endLine } of statements) {
            for (let i = line; i <= (endLine ?? line); i++) { lines[i] = ''; }
        }
        return lines.filter(line => !/^\s*namespace\s/.test(line)).join('\n');
    };

    const detected = new Set(detector.detectAll(text));
    const code = withoutImports(sanitizePhpCode(text));
    const codeAndDocs = withoutImports(sanitizeForDiagnostics(text));

    return candidates.filter(({ className }) => {
        if (detected.has(className)) { return false; }

        const name = className.replace(/\$/g, '\\$&');
        const bare = `(?<![\\w\\\\$\\x80-\\uffff]|->|::)${name}(?![\\w\\x80-\\uffff])`;
        // Lowercase names are invisible to the detector's PHPDoc scan, so search docs directly
        const source = /^[A-Z]\w*$/.test(className) ? code : codeAndDocs;
        if (new RegExp(bare).test(source)) { return false; }

        // Namespace prefix, e.g. `use App\Models;` followed by `Models\User`
        return !new RegExp(`${bare}\\\\`).test(codeAndDocs);
    });
}
