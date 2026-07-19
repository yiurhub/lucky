/** CC MessageRow stub — full port pending */
import * as React from 'react';
import { Box, Text } from './design-system/ink.js';
export function hasContentAfterIndex(..._args: any[]): boolean { return false; }
export function MessageRow({ message }: any) {
  const role = message?.type ?? 'unknown';
  return React.createElement(Box, { flexDirection: 'column', marginBottom: 1 },
    React.createElement(Text, { dimColor: true }, role),
  );
}
