import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { Editor } from "./Editor";
import { Reading } from "./Reading";
import { basename, dirname, noteTitle } from "./markdown";
import { getState, load, setState, useVault } from "./store";
import { pathFromSubPath, resolveFrom, useVaultActions, useVaultData } from "./actions";
import { listenToBridge, prepareHtml } from "./htmlBridge";

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|svg|bmp|avif)$/i;
const SAVE_DELAY_MS = 700;
const MODE_KEY = "bb-vault:mode";
const HTML_EXT = /\.html?$/i;
const lastKey = (vaultPath: string) => `bb-vault:last:${vaultPath}`;

type Mode = "edit" | "read";

export function VaultPage({ subPath }: { subPath: string }) {
  useVaultData();
  const status = useVault((s) => s.status);
  const error = useVault((s) => s.error);
  const path = pathFromSubPath(subPath);

  useGlobalShortcuts(path);

  if (status === "idle" || status === "loading") return <Centered>Loading vault…</Centered>;
  if (status === "no-vault") return <OpenVault />;
  if (status === "error") {
    return (
      <Centered>
        <p className="text-destructive">{error}</p>
        <OpenVault compact />
      </Centered>
    );
  }
  return (
    <>
      {path ? <NoteView key={path} path={path} /> : <Welcome />}
      <QuickSwitcher current={path} />
    </>
  );
}

function Centered({ children }: { children: React.ReactNode }) {
  return <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-sm text-muted-foreground">{children}</div>;
}

/** Ctrl/Cmd+O quick switcher, Ctrl/Cmd+N new note, as in Obsidian. */
function useGlobalShortcuts(current: string | null) {
  const { createNote } = useVaultActions();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return;
      const key = e.key.toLowerCase();
      if (key === "o") {
        e.preventDefault();
        setState({ switcherOpen: true });
      } else if (key === "n" && getState().status === "ready") {
        e.preventDefault();
        void createNote("Untitled", current);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [createNote, current]);
}

