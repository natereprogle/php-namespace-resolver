# Usewisely - PHP Imports & Namespaces

Based on [PHP Namespace Resolver](https://github.com/MehediDracula/PHP-Namespace-Resolver) by MehediDracula. The original has a few bugs (namely, issues with global namespaces) that have not been resolved since version 2.0, and the project has not seen any updates in a while.

Import, expand, sort, and manage PHP namespaces with full PHP 8+ support. Detects unimported and unused classes, offers quick fixes, and keeps your imports clean.

## Changes in this fork
- Fixed classes without a namespace always showing other non-namespaced classes as not imported.
- Added additional classes introduced in PHP 8.4 and 8.5 to `builtInClasses.ts`
  - The comment in this file states that the classes listed are non-namespaced classes, yet it lists classes that **are** namespaced, such as `Render\\Engine`, so I just included the new ones regardless of namespacing or not.
- Removing an unused name from a grouped import (`use App\{Foo, Bar};`) keeps the names still in use.
- Imports used only in multi-line `implements` lists, generic PHPDoc types, or as lowercase classes such as `stdClass` are no longer reported as unused and removed.
- Sorting keeps comments between imports.
- Quick fixes act on the highlighted class instead of the cursor position.
- `autoImportOnSave` now works. Classes with several candidates are left for you to choose.
- Generate Namespace follows Composer: merged `autoload`/`autoload-dev` paths, the most specific mapping first, and root mappings.
- Updated dependencies, moved to TypeScript 7, and replaced ESLint with Oxlint
  - Dependency update was required to fix unit tests failing on macOS, as `@vscode/test-electron` could not launch.

## Features

- **Import Class** — resolve and add `use` statements for any class
- **Import All Classes** — detect and import every unresolved class in one go
- **Expand Class** — replace a short class name with its fully qualified name inline
- **Sort Imports** — sort `use` statements by length, alphabetically, or with natural ordering
- **Remove Unused Imports** — strip all unused `use` statements with one command
- **Generate Namespace** — generate a PSR-4/PSR-0 namespace from the file path and `composer.json`
- **Diagnostics** — unimported classes appear as warnings and unused imports as hints in the Problems panel
- **Quick Fixes** — lightbulb actions to import, expand, or remove directly from diagnostics
- **Namespace Caching** — persistent index with file watcher for fast resolution
- **Multi-Root Workspace** — file searching scoped to the correct workspace folder

### PHP 8+ Support

Union types, intersection types, return types, typed properties, constructor promotion, nullable types, attributes, catch block types, and enum declarations are all detected and resolved.

## Demo

![](https://i.imgur.com/upEGtPa.gif)

## Commands

Search these commands by the title on command palette.

| Command | Title |
|---------|-------|
| `usewiselyPhpImportsAndNamespaces.import` | Import Class |
| `usewiselyPhpImportsAndNamespaces.importAll` | Import All Classes |
| `usewiselyPhpImportsAndNamespaces.expand` | Expand Class |
| `usewiselyPhpImportsAndNamespaces.sort` | Sort Imports |
| `usewiselyPhpImportsAndNamespaces.removeUnused` | Remove Unused Imports |
| `usewiselyPhpImportsAndNamespaces.generateNamespace` | Generate Namespace |
| `usewiselyPhpImportsAndNamespaces.rebuildIndex` | Rebuild Namespace Index |

## Keybindings

You can override these defaults in your `keybindings.json`.

| Command | Windows / Linux | Mac |
|---------|-----------------|-----|
| Import Class | `Ctrl+Alt+I` | `⌃⌥I` |
| Import All Classes | `Ctrl+Alt+A` | `⌃⌥A` |
| Expand Class | `Ctrl+Alt+E` | `⌃⌥E` |
| Sort Imports | `Ctrl+Alt+S` | `⌃⌥S` |
| Remove Unused Imports | `Ctrl+Alt+R` | `⌃⌥R` |
| Generate Namespace | `Ctrl+Alt+G` | `⌃⌥G` |

## Settings

You can override these defaults in your VS Code settings.

```jsonc
{
    "usewiselyPhpImportsAndNamespaces.exclude": "**/node_modules/**",  // Glob pattern to exclude when searching files
    "usewiselyPhpImportsAndNamespaces.autoSort": true,                 // Auto sort after importing a class
    "usewiselyPhpImportsAndNamespaces.sortOnSave": false,              // Sort imports when a file is saved
    "usewiselyPhpImportsAndNamespaces.sortMode": "natural",            // Sort mode: "natural", "length", or "alphabetical"
    "usewiselyPhpImportsAndNamespaces.leadingSeparator": true,         // Prepend leading backslash when expanding
    "usewiselyPhpImportsAndNamespaces.removeOnSave": false,            // Remove unused imports on save
    "usewiselyPhpImportsAndNamespaces.autoImportOnSave": false,        // Auto import classes with a single match on save
    "usewiselyPhpImportsAndNamespaces.ignoreList": [],                 // Class names to exclude from diagnostics (e.g. ["Yii"])
    "usewiselyPhpImportsAndNamespaces.highlightNotImported": true,     // Show warnings for unimported classes
    "usewiselyPhpImportsAndNamespaces.highlightNotUsed": true          // Show hints for unused imports
}
```

## Author

- Nate Reprogle (Forked from: [PHP Namespace Resolver](https://github.com/MehediDracula/PHP-Namespace-Resolver))

## License

[MIT](LICENSE) License.

Copyright (c) 2026 Nate Reprogle
