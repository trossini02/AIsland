import { useEffect, useRef, useState } from 'react';
import type { Highlight, ReplayData } from '../../../shared/report';
import { api, errorText } from '../api';
import { formatSpan } from '../timeline';
import { useModalDialog } from './useModalDialog';
import { ReplayPlayer, replayWindow } from '../world/replay';
import { WorldView } from '../world/WorldView';
import { dropHooks } from '../devHooks';

/**
 * Dev and e2e builds only (Task 5.12): the replay's view, so e2e can read what it played (`fxPlayed`, `heldShown`), and
 * (fix round 1) the replay's data, so it can tell what the saved events in the span played should give.
 */
type ReplayHooks = { __aislandReplayView?: WorldView; __aislandReplayData?: ReplayData };

const replayProblem = (m: string): string => (/snapshot/i.test(m) ? "This moment can't be replayed: the run didn't save the island's state before it." : m);

/** How fast the whole run's replay can play (launch UX pass): island seconds per real second. */
export const WHOLE_RUN_SPEEDS = [1, 5, 20, 60, 180] as const;
const WHOLE_RUN_START_SPEED = 20;
/** The longest run whose whole replay the report offers: its frames are all read at once. */
export const WHOLE_RUN_MAX_SECONDS = 8 * 3600;

/**
 * A highlight replayed on the island: 20 seconds either side, never past `end` (the run's length when it opened), with
 * play, pause and a scrub bar. With no highlight it is the whole run (launch UX pass, U-C2), from its start to `end`, with
 * a speed to play it at.
 */
export function ReplayModal({ runId, highlight, end, onClose }: { runId: string; highlight: Highlight | null; end: number; onClose: () => void }) {
  const dialogRef = useModalDialog();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const playerRef = useRef<ReplayPlayer | null>(null);
  // A run still going doesn't move it (Bug check 2026-11-14 R4).
  const [{ t0, t1 }] = useState(() => (highlight ? replayWindow(highlight.t, end) : { t0: 0, t1: end }));
  const whole = highlight === null;
  const [speed, setSpeed] = useState<number>(whole ? WHOLE_RUN_START_SPEED : 1);
  const speedRef = useRef(speed);
  speedRef.current = speed;
  const [time, setTime] = useState(t0);
  const [playing, setPlaying] = useState(false);
  const [ready, setReady] = useState(false);
  const seekTimer = useRef<number>(0);
  const [failure, setFailure] = useState<string | null>(null);
  /** The window holds a skipped night (Task 2.7): play jumps it, and a note says why. */
  const [nightSkipped, setNightSkipped] = useState(false);

  useEffect(() => {
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const view = new WorldView(canvasRef.current!, { reducedMotion, overlay: overlayRef.current! });
    let alive = true;
    let player: ReplayPlayer | null = null;
    const hook = globalThis as unknown as ReplayHooks;
    const dev = api.devProviders().then((d) => d.length > 0).catch(() => false);   // no hooks: nothing in the app needs them
    void dev.then((on) => { if (alive && on) hook.__aislandReplayView = view; });
    void (async () => {
      try {
        const [sync, data] = await Promise.all([api.runs.sync(runId), api.runs.replay(runId, t0, t1)]);
        if (!alive) return;
        setNightSkipped((data.nightSkips?.length ?? 0) > 0);
        player = new ReplayPlayer(view, data, sync.config);
        player.speed = speedRef.current;
        void dev.then((on) => { if (alive && on) hook.__aislandReplayData = data; });
        playerRef.current = player;
        // The button follows the player both ways: stopped at the end, playing from a restart (Bug check 2026-11-14 R4).
        player.onTime((t) => { if (alive) { setTime(t); setPlaying(player?.playing === true); } });
        await player.ready();
        if (!alive) return;
        setReady(true);
      } catch (e) {
        if (alive) setFailure(replayProblem(errorText(e)));
      }
    })();
    return () => {
      alive = false;
      window.clearTimeout(seekTimer.current);
      playerRef.current = null;
      player?.dispose();
      dropHooks(hook as Record<string, unknown>, '__aislandReplayView', view, ['__aislandReplayData']);
      view.dispose();
    };
  }, [runId, t0, t1]);

  const changeSpeed = (s: number): void => {
    setSpeed(s);
    if (playerRef.current) playerRef.current.speed = s;
  };
  const toggle = (): void => {
    const p = playerRef.current;
    if (!p) return;
    if (p.playing) { p.pause(); setPlaying(false); } else { p.play(); setPlaying(true); }
  };

  // Dragging the bar updates the readout at once, but the island follows once the drag settles (a backward seek reloads it).
  const scrubTo = (t: number): void => {
    setTime(t);
    window.clearTimeout(seekTimer.current);
    seekTimer.current = window.setTimeout(() => { void playerRef.current?.seek(t); }, 150);
  };

  return (
    <dialog
      ref={dialogRef} className="dialog dialog--replay" aria-labelledby="replay-title"
      onCancel={(e) => { e.preventDefault(); onClose(); }}
    >
      <h2 id="replay-title" className="dialog__title">{highlight ? `Replay: ${highlight.title}` : 'The whole run, replayed'}</h2>
      <div className="replay__stage">
        <canvas ref={canvasRef} className="replay__canvas" aria-label="The island, replayed in 3D" />
        <div ref={overlayRef} />
        {!ready && !failure && <p className="replay__status">Loading the island…</p>}
        {failure && <p className="note note--error replay__status" role="alert">{failure}</p>}
      </div>
      {nightSkipped && <p className="note replay__note" data-testid="replay-night">The night passed quickly here: everyone was asleep.</p>}
      <div className="replay__controls">
        <button type="button" className="btn btn--primary" disabled={!ready} onClick={toggle}>{playing ? 'Pause' : 'Play'}</button>
        {whole && (
          <select className="input replay__speed" value={speed} aria-label="Speed" onChange={(e) => changeSpeed(Number(e.target.value))}>
            {WHOLE_RUN_SPEEDS.map((s) => <option key={s} value={s}>{s}×</option>)}
          </select>
        )}
        <input
          type="range" className="replay__scrub" aria-label="Position in the replay" min={t0} max={t1} step={whole ? 1 : 0.5}
          value={time} disabled={!ready} onChange={(e) => scrubTo(Number(e.target.value))}
        />
        <span className="replay__time">{formatSpan(time)} in</span>
        <button type="button" className="btn" onClick={onClose}>Close</button>
      </div>
    </dialog>
  );
}
