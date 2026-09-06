// Read-only JSON tree viewer. Wraps @uiw/react-json-view so the rest
// of the app can keep using a stable `ConfigViewer` primitive and
// we keep one place to retune the theme.

import { JsonView } from '@uiw/react-json-view';

export interface ConfigViewerProps {
  value: unknown;
  /** Default 2 — top-level key names visible, nested objects/arrays folded. */
  collapsed?: boolean | number;
}

export function ConfigViewer({ value, collapsed = 2 }: ConfigViewerProps): React.JSX.Element {
  return (
    <div className="ui-config-viewer">
      <JsonView
        value={(value ?? {}) as object}
        collapsed={collapsed}
        enableClipboard={false}
        displayObjectSize
        displayDataTypes={false}
      />
    </div>
  );
}
