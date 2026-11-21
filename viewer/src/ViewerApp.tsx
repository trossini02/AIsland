import { useEffect, useState } from 'react';
import type { Go } from '../../src/renderer/src/App';
import { ErrorBoundary } from '../../src/renderer/src/components/ErrorBoundary';
import { IslandMark } from '../../src/renderer/src/components/IslandMark';
import { Report } from '../../src/renderer/src/screens/Report';
import type { Report as ReportData } from '../../src/shared/report';
import type { WorldSync } from '../../src/shared/ipc';
import { RELEASES_URL, REPO_URL, type DemoApi } from './demoApi';
import type { DemoManifest } from './demoFormat';
import { IslandReplay } from './IslandReplay';

type View = 'island' | 'report';
const viewOf = (hash: string): View => (hash === '#report' ? 'report' : 'island');

/** The web viewer: one recorded run, its island replayed in 3D and its report, with no desktop app and no keys. */
export function ViewerApp({ demo }: { demo: DemoApi }) {
  const [view, setView] = useState<View>(() => viewOf(location.hash));
  const [run, setRun] = useState<{ manifest: DemoManifest; report: ReportData; sync: WorldSync } | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  useEffect(() => {
    const onHash = (): void => setView(viewOf(location.hash));
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);
  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const manifest = await demo.manifest();
        const [report, sync] = await Promise.all([demo.api.runs.report(manifest.runId), demo.api.runs.sync(manifest.runId)]);
        if (alive) setRun({ manifest, report, sync });
      } catch (e) {
        if (alive) setFailure(e instanceof Error ? e.message : 'The recorded run could not be read.');
      }
    })();
    return () => { alive = false; };
  }, [demo]);

  const show = (v: View): void => {
    history.replaceState(null, '', v === 'report' ? '#report' : '#island');
    setView(v);
    document.querySelector('.app__scroll')?.scrollTo({ top: 0 });
  };
  // The report's own links: back to the runs goes to the island here; New run, Compare and the rest need the desktop app.
  const go: Go = (screen) => { if (screen.name === 'home') show('island'); };

  return (
    <div className="app viewer">
      <header className="shell">
        <div className="shell__inner">
          <h1 className="wordmark">
            <IslandMark className="wordmark__mark" />
            <span><span className="wordmark__ai">AI</span>sland</span>
          </h1>
          <nav className="shell__nav" aria-label="Main">
            <button type="button" className="shell__link" aria-current={view === 'island' ? 'page' : undefined} onClick={() => show('island')}>Island</button>
            <button type="button" className="shell__link" aria-current={view === 'report' ? 'page' : undefined} onClick={() => show('report')}>Report</button>
            <a className="shell__link viewer__ext" href={REPO_URL}>GitHub</a>
            <a className="shell__link viewer__ext viewer__download" href={RELEASES_URL}>Download</a>
          </nav>
        </div>
      </header>
      <div className="app__scroll">
        <main className="page">
          {/* What AIsland is, before anything else (launch UX pass, U-I7): most visitors arrive from a link. */}
          <div className="viewer-banner" role="note" data-testid="viewer-banner">
            <p className="viewer-banner__text">
              <strong>AIsland</strong> puts one to ten AI models on a shared island with no task, and records everything they
              do. This is one recorded run, replayed in your browser.
            </p>
            <div className="viewer-banner__links">
              <a className="btn btn--small" href={REPO_URL}>Source on GitHub</a>
              <a className="btn btn--small btn--primary" href={RELEASES_URL}>Download AIsland</a>
            </div>
          </div>
          {failure && <p className="note note--error" role="alert">{failure}</p>}
          {!run && !failure && <p className="chart-note">Opening the recorded run…</p>}
          {run && view === 'island' && (
            <IslandReplay demo={demo} manifest={run.manifest} report={run.report} sync={run.sync} onReport={() => show('report')} />
          )}
          {run && view === 'report' && (
            <ErrorBoundary screen="report" onBack={() => show('island')}>
              <Report runId={run.manifest.runId} go={go} />
              <DesktopOnly reportFile={`${import.meta.env.BASE_URL}demo/${run.manifest.report}`} />
            </ErrorBoundary>
          )}
        </main>
      </div>
    </div>
  );
}

/** What the report's last sections do in the desktop app (export, run again, compare), which a web page can't. */
function DesktopOnly({ reportFile }: { reportFile: string }) {
  return (
    <section aria-labelledby="desktop-title" className="report__section viewer-desktop" data-testid="viewer-desktop-only">
      <h3 id="desktop-title" className="section-title">Take it further</h3>
      <p className="chart-note">
        Running it again, comparing runs and exporting the data as CSV or JSON are available in the desktop app.
      </p>
      <div className="export">
        <a className="btn btn--primary" href={RELEASES_URL}>Download AIsland</a>
        <a className="btn" href={REPO_URL}>Source on GitHub</a>
        <a className="btn" href={reportFile} download="aisland-demo-report.json">This report as JSON</a>
      </div>
    </section>
  );
}
