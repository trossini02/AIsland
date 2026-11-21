import { StrictMode, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { api } from './api';
import { App } from './App';
import { guardDrops } from './dropGuard';
import { WorldDemo } from './screens/WorldDemo';
import './styles/tokens.css';
import './styles/app.css';

/** Dev and e2e builds may open the world demo with ?view=world-demo; main only offers dev providers there. */
async function pickRoot(): Promise<ReactNode> {
  if (new URLSearchParams(location.search).get('view') === 'world-demo') {
    try {
      if ((await api.devProviders()).length > 0) return <WorldDemo />;
    } catch (error) {
      console.error('World demo unavailable, opening the normal app:', error);
    }
  }
  return <App />;
}

guardDrops(window);

// The almanac's book face is local (Task 8.3): read both its files (latin, and latin-ext for letters such as Ā or ł) before the
// first screen draws, so no title or letter is drawn blank while it loads (web interface guidelines: preload critical
// fonts). A failed read only means the fallback serif.
const bookFace = document.fonts.load('600 2rem "Source Serif 4"', 'AĀ').catch(() => undefined);

void Promise.all([pickRoot(), bookFace]).then(([root]) => {
  createRoot(document.getElementById('root')!).render(<StrictMode>{root}</StrictMode>);
});
