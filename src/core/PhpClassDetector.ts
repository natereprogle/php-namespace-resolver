import { DetectedClass } from '../types';
import { CLASS_DECLARATION, findClosing, splitTopLevel } from './phpSyntax';

// Pre-compiled regex patterns — compiled once at module load to avoid re-creating complex patterns on every keystroke
const STRINGS_HEREDOC_COMMENTS =
    `'(?:[^'\\\\]|\\\\.)*'` +          // Single-quoted strings
    `|"(?:[^"\\\\]|\\\\.)*"` +         // Double-quoted strings
    `|<<<[ \\t]*['"]?(\\w+)['"]?\\r?\\n[\\s\\S]*?\\r?\\n[ \\t]*\\1\\b;?` + // Heredoc/Nowdoc
    `|//[^\\n]*` +                      // // comments
    `|#(?!\\[)[^\\n]*`;                 // # comments (not #[ attributes)

const SANITIZE_ALL_RE = new RegExp(
    STRINGS_HEREDOC_COMMENTS + `|/\\*[\\s\\S]*?\\*/`, 'g'       // All block comments
);
const SANITIZE_DIAG_RE = new RegExp(
    // PHPDoc blocks are matched too (and then kept as-is) so that an apostrophe or
    // `//` inside one is never mistaken for the start of a string or comment
    STRINGS_HEREDOC_COMMENTS + `|/\\*[\\s\\S]*?\\*/`, 'g'
);
const BLANK_NON_NEWLINE = /[^\r\n]/g;

function blankMatch(match: string): string {
    return match.replace(BLANK_NON_NEWLINE, ' ');
}

/**
 * Blanks out string contents and all comments, preserving character positions
 * (newlines kept, other chars replaced with spaces). PHPDoc type extraction
 * is handled separately by getFromPhpDoc() which receives the original text.
 */
export function sanitizePhpCode(text: string): string {
    return text.replace(SANITIZE_ALL_RE, blankMatch);
}

/**
 * Like sanitizePhpCode but preserves PHPDoc block content, only blanking
 * strings and non-PHPDoc comments.
 * Used by DiagnosticManager for position scanning where PHPDoc @tag types
 * still need to be matched.
 */
export function sanitizeForDiagnostics(text: string): string {
    return text.replace(SANITIZE_DIAG_RE, match => /^\/\*\*\s/.test(match) ? match : blankMatch(match));
}

export class PhpClassDetector {
    private static readonly CLASS_NAME = '[A-Z][A-Za-z0-9_]*';

    detectAll(text: string): string[] {
        const sanitized = sanitizePhpCode(text);
        return this.detectAllFromSanitized(text, sanitized);
    }

    detectAllWithPositions(text: string): DetectedClass[] {
        const results: DetectedClass[] = [];
        const seen = new Map<string, boolean>();
        const sanitized = sanitizePhpCode(text);
        const lines = text.split('\n');

        const classNames = this.detectAllFromSanitized(text, sanitized);

        for (const name of classNames) {
            const pattern = new RegExp(`(?<![a-zA-Z0-9_\\\\])${escapeRegex(name)}(?![a-zA-Z0-9_\\\\])`, 'g');
            let match: RegExpExecArray | null;

            while ((match = pattern.exec(sanitized)) !== null) {
                const offset = match.index;
                const pos = offsetToPosition(text, offset, lines);

                const lineText = lines[pos.line];
                if (/^\s*(namespace|use)\s/.test(lineText)) {
                    continue;
                }

                const key = `${name}:${pos.line}:${pos.character}`;
                if (!seen.has(key)) {
                    seen.set(key, true);
                    results.push({
                        name,
                        offset,
                        line: pos.line,
                        character: pos.character,
                    });
                }
            }
        }

        return results;
    }

