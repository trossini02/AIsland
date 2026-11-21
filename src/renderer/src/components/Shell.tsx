import { useEffect, useRef, type ReactNode } from 'react';
import type { Go, Screen } from '../App';
import { IslandMark } from './IslandMark';

const NAV: { label: string; screen: Screen }[] = [
  { label: 'Runs', screen: { name: 'home' } },
  { label: 'Models', screen: { name: 'models' } },
  { label: 'Settings', screen: { name: 'settings' } },
];

/** The teal header band with the wordmark and the main navigation; the page scrolls under it, the band never moves. */
export function Shell({ screen, go, children }: { screen: Screen; go: Go; children: ReactNode }) {
  const scroller = useRef<HTMLDivElement>(null);
  const first = useRef(true);
  const live = screen.name === 'live';

  // A new screen starts at its top, and keyboard and screen-reader users land on its title.
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    if (scroller.current) scroller.current.scrollTop = 0;
    scroller.current?.querySelector<HTMLElement>('h2')?.focus();
  }, [screen]);

  return (
    <div className="app">
      <header className={`shell${live ? ' shell--live' : ''}`}>
        <div className="shell__inner">
          <h1 className="wordmark">
            <IslandMark className="wordmark__mark" />
            <span><span className="wordmark__ai">AI</span>sland</span>
          </h1>
          <nav className="shell__nav" aria-label="Main">
            {NAV.map(({ label, screen: target }) => (
              <button
                key={label} type="button" className="shell__link"
                aria-current={screen.name === target.name ? 'page' : undefined}
                onClick={() => go(target)}
              >
                {label}
              </button>
            ))}
          </nav>
        </div>
      </header>
      <div className={`app__scroll${live ? ' app__scroll--live' : ''}`} ref={scroller}>
        <main className={`page${live ? ' page--live' : ''}`}>{children}</main>
      </div>
    </div>
  );
}
