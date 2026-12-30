import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/geist/index.css';
import '@fontsource-variable/geist-mono/index.css';
// "Easy to read" in Settings. A browser only fetches the font itself when something is set in it.
import '@fontsource-variable/atkinson-hyperlegible-next/index.css';
// Base styles first, so each feature's own sheet can refine them.
import './styles.css';
import './styles/evening.css';
import App from './App';
import { initClientStorage } from './clientStorage';
import { loadKeys } from './ai/keyStore';
import { startSync } from './account';
import { followUnlockLinks } from './unlockLink';
import { registerServiceWorker } from './offline/register';

const rootElement = document.getElementById('root');
if (!rootElement) throw new Error('Missing #root element');

async function start(): Promise<void> {
  // The library must be readable before the first render: IndexedDB is async,
  // while the stores stay synchronous over its loaded key cache.
  await initClientStorage();
  void loadKeys();
  registerServiceWorker();
  if (import.meta.env.VITE_GOOGLE_SIGN_IN === 'true') {
    followUnlockLinks();
    startSync();
  }
  createRoot(rootElement as HTMLElement).render(
    <StrictMode>
      <App />
    </StrictMode>
  );
}

void start();
