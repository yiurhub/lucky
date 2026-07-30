/** CC `components/MessageResponse.tsx` verbatim — wraps the result body
 *  in the `⎿` tree branch with a 2-col left indent. Nested
 *  MessageResponse components detect they are already inside a response
 *  (via context) and skip the ⎿ prefix, so tool-call bodies that nest
 *  results don't double up. */
import * as React from "react";
import { createContext, useContext, type FC } from "react";
import { Box, NoSelect, Text } from "./design-system/ink.js";
import { glyphs } from "@/tui/design/tokens.js";

const MessageResponseContext = createContext(false);

export const MessageResponseProvider: FC<{ children: React.ReactNode }> = ({
  children,
}) => (
  <MessageResponseContext.Provider value={true}>
    {children}
  </MessageResponseContext.Provider>
);

export const MessageResponse: FC<{ children: React.ReactNode; height?: number }> = ({
  children,
  height,
}) => {
  const isMessageResponse = useContext(MessageResponseContext);
  if (isMessageResponse) return <>{children}</>;
  return (
    <MessageResponseProvider>
      <Box flexDirection="row" height={height} overflowY="hidden">
        <NoSelect fromLeftEdge flexShrink={0}>
          <Text dimColor>
            {"  "}
            {glyphs.branch}
            {"  "}
          </Text>
        </NoSelect>
        <Box flexShrink={1} flexGrow={1}>
          {children}
        </Box>
      </Box>
    </MessageResponseProvider>
  );
};