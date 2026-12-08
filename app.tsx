// bb-plugin-vault frontend: an Obsidian-style vault workspace.
//
// Layout, mapped onto bb surfaces:
//   left   file explorer   -> the nav panel's experimental_sidebar
//   centre the open note   -> the nav panel page, note path in the URL
//   right  outline etc.    -> fixed experimental_tab entries in bb's panel
import "./app.css";
import { definePluginApp } from "@get-bb/plugin-sdk/app";
import { PANEL_PATH, pathFromSubPath } from "./src/actions";
import { noteTitle } from "./src/markdown";
import { VaultPage } from "./src/Page";
import { VaultSidebar } from "./src/Sidebar";
import { BacklinksTab, OutlineTab, PropertiesTab } from "./src/Tabs";
import { useVault } from "./src/store";
import { VAULT_ICONS } from "./src/icons";

const PANEL_ID = "vault";

function usePageTitle({ subPath }: { subPath: string }) {
  const name = useVault((s) => s.vault?.name ?? null);
  const path = pathFromSubPath(subPath);
  return { title: path ? noteTitle(path) : (name ?? "Vault") };
}

export default definePluginApp((app) => {
  for (const [name, component] of Object.entries(VAULT_ICONS)) app.experimental_icons.register({ name, component });

  app.slots.navPanel({
    id: PANEL_ID,
    title: "Vault",
    icon: "vault-gem",
    path: PANEL_PATH,
    component: VaultPage,
    experimental_sidebar: VaultSidebar,
    experimental_usePageTitle: usePageTitle,
  });

  const tab = { context: { kind: "nav-panel" as const, panelId: PANEL_ID }, availability: "fixed" as const };
  app.slots.experimental_tab({ ...tab, id: "outline", title: "Outline", icon: "vault-outline", component: OutlineTab });
  app.slots.experimental_tab({ ...tab, id: "backlinks", title: "Backlinks", icon: "Link", component: BacklinksTab });
  app.slots.experimental_tab({ ...tab, id: "properties", title: "Properties", icon: "Info", component: PropertiesTab });
});