    private detectAllFromSanitized(originalText: string, sanitized: string): string[] {
        const classes = new Set<string>();

        for (const name of this.getExtended(sanitized)) { classes.add(name); }
        for (const name of this.getImplemented(sanitized)) { classes.add(name); }
        for (const name of this.getFromFunctionParameters(sanitized)) { classes.add(name); }
        for (const name of this.getReturnTypes(sanitized)) { classes.add(name); }
        for (const name of this.getPropertyTypes(sanitized)) { classes.add(name); }
        for (const name of this.getInitializedWithNew(sanitized)) { classes.add(name); }
        for (const name of this.getFromStaticCalls(sanitized)) { classes.add(name); }
        for (const name of this.getFromInstanceof(sanitized)) { classes.add(name); }
        for (const name of this.getFromCatchBlocks(sanitized)) { classes.add(name); }
        for (const name of this.getFromAttributes(sanitized)) { classes.add(name); }
        for (const name of this.getFromTraitUse(sanitized)) { classes.add(name); }
        for (const name of this.getEnumImplements(sanitized)) { classes.add(name); }
        for (const name of this.getFromPhpDoc(originalText)) { classes.add(name); }
        for (const name of this.getFromTypedConstants(sanitized)) { classes.add(name); }

        // Filter out names that only appear as part of fully qualified names (preceded by \)
        return Array.from(classes).filter(name => {
            const pattern = new RegExp(`(?<![a-zA-Z0-9_\\\\])${escapeRegex(name)}(?![a-zA-Z0-9_\\\\])`, 'g');
            let match;
            while ((match = pattern.exec(originalText)) !== null) {
                if (match.index === 0 || originalText[match.index - 1] !== '\\') {
                    return true;
                }
            }
            return false;
        });
    }

    getExtended(text: string): string[] {
        return this.getInheritedNames(text, 'extends');
    }

    getImplemented(text: string): string[] {
        return this.getInheritedNames(text, 'implements');
    }

    /** Names listed after `extends` / `implements`, which may span several lines. */
    private getInheritedNames(text: string, keyword: 'extends' | 'implements'): string[] {
        const results: string[] = [];
        for (const list of matchAll(text, new RegExp(`\\b${keyword}\\s+([A-Za-z0-9_,\\s\\\\]+)`, 'g'))) {
            for (const entry of list.split(/\bimplements\b/)[0].split(',')) {
                const name = entry.trim().match(/^[\w\\]+/)?.[0].split('\\').pop();
                if (name && /^[A-Z]/.test(name)) {
                    results.push(name);
                }
            }
        }
        return results;
    }

    getFromFunctionParameters(text: string): string[] {
        return this.getSignatures(text).flatMap(s => this.extractTypesFromParameterList(s.params));
    }

    /**
     * Locate function, closure, arrow function and `set` hook signatures. Parentheses are
     * balanced by scanning: a regex for this backtracks exponentially on the unclosed
     * `function foo(` that exists on every keystroke while a signature is being typed.
     */
    private getSignatures(text: string): { params: string; end: number }[] {
        const regex = /\b(?:function|fn|set)\b\s*&?\s*(?:\w+\s*)?\(/g;
        const results: { params: string; end: number }[] = [];

        while (regex.test(text)) {
            const open = regex.lastIndex - 1;
            const close = findClosing(text, open);
            if (close === -1) { continue; }
            results.push({ params: text.substring(open + 1, close), end: close + 1 });
        }
        return results;
    }

    getReturnTypes(text: string): string[] {
        // Anchored to a signature, otherwise `$a ? foo($a) : MY_CONST;` looks like a return type
        const regex = /\s*(?:use\s*\([^()]*\)\s*)?:\s*([\w\s|&?\\()]+?)\s*(?=[{;,)\]]|=>|$)/y;
        const results: string[] = [];

        for (const { end } of this.getSignatures(text)) {
            regex.lastIndex = end;
            const match = regex.exec(text);
            if (match) {
                results.push(...this.extractTypeNames(match[1]));
            }
        }
        return results;
    }

    getPropertyTypes(text: string): string[] {
        const regex = /(?<![\w$])(?:(?:(?:public|protected|private)(?:\(set\))?|static|readonly|final|abstract|var)\s+)+([\w|&?\\()][\w\s|&?\\()]*?)\s*\$/g;
        return matchAll(text, regex).flatMap(type => this.extractTypeNames(type));
    }

