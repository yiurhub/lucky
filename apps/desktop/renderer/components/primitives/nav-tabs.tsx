// Two visual variants: 'switch' (capsule of icon buttons, used as the
// settings window's top nav) and 'cards' (wider card-segmented layout
// for in-panel sub-tabs). Pass `active={null}` to render every item
// in its idle state — useful when the active state is held outside
// the capsule.

import type { ReactNode } from 'react';
import { Icon, type IconName } from '@renderer/ui/components/icon';

export interface NavItem<T extends string> {
  value: T;
  /** Accessible label / tooltip / visible label. */
  label: string;
  icon?: IconName;
  /** Trailing badge (count). */
  trailing?: ReactNode;
}

interface NavTabsProps<T extends string> {
  items: readonly NavItem<T>[];
  /** Currently active item. `null` renders every item idle. */
  active: T | null;
  onChange: (value: T) => void;
  /** 'switch' (default) = capsule of icon buttons. 'cards' = wider
   *  card-segmented layout. */
  variant?: 'switch' | 'cards';
  /** Optional right-aligned slot in the row. */
  trailing?: ReactNode;
}

export function NavTabs<T extends string>({
  items,
  active,
  onChange,
  variant = 'switch',
  trailing,
}: NavTabsProps<T>): React.JSX.Element {
  return (
    <nav
      className={`ui-nav-tabs is-${variant}${active === null ? ' has-no-active' : ''}`}
      role="tablist"
      aria-label="导航"
    >
      <ul className="ui-nav-tabs-list">
        {items.map((it) => {
          const isActive = active !== null && it.value === active;
          return (
            <li key={it.value}>
              <button
                type="button"
                role="tab"
                aria-selected={isActive}
                aria-label={it.label}
                title={it.label}
                className={`ui-nav-tab${isActive ? ' active' : ''}`}
                onClick={() => onChange(it.value)}
                data-no-drag
              >
                {it.icon ? (
                  <span className="ui-nav-tab-icon" aria-hidden="true">
                    <Icon name={it.icon} size={variant === 'cards' ? 14 : 14} />
                  </span>
                ) : null}
                <span className="ui-nav-tab-label">{it.label}</span>
                {it.trailing ? <span className="ui-nav-tab-trailing">{it.trailing}</span> : null}
              </button>
            </li>
          );
        })}
      </ul>
      {trailing ? <div className="ui-nav-tabs-trailing">{trailing}</div> : null}
    </nav>
  );
}
