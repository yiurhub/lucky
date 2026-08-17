import React, { type FC } from "react";
import { Box, Text } from "ink";
import pkg from "@/../package.json" with { type: "json" };
import { colors, border as borderTokens, spacing } from "@/tui/design/tokens.js";

/** Welcome-page header — the big block-letter wordmark in the brand color with
 *  a version/model banner row beneath. */
const LOGO_LINES = [
  `  ██╗     ██╗   ██╗ ██████╗██╗  ██╗██╗   ██╗`,
  `  ██║     ██║   ██║██╔════╝██║ ██╔╝╚██╗ ██╔╝`,
  `  ██║     ██║   ██║██║     █████╔╝  ╚████╔╝ `,
  `  ██║     ██║   ██║██║     ██╔═██╗   ╚██╔╝  `,
  `  ███████╗╚██████╔╝╚██████╗██║  ██╗   ██║   `,
  `  ╚══════╝ ╚═════╝  ╚═════╝╚═╝  ╚═╝   ╚═╝   `,
];

export const Logo: FC<{ modelName?: string }> = ({ modelName }) => (
  <Box flexDirection="column" borderStyle={borderTokens.logo} borderColor={colors.brand} paddingLeft={1} paddingRight={1}>
    <Box flexDirection="column">
      {LOGO_LINES.map((line, i) => (
        <Text key={i} color={colors.brandHi} bold>{line}</Text>
      ))}
    </Box>
    <Box marginTop={spacing.sectionGap}>
      <Text bold color="black" backgroundColor={colors.brand}>{"  LUCKY AI  "}</Text>
      <Text> </Text>
      <Text dimColor>v{pkg.version}</Text>
    </Box>
    {modelName ? <Text dimColor>{modelName}</Text> : null}
  </Box>
);
