import React from "react";
import { Box, Text } from "ink";

interface StatusBarProps {
  model: string;
  sessionId: string;
  sandboxStatus: string;
  personaName?: string;
  namespaceDir?: string;
}

export const StatusBar: React.FC<StatusBarProps> = React.memo(({
  model, sessionId, sandboxStatus, personaName, namespaceDir,
}) => {
  const shortNs = namespaceDir ? namespaceDir.replace(/\\/g, "/").split("/").pop() : "";

  return (
    <Box borderStyle="round" paddingLeft={1} paddingRight={1} flexDirection="column">
      <Box>
        <Text color="cyan">sid:{sessionId}</Text>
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
});
