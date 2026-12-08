// File explorer: bookmarks, then the folder tree, as in Obsidian's left sidebar.
import { useEffect, useMemo, useState, type DragEvent, type MouseEvent } from "react";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import { basename, dirname, noteTitle } from "./markdown";
import { load, setState, useVault } from "./store";
import { pathFromSubPath, useVaultActions, useVaultData } from "./actions";
import type { TreeEntry } from "../server";

interface Node {
  name: string;
  path: string;
  kind: "file" | "directory";
  children: Node[];
}

function buildTree(entries: TreeEntry[]): Node[] {
  const root: Node = { name: "", path: "", kind: "directory", children: [] };
  const dirs = new Map<string, Node>([["", root]]);
  const ensureDir = (path: string): Node => {
    const found = dirs.get(path);
    if (found) return found;
    const node: Node = { name: basename(path), path, kind: "directory", children: [] };
    dirs.set(path, node);
    ensureDir(dirname(path)).children.push(node);
    return node;
  };
  for (const e of entries) {
    if (e.kind === "directory") ensureDir(e.path);
    else ensureDir(dirname(e.path)).children.push({ name: basename(e.path), path: e.path, kind: "file", children: [] });
  }
  const sort = (node: Node) => {
    // Obsidian's default order: folders first, then files, alphabetical.
    node.children.sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name, undefined, { numeric: true }) : a.kind === "directory" ? -1 : 1));
    node.children.forEach(sort);
  };
  sort(root);
  return root.children;
}

const EXPANDED_KEY = "bb-vault:expanded";

