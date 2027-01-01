// Barrel export for the shared UI primitives. Every window imports the kit
// from the package root, so call sites stay terse.

export { Icon } from './icon'
export { LoadingIndicator } from './loading-indicator'
export type { LoadingIndicatorProps } from './loading-indicator'
export type { IconName } from './icon'
export { Titlebar } from './titlebar'
export { WindowControls } from './window-controls'
export { Section, Field } from './section'
export type { SectionProps, FieldProps } from './section'
export { TextInput, TextArea, Toggle, Slider, Button, Link } from './controls'
export { RefreshButton } from './refresh-button'
export { useMarkdownLabels } from './markdown-labels'
export type { RefreshButtonProps } from './refresh-button'
export { SearchInput } from './search-input'
export type { SearchInputProps } from './search-input'
export type {
  TextInputProps,
  TextAreaProps,
  ToggleProps,
  SliderProps,
  ButtonProps,
  ButtonSize,
  ButtonVariant,
  LinkProps,
} from './controls'
export { useDragWindow } from './use-drag-window'
export { NavTabs } from './nav-tabs'
export type { NavItem, NavTabsProps } from './nav-tabs'
export { Tabs } from './tabs'
export type { TabItem, TabsProps } from './tabs'
export { Card } from './card'
export { DataRow } from './data-row'
export type { DataRowProps } from './data-row'
export { EmptyState } from './empty-state'
export type { EmptyStateProps } from './empty-state'
export { Skeleton } from './skeleton'
export type { SkeletonProps } from './skeleton'
export { Badge } from './badge'
export type { BadgeProps } from './badge'
export { Modal, ModalShell, useModalPresence } from './modal'
export type { ModalProps, ModalShellProps } from './modal'
export { useControllableState } from './use-controllable-state'
export type { ControllableStateOptions } from './use-controllable-state'
// CodeEditor is intentionally NOT re-exported here — it drags in CodeMirror,
// and a barrel re-export forces every window importing any primitive
// (ask/approval via WindowShell) to load it. Import directly from the file
// instead (mirrors upstream, where the editor lives beside its feature, not
// in a shared barrel).
export { ChipInput } from './chip-input'
export type { ChipInputProps } from './chip-input'
export { Dropdown } from './dropdown'
export type { DropdownProps, DropdownItem } from './dropdown'
export { SearchableSelect, type SearchableSelectOption, type SearchableSelectProps } from './searchable-select'
export { AsyncContent } from './async-content'
export type { AsyncContentProps } from './async-content'
export { AdaptiveGridSkeleton, useAdaptiveCount } from './adaptive-grid-skeleton'
export { ChannelStrip, ChannelStatusTag } from './channel-strip'
export type { ChannelStripStatus } from './channel-strip'
