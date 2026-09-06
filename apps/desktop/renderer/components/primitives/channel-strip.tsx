// Numbered field row: rail/index + label + status pill + control.
// "tce" prefix in CSS classes is a legacy of the TTS Create Engine
// layout; both the TTS modal and provider modal share it.

interface ChannelStripProps {
  index: string;
  label: string;
  hint?: string;
  status: 'empty' | 'ok' | 'err';
  children: React.ReactNode;
}

export function ChannelStrip({ index, label, hint, status, children }: ChannelStripProps): React.JSX.Element {
  return (
    <div className={`tce-strip is-${status}`}>
      <div className="tce-strip-rail" aria-hidden>
        <span className="tce-strip-rail-index">{index}</span>
      </div>
      <div className="tce-strip-body">
        <div className="tce-strip-head">
          <span className="tce-strip-label">{label}</span>
          <span className={`tce-strip-pill is-${status}`}>
            <span className="tce-strip-pill-dot" aria-hidden />
            {status === 'ok' ? 'READY' : status === 'err' ? 'INVALID' : 'PENDING'}
          </span>
        </div>
        <div className="tce-strip-control">{children}</div>
        {hint ? <p className="tce-strip-hint">{hint}</p> : null}
      </div>
    </div>
  );
}
