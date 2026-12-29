import { useEffect, useRef } from 'react';

/** The installed app: only its icon can carry a number. */
export const canBadge = (): boolean =>
  'setAppBadge' in navigator && (window.matchMedia?.('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true);

/** Macs, iPhones and iPads draw the number only once the app may send notifications (BlankLearn never sends one). Elsewhere it just shows. */
export const badgePermission = (): NotificationPermission =>
  /Mac|iPhone|iPad|iPod/.test(navigator.platform) && 'Notification' in window ? Notification.permission : 'granted';

/**
 * Keep the number on the app's icon at how much is due; none when nothing is,
 * or when it is turned off. It is counted again as the learner leaves the
 * window, because answers given in Review do not redraw the app around it.
 */
export function useAppBadge(countDue: () => number, due: number, on: boolean): void {
  const count = useRef(countDue);
  count.current = countDue;
  /** Shown again once it is allowed: a Mac ignores a number set before that. */
  const permission = badgePermission();
  useEffect(() => {
    if (!('setAppBadge' in navigator)) return;
    const show = (n: number) => {
      // Refused where the browser cannot draw one; there is nothing to tell the learner.
      (on && n > 0 ? navigator.setAppBadge(n) : navigator.clearAppBadge()).catch(() => undefined);
    };
    show(due);
    const recount = () => show(count.current());
    window.addEventListener('blur', recount);
    document.addEventListener('visibilitychange', recount);
    return () => {
      window.removeEventListener('blur', recount);
      document.removeEventListener('visibilitychange', recount);
    };
  }, [due, on, permission]);
}
