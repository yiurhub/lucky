import React from "react";
import { Box, Text } from "ink";
import { colors, border as borderTokens, spacing } from "../design/tokens.js";

export const Logo: React.FC = () => {
  return (
    <Box flexDirection="column" borderStyle={borderTokens.logo} borderColor={colors.logo.border} paddingLeft={1} paddingRight={1}>
      <Box flexDirection="column">
        {[
          `  ██╗     ██╗   ██╗ ██████╗██╗  ██╗██╗   ██╗`,
          `  ██║     ██║   ██║██╔════╝██║ ██╔╝╚██╗ ██╔╝`,
          `  ██║     ██║   ██║██║     █████╔╝  ╚████╔╝ `,
          `  ██║     ██║   ██║██║     ██╔═██╗   ╚██╔╝  `,
          `  ███████╗╚██████╔╝╚██████╗██║  ██╗   ██║   `,
          `  ╚══════╝ ╚═════╝  ╚═════╝╚═╝  ╚═╝   ╚═╝   `,
        ].map((line, i) => (
          <Text key={i} color={colors.logo.text} bold>{line}</Text>
        ))}
      </Box>
      <Box marginTop={spacing.sectionGap}>
        <Text bold color="black" backgroundColor={colors.logo.border}>
          {"  LUCKY AI  "}
        </Text>
        <Text> </Text>
        <Text dimColor>v0.1.0</Text>
      </Box>
    </Box>
  );
};
