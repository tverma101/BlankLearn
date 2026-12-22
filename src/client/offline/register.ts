/**
 * Service worker registration. Production only: in development the client
 * is served by Vite with HMR, and a cached shell would only go stale, so
 * any earlier registration on this origin is removed instead.
 */
export function registerServiceWorker(): void {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
  try {
    if (!import.meta.env.PROD) {
      void navigator.serviceWorker
        .getRegistrations()
        .then((registrations) => Promise.all(registrations.map((r) => r.unregister())))
        .catch(() => undefined);
      return;
    }
    const repair = () => {
      if (!navigator.onLine) return;
      void navigator.serviceWorker.ready
        .then((registration) => registration.active?.postMessage('blanklearn-repair-precache'))
        .catch(() => undefined);
    };
    // The worker may have installed with missing assets on a weak network.
    // Repair on startup too, in case that earlier session closed offline.
    window.addEventListener('online', repair);
    const register = () => {
      const base = import.meta.env.BASE_URL || '/';
      void navigator.serviceWorker
        .register(`${base}sw.js`, { scope: base })
        .then(repair)
        .catch(() => undefined);
    };
    if (document.readyState === 'complete') {
      register();
    } else {
      window.addEventListener('load', register, { once: true });
    }
  } catch {
    // Registration is best-effort: the app still works online without it.
  }
}
