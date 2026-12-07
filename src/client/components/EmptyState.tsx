import type { ReactNode } from 'react';
import NavIcon, { type IconName } from './NavIcon';

/** What a screen shows before there's anything on it: what goes here, and how to get some. */
export default function EmptyState({
  icon,
  title,
  children,
  actions
}: {
  icon: IconName;
  title: string;
  children?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className="empty-state">
      <span className="empty-icon" aria-hidden="true">
        <NavIcon name={icon} />
      </span>
      <h3 className="empty-title">{title}</h3>
      {children && <p className="empty-text">{children}</p>}
      {actions && <div className="btn-row empty-actions">{actions}</div>}
    </div>
  );
}
