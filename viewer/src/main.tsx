import { demo } from './installApi';                // first: before any app module reads window.aisland
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { ViewerApp } from './ViewerApp';
import '../../src/renderer/src/styles/tokens.css';
import '../../src/renderer/src/styles/app.css';
import './viewer.css';

// The book face is bundled with the page; read it before the first draw, as the desktop app does. A failed read only
// means the fallback serif.
const bookFace = document.fonts.load('600 2rem "Source Serif 4"', 'AĀ').catch(() => undefined);

void bookFace.then(() => {
  createRoot(document.getElementById('root')!).render(<StrictMode><ViewerApp demo={demo} /></StrictMode>);
});
