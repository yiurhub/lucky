// Barrel export for the shared UI primitives. Window code imports from
// `@renderer/ui/primitives` (which re-exports this) so call sites stay terse.

export { Titlebar } from './titlebar';
export { WindowControls } from './window-controls';
export { Section, Field } from './section';
export { TextInput, TextArea, Toggle, Slider, Button, Link } from './controls';
export { useDragWindow } from './use-drag-window';
export { NavTabs } from './nav-tabs';
export type { NavItem } from './nav-tabs';
export { Tabs } from './tabs';
export type { TabItem } from './tabs';
export { Card } from './card';
export { DataRow } from './data-row';
export { EmptyState } from './empty-state';
export { Skeleton } from './skeleton';
export type { SkeletonProps } from './skeleton';
export { Badge } from './badge';
export { Modal, ModalShell, useModalPresence } from './modal';
// CodeEditor + ConfigViewer are intentionally NOT re-exported here — they
// drag in CodeMirror + @uiw/react-json-view, and a barrel re-export forces
// every window importing any primitive (ask/approval via WindowShell) to
// load them. Import directly from the file instead (mirrors upstream, where
// the editor lives beside its feature, not in a shared barrel).
export { ChipInput } from './chip-input';
export { Dropdown } from './dropdown';
export type { DropdownProps, DropdownItem } from './dropdown';
export { SearchableSelect, type SearchableSelectOption } from './searchable-select';
export { AsyncContent } from './async-content';
export type { AsyncContentProps } from './async-content';
export { AdaptiveGridSkeleton, useAdaptiveCount } from './adaptive-grid-skeleton';
export { ChannelStrip } from './channel-strip';
export { HeartbeatDot } from './heartbeat-dot';
