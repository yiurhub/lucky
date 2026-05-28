import React from "react";
import { Box, Text } from "ink";

interface CommandBarProps {
  onSelectPersona?: (id: string | undefined) => void;
  activePersona?: string;
}

export const CommandBar: React.FC<CommandBarProps> = ({ onSelectPersona, activePersona }) => {
  return (
    <Box flexDirection="column" marginTop={1}>
      <Box>
        <Text dimColor>{"\u2502 "}</Text>
        <Text color="cyan" dimColor>/memory</Text>
        <Text dimColor> search | add | list</Text>
      </Box>
      <Box>
        <Text dimColor>{"\u2502 "}</Text>
        <Text color="cyan" dimColor>/skill</Text>
        <Text dimColor> list | install {`<name>`}</Text>
      </Box>
      <Box>
        <Text dimColor>{"\u2502 "}</Text>
        <Text color="cyan" dimColor>/persona</Text>
        <Text dimColor> list | switch {`<id>`}</Text>
        {activePersona && (
          <Text color="yellow"> {"\u25C0"} {activePersona}</Text>
        )}
      </Box>
      <Box>
        <Text dimColor>{"\u2502 "}</Text>
        <Text color="cyan" dimColor>/task</Text>
        <Text dimColor> {`<description>`}</Text>
        <Text> </Text>
        <Text color="cyan" dimColor>/file</Text>
        <Text dimColor> read | write {`<path>`}</Text>
      </Box>
      <Box>
        <Text dimColor>{"\u2502 "}</Text>
        <Text color="cyan" dimColor>/cron</Text>
        <Text dimColor> list | add {`<schedule> <task>`}</Text>
        <Text> </Text>
        <Text color="cyan" dimColor>/config</Text>
        <Text dimColor> show | reload</Text>
      </Box>
      <Box>
        <Text dimColor>{"\u2502 "}</Text>
        <Text color="cyan" dimColor>/model</Text>
        <Text dimColor> switch {`<id>`}</Text>
        <Text> </Text>
        <Text color="cyan" dimColor>/quit</Text>
        <Text dimColor> exit</Text>
      </Box>
      <Box marginTop={0}>
        <Text dimColor>{"\u2514"}{"\u2500".repeat(58)}</Text>
      </Box>
    </Box>
  );
};
