import { useState } from 'react';
import type { RunConfig } from '../../shared/config';
import { ErrorBoundary } from './components/ErrorBoundary';
import { Shell } from './components/Shell';
import { Compare } from './screens/Compare';
import { Home } from './screens/Home';
import { NewRun } from './screens/NewRun';
import { Live } from './screens/Live';
import { Models } from './screens/Models';
import { Report } from './screens/Report';
import { Settings } from './screens/Settings';

/** Every screen of the app. There's no router: the current one lives in App's state. */
export type Screen =
  | { name: 'home' }
  | { name: 'settings' }
  | { name: 'models' }
  /** New run; `basedOn`: opened filled in by "Run again with a change" (Task 8.0j), with the first run's name. */
  | { name: 'new'; basedOn?: { config: RunConfig; name: string } }
  | { name: 'live'; runId: string }
  | { name: 'report'; runId: string }
  /** Two runs side by side (Task 8.0j), A the older. */
  | { name: 'compare'; a: string; b: string };

export type Go = (screen: Screen) => void;

/** Which screen is shown, as one line: the error panel clears when it changes. */
const screenKey = (s: Screen): string => [s.name, 'runId' in s ? s.runId : '', 'a' in s ? `${s.a}|${s.b}` : ''].filter(Boolean).join(' ');

export function App() {
  const [screen, setScreen] = useState<Screen>({ name: 'home' });
  return (
    <Shell screen={screen} go={setScreen}>
      {/* A screen that fails to draw shows a plain panel, never a blank window (final review M1). */}
      <ErrorBoundary screen={screenKey(screen)} onBack={() => setScreen({ name: 'home' })}>
        {screen.name === 'home' && <Home go={setScreen} />}
        {screen.name === 'settings' && <Settings />}
        {screen.name === 'models' && <Models go={setScreen} />}
        {screen.name === 'new' && <NewRun go={setScreen} basedOn={screen.basedOn ?? null} />}
        {screen.name === 'live' && <Live key={screen.runId} runId={screen.runId} go={setScreen} />}
        {screen.name === 'report' && <Report key={screen.runId} runId={screen.runId} go={setScreen} />}
        {screen.name === 'compare' && <Compare key={`${screen.a}|${screen.b}`} a={screen.a} b={screen.b} go={setScreen} />}
      </ErrorBoundary>
    </Shell>
  );
}
