// Lucide icons bb does not ship as built-in names, registered under a "vault-" prefix.
// bb requires plain function components; Lucide exports forwardRef objects, so wrap each.
import { Bookmark, BookOpen, ChevronsDownUp, FilePlus, Gem, ListTree, LogOut, Pencil, type LucideIcon } from "lucide-react";
import type { ComponentType } from "react";

const wrap = (Glyph: LucideIcon): ComponentType<{ className?: string }> =>
  function VaultIcon({ className }: { className?: string }) {
    return <Glyph className={className} />;
  };

export const VAULT_ICONS: Record<string, ComponentType<{ className?: string }>> = {
  "vault-gem": wrap(Gem),
  "vault-file-plus": wrap(FilePlus),
  "vault-collapse": wrap(ChevronsDownUp),
  "vault-close": wrap(LogOut),
  "vault-reading": wrap(BookOpen),
  "vault-editing": wrap(Pencil),
  "vault-outline": wrap(ListTree),
  "vault-bookmark": wrap(Bookmark),
};
