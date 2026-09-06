// Placeholder card rendered when a gu chunk names a component not in
// the registry, or whose props don't match the expected shape. Keeps
// the payload visible (so the user sees the agent tried to push
// something) but avoids any rendering path the client hasn't vetted.

export function UnknownCard({
  name,
  props,
  id,
}: {
  name: string;
  props: Record<string, unknown>;
  id?: string;
}): React.JSX.Element {
  return (
    <div className="gu-unknown-card" role="alert">
      <div className="gu-unknown-label">
        未知卡片：{name}
        {id ? ` (#${id})` : ''}
      </div>
      <pre className="gu-unknown-pre">{JSON.stringify(props, null, 2)}</pre>
    </div>
  );
}
