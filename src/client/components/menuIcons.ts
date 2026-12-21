import type { ChatActionId } from '../ai/chat';

/** Line icons (24 × 24) and colours for Ask AI's + and / menus. */
export type MenuIconId = ChatActionId | 'memory' | 'set' | 'note' | 'attach';

const CARDS = 'M8 8h11a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H8a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1zM4 15V6a1 1 0 0 1 1-1h11M11 13.5h5';
const PAGE = 'M6 3h8.5L19 7.5V21H6zM14 3v5h5M9 12.5h7M9 16.5h5';

export const MENU_ICONS: Record<MenuIconId, { d: string; color: string }> = {
  pack: { d: 'M12 3l9 4.5l-9 4.5l-9-4.5zM3 12l9 4.5l9-4.5M3 16.5L12 21l9-4.5', color: 'c-amber' },
  flashcards: { d: CARDS, color: 'c-cobalt' },
  makequiz: { d: 'M4 6.5L5.5 8L8 5M4 13L5.5 14.5L8 11.5M11.5 6.5H20M11.5 13H20M11.5 19.5H17M4.5 19.5h2', color: 'c-mint' },
  writenotes: { d: PAGE, color: 'c-violet' },
  slides: { d: 'M3 4h18M5 4v11h14V4M12 15v3M8 21l4-3l4 3M8.5 11.5l2.5-3l2 1.5l2.5-3', color: 'c-coral' },
  tricks: { d: 'M9.5 18.5h5M10.5 21.5h3M12 3a6 6 0 0 0-3.5 10.9c.7.5 1 1.2 1 2.1h5c0-.9.3-1.6 1-2.1A6 6 0 0 0 12 3z', color: 'c-lime' },
  audio: { d: 'M4 15v-3a8 8 0 0 1 16 0v3M4 14h3v6H5.5A1.5 1.5 0 0 1 4 18.5zM20 14h-3v6h1.5a1.5 1.5 0 0 0 1.5-1.5z', color: 'c-sky' },
  quiz: { d: 'M4 4.5h16v11.5h-9L7 20v-4H4zM10 8.7a2 2 0 1 1 2.7 1.9c-.5.2-.7.5-.7 1M12 13.6v.1', color: 'c-mint' },
  explain: { d: 'M4 4.5h16v11.5h-9L7 20v-4H4zM8 8.5h8M8 12h5', color: 'c-sky' },
  teach: { d: 'M12 5l10 4.5L12 14L2 9.5zM6 11.5V16c1.8 1.6 3.8 2.3 6 2.3s4.2-.7 6-2.3v-4.5M22 9.5V15', color: 'c-violet' },
  why: { d: 'M12 3a9 9 0 1 0 0 18a9 9 0 0 0 0-18zM9.5 9.7a2.5 2.5 0 1 1 3.4 2.3c-.6.3-.9.8-.9 1.5M12 16.5v.1', color: 'c-coral' },
  rubric: { d: 'M4 20h4L19 9l-4-4L4 16zM13 7l4 4M13.5 20H20', color: 'c-rose' },
  plan: { d: 'M4 6h16v14H4zM4 10h16M8 3.5V8M16 3.5V8M8.5 15l2.5 2.5l4.5-4.5', color: 'c-teal' },
  notes: { d: 'M20 11.5l-8.2 8.2a5 5 0 0 1-7.1-7.1l8.6-8.6a3.4 3.4 0 0 1 4.8 4.8l-8.5 8.5a1.7 1.7 0 0 1-2.4-2.4l7.8-7.8', color: 'c-ink' },
  tutor: { d: 'M3 4h12v8.5H9L6 15.5v-3H3zM18 9h3v8.5h-2v3l-3-3h-5V15', color: 'c-rose' },
  memory: { d: 'M7 4h10v16.5L12 17l-5 3.5zM9.5 8.5h5M9.5 12h5', color: 'c-lime' },
  set: { d: CARDS, color: 'c-cobalt' },
  note: { d: PAGE, color: 'c-violet' },
  attach: { d: 'M12 15V4M7.5 8.5L12 4l4.5 4.5M4 14v6h16v-6', color: 'c-sky' }
};
