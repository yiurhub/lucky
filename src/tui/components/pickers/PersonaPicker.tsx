import React, { type FC, useEffect, useState } from "react";
import { listPersonas } from "@/services/persona/persona.js";
import type { Persona } from "@/config/schemas.js";
import type { CommandResult } from "@/tui/hooks/use-command-handler.js";
import { DataPicker } from "./DataPicker.js";

/** Pick a persona to activate. Selection routes through the slash
 *  command handler so the persona binding, the App state, and the
 *  inline "Persona switched to: …" echo all stay in one path. */
export const PersonaPicker: FC<{ onRun: (cmd: string) => Promise<CommandResult> }> = ({ onRun }) => {
  const [personas, setPersonas] = useState<Persona[]>([]);
  useEffect(() => { void listPersonas().then(setPersonas); }, []);
  return (
    <DataPicker<Persona>
      title="Personas"
      items={personas}
      getKey={(p) => p.id}
      render={(p) => `${p.id} -- ${p.name}`}
      onSelect={(p) => onRun(`/persona ${p.id}`)}
      empty="no personas configured"
    />
  );
};
