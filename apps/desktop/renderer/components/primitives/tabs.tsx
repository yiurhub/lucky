// Sub-tab bar for nested switching inside a panel. Visually lighter
// than the top NavTabs — just a row of pill buttons.

import type { ReactNode } from 'react';

export interface TabItem<T extends string> {
  value: T;
  label: ReactNode;
}

interface TabsProps<T extends string> {
  items: readonly TabItem<T>[];
  active: T;
  onChange: (value: T) => void;
}

export function Tabs<T extends string>({ items, active, onChange }: TabsProps<T>): React.JSX.Element {
  return (
    <div className="ui-tabs" role="tablist">
      {items.map((it) => {
        const isActive = it.value === active;
        return (
          <button
            key={it.value}
            type="button"
            role="tab"
            aria-selected={isActive}
            className={`ui-tab${isActive ? ' active' : ''}`}
            onClick={() => onChange(it.value)}
            data-no-drag
          >
            {it.label}
          </button>
        );
      })}
    </div>
  );
}
