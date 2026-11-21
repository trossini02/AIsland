import { useEffect, useMemo, useRef, useState } from 'react';
import { HighlightList } from '../../src/renderer/src/components/HighlightList';
import { formatSpan } from '../../src/renderer/src/timeline';
import { ReplayPlayer } from '../../src/renderer/src/world/replay';
import { WorldView } from '../../src/renderer/src/world/WorldView';
import { SimClock } from '../../src/sim/clock';
import type { Highlight, Report } from '../../src/shared/report';
import type { WorldSync } from '../../src/shared/ipc';
import type { DemoApi } from './demoApi';
import type { DemoManifest } from './demoFormat';

/** Island seconds per real second. */
const SPEEDS = [1, 5, 20, 60, 180] as const;
const START_SPEED = 20;
/** A highlight plays from a little before it. */
const LEAD_IN = 8;

/** The whole run replayed on the island in 3D, with play, speed, a scrub bar and the highlights to jump to. */
export function IslandReplay({ demo, manifest, report, sync, onReport }: {
  demo: DemoApi; manifest: DemoManifest; report: Report; sync: WorldSync; onReport: () => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const playerRef = useRef<ReplayPlayer | null>(null);
  const raf = useRef(0);
  const seekTimer = useRef(0);
  const [ready, setReady] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const range = manifest.full ?? { t0: 0, t1: report.simSeconds };
  const [time, setTime] = useState(range.t0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<number>(START_SPEED);
  const speedRef = useRef(speed);
  speedRef.current = speed;
  const clock = useMemo(() => new SimClock(sync.config.dayLengthMinutes * 60), [sync.config.dayLengthMinutes]);

  useEffect(() => {
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const view = new WorldView(canvasRef.current!, { reducedMotion, overlay: overlayRef.current! });
    let alive = true;
    let player: ReplayPlayer | null = null;
    void (async () => {
      try {
        const data = await demo.fullReplay();
        if (!data) throw new Error("This run didn't save the island at its start, so it can't be replayed whole. Its highlights still replay from the report.");
        if (!alive) return;
        player = new ReplayPlayer(view, data, sync.config);
        playerRef.current = player;
        player.onTime((t) => { if (alive) setTime(t); });
        await player.ready();
        if (alive) setReady(true);
      } catch (e) {
        if (alive) setFailure(e instanceof Error ? e.message : 'The island could not be loaded.');
      }
    })();
    return () => {
      alive = false;
      cancelAnimationFrame(raf.current);
      window.clearTimeout(seekTimer.current);
      playerRef.current = null;
      player?.dispose();
      view.dispose();
    };
  }, [demo, sync]);

  /** Each play or stop starts a new generation: a loop from an older one (a play still seeking) never runs. */
  const generation = useRef(0);
  const stop = (): void => {
    generation.current++;
    cancelAnimationFrame(raf.current);
    raf.current = 0;
    setPlaying(false);
  };
  const play = async (from?: number): Promise<void> => {
    const p = playerRef.current;
    if (!p) return;
    const mine = ++generation.current;
    cancelAnimationFrame(raf.current);
    setPlaying(true);
    if (from !== undefined) await p.seek(from);
    else if (p.time >= range.t1 - 0.01) await p.seek(range.t0);
    if (mine !== generation.current) return;            // stopped, or played again from elsewhere, while seeking
    let last = performance.now();
    const step = (now: number): void => {
      const q = playerRef.current;
      if (!q || mine !== generation.current) return;
      // At most a tenth of a second at a time, so a tab that slept doesn't leap.
      q.advance(Math.min(0.1, (now - last) / 1000) * speedRef.current);
      last = now;
      if (q.time >= range.t1) { stop(); return; }
      raf.current = requestAnimationFrame(step);
    };
    raf.current = requestAnimationFrame(step);
  };
  const toggle = (): void => { if (playing) stop(); else void play(); };
  // Once the island is drawn it starts playing by itself (launch UX pass, U-I7: a still island reads as a picture), unless
  // the visitor asked for less motion. Only once: a Pause is never undone.
  const autoplayed = useRef(false);
  useEffect(() => {
    if (!ready || autoplayed.current) return;
    autoplayed.current = true;
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches) void play();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- play reads the player from a ref; once, when ready
  }, [ready]);
  // The readout follows the bar at once; the island follows once the drag settles (a backward seek reloads it).
  const scrubTo = (t: number): void => {
    setTime(t);
    window.clearTimeout(seekTimer.current);
    seekTimer.current = window.setTimeout(() => { void playerRef.current?.seek(t); }, 150);
  };
  const jumpTo = (h: Highlight): void => {
    canvasRef.current?.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    void play(Math.max(range.t0, h.t - LEAD_IN));
  };

  const agents = sync.config.agents;
  return (
    <section className="viewer-island" data-testid="viewer-island">
      <div className="page-head">
        <h2 className="page-title" tabIndex={-1}>{report.name}</h2>
        <button type="button" className="btn" onClick={onReport}>Read the report</button>
      </div>
      <p className="page-lead">
        {agents.length} agents, {formatSpan(report.simSeconds)} of island time. Watch the whole run, or jump to a highlight below.
      </p>
      <ul className="viewer-agents" aria-label="Agents">
        {agents.map((a) => (
          <li key={a.id} className="viewer-agent">
            <span className={`agent-dot agent-dot--${a.color}`} aria-hidden="true" />
            <span className="viewer-agent__name">{a.name}</span>
            <span className="model-id viewer-agent__model">{a.model}</span>
          </li>
        ))}
      </ul>

      <div className="replay__stage viewer-stage">
        <canvas ref={canvasRef} className="replay__canvas" aria-label="The island, replayed in 3D" data-testid="viewer-canvas" />
        <div ref={overlayRef} />
        {!ready && !failure && <p className="replay__status">Loading the island…</p>}
        {failure && <p className="note note--error replay__status" role="alert">{failure}</p>}
      </div>
      <div className="replay__controls viewer-controls">
        <button type="button" className="btn btn--primary" disabled={!ready} onClick={toggle} data-testid="viewer-play">{playing ? 'Pause' : 'Play'}</button>
        <label className="viewer-speed">
          <span className="sr-only">Speed</span>
          <select className="input viewer-speed__select" value={speed} onChange={(e) => setSpeed(Number(e.target.value))} aria-label="Speed">
            {SPEEDS.map((s) => <option key={s} value={s}>{s}×</option>)}
          </select>
        </label>
        <input
          type="range" className="replay__scrub" aria-label="Position in the run" min={range.t0} max={range.t1} step={1}
          value={time} disabled={!ready} onChange={(e) => scrubTo(Number(e.target.value))}
        />
        <span className="replay__time viewer-time" data-testid="viewer-time">{clock.label(time)}</span>
      </div>

      <section aria-labelledby="viewer-highlights-title" className="report__section">
        <h3 id="viewer-highlights-title" className="section-title">Highlights</h3>
        <HighlightList highlights={report.highlights} onReplay={jumpTo} agents={agents} />
      </section>
    </section>
  );
}
