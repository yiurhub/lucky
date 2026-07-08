import React, { type FC } from "react";
import { list, type PluginListEntry } from "@/services/plugin-install.js";
import type { CommandResult } from "../../hooks/use-command-handler.js";
import { DataPicker } from "./DataPicker.js";

/** Pick an installed plugin to inspect. The plugin-install `list()` is
 *  sync (scans one directory), so no loading state needed. */
export const PluginPicker: FC<{ onRun: (cmd: string) => Promise<CommandResult> }> = ({ onRun }) => {
  const items: PluginListEntry[] = list();
  return (
    <DataPicker<PluginListEntry>
      title="Plugins"
      items={items}
      getKey={(p) => p.name}
      render={(p) => `${p.name} (${p.version})`}
      renderDetail={(p) => `[${p.provides.join(", ")}]${p.description ? " " + p.description : ""}`}
      onSelect={(p) => onRun(`/plugin info ${p.name}`)}
      empty="no plugins installed"
    />
  );
};