    getInitializedWithNew(text: string): string[] {
        return matchAll(text, new RegExp(`new\\s+(${PhpClassDetector.CLASS_NAME})`, 'gm'));
    }

    getFromStaticCalls(text: string): string[] {
        return matchAll(text, new RegExp(`(?<![\\w$])(${PhpClassDetector.CLASS_NAME})::`, 'gm'));
    }

    getFromInstanceof(text: string): string[] {
        return matchAll(text, new RegExp(`instanceof\\s+(${PhpClassDetector.CLASS_NAME})`, 'gm'));
    }

    getFromCatchBlocks(text: string): string[] {
        const regex = /catch\s*\(\s*([\w\s|\\]+?)(?:\s+\$\w+)?\s*\)/gm;
        const results: string[] = [];
        let match: RegExpExecArray | null;

        while ((match = regex.exec(text)) !== null) {
            const types = match[1].split('|');
            for (const type of types) {
                const trimmed = type.trim().split('\\').pop();
                if (trimmed && /^[A-Z]/.test(trimmed)) {
                    results.push(trimmed);
                }
            }
        }
        return results;
    }

    getFromAttributes(text: string): string[] {
        const results: string[] = [];
        const regex = /#\[/g;

        while (regex.test(text)) {
            const open = regex.lastIndex - 1;
            const close = findClosing(text, open);
            if (close === -1) { continue; }

            for (const attribute of splitTopLevel(text.substring(open + 1, close))) {
                const name = attribute.match(/^\s*([\w\\]+)/)?.[1].split('\\').pop();
                if (name && /^[A-Z]/.test(name)) {
                    results.push(name);
                }
            }
        }
        return results;
    }

