import React, { type FC } from "react";
import { Box, Text } from "ink";
import { colors, border } from "../design/tokens.js";

export const StatusBar: FC<{
  sessionId: string;
  personaName: string;
  modelName: string;
  sandboxStatus: string;
  namespaceDir: string;
}> = ({ sessionId, personaName, modelName, sandboxStatus, namespaceDir }) => {
  const shortNs = namespaceDir.replace(/\\/g, "/").split("/").pop() || "";
  return (
    <Box borderStyle={border.statusBar} paddingLeft={1} paddingRight={1} flexDirection="column">
      <Box>
        <Text color={colors.statusBar.sessionId}>sid:{sessionId}</Text>
        {personaName && (<><Text dimColor> {"│"} </Text><Text color={colors.statusBar.persona}>{personaName}</Text></>)}
        <Text dimColor> {"│"} </Text>
        <Text color={colors.statusBar.sandbox}>{sandboxStatus} sandbox</Text>
        {shortNs && (<><Text dimColor> {"│"} </Text><Text dimColor>ns:{shortNs}</Text></>)}
        <Text dimColor> {"│"} </Text>
        <Text dimColor>{modelName}</Text>
      </Box>
    </Box>
  );
};
