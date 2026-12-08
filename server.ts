// bb-plugin-vault backend: opens an Obsidian vault folder on any enrolled machine and
// serves its tree, notes and link index to the Vault page over RPC.
//
// Every file operation goes through bb.sdk.files with the vault's hostId, so the
// vault does not have to live on the bb server. Paths on the wire are vault-relative
// with "/" separators; toAbsolute() is the only place they meet the host filesystem.
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { defineRpcContract, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { extractHeadings, extractLinks, normalisePath, stripFrontmatter, type Heading, type LinkRef } from "./src/markdown";

const vaultSchema = z.object({
  hostId: z.string(),
  path: z.string(),
  name: z.string(),
  isObsidian: z.boolean(),
});
export type Vault = z.infer<typeof vaultSchema>;

const configSchema = z.object({
  newFileLocation: z.string().optional(),
  newFileFolderPath: z.string().optional(),
  attachmentFolderPath: z.string().optional(),
  useMarkdownLinks: z.boolean().optional(),
  userIgnoreFilters: z.array(z.string()).optional(),
});
export type VaultConfig = z.infer<typeof configSchema>;

const entrySchema = z.object({ path: z.string(), kind: z.enum(["file", "directory"]) });
export type TreeEntry = z.infer<typeof entrySchema>;

const bookmarkSchema = z.object({ path: z.string(), title: z.string().optional() });
export type Bookmark = z.infer<typeof bookmarkSchema>;

const linkSchema = z.object({
  target: z.string(),
  heading: z.string().nullable(),
  alias: z.string().nullable(),
  embed: z.boolean(),
});
const headingSchema = z.object({ level: z.number(), text: z.string(), line: z.number() });
const noteIndexSchema = z.object({
  links: z.array(linkSchema),
  headings: z.array(headingSchema),
  properties: z.record(z.string(), z.unknown()).nullable(),
});
export type NoteIndex = z.infer<typeof noteIndexSchema>;

/** A vault-relative path: no leading slash, no "..", no backslashes. */
const relPath = z
  .string()
  .min(1)
  .max(1024)
  .transform((p) => normalisePath(p.replace(/\\/g, "/")))
  .refine((p) => p !== "" && !p.split("/").includes(".."), "Path must stay inside the vault");

export const rpcContract = defineRpcContract({
  vault_get: {
    input: z.null(),
    output: z.object({ vault: vaultSchema.nullable(), recent: z.array(vaultSchema) }),
  },
  vault_open: {
    input: z.object({ path: z.string().trim().min(1), hostId: z.string().optional() }),
    output: vaultSchema,
  },
  vault_forget: {
    input: z.object({ hostId: z.string(), path: z.string() }),
    output: z.object({ ok: z.literal(true) }),
  },
  vault_close: { input: z.null(), output: z.object({ ok: z.literal(true) }) },
  vault_tree: {
    input: z.null(),
    output: z.object({
      entries: z.array(entrySchema),
      truncated: z.boolean(),
      config: configSchema,
      bookmarks: z.array(bookmarkSchema),
    }),
  },
  vault_index: {
    input: z.null(),
    output: z.object({ notes: z.record(z.string(), noteIndexSchema) }),
  },
  note_read: {
    input: z.object({ path: relPath }),
    output: z.object({ content: z.string(), sha256: z.string(), binary: z.boolean() }),
  },
  note_write: {
    // A sha guards against overwriting an outside edit; null means "must not exist";
    // omitted means overwrite (the user chose "Keep mine", or an HTML page's adapter.write).
    input: z.object({ path: relPath, content: z.string(), expectedSha256: z.string().nullable().optional() }),
    output: z.discriminatedUnion("outcome", [
      z.object({ outcome: z.literal("written"), sha256: z.string() }),
      z.object({ outcome: z.literal("conflict"), currentSha256: z.string().nullable() }),
    ]),
  },
  file_data_url: {
    input: z.object({ path: relPath }),
    output: z.object({ url: z.string() }),
  },
  /** A short-lived URL that serves the vault folder, so an HTML file's relative assets load. */
  file_preview_url: {
    input: z.object({ path: relPath }),
    output: z.object({ url: z.string(), expiresAtMs: z.number() }),
  },
  path_create: {
    input: z.object({ path: relPath, kind: z.enum(["file", "directory"]), content: z.string().optional() }),
    output: z.object({ path: z.string() }),
  },
  path_move: {
    input: z.object({ from: relPath, to: relPath }),
    output: z.object({ path: z.string() }),
  },
  path_trash: {
    input: z.object({ path: relPath }),
    output: z.object({ trashedTo: z.string() }),
  },
});

const CHANGED = "vault-changed";
/** Never shown in the tree. `.trash` is Obsidian's local trash folder. */
const HIDDEN_DIRS = new Set([".obsidian", ".git", ".trash", "node_modules", ".DS_Store"]);
const TREE_LIMIT = 10_000;
const MAX_NOTE_BYTES = 2_000_000;
const MAX_DATA_URL_BYTES = 8_000_000;
const IMAGE_MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
  bmp: "image/bmp",
  avif: "image/avif",
};

