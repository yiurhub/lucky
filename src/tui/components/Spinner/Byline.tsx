// CC `src/components/design-system/Byline.tsx` verbatim. Joins children
// with a middot separator (" · ") for inline metadata display. CC uses
// it for the trailing `(elapsed · ↓ tokens · thinking)` part of the
// spinner status row.
import React, { Children, isValidElement } from 'react';
import { Text } from 'ink';

type Props = {
  children: React.ReactNode;
};

export function Byline({ children }: Props): React.ReactNode {
  const validChildren = Children.toArray(children);
  if (validChildren.length === 0) return null;
  return (
    <>
      {validChildren.map((child, index) => (
        <React.Fragment key={isValidElement(child) ? (child.key ?? index) : index}>
          {index > 0 && <Text dimColor> · </Text>}
          {child}
        </React.Fragment>
      ))}
    </>
  );
}
