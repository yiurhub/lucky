/** CC `components/permissions/PermissionDialog.tsx` verbatim port.
 *  Chrome wrapper for permission prompts — top border in the `permission`
 *  color, title row with optional worker badge, padded body.
 *  Stripped: React Compiler `_c(n)`/`$[i]`. */
import * as React from "react";
import { Box } from "@/tui/components/design-system/ink.js";
import type { Theme } from "./framework.js";
import { PermissionRequestTitle } from "./PermissionRequestTitle.js";
import type { WorkerBadgeProps } from "./WorkerBadge.js";

type Props = {
  title: string;
  subtitle?: React.ReactNode;
  color?: keyof Theme;
  titleColor?: keyof Theme;
  innerPaddingX?: number;
  workerBadge?: WorkerBadgeProps;
  titleRight?: React.ReactNode;
  children: React.ReactNode;
};

export function PermissionDialog({
  title,
  subtitle,
  color = "permission",
  titleColor,
  innerPaddingX = 1,
  workerBadge,
  titleRight,
  children,
}: Props): React.ReactElement {
  return (
    <Box
      flexDirection="column"
      borderStyle="round"
      borderColor={color}
      borderLeft={false}
      borderRight={false}
      borderBottom={false}
      marginTop={1}
    >
      <Box paddingX={1} flexDirection="column">
        <Box justifyContent="space-between">
          <PermissionRequestTitle
            title={title}
            subtitle={subtitle}
            color={titleColor}
            workerBadge={workerBadge}
          />
          {titleRight}
        </Box>
      </Box>
      <Box flexDirection="column" paddingX={innerPaddingX}>
        {children}
      </Box>
    </Box>
  );
}