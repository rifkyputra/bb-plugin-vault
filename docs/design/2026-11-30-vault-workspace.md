# Vault: an Obsidian-style workspace inside bb

Initial workspace design.

## Problem

Notes in an Obsidian vault can only be opened in bb one file at a time, inside a thread's side
panel (the Obsidian at Home plugin). There is no workspace view with a file tree, an outline,
backlinks and a quick switcher, so reading or reorganising the vault still needs the Obsidian app.

## Goal

A bb plugin that opens any Obsidian vault folder as a full page and works like Obsidian's main
window: the file explorer on the left, the note in the middle, and Outline, Backlinks and
Properties on the right.

## Non-goals (phase 1)

- Graph view and the vault-wide search pane (later phases).
- Canvas, Bases, Sync and Publish.
- Running Obsidian community plugins. Their API belongs to the Obsidian app.
- Copying Obsidian's visual design. The layout follows Obsidian; the styling is bb's.

## How it maps onto bb

| Obsidian | bb plugin surface |
| --- | --- |
| Main window | `navPanel` at `/plugins/vault/vault/<note path>` |
| File explorer, bookmarks | the panel's `experimental_sidebar` |
| Right sidebar panes | fixed `experimental_tab`s: Outline, Backlinks, Properties |
| Quick switcher (Ctrl/Cmd+O) | a dialog in the page |
| Open vault / vault switcher | a page form; the open vault and recent vaults are kept in plugin storage |

The note path lives in the URL, so back/forward, reload and links to a note all work.

## Obsidian vault support

A vault is any folder. When it contains `.obsidian/`, the plugin reads:

- `app.json`: `newFileLocation` and `newFileFolderPath` (where new notes go),
  `attachmentFolderPath` (where `![[image.png]]` is looked up first), `userIgnoreFilters`
  (hidden from the tree), `useMarkdownLinks` (link style inserted by autocomplete).
- `bookmarks.json`: file bookmarks are listed above the tree.

The plugin never writes to `.obsidian/`, so the same folder keeps working in the Obsidian app.
Deleted notes move to the vault's `.trash/` folder, as Obsidian's "Move to Obsidian trash" option does.

Links resolve the way Obsidian does: an exact vault path first, then the note with that file name.
When several notes share the name, the one nearest the linking note wins.
`[[Note]]`, `[[Note|alias]]`, `[[Note#Heading]]` and `[[folder/Note]]` are supported, as are
Markdown links to `.md` files. Clicking a link to a missing note creates it in the new-note folder.

## Design

**Backend (`server.ts`).** All file access goes through `bb.sdk.files` with the vault's `hostId`, so
a vault can live on any enrolled machine. RPC methods: open/forget a vault, the vault tree plus
config, read a note, write a note with `expectedSha256` (a conflicting outside edit is reported,
not overwritten), create, move and trash a path, and the link index (outgoing links and headings
per note). The index caches each note by sha256 and re-reads with `ifNoneMatch`, so a refresh of a
few hundred notes is cheap. Writes publish a realtime `vault-changed` signal. An HTTP route serves
vault images for embeds.

**Frontend (`app.tsx` and `src/`).** One module-level store holds the vault, tree and index and is
shared by the sidebar, the page and the tabs. The editor is CodeMirror 6 with Markdown highlighting,
`[[` autocomplete and Ctrl/Cmd+click to follow links; it autosaves after a pause. Ctrl/Cmd+E toggles
a reading view (react-markdown with GFM, wikilinks, callouts, image embeds and frontmatter shown as
properties).

## Alternatives considered

- **Stream the real Obsidian app** (a container with a web desktop, in an iframe): every feature,
  but laggy, heavy, and an exposed desktop session to secure. Kept as a separate option.
- **Extend Obsidian at Home**: it is someone else's plugin built around a thread side panel; a full
  page is a different shape. It stays installed for opening notes from threads.
- **Tiptap WYSIWYG editor** (as Obsidian at Home uses): closer to Live Preview, but Markdown
  round-tripping through Tiptap can rewrite a file's formatting. CodeMirror edits the text as is,
  which is safer for a vault that is also edited by Obsidian and agents.

## Risks and rollback

- Data loss on save: mitigated by sha-checked writes and trash instead of delete.
- Very large vaults: the tree lists up to 10,000 paths and the index reads only `.md` files;
  beyond that the plugin reports the listing as truncated.
- Rollback: `bb plugin remove vault`. The plugin stores only the vault path and recent vaults.

## Acceptance criteria

Open a vault by path; tree without `.obsidian`/`.git`/`.trash`; URL-addressed
notes; autosave with conflict detection; Obsidian link resolution and create-on-click; Outline,
Backlinks and Properties; quick switcher; typecheck and build pass; checked in a browser.

## Test plan

- Unit tests (vitest) for link parsing and resolution, and for frontmatter/heading extraction.
- `tsc --noEmit` and `bb plugin build`.
- Install locally, open a throwaway vault containing only synthetic notes, and check each criterion in a browser.

## Implementation steps

1. Pure helpers: link parsing and resolution, headings, frontmatter (`src/markdown.ts`), with tests.
2. Backend RPC and image route.
3. Store, sidebar tree and bookmarks.
4. Editor, reading view and quick switcher.
5. Right-hand tabs.
6. Build, install, browser check.

## Addendum 2026-11-30: HTML and Markdown viewers

Requested after phase 1: notes open in a viewer by default (Ctrl/Cmd+E edits).

- **Markdown:** the reading view draws ```mermaid blocks. Mermaid is not bundled (it would add
  about 6 MB to the app bundle bb loads on every page); the plugin serves
  `mermaid/dist/mermaid.min.js` from `GET /api/v1/plugins/vault/http/mermaid.js` and the view loads it
  on the first diagram, with `securityLevel: "strict"`. Headings carry their file line, so Outline
  clicks scroll the viewer.
- **HTML:** rendered in an iframe with `srcdoc`, `sandbox` without `allow-same-origin`, and a
  `<base>` pointing at `bb.sdk.files.createPreview` of the vault root (cached per vault for an hour).
  Pages written for Obsidian's HTML Viewer call `window.parent.app.vault.adapter`; an injected shim
  provides `exists`, `read`, `write` and `getResourcePath` over `postMessage`. The Vault page only
  answers messages from that iframe and rejects paths outside the vault. Writing through the
  adapter is allowed because Obsidian allows it and pages such as the lookbook depend on it.
- **Fix:** "Keep mine" on a save conflict sent `expectedSha256: null` ("file must not exist") and
  could never succeed; a forced save now omits the check.
