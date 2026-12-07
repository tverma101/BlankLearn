/** Line icons for the sidebar and empty states. Decorative: every button that shows one also carries its name as text. */

const PATHS = {
  new: 'M12 5v14M5 12h14',
  create: 'M12 3.5l1.9 5.1 5.1 1.9-5.1 1.9L12 17.5l-1.9-5.1L5 10.5l5.1-1.9zM18.5 15.5l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8z',
  dashboard: 'M4 20h16M6.5 20v-7M12 20V5M17.5 20v-10',
  library: 'M4.5 4.5h4v15h-4zM10.5 4.5h4v15h-4zM16.2 5.6l3.7-1 3.1 13.6-3.7 1z',
  review: 'M19.5 12a7.5 7.5 0 1 1-2.2-5.3M19.5 4.5v4h-4',
  ask: 'M4.5 5.5h15v10h-9l-4.5 3.5v-3.5h-1.5z',
  set: 'M6.5 3.5h8l3 3v14h-11zM9 11h6M9 14.5h6M9 18h3.5',
  settings:
    'M12 8.75a3.25 3.25 0 1 0 0 6.5 3.25 3.25 0 0 0 0-6.5zM12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M5.3 18.7l2.1-2.1M16.6 7.4l2.1-2.1',
  timer: 'M12 7.5V12l3 2M9.5 2.5h5M12 21a8 8 0 1 0 0-16 8 8 0 0 0 0 16z',
  search: 'M10.5 17a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13zM15.3 15.3l4.7 4.7',
  check: 'M5 12.5l4.5 4.5L19 7.5'
} as const;

export type IconName = keyof typeof PATHS;

export default function NavIcon({ name }: { name: IconName }) {
  return (
    <svg className="nav-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d={PATHS[name]} />
    </svg>
  );
}
