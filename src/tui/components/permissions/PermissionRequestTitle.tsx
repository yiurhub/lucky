/** CC `components/permissions/PermissionRequestTitle.tsx` verbatim port.
 *  Title row with optional subtitle and worker badge.
 *  Stripped: React Compiler `_c(n)`/`$[i]`. */
import * as React from "react";
import { Box, Text } from "@/tui/components/design-system/ink.js";
import type { Theme } from "./framework.js";
import type { WorkerBadgeProps } from "./WorkerBadge.js";

type Props = {
  title: string;
  subtitle?: React.ReactNode;
  color?: keyof Theme;
  workerBadge?: WorkerBadgeProps;
};

export function PermissionRequestTitle({
  title,
  subtitle,
  color = "permission",
  workerBadge,
}: Props): React.ReactElement {
  return (
    <Box flexDirection="column">
      <Box flexDirection="row" gap={1}>
        <Text bold color={color}>
          {title}
        </Text>
        {workerBadge && (
          <Text dimColor>
            {" · "}@{workerBadge.name}
          </Text>
        )}
      </Box>
      {subtitle != null &&
        (typeof subtitle === "string" ? (
          <Text dimColor wrap="truncate-start">
            {subtitle}
          </Text>
        ) : (
          subtitle
        ))}
    </Box>
  );
}