export default async function plugin(bb: BbPluginApi) {
  /** Per-note cache for the link index, keyed by vault path then note path. */
  const indexCache = new Map<string, { sha256: string; index: NoteIndex }>();
  /** One preview server per vault, reused until shortly before it expires. */
  const previews = new Map<string, { baseUrl: string; expiresAtMs: number }>();

  async function primaryHostId(): Promise<string> {
    const hostId = (await bb.sdk.system.config()).primaryHostId;
    if (!hostId) throw new Error("The bb server has no primary machine; pass a machine id.");
    return hostId;
  }

  async function currentVault(): Promise<Vault> {
    const vault = await bb.storage.kv.get<Vault>("vault");
    if (!vault) throw new Error("No vault is open. Open a vault folder first.");
    return vault;
  }

  function toAbsolute(vault: Vault, rel: string): string {
    return `${vault.path.replace(/\/+$/, "")}/${rel}`;
  }

  function changed(paths: string[]) {
    bb.realtime.publish(CHANGED, { paths });
  }

  async function readJson(vault: Vault, rel: string): Promise<unknown> {
    try {
      const file = await bb.sdk.files.read({ hostId: vault.hostId, path: toAbsolute(vault, rel) });
      if (file.contentEncoding !== "utf8") return null;
      return JSON.parse(file.content);
    } catch {
      return null;
    }
  }

  async function readConfig(vault: Vault): Promise<VaultConfig> {
    if (!vault.isObsidian) return {};
    const parsed = configSchema.safeParse((await readJson(vault, ".obsidian/app.json")) ?? {});
    return parsed.success ? parsed.data : {};
  }

  /** Flattens Obsidian's bookmarks.json (groups included) to the file bookmarks. */
  async function readBookmarks(vault: Vault): Promise<Bookmark[]> {
    if (!vault.isObsidian) return [];
    const data = (await readJson(vault, ".obsidian/bookmarks.json")) as { items?: unknown[] } | null;
    const out: Bookmark[] = [];
    const walk = (items: unknown[] | undefined) => {
      for (const item of items ?? []) {
        if (!item || typeof item !== "object") continue;
        const it = item as { type?: string; path?: string; title?: string; items?: unknown[] };
        if (it.type === "file" && typeof it.path === "string") {
          out.push(it.title ? { path: it.path, title: it.title } : { path: it.path });
        }
        if (it.type === "group") walk(it.items);
      }
    };
    walk(data?.items);
    return out;
  }

  function isIgnored(path: string, filters: string[]): boolean {
    if (path.split("/").some((part) => HIDDEN_DIRS.has(part))) return true;
    // Obsidian's "Excluded files" are folder prefixes or /regex/ patterns.
    return filters.some((f) => {
      if (f.startsWith("/") && f.endsWith("/") && f.length > 2) {
        try {
          return new RegExp(f.slice(1, -1)).test(path);
        } catch {
          return false;
        }
      }
      return path === f.replace(/\/$/, "") || path.startsWith(f.endsWith("/") ? f : `${f}/`);
    });
  }

  async function listTree(vault: Vault, config: VaultConfig) {
    const listing = await bb.sdk.files.listPaths({
      hostId: vault.hostId,
      path: vault.path,
      includeFiles: true,
      includeDirectories: true,
      includeHidden: false,
      excludeNames: [...HIDDEN_DIRS],
      limit: TREE_LIMIT,
    });
    const filters = config.userIgnoreFilters ?? [];
    const entries = listing.paths
      .map((p) => ({ path: p.path.replace(/\\/g, "/").replace(/\/$/, ""), kind: p.kind }))
      .filter((e) => e.path !== "" && !isIgnored(e.path, filters))
      .sort((a, b) => a.path.localeCompare(b.path));
    return { entries, truncated: listing.truncated };
  }

  async function buildIndex(vault: Vault): Promise<Record<string, NoteIndex>> {
    const config = await readConfig(vault);
    const { entries } = await listTree(vault, config);
    const notes = entries.filter((e) => e.kind === "file" && e.path.toLowerCase().endsWith(".md"));
    const out: Record<string, NoteIndex> = {};
    const keyPrefix = `${vault.hostId}:${vault.path}:`;
    let next = 0;
    const worker = async () => {
      while (next < notes.length) {
        const note = notes[next++]!;
        const key = keyPrefix + note.path;
        const cached = indexCache.get(key);
        try {
          const result = await bb.sdk.files.read({ hostId: vault.hostId, path: toAbsolute(vault, note.path) });
          if (cached && cached.sha256 === result.sha256) {
            out[note.path] = cached.index;
            continue;
          }
          if (result.contentEncoding !== "utf8" || result.sizeBytes > MAX_NOTE_BYTES) continue;
          const index = indexNote(result.content);
          indexCache.set(key, { sha256: result.sha256, index });
          out[note.path] = index;
        } catch (error) {
          bb.log.warn(`index: cannot read ${note.path}: ${String(error)}`);
        }
      }
    };
    await Promise.all(Array.from({ length: 8 }, worker));
    return out;
  }

  function indexNote(content: string): NoteIndex {
    const links: LinkRef[] = extractLinks(content);
    const headings: Heading[] = extractHeadings(content);
    const { data } = stripFrontmatter(content);
    // Round-trip through JSON so dates and other YAML types cross the wire safely.
    const properties = data ? (JSON.parse(JSON.stringify(data)) as Record<string, unknown>) : null;
    return { links, headings, properties };
  }

  async function exists(vault: Vault, rel: string): Promise<boolean> {
    const { existence } = await bb.sdk.hosts.pathsExist({ hostId: vault.hostId, paths: [toAbsolute(vault, rel)] });
    return Object.values(existence)[0] === true;
  }

  /** "a/b.md" -> "a/b 1.md" until free, as Obsidian names duplicates. */
  async function freePath(vault: Vault, rel: string): Promise<string> {
    if (!(await exists(vault, rel))) return rel;
    const dot = rel.lastIndexOf(".");
    const hasExt = dot > rel.lastIndexOf("/");
    const stem = hasExt ? rel.slice(0, dot) : rel;
    const ext = hasExt ? rel.slice(dot) : "";
    for (let i = 1; i < 1000; i++) {
      const candidate = `${stem} ${i}${ext}`;
      if (!(await exists(vault, candidate))) return candidate;
    }
    throw new Error(`No free name for ${rel}`);
  }

  async function rememberVault(vault: Vault) {
    await bb.storage.kv.set("vault", vault);
    const recent = (await bb.storage.kv.get<Vault[]>("recent")) ?? [];
    const others = recent.filter((v) => !(v.hostId === vault.hostId && v.path === vault.path));
    await bb.storage.kv.set("recent", [vault, ...others].slice(0, 10));
  }

  bb.rpc.register(rpcContract, {
    vault_get: async () => ({
      vault: (await bb.storage.kv.get<Vault>("vault")) ?? null,
      recent: (await bb.storage.kv.get<Vault[]>("recent")) ?? [],
    }),

    vault_open: async ({ path, hostId }) => {
      const host = hostId ?? (await primaryHostId());
      const absolute = path.replace(/\/+$/, "") || "/";
      if (!absolute.startsWith("/")) throw new Error("Use an absolute folder path, such as /home/me/notes.");
      const probe = await bb.sdk.hosts.pathsExist({ hostId: host, paths: [absolute, `${absolute}/.obsidian`] });
      const [folderExists, obsidianExists] = [absolute, `${absolute}/.obsidian`].map((p) => probe.existence[p] === true);
      if (!folderExists) throw new Error(`Folder not found on that machine: ${absolute}`);
      const vault: Vault = {
        hostId: host,
        path: absolute,
        name: absolute.split("/").filter(Boolean).pop() ?? absolute,
        isObsidian: obsidianExists,
      };
      await rememberVault(vault);
      changed([]);
      return vault;
    },

    vault_forget: async ({ hostId, path }) => {
      const recent = (await bb.storage.kv.get<Vault[]>("recent")) ?? [];
      await bb.storage.kv.set("recent", recent.filter((v) => !(v.hostId === hostId && v.path === path)));
      return { ok: true as const };
    },

    vault_close: async () => {
      await bb.storage.kv.delete("vault");
      changed([]);
      return { ok: true as const };
    },

    vault_tree: async () => {
      const vault = await currentVault();
      const config = await readConfig(vault);
      const [{ entries, truncated }, bookmarks] = await Promise.all([listTree(vault, config), readBookmarks(vault)]);
      return { entries, truncated, config, bookmarks };
    },

    vault_index: async () => ({ notes: await buildIndex(await currentVault()) }),

    note_read: async ({ path }) => {
      const vault = await currentVault();
      const file = await bb.sdk.files.read({ hostId: vault.hostId, path: toAbsolute(vault, path) });
      const binary = file.contentEncoding !== "utf8";
      return { content: binary ? "" : file.content, sha256: file.sha256, binary };
    },

    note_write: async ({ path, content, expectedSha256 }) => {
      const vault = await currentVault();
      const result = await bb.sdk.files.write({
        hostId: vault.hostId,
        path: toAbsolute(vault, path),
        content,
        contentEncoding: "utf8",
        createParents: true,
        ...(expectedSha256 === undefined ? {} : { expectedSha256 }),
      });
      if (result.outcome === "conflict") return { outcome: "conflict" as const, currentSha256: result.currentSha256 };
      changed([path]);
      return { outcome: "written" as const, sha256: result.sha256 };
    },

    file_data_url: async ({ path }) => {
      const vault = await currentVault();
      const ext = path.slice(path.lastIndexOf(".") + 1).toLowerCase();
      const mime = IMAGE_MIME[ext];
      if (!mime) throw new Error(`Not an image: ${path}`);
      const file = await bb.sdk.files.read({ hostId: vault.hostId, path: toAbsolute(vault, path) });
      if (file.sizeBytes > MAX_DATA_URL_BYTES) throw new Error(`Image too large to preview: ${path}`);
      const base64 = file.contentEncoding === "base64" ? file.content : Buffer.from(file.content, "utf8").toString("base64");
      return { url: `data:${mime};base64,${base64}` };
    },

    file_preview_url: async ({ path }) => {
      const vault = await currentVault();
      const key = `${vault.hostId}:${vault.path}`;
      let preview = previews.get(key);
      if (!preview || preview.expiresAtMs - Date.now() < 5 * 60_000) {
        const created = await bb.sdk.files.createPreview({ hostId: vault.hostId, rootPath: vault.path, ttlMs: 60 * 60_000 });
        preview = { baseUrl: created.baseUrl, expiresAtMs: created.expiresAtMs };
        previews.set(key, preview);
      }
      const encoded = path.split("/").map(encodeURIComponent).join("/");
      return { url: `${preview.baseUrl.replace(/\/$/, "")}/${encoded}`, expiresAtMs: preview.expiresAtMs };
    },

    path_create: async ({ path, kind, content }) => {
      const vault = await currentVault();
      const target = await freePath(vault, path);
      if (kind === "directory") {
        await bb.sdk.files.mkdir({ hostId: vault.hostId, path: toAbsolute(vault, target), recursive: true });
      } else {
        const result = await bb.sdk.files.write({
          hostId: vault.hostId,
          path: toAbsolute(vault, target),
          content: content ?? "",
          contentEncoding: "utf8",
          createParents: true,
          expectedSha256: null,
        });
        if (result.outcome === "conflict") throw new Error(`${target} already exists`);
      }
      changed([target]);
      return { path: target };
    },

    path_move: async ({ from, to }) => {
      const vault = await currentVault();
      if (from === to) return { path: to };
      if (await exists(vault, to)) throw new Error(`${to} already exists`);
      const parent = to.includes("/") ? to.slice(0, to.lastIndexOf("/")) : "";
      if (parent) await bb.sdk.files.mkdir({ hostId: vault.hostId, path: toAbsolute(vault, parent), recursive: true });
      await bb.sdk.files.move({ hostId: vault.hostId, sourcePath: toAbsolute(vault, from), destinationPath: toAbsolute(vault, to) });
      changed([from, to]);
      return { path: to };
    },

    path_trash: async ({ path }) => {
      const vault = await currentVault();
      // Obsidian's "Move to Obsidian trash": the vault's own .trash folder, flat.
      await bb.sdk.files.mkdir({ hostId: vault.hostId, path: toAbsolute(vault, ".trash"), recursive: true });
      const target = await freePath(vault, `.trash/${path.slice(path.lastIndexOf("/") + 1)}`);
      await bb.sdk.files.move({ hostId: vault.hostId, sourcePath: toAbsolute(vault, path), destinationPath: toAbsolute(vault, target) });
      changed([path]);
      return { trashedTo: target };
    },
  });

  // Mermaid is ~6 MB, too big for the app bundle bb loads on every page. The
  // reading view fetches this prebuilt file only when a note has a diagram.
  let mermaidScript: Promise<Buffer> | null = null;
  bb.http.route("GET", "/mermaid.js", async () => {
    mermaidScript ??= readFile(createRequire(import.meta.url).resolve("mermaid/dist/mermaid.min.js"));
    try {
      return new Response(new Uint8Array(await mermaidScript), {
        headers: { "content-type": "text/javascript; charset=utf-8", "cache-control": "private, max-age=86400" },
      });
    } catch (error) {
      mermaidScript = null;
      bb.log.warn(`mermaid.js unavailable: ${String(error)}`);
      return new Response("Mermaid is not installed with this plugin", { status: 404 });
    }
  });

  bb.onDispose(() => {
    indexCache.clear();
    previews.clear();
  });
}
