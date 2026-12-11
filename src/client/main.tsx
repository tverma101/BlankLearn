import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
// Base styles first, so each feature's own sheet can refine them.
import './styles.css';
import App from './App';
import { loadKeys } from './ai/keyStore';

const rootElement = document.getElementById('root');
if (!rootElement) throw new Error('Missing #root element');

void loadKeys();

createRoot(rootElement).render(
  <StrictMode>
    <App />
  </StrictMode>
);
