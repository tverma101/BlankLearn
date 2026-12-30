import type { ReactNode } from 'react';

/** One setting: name and a one-line hint on the left, the control on the right. */
export function Row({ label, hint, htmlFor, danger, children }: { label: string; hint?: ReactNode; htmlFor?: string; danger?: boolean; children: ReactNode }) {
  return (
    <div className={`settings-row${danger ? ' is-danger' : ''}`}>
      <div className="settings-text">
        {htmlFor ? (
          <label className="settings-label" htmlFor={htmlFor}>
            {label}
          </label>
        ) : (
          <span className="settings-label">{label}</span>
        )}
        {hint && <p className="settings-hint">{hint}</p>}
      </div>
      <div className="settings-control">{children}</div>
    </div>
  );
}
