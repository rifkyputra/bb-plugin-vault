Browse and edit an Obsidian vault inside bb, laid out like Obsidian: files on the left, the note in the middle, outline and backlinks on the right.

## What you get

- A **Vault** page with a file explorer, bookmarks, a Markdown editor and a reading view.
- Obsidian-style links: `[[Note]]`, `[[Note|alias]]`, `[[Note#Heading]]`, image embeds and callouts.
- Outline, Backlinks and Properties panes, and a Ctrl/Cmd+O quick switcher.
- Markdown reading with Mermaid diagrams, plus a trusted-HTML viewer.
- Create, rename, move and trash files. Editor autosaves detect outside edits; **Keep mine** explicitly overwrites them.

## How it works

Choose an enrolled machine and an absolute vault folder in the Vault page. Notes stay as plain files, with reads and writes handled by BB. Plugin storage remembers the current vault and up to ten recent vaults. Obsidian settings and bookmarks are read for navigation and new-note placement.

## Requirements and trust

Requires BB 0.50 or newer, Plugin SDK 0.6.157 or newer and a POSIX-style folder path. No Obsidian installation or external account is required. The tree lists up to 10,000 paths.

Only open content you trust. HTML scripts can read and overwrite vault files through the compatibility bridge and make network requests. HTML writes do not use the editor's conflict check. Hidden folders are not an access-control boundary; the plugin is not a filesystem sandbox. Back up your vault.

Graph view, vault-wide search, canvas, Bases and Obsidian community plugins are not supported.
