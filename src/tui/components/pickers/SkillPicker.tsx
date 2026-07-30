import React, { useEffect, useState, type FC } from "react";
import { list, type InstalledSkill } from "@/services/skills/skill.js";
import type { CommandResult } from "@/tui/hooks/use-command-handler.js";
import { DataPicker } from "./DataPicker.js";

/** Pick an installed skill to inspect. Skill data is async (the registry
 *  walks skill roots on disk), so we load once on mount. */
export const SkillPicker: FC<{ onRun: (cmd: string) => Promise<CommandResult> }> = ({ onRun }) => {
  const [items, setItems] = useState<InstalledSkill[]>([]);
  useEffect(() => { list().then(setItems).catch(() => setItems([])); }, []);
  return (
    <DataPicker<InstalledSkill>
      title="Skills"
      items={items}
      getKey={(s) => s.name}
      render={(s) => `${s.name} -- ${s.description}`}
      renderDetail={(s) => `origin: ${s.origin}`}
      onSelect={(s) => onRun(`/skill info ${s.name}`)}
      empty="no skills installed"
    />
  );
};
