# bb-plugin-vault

An Obsidian-style workspace for any Obsidian vault, as a bb plugin.

- **Left:** file explorer with bookmarks from `.obsidian/bookmarks.json`; right-click to create, rename, copy the path or delete (to the vault's `.trash/`); drag to move.
- **Centre:** the note, in a viewer by default; Ctrl/Cmd+E switches to the editor (CodeMirror, `[[` autocomplete, Ctrl/Cmd+click follows links).
  - **Markdown viewer:** wikilinks, image embeds (`![[pic.png|300]]`), callouts, properties and Mermaid diagrams. Mermaid (~6 MB) is served by the plugin and loaded only when a note has a diagram.
  - **HTML viewer:** `.html` files render in a sandboxed iframe without same-origin access to BB's DOM. Relative CSS, images and scripts load from BB's file preview. An Obsidian-compatible adapter exposes `exists`, `read`, `write` and `getResourcePath`. Only open trusted HTML: scripts can read and overwrite vault files through this bridge and can make network requests.
  - The note editor autosaves with conflict detection. Choosing **Keep mine**, or an HTML page calling `adapter.write`, intentionally overwrites without that conflict check. The inline title renames the file.
- **Right (bb panel tabs):** Outline, Backlinks (linked mentions and outgoing links), Properties.
- **Keys:** Ctrl/Cmd+O quick switcher (Shift+Enter creates), Ctrl/Cmd+N new note.

The vault can live on an enrolled machine with a POSIX-style absolute folder path.
The plugin reads `.obsidian/app.json` for new-note location, excluded files and link
style; its normal settings workflow does not edit that file.

Not yet: graph view, vault search, note transclusion, canvas, Bases, Obsidian community plugins.
Design: [docs/design/2026-11-30-vault-workspace.md](docs/design/2026-11-30-vault-workspace.md).

## Install and open a vault

After the public `v0.1.0` release is available:

```sh
bb plugin install git:https://github.com/rifkyputra/bb-plugin-vault.git@v0.1.0
```

Requires BB 0.50 or newer and Plugin SDK 0.6.157 or newer. Open **Vault** in the BB
sidebar, choose the enrolled machine, and enter an absolute folder path such as
`/home/me/notes`. Obsidian itself and an external account are not required.

## Data and trust

Notes remain in the selected folder; reads and writes pass through BB. Plugin storage
remembers the open vault and up to ten recent vaults. File trees are limited to 10,000
paths. Back up your vault before editing or using HTML pages.

This is a full-trust BB plugin, not a filesystem sandbox. The tree hides `.obsidian`,
`.git` and `.trash`, but hiding a path is not an access-control boundary. Path checks
reject traversal; they do not establish isolation from filesystem symlinks. HTML
scripts and remote Markdown images can make network requests. Do not open untrusted
content or expose vault preview URLs.

Remote-machine vaults, large vaults, compact/mobile layouts, concurrent Obsidian edits
and macOS keyboard shortcuts have not been validated for this release.

## Develop

```sh
npm ci --ignore-scripts
npm test -- src/markdown.test.ts
npm run typecheck
npm run build
```

Builds do not reload the installed plugin. For local development only, install this
directory with `bb plugin install .`; reload deliberately after changes. Use a
throwaway vault with synthetic notes for browser testing and screenshots.

## License

Copyright 2026 Rifky A. Putra. Original plugin work is licensed under
[Apache-2.0](LICENSE). Vendored BB/shadcn UI code and Lucide icons retain their
upstream licenses; see [third-party notices](THIRD_PARTY_NOTICES.md). Installed
dependencies retain their own licenses.
