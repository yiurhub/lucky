/** CC `components/messageActions.tsx` stub. The full CC version is
 *  pending wholesale port. This stub preserves the Messages.tsx
 *  InVirtualListContext / MessageActionsSelectedContext contract. */
import * as React from "react";

export const InVirtualListContext = React.createContext<boolean>(false);

export const MessageActionsSelectedContext = React.createContext<number>(-1);

export type MessageActionsState = { uuid: string; expanded?: boolean };
export type MessageActionsNav = any;