    getEnumImplements(text: string): string[] {
        const regex = /enum\s+\w+(?:\s*:\s*\w+)?\s+implements\s+([A-Z][A-Za-z0-9_,\s\\]+?)(?:\s*\{)/gm;
        const results: string[] = [];
        let match: RegExpExecArray | null;

        while ((match = regex.exec(text)) !== null) {
            const interfaces = match[1].split(',');
            for (const iface of interfaces) {
                const trimmed = iface.trim().split('\\').pop();
                if (trimmed && /^[A-Z]/.test(trimmed)) {
                    results.push(trimmed);
                }
            }
        }
        return results;
    }

    getFromPhpDoc(text: string): string[] {
        const results: string[] = [];
        // Names that only exist inside PHPDoc: @template parameters and type aliases
        const localNames = new Set<string>();

        for (const [rawBlock] of text.matchAll(/\/\*\*[\s\S]*?\*\//g)) {
            // Drop the comment frame so types spanning several lines read as one
            const block = rawBlock.slice(3, -2).replace(/^[ \t]*\*/gm, ' ');
            const tagRegex = /@(?:phpstan-|psalm-)?([a-z][a-z-]*)[ \t]+/g;
            let match: RegExpExecArray | null;

            while ((match = tagRegex.exec(block)) !== null) {
                const tag = match[1];
                const rest = block.substring(tagRegex.lastIndex);

                if (/^template(?:-covariant|-contravariant)?$/.test(tag)) {
                    const template = rest.match(/^(\w+)(?:[ \t]+(?:of|as)[ \t]+)?/);
                    if (!template) { continue; }
                    localNames.add(template[1]);
                    if (/\s$/.test(template[0])) {
                        results.push(...this.extractClassNamesFromDocType(readDocType(rest.substring(template[0].length))));
                    }
                } else if (tag === 'type') {
                    const alias = rest.match(/^(\w+)[ \t]*=?[ \t]*/);
                    if (!alias) { continue; }
                    localNames.add(alias[1]);
                    results.push(...this.extractClassNamesFromDocType(readDocType(rest.substring(alias[0].length))));
                } else if (tag === 'import-type') {
                    const imported = rest.match(/^(\w+)[ \t]+from[ \t]+([\w\\]+)(?:[ \t]+as[ \t]+(\w+))?/);
                    if (!imported) { continue; }
                    localNames.add(imported[3] ?? imported[1]);
                    results.push(...this.extractClassNamesFromDocType(imported[2]));
                } else if (tag === 'method') {
                    results.push(...this.getFromMethodTag(rest));
                } else if (/^(?:param|param-out|property|property-read|property-write)$/.test(tag)) {
                    const type = readDocType(rest);
                    // Without a variable this is prose, not a type
                    if (/^\s*&?\s*(?:\.{3})?\s*\$/.test(rest.substring(type.length))) {
                        results.push(...this.extractClassNamesFromDocType(type));
                    }
                } else if (TYPE_TAGS.has(tag)) {
                    results.push(...this.extractClassNamesFromDocType(readDocType(rest)));
                }
            }
        }

        return results.filter(name => !localNames.has(name));
    }

    /** `@method [static] ReturnType name(ParamType $param)`, given the text after the tag. */
    private getFromMethodTag(text: string): string[] {
        const results: string[] = [];
        let rest = text.replace(/^static[ \t]+(?!\w+\s*\()/, '');

        const returnType = readDocType(rest);
        rest = rest.substring(returnType.length);
        const name = rest.match(/^[ \t]+\w+\s*\(/);
        if (!name) { return results; }
        results.push(...this.extractClassNamesFromDocType(returnType));

        const open = name[0].length - 1;
        const close = findClosing(rest, open);
        if (close !== -1) {
            for (const param of splitTopLevel(rest.substring(open + 1, close))) {
                results.push(...this.extractClassNamesFromDocType(readDocType(param.trim())));
            }
        }
        return results;
    }

    getFromTypedConstants(text: string): string[] {
        const regex = /(?:(?:public|protected|private)\s+)?const\s+([\w|&?\\()]+)\s+[A-Z_]/gm;
        const results: string[] = [];
        let match: RegExpExecArray | null;

        while ((match = regex.exec(text)) !== null) {
            results.push(...this.extractTypeNames(match[1]));
        }
        return results;
    }

    getFromTraitUse(text: string): string[] {
        const results: string[] = [];
        const lines = text.split('\n');
        let pastClassDeclaration = false;

        for (let i = 0; i < lines.length; i++) {
            const line = lines[i];
            if (!pastClassDeclaration) {
                if (CLASS_DECLARATION.test(line)) {
                    pastClassDeclaration = true;
                }
                continue;
            }

            if (/^\s*use\s+/.test(line) && !/^\s*use\s*\(/.test(line)) {
                // Handle multi-line trait use statements
                let fullLine = line;
                if (!line.match(/[;{]/)) {
                    for (let j = i + 1; j < lines.length; j++) {
                        fullLine += ' ' + lines[j].trim();
                        if (lines[j].match(/[;{]/)) {
                            i = j;
                            break;
                        }
                    }
                }

                const match = fullLine.match(/^\s*use\s+(.+?)\s*[;{]/);
                if (match) {
                    const traits = match[1].split(',');
                    for (const trait of traits) {
                        const name = trait.trim().split('\\').pop()?.trim();
                        if (name && /^[A-Z]/.test(name)) {
                            results.push(name);
                        }
                    }
                }
            }
        }

        return results;
    }

    private extractClassNamesFromDocType(typeExpr: string): string[] {
        return typeExpr
            .replace(/'[^']*'|"[^"]*"/g, ' ')     // string literal types
            .replace(/::[\w*]+/g, ' ')            // constants and members: Foo::BAR_*, Foo::bar()
            .replace(/[\w-]+\??:(?!:)/g, ' ')     // array shape keys
            .split(/[|&<>,[\](){}:?=\s]/)
            .map(part => part.split('\\').pop() ?? '')
            .filter(name => /^[A-Z]\w*$/.test(name) && !isScalarType(name));
    }

    private extractTypeNames(typeExpr: string): string[] {
        const results: string[] = [];
        const types = typeExpr.split(/[|&]/);

        for (const type of types) {
            let trimmed = type.trim();
            trimmed = trimmed.replace(/^\?/, '');
            trimmed = trimmed.replace(/[()]/g, '');
            const shortName = trimmed.split('\\').pop()?.trim();
            if (shortName && /^[A-Z]/.test(shortName) && !isScalarType(shortName)) {
                results.push(shortName);
            }
        }
        return results;
    }

    private extractTypesFromParameterList(params: string): string[] {
        const results: string[] = [];
        for (const part of splitTopLevel(stripAttributes(params))) {
            // Strip constructor promotion modifiers
            const trimmed = part.trim().replace(
                /^(?:(?:(?:public|protected|private)(?:\(set\))?|readonly|final)\s+)+/, ''
            );
            if (!trimmed) { continue; }

            const typeMatch = trimmed.match(/^([\w\s|&?\\()]+?)\s*(?:\.{3})?\s*\$/);
            if (typeMatch) {
                results.push(...this.extractTypeNames(typeMatch[1]));
            }
        }
        return results;
    }
}

/** Tags whose value starts with a type; `phpstan-` / `psalm-` prefixes are already removed. */
const TYPE_TAGS = new Set([
    'var', 'return', 'throws', 'mixin', 'see', 'uses', 'use', 'extends', 'implements',
    'template-extends', 'template-implements', 'template-use',
    'require-extends', 'require-implements', 'self-out', 'this-out',
]);

/**
 * Read the type expression at the start of `text`. Whitespace ends it, except inside
 * brackets (`Collection<int, User>`) or around a union operator (`Foo | Bar`).
 */
function readDocType(text: string): string {
    let depth = 0;
    for (let i = 0; i < text.length; i++) {
        const char = text[i];
        if ('<([{'.includes(char)) {
            depth++;
        } else if ('>)]}'.includes(char)) {
            if (depth === 0) { return text.substring(0, i); }
            depth--;
        } else if (depth === 0 && /\s/.test(char)) {
            const isUnion = /[|&]$/.test(text.substring(0, i).trimEnd())
                || /^[ \t]*[|&][ \t]*[\w\\?(]/.test(text.substring(i));
            const isCallableReturn = text.substring(0, i).endsWith('):');
            if (char === '\n' || (!isUnion && !isCallableReturn)) { return text.substring(0, i); }
        }
    }
    // Unbalanced brackets: this is prose or incomplete, so take the first word only
    return depth === 0 ? text : text.match(/^\S*/)![0];
}

/** Remove `#[...]` attributes, whose arguments may contain nested brackets and commas. */
function stripAttributes(text: string): string {
    let result = text;
    let open: number;
    while ((open = result.indexOf('#[')) !== -1) {
        const close = findClosing(result, open + 1);
        if (close === -1) { break; }
        result = result.substring(0, open) + result.substring(close + 1);
    }
    return result;
}

function matchAll(text: string, regex: RegExp): string[] {
    const results: string[] = [];
    let match: RegExpExecArray | null;

    while ((match = regex.exec(text)) !== null) {
        results.push(match[1]);
    }
    return results;
}

const SCALAR_TYPES = new Set([
    'String', 'Int', 'Float', 'Bool', 'Array', 'Object',
    'Null', 'Void', 'Never', 'Mixed', 'Self', 'Static', 'Parent',
    'True', 'False', 'Iterable', 'Callable',
]);

function isScalarType(name: string): boolean {
    return SCALAR_TYPES.has(name);
}

function escapeRegex(str: string): string {
    return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function offsetToPosition(text: string, offset: number, lines: string[]): { line: number; character: number } {
    let charCount = 0;
    for (let i = 0; i < lines.length; i++) {
        // +1 for the newline character
        const lineLength = lines[i].length + 1;
        if (charCount + lineLength > offset) {
            return { line: i, character: offset - charCount };
        }
        charCount += lineLength;
    }
    return { line: lines.length - 1, character: 0 };
}
