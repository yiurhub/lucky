import type { CSSProperties, ReactNode } from 'react';

interface CardProps {
  title?: ReactNode;
  hint?: ReactNode;
  trailing?: ReactNode;
  /** Extra class merged onto the outer `.ui-card` — opt into the shared
   *  `.skills-grid` shape (or other modifier) without a wrapper. */
  className?: string;
  /** Inline style merged onto the outer `.ui-card` (use for CSS custom
   *  properties like `--i` that drive stagger animations). */
  style?: CSSProperties;
  children: ReactNode;
}

export function Card({ title, hint, trailing, className, style, children }: CardProps): React.JSX.Element {
  const outerClass = className ? `ui-card ${className}` : 'ui-card';
  return (
    <div className={outerClass} style={style}>
      {title || trailing ? (
        <header className="ui-card-head">
          {title ? <h3 className="ui-card-title">{title}</h3> : null}
          {trailing ? <div className="ui-card-trailing">{trailing}</div> : null}
        </header>
      ) : null}
      {hint ? <p className="ui-card-hint">{hint}</p> : null}
      <div className="ui-card-body">{children}</div>
    </div>
  );
}
