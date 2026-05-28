import React from "react";
import { Box, Text } from "ink";

interface StatusBarProps {
  model: string;
  sessionId: string;
  sandboxStatus: string;
  personaName?: string;
  namespaceDir?: string;
}

export const StatusBar: React.FC<StatusBarProps> = ({
  model, sessionId, sandboxStatus, personaName, namespaceDir,
}) => {
  const shortSession = sessionId.slice(0, 8);
  const shortNs = namespaceDir ? namespaceDir.split("/").pop() : "";

  return (
    <Box borderStyle="round" paddingLeft={1} paddingRight={1} flexDirection="column">
      <Box>
        <Text bold color="magenta">LUCKY</Text>
        <Text dimColor> {"\u2502"} </Text>
        <Text color="cyan">sid:{shortSession}</Text>
        {personaName && (
          <>
            <Text dimColor> {"\u2502"} </Text>
            <Text color="yellow">{personaName}</Text>
          </>
        )}
        <Text dimColor> {"\u2502"} </Text>
        <Text color="green">{sandboxStatus} sandbox</Text>
        {shortNs && (
          <>
            <Text dimColor> {"\u2502"} </Text>
            <Text dimColor>ns:{shortNs}</Text>
          </>
        )}
        <Text dimColor> {"\u2502"} </Text>
        <Text dimColor>{model}</Text>
      </Box>
    </Box>
  );
};
