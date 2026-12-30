import * as assert from 'assert';
import { PhpClassDetector, sanitizeForDiagnostics } from '../core/PhpClassDetector';
import { parseAutoload, resolveNamespace } from '../core/composerParser';
import { extractDeclarations, extractNamespace } from '../core/phpSyntax';
import { findUnusedImports } from '../core/unusedImports';
import { parseUseStatement, renderUseStatement } from '../core/useStatements';

const detector = new PhpClassDetector();
const php = (...lines: string[]) => ['<?php', ...lines].join('\n');

describe('PhpClassDetector regressions', () => {
    const cases: [string, string, string[]][] = [
        ['multi-line implements', php('class A implements', '    Foo,', '    Bar', '{}'), ['Foo', 'Bar']],
        ['a qualified name before a short one', php('class A implements \\JsonSerializable, Foo {}'), ['Foo']],
        ['@var without a variable', php('/** @var Foo */', '$x = 1;'), ['Foo']],
        ['generics containing spaces', php('/** @return Collection<int, User> */'), ['Collection', 'User']],
        ['PHPDoc types spanning lines', php('/**', ' * @return array{', ' *   user: User,', ' * }', ' */'), ['User']],
        ['spaced PHPDoc unions', php('/** @return Foo | Bar text */'), ['Foo', 'Bar']],
        ['static @method return types', php('/** @method static Foo make(Bar $b) */'), ['Bar', 'Foo']],
        ['attribute lists with array arguments', php("#[Foo(['a']), Bar]", 'function x() {}'), ['Bar', 'Foo']],
        ['parameters after attributes with arguments', php('function a(#[Foo(1, 2)] Baz $b) {}'), ['Baz', 'Foo']],
        ['properties without visibility', php('class X { readonly Foo $a; static Bar $b; }'), ['Bar', 'Foo']],
        ['asymmetric visibility', php('class X { private(set) Foo $a; }'), ['Foo']],
        ['closure return types after use', php('$f = function () use ($a): Foo {};'), ['Foo']],
        ['trait use in anonymous classes', php('return new class {', '    use Foo;', '};'), ['Foo']],
    ];
    for (const [name, code, expected] of cases) {
        it(`should detect ${name}`, () => {
            assert.deepStrictEqual(detector.detectAll(code).sort(), [...expected].sort());
        });
    }

    const negatives: [string, string][] = [
        ['constants in ternaries', php('$x = $a ? foo($a) : MY_CONST;')],
        ['variables used statically', php('$Foo::bar();')],
        ['wildcard constants', php('/** @param self::FOO_* $x */')],
        ['covariant template names', php('/** @template-covariant TValue', ' * @param TValue $x */')],
        ['double-quoted heredocs', php('$x = <<<"EOT"', 'new Foo', 'EOT;')],
        ['array shape keys', php('/** @return array{Name: string} */')],
    ];
    for (const [name, code] of negatives) {
        it(`should not detect ${name}`, () => assert.deepStrictEqual(detector.detectAll(code), []));
    }

    it('should not hang on an unclosed signature', () => {
        const start = Date.now();
        detector.detectAll(php(`function foo(${'a'.repeat(5000)}`));
        assert.ok(Date.now() - start < 1000);
    });

    it('should not treat an apostrophe in PHPDoc as a string', () => {
        assert.ok(sanitizeForDiagnostics("/** Don't */\nnew Foo('a');").includes('new Foo('));
    });
});

describe('findUnusedImports', () => {
    const unused = (code: string, ignore: string[] = []) => {
        const lines = code.split('\n');
        const statements = lines.flatMap((line, i) => line.startsWith('use ') ? parseUseStatement(lines, i).entries : []);
        return findUnusedImports(code, statements, detector, ignore).map(s => s.className);
    };

    it('should keep lowercase classes', () => {
        assert.deepStrictEqual(unused(php('namespace A;', 'use stdClass;', 'use mysqli;', '$x = new stdClass;')), ['mysqli']);
        assert.deepStrictEqual(unused(php('namespace A;', 'use stdClass;', '/** @var stdClass */')), []);
    });

    it('should keep namespace prefixes but not count the import itself', () => {
        assert.deepStrictEqual(unused(php('use App\\Models;', 'use Carbon\\Carbon;', 'Models\\User::x();')), ['Carbon']);
    });

    it('should ignore comments, strings, function imports and the ignore list', () => {
        assert.deepStrictEqual(
            unused(php('use A\\Foo;', 'use A\\Bar;', 'use function A\\baz;', '// Foo', "$x = 'Foo';"), ['Bar']), ['Foo']);
    });
});

describe('use statements', () => {
    const render = (source: string, keep: string[]) => {
        const lines = source.split('\n');
        const { entries } = parseUseStatement(lines, 0);
        return renderUseStatement(lines, entries, entries.filter(e => keep.includes(e.className)));
    };

    it('should parse groups, aliases, mixed kinds and comma lists', () => {
        const parse = (text: string) => parseUseStatement([text], 0).entries.map(e => `${e.kind}:${e.fqcn}:${e.className}`);
        assert.deepStrictEqual(parse('use A\\{B, C\\D as E, function f};'), ['class:A\\B:B', 'class:A\\C\\D:E', 'function:A\\f:f']);
        assert.deepStrictEqual(parse('use A\\B, C\\D;'), ['class:A\\B:B', 'class:C\\D:D']);
        assert.deepStrictEqual(parse('use \\A\\B; // note;'), ['class:A\\B:B']);
    });

    it('should keep the rest of a statement when removing one name', () => {
        assert.strictEqual(render('use A\\{B, C, D};', ['B', 'D']), 'use A\\{B, D};');
        assert.strictEqual(render('use A\\B, C\\D; // x', ['D']), 'use C\\D; // x');
        assert.strictEqual(render('use A\\{\n    B, // note\n    C,\n};', ['B']), 'use A\\{\n    B, // note\n};');
        assert.strictEqual(render('use A\\{\n    B, C,\n    D\n};', ['B', 'D']), 'use A\\{\n    B,\n    D,\n};');
        assert.strictEqual(render('use A\\{B};', []), null);
    });

    it('should not swallow code after an unterminated import', () => {
        assert.strictEqual(parseUseStatement(['use A\\B', '$x = 1;'], 0).entries.length, 0);
    });
});

describe('phpSyntax', () => {
    it('should read braced and multiple namespaces', () => {
        assert.strictEqual(extractNamespace('<?php namespace A\\B {'), 'A\\B');
        assert.deepStrictEqual(
            extractDeclarations(php('namespace A {', 'class X {}', '}', 'namespace {', '#[Attr] final class Y {}', '}')).map(d => d.fqcn),
            ['A\\X', 'Y']);
    });
});

describe('composer autoload regressions', () => {
    const resolve = (psr4: Record<string, string>, path: string) =>
        resolveNamespace(path, parseAutoload({ autoload: { 'psr-4': psr4 } }));

    it('should prefer the most specific mapping', () => {
        assert.strictEqual(resolve({ 'App\\': 'app/', 'Special\\': 'app/special/' }, '/app/special/X'), 'Special\\X');
    });
    it('should only match from the composer.json directory', () => {
        assert.strictEqual(resolve({ 'App\\': 'src/' }, '/legacy/src/X'), null);
    });
    it('should support the project root and empty prefixes', () => {
        assert.strictEqual(resolve({ 'Root\\': './' }, '/lib'), 'Root\\lib');
        assert.strictEqual(resolve({ '': 'src/' }, '/src/Foo'), 'Foo');
    });
});