function useExpanded(active: string | null) {
  const [expanded, setExpanded] = useState<Set<string>>(() => {
    try {
      return new Set(JSON.parse(localStorage.getItem(EXPANDED_KEY) ?? "[]") as string[]);
    } catch {
      return new Set();
    }
  });
  // Reveal the open note's folders.
  useEffect(() => {
    if (!active) return;
    setExpanded((prev) => {
      const next = new Set(prev);
      let dir = dirname(active);
      while (dir) {
        next.add(dir);
        dir = dirname(dir);
      }
      return next.size === prev.size ? prev : next;
    });
  }, [active]);
  useEffect(() => localStorage.setItem(EXPANDED_KEY, JSON.stringify([...expanded])), [expanded]);
  const toggle = (path: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  return { expanded, toggle, collapseAll: () => setExpanded(new Set()) };
}

type Menu = { x: number; y: number; node: Node } | null;

export function VaultSidebar({ subPath }: { subPath: string }) {
  useVaultData();
  const { rpc, openPath, createNote } = useVaultActions();
  const status = useVault((s) => s.status);
  const vault = useVault((s) => s.vault);
  const entries = useVault((s) => s.entries);
  const truncated = useVault((s) => s.truncated);
  const bookmarks = useVault((s) => s.bookmarks);
  const files = useVault((s) => s.files);
  const active = pathFromSubPath(subPath);
  const tree = useMemo(() => buildTree(entries), [entries]);
  const { expanded, toggle, collapseAll } = useExpanded(active);
  const [menu, setMenu] = useState<Menu>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    window.addEventListener("click", close);
    window.addEventListener("keydown", close);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("keydown", close);
    };
  }, [menu]);

  const run = async (fn: () => Promise<unknown>) => {
    setError(null);
    try {
      await fn();
      await load(rpc, true);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  const move = (from: string, toDir: string) => {
    const to = `${toDir ? toDir + "/" : ""}${basename(from)}`;
    if (to === from || toDir === from || toDir.startsWith(from + "/")) return;
    void run(async () => {
      await rpc.call("path_move", { from, to });
      if (active === from) openPath(to, true);
      else if (active?.startsWith(from + "/")) openPath(to + active.slice(from.length), true);
    });
  };

  const rename = (node: Node, name: string) => {
    setRenaming(null);
    const clean = name.trim().replace(/[\\/:]/g, "-");
    if (!clean) return;
    const ext = node.kind === "file" && node.name.toLowerCase().endsWith(".md") ? ".md" : "";
    const nextName = node.kind === "file" && ext ? clean + ext : clean;
    if (nextName === node.name) return;
    const dir = dirname(node.path);
    const to = `${dir ? dir + "/" : ""}${nextName}`;
    void run(async () => {
      await rpc.call("path_move", { from: node.path, to });
      if (active === node.path) openPath(to, true);
    });
  };

  const trash = (node: Node) => {
    if (!window.confirm(`Move “${node.name}” to the vault's .trash folder?`)) return;
    void run(async () => {
      await rpc.call("path_trash", { path: node.path });
      if (active && (active === node.path || active.startsWith(node.path + "/"))) openPath(null, true);
    });
  };

  if (status !== "ready" || !vault) {
    return <div className="p-3 text-xs text-muted-foreground">{status === "no-vault" ? "No vault open." : "Loading…"}</div>;
  }

  const folderOf = (node: Node | null) => (node ? (node.kind === "directory" ? node.path : dirname(node.path)) : "");

  const renderNode = (node: Node, depth: number) => {
    const isOpen = expanded.has(node.path);
    const isActive = node.path === active;
    const label = node.kind === "file" ? (node.name.toLowerCase().endsWith(".md") ? noteTitle(node.name) : node.name) : node.name;
    return (
      <li key={node.path}>
        <div
          role="treeitem"
          aria-expanded={node.kind === "directory" ? isOpen : undefined}
          aria-selected={isActive}
          draggable={renaming !== node.path}
          onDragStart={(e: DragEvent) => e.dataTransfer.setData("text/x-vault-path", node.path)}
          onDragOver={(e: DragEvent) => {
            if (node.kind !== "directory") return;
            e.preventDefault();
            setDropTarget(node.path);
          }}
          onDragLeave={() => setDropTarget((t) => (t === node.path ? null : t))}
          onDrop={(e: DragEvent) => {
            if (node.kind !== "directory") return;
            e.preventDefault();
            e.stopPropagation();
            setDropTarget(null);
            const from = e.dataTransfer.getData("text/x-vault-path");
            if (from) move(from, node.path);
          }}
          onClick={() => (node.kind === "directory" ? toggle(node.path) : openPath(node.path))}
          onContextMenu={(e: MouseEvent) => {
            e.preventDefault();
            setMenu({ x: e.clientX, y: e.clientY, node });
          }}
          className={cn(
            "group flex cursor-pointer select-none items-center gap-1 rounded-md py-[3px] pr-2 text-[13px] leading-5",
            isActive ? "bg-accent text-accent-foreground" : "text-foreground/85 hover:bg-accent/60",
            dropTarget === node.path && "ring-1 ring-primary",
          )}
          style={{ paddingLeft: 6 + depth * 14 }}
        >
          {node.kind === "directory" ? (
            <Icon name={isOpen ? "ChevronDown" : "ChevronRight"} className="size-3.5 shrink-0 text-muted-foreground" />
          ) : (
            <span className="w-3.5 shrink-0" />
          )}
          {renaming === node.path ? (
            <input
              autoFocus
              defaultValue={label}
              className="min-w-0 flex-1 rounded border border-border bg-background px-1 outline-none"
              onClick={(e) => e.stopPropagation()}
              onBlur={(e) => rename(node, e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") rename(node, (e.target as HTMLInputElement).value);
                if (e.key === "Escape") setRenaming(null);
              }}
            />
          ) : (
            <span className="min-w-0 flex-1 truncate">{label}</span>
          )}
          {node.kind === "file" && !node.name.toLowerCase().endsWith(".md") ? (
            <span className="rounded bg-muted px-1 text-[10px] uppercase text-muted-foreground">{node.name.split(".").pop()}</span>
          ) : null}
        </div>
        {node.kind === "directory" && isOpen && node.children.length > 0 ? <ul role="group">{node.children.map((c) => renderNode(c, depth + 1))}</ul> : null}
      </li>
    );
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center gap-0.5 px-2 pb-1 pt-2">
        <span className="min-w-0 flex-1 truncate px-1 text-xs font-semibold text-foreground" title={vault.path}>
          {vault.name}
        </span>
        <IconButton label="New note (Ctrl N)" icon="vault-file-plus" onClick={() => void createNote("Untitled", active)} />
        <IconButton label="New folder" icon="FolderPlus" onClick={() => void run(() => rpc.call("path_create", { path: `${folderOf(null)}Untitled`, kind: "directory" }))} />
        <IconButton label="Quick switcher (Ctrl O)" icon="Search" onClick={() => setState({ switcherOpen: true })} />
        <IconButton label="Collapse all" icon="vault-collapse" onClick={collapseAll} />
        <IconButton label="Close vault" icon="vault-close" onClick={() => void run(async () => { await rpc.call("vault_close", null); openPath(null, true); })} />
      </div>
      {error ? <p className="px-3 pb-1 text-xs text-destructive">{error}</p> : null}
      <div
        className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-4"
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          const from = e.dataTransfer.getData("text/x-vault-path");
          if (from && dirname(from) !== "") move(from, "");
        }}
      >
        {bookmarks.length > 0 ? (
          <section className="mb-2">
            <p className="px-2 py-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">Bookmarks</p>
            <ul>
              {bookmarks.map((b) => (
                <li key={b.path}>
                  <button
                    type="button"
                    onClick={() => openPath(b.path)}
                    disabled={!files.includes(b.path)}
                    className={cn(
                      "flex w-full items-center gap-1.5 rounded-md px-2 py-[3px] text-left text-[13px] hover:bg-accent/60 disabled:opacity-50",
                      b.path === active && "bg-accent text-accent-foreground",
                    )}
                  >
                    <Icon name="vault-bookmark" className="size-3.5 shrink-0 text-muted-foreground" />
                    <span className="truncate">{b.title ?? noteTitle(b.path)}</span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
        <ul role="tree" aria-label="Files">
          {tree.map((n) => renderNode(n, 0))}
        </ul>
        {truncated ? <p className="px-2 pt-2 text-xs text-muted-foreground">The vault is larger than 10,000 entries; some are not listed.</p> : null}
      </div>
      {menu ? (
        <div
          role="menu"
          className="fixed z-50 min-w-44 rounded-md border border-border bg-popover p-1 text-sm text-popover-foreground shadow-md"
          style={{ left: Math.min(menu.x, window.innerWidth - 200), top: Math.min(menu.y, window.innerHeight - 200) }}
          onClick={(e) => e.stopPropagation()}
        >
          {[
            { label: "New note here", icon: "vault-file-plus", run: () => void createNote("Untitled", null, folderOf(menu.node)) },
            {
              label: "New folder here",
              icon: "FolderPlus",
              run: () => void run(() => rpc.call("path_create", { path: `${folderOf(menu.node) ? folderOf(menu.node) + "/" : ""}Untitled`, kind: "directory" })),
            },
            { label: "Rename", icon: "vault-editing", run: () => setRenaming(menu.node.path) },
            { label: "Copy path", icon: "Copy", run: () => void navigator.clipboard.writeText(`${vault.path}/${menu.node.path}`) },
            { label: "Delete", icon: "Trash2", run: () => trash(menu.node), danger: true },
          ].map((item) => (
            <button
              key={item.label}
              role="menuitem"
              type="button"
              className={cn("flex w-full items-center gap-2 rounded px-2 py-1.5 text-left hover:bg-accent", item.danger && "text-destructive")}
              onClick={() => {
                setMenu(null);
                item.run();
              }}
            >
              <Icon name={item.icon} className="size-4" />
              {item.label}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function IconButton({ label, icon, onClick }: { label: string; icon: string; onClick(): void }) {
  return (
    <Button variant="ghost" size="icon" className="size-7 text-muted-foreground hover:text-foreground" aria-label={label} onClick={onClick}>
      <Icon name={icon} className="size-4" />
    </Button>
  );
}