export function OpenVault({ compact = false }: { compact?: boolean }) {
  const { rpc } = useVaultActions();
  const recent = useVault((s) => s.recent);
  const [path, setPath] = useState("");
  const [hostId, setHostId] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  const open = async (target: string, host?: string) => {
    setPending(true);
    setError(null);
    try {
      await rpc.call("vault_open", host ? { path: target, hostId: host } : { path: target });
      await load(rpc, true);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setPending(false);
    }
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (path.trim()) void open(path.trim(), hostId.trim() || undefined);
  };

  return (
    <div className={cn("mx-auto w-full max-w-lg space-y-5", compact ? "pt-2" : "px-4 pt-16")}>
      {compact ? null : (
        <div className="space-y-1 text-center">
          <Icon name="vault-gem" className="mx-auto size-8 text-primary" />
          <h1 className="text-lg font-semibold text-foreground">Open a vault</h1>
          <p className="text-sm text-muted-foreground">
            Any folder of Markdown notes works. Obsidian settings in <code>.obsidian/</code> are read, never changed.
          </p>
        </div>
      )}
      <form onSubmit={submit} className="space-y-2">
        <Input value={path} onChange={(e) => setPath(e.target.value)} placeholder="/home/me/notes" aria-label="Vault folder" autoFocus />
        <details className="text-xs text-muted-foreground">
          <summary className="cursor-pointer">Vault on another machine</summary>
          <Input className="mt-2" value={hostId} onChange={(e) => setHostId(e.target.value)} placeholder="Machine id from bb machine list (host_…)" aria-label="Machine id" />
        </details>
        <Button type="submit" disabled={pending || !path.trim()} className="w-full">
          {pending ? "Opening…" : "Open vault"}
        </Button>
        {error ? <p className="text-sm text-destructive">{error}</p> : null}
      </form>
      {recent.length > 0 ? (
        <div className="space-y-1">
          <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Recent vaults</p>
          <ul className="divide-y divide-border rounded-lg border border-border bg-card">
            {recent.map((v) => (
              <li key={`${v.hostId}:${v.path}`} className="flex items-center gap-2 px-3 py-2 text-sm">
                <button type="button" className="min-w-0 flex-1 text-left" onClick={() => void open(v.path, v.hostId)}>
                  <span className="block truncate font-medium text-foreground">{v.name}</span>
                  <span className="block truncate text-xs text-muted-foreground">{v.path}</span>
                </button>
                {v.isObsidian ? <Icon name="vault-gem" className="size-4 text-primary" aria-label="Obsidian vault" /> : null}
                <Button
                  variant="ghost"
                  size="icon"
                  className="size-7"
                  aria-label={`Forget ${v.name}`}
                  onClick={() => void rpc.call("vault_forget", { hostId: v.hostId, path: v.path }).then(() => load(rpc, true))}
                >
                  <Icon name="X" className="size-4" />
                </Button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

function Welcome() {
  const vault = useVault((s) => s.vault);
  const files = useVault((s) => s.files);
  const { openPath, createNote } = useVaultActions();
  const notes = files.filter((f) => f.toLowerCase().endsWith(".md"));
  // Like Obsidian, reopen the last note; a vault's README is the fallback.
  const last = vault ? localStorage.getItem(lastKey(vault.path)) : null;
  const start =
    (last && files.includes(last) ? last : null) ??
    notes.find((f) => /^readme\.md$/i.test(f)) ??
    notes.find((f) => /^(index|home)\.md$/i.test(f));
  useEffect(() => {
    if (start) openPath(start, true);
  }, [start, openPath]);
  return (
    <Centered>
      <Icon name="vault-gem" className="size-8 text-primary" />
      <p className="text-base font-medium text-foreground">{vault?.name}</p>
      <p>{notes.length} notes</p>
      <div className="flex gap-2">
        <Button variant="secondary" onClick={() => setState({ switcherOpen: true })}>
          Open a note <kbd className="ml-2 text-xs text-muted-foreground">Ctrl O</kbd>
        </Button>
        <Button variant="secondary" onClick={() => void createNote("Untitled", null)}>
          New note
        </Button>
      </div>
    </Centered>
  );
}

type SaveState = "saved" | "saving" | "dirty" | "conflict" | "error";

function NoteView({ path }: { path: string }) {
  const { rpc, openPath, followLink } = useVaultActions();
  const exists = useVault((s) => s.files.includes(path));
  const jump = useVault((s) => (s.jump?.path === path ? s.jump : null));
  const [loaded, setLoaded] = useState<{ content: string; sha256: string } | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>(() => (localStorage.getItem(MODE_KEY) as Mode | null) ?? "read");
  const [save, setSave] = useState<SaveState>("saved");
  const content = useRef("");
  const sha = useRef<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isImage = IMAGE_EXT.test(path);
  const isNote = path.toLowerCase().endsWith(".md");
  const isHtml = HTML_EXT.test(path);
  const hasViewer = isNote || isHtml;
  const vaultPath = useVault((s) => s.vault?.path ?? null);
  useEffect(() => {
    if (vaultPath && exists) localStorage.setItem(lastKey(vaultPath), path);
  }, [vaultPath, path, exists]);

  useEffect(() => {
    if (isImage) return;
    let live = true;
    rpc.call("note_read", { path }).then(
      (file) => {
        if (!live) return;
        if (file.binary) {
          setLoadError("This file is not text, so it cannot be shown here.");
          return;
        }
        content.current = file.content;
        sha.current = file.sha256;
        setLoaded({ content: file.content, sha256: file.sha256 });
        setState({ live: { path, content: file.content } });
      },
      (cause) => live && setLoadError(cause instanceof Error ? cause.message : String(cause)),
    );
    return () => {
      live = false;
    };
  }, [rpc, path, isImage]);

  const flush = useCallback(
    async (force = false) => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
      setSave("saving");
      try {
        const result = await rpc.call("note_write", force ? { path, content: content.current } : { path, content: content.current, expectedSha256: sha.current });
        if (result.outcome === "conflict") {
          setSave("conflict");
          return;
        }
        sha.current = result.sha256;
        setSave("saved");
      } catch {
        setSave("error");
      }
    },
    [rpc, path],
  );

  // Save on leaving the note so a quick switch never drops the last keystrokes.
  useEffect(
    () => () => {
      if (timer.current) {
        clearTimeout(timer.current);
        void rpc.call("note_write", { path, content: content.current, expectedSha256: sha.current });
      }
    },
    [rpc, path],
  );

  const onChange = (next: string) => {
    content.current = next;
    setState({ live: { path, content: next } });
    setSave("dirty");
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void flush(), SAVE_DELAY_MS);
  };

  const reload = async () => {
    const file = await rpc.call("note_read", { path });
    content.current = file.content;
    sha.current = file.sha256;
    setLoaded({ content: file.content, sha256: file.sha256 });
    setSave("saved");
  };

  const toggleMode = useCallback(() => {
    setMode((m) => {
      const next = m === "edit" ? "read" : "edit";
      localStorage.setItem(MODE_KEY, next);
      return next;
    });
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === "e") {
        e.preventDefault();
        toggleMode();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toggleMode]);

  const resolve = useMemo(() => resolveFrom(path), [path]);
  const loadImage = useCallback(async (p: string) => (await rpc.call("file_data_url", { path: p })).url, [rpc]);
  const follow = (target: string, heading: string | null) => void followLink(target, heading, path);

  if (getState().status === "ready" && !exists && !loaded && !loadError) {
    return (
      <Centered>
        <p>{path} is not in this vault.</p>
        <Button variant="secondary" onClick={() => openPath(null)}>
          Back to vault
        </Button>
      </Centered>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex items-center gap-2 border-b border-border px-4 py-1.5 text-xs text-muted-foreground">
        <Breadcrumb path={path} />
        <span className="ml-auto" aria-live="polite">
          {save === "saving" ? "Saving…" : save === "dirty" ? "Edited" : save === "error" ? <span className="text-destructive">Save failed</span> : null}
        </span>
        {hasViewer ? (
          <Button variant="ghost" size="sm" className="h-7 gap-1 px-2 text-xs" onClick={toggleMode} aria-label="Switch between viewer and editor (Ctrl E)">
            <Icon name={mode === "edit" ? "vault-reading" : "vault-editing"} className="size-3.5" />
            {mode === "edit" ? (isHtml ? "View page" : "Reading") : isHtml ? "Edit source" : "Edit"}
          </Button>
        ) : null}
      </header>
      {save === "conflict" ? (
        <div role="alert" className="flex items-center gap-2 border-b border-border bg-destructive/10 px-4 py-2 text-sm">
          <span className="flex-1">This note changed on disk since you opened it.</span>
          <Button size="sm" variant="secondary" onClick={() => void reload()}>
            Reload theirs
          </Button>
          <Button size="sm" variant="destructive" onClick={() => void flush(true)}>
            Keep mine
          </Button>
        </div>
      ) : null}
      <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden" data-vault-scroll>
        {isHtml && mode === "read" && loaded ? (
          <HtmlFrame path={path} html={content.current} version={save === "saved" ? (sha.current ?? "") : "pending"} />
        ) : isImage ? (
          <ImageFile path={path} loadImage={loadImage} />
        ) : loadError ? (
          <Centered>{loadError}</Centered>
        ) : !loaded ? (
          <Centered>Loading…</Centered>
        ) : (
          <>
            <InlineTitle path={path} />
            {mode === "edit" || !hasViewer ? (
              <Editor
                key={loaded.sha256 + path}
                path={path}
                initial={loaded.content}
                onChange={onChange}
                onFollowLink={follow}
                jumpToLine={jump?.line ?? null}
                jumpNonce={jump?.nonce ?? 0}
              />
            ) : (
              <Reading
                content={content.current}
                resolve={resolve}
                loadImage={loadImage}
                onOpen={follow}
                jumpToLine={jump?.line ?? null}
                jumpNonce={jump?.nonce ?? 0}
              />
            )}
          </>
        )}
      </div>
    </div>
  );
}

function Breadcrumb({ path }: { path: string }) {
  const parts = path.split("/").slice(0, -1);
  if (parts.length === 0) return <span>Vault root</span>;
  return (
    <span className="min-w-0 truncate">
      {parts.map((part, i) => (
        <span key={i}>
          {i > 0 ? <span className="px-1 opacity-60">/</span> : null}
          <span>{part}</span>
        </span>
      ))}
    </span>
  );
}

/** Obsidian's inline title: the file name, renamed by editing it. */
function InlineTitle({ path }: { path: string }) {
  const { rpc, openPath } = useVaultActions();
  const [value, setValue] = useState(noteTitle(path));
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setValue(noteTitle(path)), [path]);
  const commit = async () => {
    const name = value.trim().replace(/[\\/:]/g, "-");
    if (!name || name === noteTitle(path)) {
      setValue(noteTitle(path));
      return;
    }
    const ext = path.toLowerCase().endsWith(".md") ? ".md" : "";
    const dir = dirname(path);
    const to = `${dir ? dir + "/" : ""}${name}${ext || basename(path).slice(noteTitle(path).length)}`;
    try {
      await rpc.call("path_move", { from: path, to });
      await load(rpc, true);
      openPath(to, true);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      setValue(noteTitle(path));
    }
  };
  return (
    <div className="mx-auto w-full max-w-[720px] px-6 pt-8">
      <input
        className="w-full bg-transparent text-[1.9em] font-bold leading-tight text-foreground outline-none"
        value={value}
        aria-label="Note title"
        onChange={(e) => setValue(e.target.value)}
        onBlur={() => void commit()}
        onKeyDown={(e) => {
          if (e.key === "Enter") (e.target as HTMLInputElement).blur();
          if (e.key === "Escape") {
            setValue(noteTitle(path));
            (e.target as HTMLInputElement).blur();
          }
        }}
      />
      {error ? <p className="text-xs text-destructive">{error}</p> : null}
    </div>
  );
}

/**
 * Renders a vault HTML file as a page, like Obsidian's HTML Viewer.
 * `<base>` points at bb's file preview of the vault folder, so relative CSS,
 * images and scripts load. The sandbox omits allow-same-origin: the page runs in
 * an opaque origin and cannot reach bb's session or DOM. It reaches the vault
 * only through the `app.vault.adapter` bridge (see htmlBridge.ts).
 */
function HtmlFrame({ path, html, version }: { path: string; html: string; version: string }) {
  const { rpc, openPath } = useVaultActions();
  const frame = useRef<HTMLIFrameElement>(null);
  const [urls, setUrls] = useState<{ base: string; root: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    rpc.call("file_preview_url", { path }).then(
      (r) => {
        if (!live) return;
        // The preview serves the vault root; strip the file's own path to get its URL.
        const encoded = path.split("/").map(encodeURIComponent).join("/");
        setUrls({ base: r.url.slice(0, r.url.lastIndexOf("/") + 1), root: r.url.slice(0, r.url.length - encoded.length) });
      },
      (e) => live && setError(e instanceof Error ? e.message : String(e)),
    );
    return () => {
      live = false;
    };
  }, [rpc, path]);
  useEffect(
    () =>
      listenToBridge(() => frame.current, path, {
        // Ask the server: the cached file list lags a write the page just made.
        exists: (p) => rpc.call("note_read", { path: p }).then(() => true, () => false),
        read: async (p) => {
          const file = await rpc.call("note_read", { path: p });
          if (file.binary) throw new Error(`${p} is not a text file`);
          return file.content;
        },
        write: async (p, data) => {
          await rpc.call("note_write", { path: p, content: data });
        },
        open: (p) => openPath(p),
      }),
    [rpc, path, openPath],
  );
  const srcDoc = useMemo(() => (urls ? prepareHtml(html, urls.base, urls.root) : null), [html, urls]);
  if (error) return <Centered>{error}</Centered>;
  if (!srcDoc) return <Centered>Loading page…</Centered>;
  return (
    <iframe
      ref={frame}
      key={version}
      title={path}
      srcDoc={srcDoc}
      sandbox="allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads"
      className="block h-full w-full border-0 bg-white"
    />
  );
}

function ImageFile({ path, loadImage }: { path: string; loadImage(p: string): Promise<string> }) {
  const [src, setSrc] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    loadImage(path).then(setSrc, (e) => setError(String(e)));
  }, [path, loadImage]);
  if (error) return <Centered>{error}</Centered>;
  return <div className="flex justify-center p-6">{src ? <img src={src} alt={path} className="max-w-full" /> : "Loading…"}</div>;
}

/** Scores `query` as a subsequence of `text`; higher is better, -1 is no match. */
function fuzzyScore(query: string, text: string): number {
  const q = query.toLowerCase();
  const t = text.toLowerCase();
  if (!q) return 0;
  const direct = t.indexOf(q);
  if (direct >= 0) return 1000 - direct - t.length / 100;
  let score = 0;
  let ti = 0;
  let last = -1;
  for (const ch of q) {
    const found = t.indexOf(ch, ti);
    if (found < 0) return -1;
    score += found === last + 1 ? 5 : 1;
    last = found;
    ti = found + 1;
  }
  return score - t.length / 100;
}

function QuickSwitcher({ current }: { current: string | null }) {
  const open = useVault((s) => s.switcherOpen);
  const files = useVault((s) => s.files);
  const { openPath, createNote } = useVaultActions();
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(0);

  const results = useMemo(() => {
    const scored = files
      .map((path) => ({ path, score: Math.max(fuzzyScore(query, noteTitle(path)) + 50, fuzzyScore(query, path)) }))
      .filter((r) => r.score >= 0 || !query);
    scored.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path));
    return scored.slice(0, 50);
  }, [files, query]);

  const close = () => {
    setState({ switcherOpen: false });
    setQuery("");
    setSelected(0);
  };
  const choose = (index: number, create: boolean) => {
    const hit = results[index];
    close();
    if (create || !hit) {
      if (query.trim()) void createNote(query.trim(), current);
      return;
    }
    openPath(hit.path);
  };

  return (
    <Dialog open={open} onOpenChange={(o) => (o ? setState({ switcherOpen: true }) : close())}>
      <DialogContent className="top-[15%] max-w-xl translate-y-0 gap-0 p-0">
        <DialogTitle className="sr-only">Quick switcher</DialogTitle>
        <input
          autoFocus
          className="w-full border-b border-border bg-transparent px-4 py-3 text-sm outline-none"
          placeholder="Find or create a note…"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setSelected(0);
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setSelected((s) => Math.min(s + 1, results.length - 1));
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              setSelected((s) => Math.max(s - 1, 0));
            } else if (e.key === "Enter") {
              e.preventDefault();
              choose(selected, e.shiftKey);
            }
          }}
        />
        <ul className="max-h-[50vh] overflow-y-auto py-1" role="listbox">
          {results.map((r, i) => (
            <li
              key={r.path}
              role="option"
              aria-selected={i === selected}
              className={cn("cursor-pointer px-4 py-1.5 text-sm", i === selected && "bg-accent text-accent-foreground")}
              onMouseEnter={() => setSelected(i)}
              onClick={() => choose(i, false)}
            >
              <span className="text-foreground">{noteTitle(r.path)}</span>
              {r.path.includes("/") ? <span className="ml-2 text-xs text-muted-foreground">{dirname(r.path)}</span> : null}
            </li>
          ))}
          {query.trim() && !results.some((r) => noteTitle(r.path).toLowerCase() === query.trim().toLowerCase()) ? (
            <li className="px-4 py-1.5 text-xs text-muted-foreground">Shift Enter creates “{query.trim()}”</li>
          ) : null}
        </ul>
      </DialogContent>
    </Dialog>
  );
}
