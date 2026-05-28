import React from "react";
import { Box, Text } from "ink";

/**
 * LUCKY TUI Logo - ASCII art banner with gradient colors
 */
export const LuckyLogo: React.FC = () => {
  return (
    <Box flexDirection="column">
      <Box flexDirection="column">
        <Text color="cyan" bold>
{`  ██╗     ██╗   ██╗ ██████╗██╗  ██╗██╗   ██╗`}
        </Text>
        <Text color="cyan" bold>
{`  ██║     ██║   ██║██╔════╝██║ ██╔╝╚██╗ ██╔╝`}
        </Text>
        <Text color="cyan" bold>
{`  ██║     ██║   ██║██║     █████╔╝  ╚████╔╝ `}
        </Text>
        <Text color="cyan" bold>
{`  ██║     ██║   ██║██║     ██╔═██╗   ╚██╔╝  `}
        </Text>
        <Text color="cyan" bold>
{`  ███████╗╚██████╔╝╚██████╗██║  ██╗   ██║   `}
        </Text>
        <Text color="cyan" bold>
{`  ╚══════╝ ╚═════╝  ╚═════╝╚═╝  ╚═╝   ╚═╝   `}
        </Text>
      </Box>
      <Box marginTop={1}>
        <Text bold color="black" backgroundColor="cyan">
          {"  LUCKY AI  "}
        </Text>
        <Text> </Text>
        <Text dimColor>v0.1.0</Text>
      </Box>
      <Box marginTop={1}>
        <Text color="cyan" dimColor>
          {"\u2501".repeat(55)}
        </Text>
      </Box>
    </Box>
  );
};
