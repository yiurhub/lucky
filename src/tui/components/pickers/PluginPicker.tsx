import React, { useState, type FC } from "react";
import { list, type PluginListEntry } from "@/services/plugins/install.js";
import type { CommandResult } from "@/tui/hooks/use-command-handler.js";
import { DataPicker } from "./DataPicker.js";

/** Browse installed + built-in plugins. Space toggles a user plugin on/off;
 *  built-ins are always-on and skip the toggle. Enter routes to inspect. The
 *  list is sync (one dir scan), so a `tick` counter forces a re-scan after a
 *  toggle instead of tracking loading state. */
export const PluginPicker: FC<{ onRun: (cmd: string) => Promise<CommandResult> }> = ({ onRun }) => {
  const [tick, setTick] = useState(0);
  const items: PluginListEntry[] = list();
  void tick; // re-render trigger: list() re-scans on each render
  return (
    <DataPicker<PluginListEntry>
      title="Plugins"
      items={items}
      getKey={(p) => p.name}
      render={(p) =>
        p.builtin
          ? `◆ ${p.name} (${p.version}) · builtin`
          : `${p.enabled === false ? "○" : "●"} ${p.name} (${p.version})`}
      renderDetail={(p) =>
        `[${p.provides.join(", ")}]${p.builtin ? " · always-on" : ""}${p.description ? " " + p.description : ""}`}
      onSelect={(p) => onRun(`/plugin info ${p.name}`)}
      onToggle={async (p) => {
        if (p.builtin) return; // always-on, not toggleable
        const { enable, disable } = await import("@/services/plugins/install.js");
        if (p.enabled === false) await enable(p.name);
        else await disable(p.name);
        setTick((t) => t + 1);
      }}
      empty="no plugins installed"
    />
  );
};
