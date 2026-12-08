// One module-level store shared by the Vault page, its sidebar and its panel tabs.
// They are separate React roots in bb, so React context cannot connect them.
import { useSyncExternalStore } from "react";
import type { useRpc } from "@get-bb/plugin-sdk/app";
import type { Bookmark, NoteIndex, TreeEntry, Vault, VaultConfig, rpcContract } from "../server";
import { resolveLink } from "./markdown";

/** The typed RPC client handed out by useRpc<typeof rpcContract>(). */
export type Rpc = ReturnType<typeof useRpc<typeof rpcContract>>;

export interface VaultState {
  status: "idle" | "loading" | "no-vault" | "ready" | "error";
  error: string | null;
  vault: Vault | null;
  recent: Vault[];
  entries: TreeEntry[];
  truncated: boolean;
  config: VaultConfig;
  bookmarks: Bookmark[];
  index: Record<string, NoteIndex>;
  /** Every file path, for link resolution. */
  files: string[];
  /** note path -> notes that link to it. */
  backlinks: Record<string, string[]>;
  /** Unsaved text of the open note, so Outline and Properties follow typing. */
  live: { path: string; content: string } | null;
  /** A heading line the editor should scroll to; the nonce makes repeats fire. */
  jump: { path: string; line: number; nonce: number } | null;
  switcherOpen: boolean;
}

let state: VaultState = {
  status: "idle",
  error: null,
  vault: null,
  recent: [],
  entries: [],
  truncated: false,
  config: {},
  bookmarks: [],
  index: {},
  files: [],
  backlinks: {},
  live: null,
  jump: null,
  switcherOpen: false,
};

const listeners = new Set<() => void>();

export function getState(): VaultState {
  return state;
}

export function setState(patch: Partial<VaultState>) {
  state = { ...state, ...patch };
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useVault<T>(select: (s: VaultState) => T): T {
  return useSyncExternalStore(subscribe, () => select(state));
}

function computeBacklinks(index: Record<string, NoteIndex>, files: string[]) {
  const backlinks: Record<string, string[]> = {};
  for (const [from, note] of Object.entries(index)) {
    for (const link of note.links) {
      const to = resolveLink(link.target, from, files);
      if (!to || to === from) continue;
      const list = (backlinks[to] ??= []);
      if (!list.includes(from)) list.push(from);
    }
  }
  return backlinks;
}

let loading: Promise<void> | null = null;

/** Loads the open vault, its tree and its link index. Safe to call from every root. */
export function load(rpc: Rpc, force = false): Promise<void> {
  if (loading && !force) return loading;
  if (state.status === "ready" && !force) return Promise.resolve();
  if (state.status === "idle") setState({ status: "loading" });
  const run = (async () => {
    try {
      const { vault, recent } = await rpc.call("vault_get", null);
      if (!vault) {
        setState({ status: "no-vault", vault: null, recent, entries: [], index: {}, files: [], backlinks: {} });
        return;
      }
      const tree = await rpc.call("vault_tree", null);
      const files = tree.entries.filter((e) => e.kind === "file").map((e) => e.path);
      setState({ status: "ready", error: null, vault, recent, ...tree, files });
      // The index takes longer: show the tree first, then fill in links.
      const { notes } = await rpc.call("vault_index", null);
      setState({ index: notes, backlinks: computeBacklinks(notes, files) });
    } catch (error) {
      setState({ status: "error", error: error instanceof Error ? error.message : String(error) });
    } finally {
      loading = null;
    }
  })();
  loading = run;
  return run;
}

let refreshTimer: ReturnType<typeof setTimeout> | null = null;

/** Coalesces bursts of `vault-changed` signals into one reload. */
export function scheduleRefresh(rpc: Rpc) {
  if (refreshTimer) clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => {
    refreshTimer = null;
    void load(rpc, true);
  }, 400);
}
