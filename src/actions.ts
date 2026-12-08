import { useCallback, useEffect, useMemo } from "react";
import { useBbNavigate, useRealtime, useRpc } from "@get-bb/plugin-sdk/app";
import type { rpcContract } from "../server";
import { newNotePath, resolveLink } from "./markdown";
import { getState, load, scheduleRefresh, setState } from "./store";

export const PANEL_PATH = "vault";

/** Decodes the panel's percent-encoded subPath into a vault-relative path. */
export function pathFromSubPath(subPath: string): string | null {
  if (!subPath) return null;
  try {
    return subPath.split("/").map(decodeURIComponent).join("/");
  } catch {
    return null;
  }
}

/** Loads the store once per root and keeps it fresh on `vault-changed`. */
export function useVaultData() {
  const rpc = useRpc<typeof rpcContract>();
  useEffect(() => {
    void load(rpc);
  }, [rpc]);
  useRealtime("vault-changed", () => scheduleRefresh(rpc));
  return rpc;
}

export function useVaultActions() {
  const rpc = useRpc<typeof rpcContract>();
  const navigate = useBbNavigate();

  const openPath = useCallback(
    (path: string | null, replace = false) => navigate.toPluginPanel(PANEL_PATH, { subPath: path ?? "", replace }),
    [navigate],
  );

  const createNote = useCallback(
    async (name: string, from: string | null, folder?: string) => {
      const { config } = getState();
      const path = folder !== undefined ? `${folder ? folder + "/" : ""}${name}.md` : newNotePath(name, config, from);
      const created = await rpc.call("path_create", { path, kind: "file" });
      await load(rpc, true);
      openPath(created.path);
      return created.path;
    },
    [rpc, openPath],
  );

  /** Follows a link the way Obsidian does: open it, or create the missing note. */
  const followLink = useCallback(
    async (target: string, heading: string | null, from: string | null) => {
      const { files } = getState();
      const resolved = resolveLink(target, from ?? "", files);
      if (resolved) {
        openPath(resolved);
        if (heading) {
          const h = getState().index[resolved]?.headings.find((x) => x.text.toLowerCase() === heading.toLowerCase());
          if (h) setState({ jump: { path: resolved, line: h.line, nonce: Date.now() } });
        }
        return;
      }
      const name = target.replace(/\.md$/i, "");
      await createNote(name, from);
    },
    [openPath, createNote],
  );

  return useMemo(() => ({ rpc, openPath, createNote, followLink }), [rpc, openPath, createNote, followLink]);
}

export function resolveFrom(from: string) {
  return (target: string) => resolveLink(target, from, getState().files);
}
