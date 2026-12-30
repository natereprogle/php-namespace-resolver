/** Small PHP syntax helpers shared by the parser, detector and index. No VS Code dependency. */

/** Attributes and modifiers that may precede a declaration on the same line. */
const DECLARATION_PREFIX = String.raw`(?:#\[.*?\]\s*)*(?:abstract\s+|final\s+|readonly\s+)*`;
const NAMED_DECLARATION = String.raw`^\s*${DECLARATION_PREFIX}(?:class|trait|interface|enum)\s+(\w+)`;

/** A named class-like declaration; group 1 is its name. */
export const NAMED_CLASS_DECLARATION = new RegExp(NAMED_DECLARATION);

/** Any class-like declaration, including `return new class extends Migration`. */
export const CLASS_DECLARATION = new RegExp(
    String.raw`${NAMED_DECLARATION}|^[^'"/*]*\bnew\s+(?:#\[.*?\]\s*)*(?:readonly\s+)?class\b`
);

const NAMESPACE = String.raw`^\s*(?:<\?php\s+)?namespace(?:\s+([\w\\]+))?\s*[;{]`;

/** A `namespace X;` or `namespace X {` line; group 1 is undefined for the global `namespace {`. */
export const NAMESPACE_DECLARATION = new RegExp(NAMESPACE);

const CLOSING: Record<string, string> = { '(': ')', '[': ']', '{': '}' };

/** Index of the bracket closing the one at `open`, or -1 when it is unclosed. */
export function findClosing(text: string, open: number): number {
    const opening = text[open];
    const closing = CLOSING[opening];
    let depth = 0;

    for (let i = open; i < text.length; i++) {
        if (text[i] === opening) {
            depth++;
        } else if (text[i] === closing && --depth === 0) {
            return i;
        }
    }
    return -1;
}

/** Split on commas that are not nested inside brackets or generics. */
export function splitTopLevel(text: string): string[] {
    const parts: string[] = [];
    let depth = 0;
    let start = 0;

    for (let i = 0; i < text.length; i++) {
        const char = text[i];
        if ('([{<'.includes(char)) {
            depth++;
        } else if (')]}'.includes(char) || (char === '>' && !'=-'.includes(text[i - 1]))) {
            depth = Math.max(0, depth - 1);
        } else if (char === ',' && depth === 0) {
            parts.push(text.substring(start, i));
            start = i + 1;
        }
    }
    parts.push(text.substring(start));
    return parts;
}

/** The first namespace declared in a file, or null. */
export function extractNamespace(text: string): string | null {
    return text.match(new RegExp(NAMESPACE, 'm'))?.[1] ?? null;
}

/** Every named class-like declaration in a file, qualified by the namespace it sits in. */
export function extractDeclarations(text: string): { fqcn: string; className: string }[] {
    const results: { fqcn: string; className: string }[] = [];
    let namespace: string | undefined;

    for (const match of text.matchAll(new RegExp(`${NAMESPACE}|${NAMED_DECLARATION}`, 'gm'))) {
        const className = match[2];
        if (className) {
            results.push({ fqcn: namespace ? `${namespace}\\${className}` : className, className });
        } else {
            namespace = match[1];
        }
    }
    return results;
}
