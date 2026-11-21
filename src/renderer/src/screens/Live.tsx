import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { powersOn, type AgentId, type PowerKind } from '../../../shared/config';
import type { Frame } from '../../../shared/events';
import { droppableIn, type DroppableKind } from '../../../shared/items';
import { liveExpression } from '../../../shared/expression';
import type { AislandApi, InboxItem } from '../../../shared/ipc';
import type { FeedItem, LiveState } from '../../../shared/live';
import type { WorldDelta } from '../../../sim/world';
import type { Go } from '../App';
import { api, errorText } from '../api';
import { DecisionDrawer } from '../components/DecisionDrawer';
import { DropPalette } from '../components/DropPalette';
import { EventBadges } from '../components/EventBadges';
import type { KeyedFeedItem } from '../components/Feed';
import { Icon } from '../components/icons';
import { Inbox } from '../components/Inbox';
import { LiveSide } from '../components/LiveSide';
import { MessageComposer, type MessageDraft } from '../components/MessageComposer';
import { PauseBanner } from '../components/PauseBanner';
import { SkipQuestions } from '../components/SkipQuestions';
import { StopDialog } from '../components/StopDialog';
import { TopBar } from '../components/TopBar';
import { keepFeed, linesMissed } from '../feedStore';
import { parseClock } from '../format';
import { listenToRun } from '../livePush';
import { loadGate } from '../loadGate';
import { prayerToast, unansweredCount, unseenPrayers } from '../owner';
import { NIGHT_SWEEP_MS } from '../world/nightSweep';
import { NightSkipSeen } from '../world/nightSkipSeen';
import { WorldView } from '../world/WorldView';

/**
 * Dev and e2e builds only (main offers dev providers only there): the live view, whether its island has loaded and how
 * long that took (ms from this screen opening), its frame rate and how many boats it shows, once a second, and how many
 * block edits world changes have brought to it, as each change arrives.
 */
type LiveHooks = {
  __aislandLiveView?: WorldView; __aislandWorldReady?: boolean; __aislandWorldLoadMs?: number; __aislandFps?: number; __aislandBoatCount?: number;
  __aislandBlockEdits?: number;
};

/** How long each new prayer's toast stays up (Task 7.9); prayers that come close together show one after the other. */
const TOAST_MS = 6000;
/**
 * The prayers each run's Live screen has shown already, kept while the app is open: coming back to a run toasts only a
 * prayer that is new since, and a prayer that came before the screen opened (a run's first decisions come fast) still gets one.
 */
const seenPrayers = new Map<string, Set<string>>();

/** The feed, kept while the app is open (Bug check 2026-11-14 F1): coming back to Live shows the lines that came meanwhile. */
const feeds = keepFeed(((channel, cb) => api.on(channel, cb)) as AislandApi['on']);

/**
 * Whether "The night passes…" shows (Task 2.7): from the first push that says the night is passing until the run says it
 * no longer is, and for the light's sweep at least, so a night that passes in a moment can still be read.
 */
function useNightBanner(passing: boolean, skipSeq: number): boolean {
  const [shown, setShown] = useState(false);
  const since = useRef(0);
  const seen = useRef<number | null>(null);
  useEffect(() => {                                  // a night skipped between two pushes (Task 2.8, Ruling NF): shown once, at least the sweep's time
    const first = seen.current === null;
    const fresh = !first && skipSeq > seen.current!;
    seen.current = skipSeq;
    if (fresh) { since.current = performance.now(); setShown(true); }
  }, [skipSeq]);
  useEffect(() => {
    if (passing) {
      if (!shown) { since.current = performance.now(); setShown(true); }
      return undefined;
    }
    if (!shown) return undefined;
    const id = setTimeout(() => setShown(false), Math.max(0, since.current + NIGHT_SWEEP_MS - performance.now()));
    return () => clearTimeout(id);
  }, [passing, shown, skipSeq]);
  return shown;
}

/** The live run: the island in 3D, the agents' cards, the feed, and the run's controls. */
export function Live({ runId, go }: { runId: string; go: Go }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<WorldView | null>(null);
  const [live, setLive] = useState<LiveState | null>(null);
  /** The island is drawn whole (audit P10): until then the world says it is opening, never showing it half built. */
  const [worldShown, setWorldShown] = useState(false);
  const [feed, setFeed] = useState<KeyedFeedItem[]>(() => feeds.open(runId));
  const [following, setFollowing] = useState<AgentId | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmStop, setConfirmStop] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  /**
   * From the run's setup: how often it resets, whether its island has a notice board to show, whether the agents can pray
   * (the Inbox), each agent's name as set up (for a toast before the cards come) and the powers each has (Task 7.9).
   */
  const [setup, setSetup] = useState<{
    resetEveryHours: number | null; hasBoard: boolean; prayers: boolean; names: Map<AgentId, string>; powers: Map<AgentId, PowerKind[]>;
    /** "Memory check at the end" is on (Task 8.0f): a stop is followed by the agents' interview. */
    interviewAtEnd: boolean;
    /** Every agent runs on this computer (Ollama, Demo), so the cost reads free (Bug check 2026-11-14 M8). */
    free: boolean;
    /** What the owner may drop in this run (Ruling OO: no walkie-talkie pair where nobody can talk). */
    drops: DroppableKind[];
  } | null>(null);
  /** The owner's side (Task 7.9): the inbox, the toasts for new prayers (the first shows), and which dialog is open. */
  const [inbox, setInbox] = useState<InboxItem[]>([]);
  const [toasts, setToasts] = useState<{ id: string; agentId: AgentId; text: string }[]>([]);
  const toast = toasts[0] ?? null;
  const [composer, setComposer] = useState<(MessageDraft & { from: 'message' | 'inbox' }) | null>(null);
  const [inboxOpen, setInboxOpen] = useState(false);
  /** The decision inspector (Task 8.0a): whose decision, at or before what time, and the Inspect button that opened it. */
  const [inspecting, setInspecting] = useState<{ agentId: AgentId; t: number; opener: HTMLElement } | null>(null);
  const messageRef = useRef<HTMLButtonElement>(null);
  const inboxRef = useRef<HTMLButtonElement>(null);
  /** Whether the night's zombies are out (from the frames), for the badge over the island. */
  const [zombiesOut, setZombiesOut] = useState(false);

  useEffect(() => {
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const view = new WorldView(canvasRef.current!, { reducedMotion, overlay: overlayRef.current! });
    viewRef.current = view;
    let alive = true;
    const opened = performance.now();
    const hook = globalThis as unknown as LiveHooks;
    delete hook.__aislandWorldReady;
    let dev = false;
    let loadMs: number | null = null;
    const publish = (): void => {
      if (!alive || !dev) return;
      hook.__aislandLiveView = view;
      if (loadMs !== null) {
        hook.__aislandWorldLoadMs = loadMs; hook.__aislandWorldReady = true;
        hook.__aislandBoatCount = view.boatCount; hook.__aislandBlockEdits = view.blockEdits;
      }
    };
    let fpsTimer: ReturnType<typeof setInterval> | null = null;     // only in dev and e2e builds
    api.devProviders().then((d) => {
      dev = d.length > 0;
      if (dev && alive) {
        fpsTimer = setInterval(() => {
          if (loadMs === null) return;
          hook.__aislandFps = view.fps;
          hook.__aislandBoatCount = view.boatCount;
        }, 1000);
      }
      publish();
    }).catch(() => { /* no hooks: nothing depends on them */ });
    const gate = loadGate();                      // world pushes that arrive while the island is still loading (renderer M3)
    const whenReady = (job: () => void): void => gate.whenReady(job);
    const skipSeen = new NightSkipSeen();
    const showLive = (s: LiveState): void => {
      setLive(s);
      const clock = parseClock(s.clockLabel);
      view.setWeather(s.events ?? []);
      if (clock) {
        const skip = skipSeen.push(s);                                       // a night that passed between two pushes still sweeps (Task 2.8)
        if (skip?.sweepFromHour != null) view.setClock(skip.sweepFromHour, s.phase, true);
        view.setClock(clock.hour, s.phase, s.nightPassing === true);
      }   // the light sweeps to dawn (Ruling ME)
      if (gate.ready) {                                                       // before then, the next push after loading does it
        for (const a of s.agents) {
          view.setWearing(a.id, a.wearing);
          view.setMusic(a.id, a.music ?? null);
        }
        // What each holds, in its hands and not where it lay (Task 8.1).
        view.setHeld(Object.fromEntries(s.agents.map((a) => [a.id, a.carrying ?? []])));
        // Holding hands lasts as long as the sim's hold (Task 8.0c): both bodies, until a push no longer lists it.
        view.setHolds(s.agents.flatMap((a) => (a.holding ? [[a.id, a.holding] as [AgentId, AgentId]] : [])));
        // Each face from the agent's own mood report and body state (Task 8.0d, Rulings FC, IW), as its card shows it.
        view.setExpressions(Object.fromEntries(s.agents.map((a) => [a.id, liveExpression(a)])));
      }
    };
    let zombies = false;
    // The inbox: read when the screen opens and again at each prayer and each message of the owner's (an answer marks its
    // prayer answered); the feed's push is the signal, so nothing polls (Ruling HN). Each unseen prayer gets a toast.
    const seen = seenPrayers.get(runId) ?? new Set<string>();
    seenPrayers.set(runId, seen);
    let prayersOn = false;
    let asking = 0;
    const readInbox = (): void => {
      if (!prayersOn) return;
      const n = ++asking;
      api.runs.inbox(runId).then((items) => {
        if (!alive || n !== asking) return;
        setInbox(items);
        const fresh = unseenPrayers(items, seen);
        for (const item of items) seen.add(item.id);
        if (fresh.length) setToasts((q) => [...q, ...fresh.map((f) => ({ id: f.id, agentId: f.agentId, text: f.text }))]);
      }).catch(() => { /* the inbox stays as it was; the next prayer reads it again */ });
    };

    // Every push names its run (final review I2): another run's (one going while this one is opened paused) is dropped
    // before it reaches the island, the queue or the feed.
    const offs = listenToRun(api.on, runId, {
      live: (s: LiveState) => { if (alive && s.runId === runId) showLive(s); },
      frame: (f: Frame) => {
        whenReady(() => view.pushFrame(f));
        const out = (f.zombies?.length ?? 0) > 0;
        if (alive && out !== zombies) { zombies = out; setZombiesOut(out); }
      },
      delta: (d: WorldDelta) => whenReady(() => {
        view.applyDelta(d);
        if (alive && dev) hook.__aislandBlockEdits = view.blockEdits;
      }),
      feed: (item: FeedItem) => {
        if (!alive) return;
        if (item.kind === 'speech' && item.agentId) whenReady(() => view.showSpeech(item.agentId!, item.text, item.volume ?? 'say'));
        // Gestures and shots of fire reach the island in its frames (Task 5.3), as in a replay: the feed only lists them.
        if (item.kind === 'prayer' || item.kind === 'owner') readInbox();
      },
    });
    setFeed(feeds.open(runId));
    const offFeed = feeds.watch(runId, setFeed);
    view.onPickAgent((id) => { view.follow(id); setFollowing(id); });
    view.onEscUnfollow(() => setFollowing(null));

    void (async () => {
      try {
        const sync = await api.runs.sync(runId);
        if (!alive) return;
        showLive(sync.live);
        setSetup({
          resetEveryHours: sync.config.resetEveryHours,
          hasBoard: sync.config.agents.length > 1 && sync.objects.some((o) => o.kind === 'notice_board'),
          prayers: sync.config.world.prayers === true,
          names: new Map(sync.config.agents.map((a) => [a.id, a.name])),
          powers: new Map(sync.config.agents.map((a) => [a.id, powersOn(sync.config, a)])),
          interviewAtEnd: sync.config.interview?.atEnd === true,
          free: sync.config.agents.every((a) => a.provider === 'ollama' || a.provider === 'fake'),
          drops: droppableIn(sync.config),
        });
        prayersOn = sync.config.world.prayers === true;
        readInbox();
        await view.load(sync);
        if (!alive) return;
        setWorldShown(true);
        loadMs = performance.now() - opened;
        publish();
        gate.open();                                // what came while it loaded is drawn now, in order
      } catch (e) {
        gate.fail();                                // nothing will draw it: what came, and comes, is let go (renderer M3)
        if (alive) setFailure(errorText(e));
      }
    })();

    return () => {
      alive = false;
      for (const off of offs) off();
      offFeed();
      viewRef.current = null;
      if (fpsTimer !== null) clearInterval(fpsTimer);
      if (hook.__aislandLiveView === view) {
        delete hook.__aislandLiveView; delete hook.__aislandWorldReady; delete hook.__aislandWorldLoadMs; delete hook.__aislandFps;
        delete hook.__aislandBoatCount; delete hook.__aislandBlockEdits;
      }
      view.dispose();
    };
  }, [runId]);

  const nightShown = useNightBanner(live?.nightPassing === true, live?.lastNightSkip?.seq ?? 0);
  // A run that ended (here or elsewhere) goes on to its report, once its agents have answered the memory check (Task 8.0f).
  const status = live?.status;
  const interviewing = live?.interviewing === true;
  useEffect(() => {
    if ((status === 'stopped' || status === 'finished') && !interviewing) go({ name: 'report', runId });
  }, [status, interviewing, go, runId]);
  /** The owner pressed Stop run, and the agents are now being asked: the dialog stays, busy, until the report opens. */
  const [stopping, setStopping] = useState(false);

  const dropTarget = useCallback(() => viewRef.current, []);
  /** The feed's Inspect, one function for the screen's life, so a live push doesn't draw the feed again (renderer M7). */
  const inspectLine = useCallback((agentId: AgentId, t: number, opener: HTMLElement) => setInspecting({ agentId, t, opener }), []);
  const keysId = useId();
  /** "Reset view" (Task 8.1): the camera goes back to the island's opening view, and no longer follows anyone. */
  const resetView = (): void => {
    viewRef.current?.resetView();
    setFollowing(null);
  };

  useEffect(() => {
    if (!toast) return undefined;
    const id = setTimeout(() => setToasts((q) => q.slice(1)), TOAST_MS);
    return () => clearTimeout(id);
  }, [toast]);

  /** Focus goes back to the button that opened a dialog, once the dialog is gone. */
  const refocus = (ref: { current: HTMLButtonElement | null }): void => { requestAnimationFrame(() => ref.current?.focus()); };
  const closeComposer = (): void => {
    const from = composer?.from;
    setComposer(null);
    refocus(from === 'inbox' ? inboxRef : messageRef);
  };
  const closeInbox = (): void => { setInboxOpen(false); refocus(inboxRef); };
  /** The inspector closes back onto its Inspect button, unless that line has left the feed meanwhile. */
  const closeInspector = (): void => {
    const opener = inspecting?.opener;
    setInspecting(null);
    requestAnimationFrame(() => { if (opener?.isConnected) opener.focus(); });
  };
  const inspected = inspecting ? live?.agents.find((a) => a.id === inspecting.agentId) : undefined;
  const reply = (to: AgentId, prayerId: string): void => {
    setInboxOpen(false);
    setComposer({ to, replyTo: prayerId, from: 'inbox' });
  };
  const nameOf = (id: AgentId): string => live?.agents.find((a) => a.id === id)?.name ?? setup?.names.get(id) ?? id;
  /** The toast's words. A modal dialog makes the island's region inert, so an open dialog reads them out itself (review M2). */
  const toastText = toast ? prayerToast(nameOf(toast.agentId), toast.text) : '';

  const follow = useCallback((id: AgentId) => {
    const next = following === id ? null : id;
    viewRef.current?.follow(next);
    setFollowing(next);
  }, [following]);

  const guarded = async (job: () => Promise<void>): Promise<void> => {
    setBusy(true); setProblem(null);
    try { await job(); } catch (e) { setProblem(errorText(e)); } finally { setBusy(false); }
  };
  const togglePause = (): Promise<void> => guarded(() => (live?.status === 'paused' ? api.runs.resume(runId) : api.runs.pause(runId)));
  const stop = (): Promise<void> => guarded(async () => {
    const { interviewing: asking } = await api.runs.stop(runId);
    if (asking) {                                         // the report opens when the interview is over (the effect above)
      setStopping(true);
      return;
    }
    setConfirmStop(false);
    go({ name: 'report', runId });
  });

  if (failure) {
    return (
      <section className="live-failure">
        <h2 className="page-title" tabIndex={-1}>This run can&apos;t be shown</h2>
        <p className="note note--error">{failure}</p>
        <button type="button" className="btn" onClick={() => go({ name: 'home' })}>Back to runs</button>
      </section>
    );
  }

  return (
    <div className="live">
      {live ? (
        <TopBar
          live={live} busy={busy} resetEveryHours={setup?.resetEveryHours ?? null} free={setup?.free ?? false}
          owner={{
            onMessage: () => setComposer({ to: 'all', replyTo: null, from: 'message' }), messageRef,
            inbox: setup?.prayers ? { unanswered: unansweredCount(inbox), onOpen: () => setInboxOpen(true), ref: inboxRef } : null,
          }}
          onTogglePause={() => { void togglePause(); }} onStop={() => setConfirmStop(true)}
        />
      ) : (
        <header className="live-topbar" data-testid="live-topbar">
          <h2 className="page-title" tabIndex={-1}>Opening the island…</h2>
        </header>
      )}
      {live && <PauseBanner live={live} onSettings={() => go({ name: 'settings' })} />}
      {/* While the Stop dialog is open it says this itself, with its own Skip: one polite region at a time (review M8). */}
      {interviewing && !confirmStop && (
        <div className="banner interview-banner" data-testid="interview-banner">
          <div className="banner__body" role="status">
            <p className="banner__title">Asking the agents a few questions…</p>
            <p className="banner__text">The run has ended. Each agent is answering the memory check; its report opens when they&apos;re done, or skip the questions.</p>
          </div>
          <SkipQuestions runId={runId} />
        </div>
      )}
      {problem && <p className="note note--error live__problem" role="alert">{problem}</p>}
      <div className="live__body">
        <div className={`live__world${worldShown ? ' live__world--shown' : ''}`}>
          {!worldShown && !failure && <p className="live__opening" role="status">Opening the island…</p>}
          <canvas
            ref={canvasRef} className="live__canvas" role="application" aria-roledescription="island view" aria-label="The island, in 3D"
            aria-describedby={keysId} tabIndex={0}
          />
          <div ref={overlayRef} />
          <EventBadges events={live?.events ?? []} zombies={zombiesOut} />
          <div className="night-banner-region" role="status" data-testid="night-banner">
            {nightShown && (
              <div className="night-banner">
                <p className="night-banner__title">The night passes…</p>
                <p className="night-banner__text">Everyone is asleep, so the island skips ahead to the morning.</p>
              </div>
            )}
          </div>
          <DropPalette
            runId={runId} target={dropTarget} kinds={setup?.drops ?? []}
            disabled={!live || !setup || status === 'stopped' || status === 'finished'}
          />
          <div className="view-tools">
            <p className="view-tools__hint">
              <span className="view-tools__mouse">Drag to turn, right-drag to move, scroll to zoom</span>
              <span className="view-tools__keys" id={keysId}>Arrow keys move the view, + and − zoom, Esc stops following</span>
            </p>
            <button type="button" className="btn btn--small view-tools__reset" onClick={resetView}>
              <Icon name="reset" size={16} />
              Reset view
            </button>
          </div>
          <div className="prayer-toast-region" role="status" aria-live="polite" data-testid="prayer-toast">
            {toast && (
              <p className="prayer-toast" key={toast.id}>
                <Icon name="prayer" size={16} className="prayer-toast__icon" />
                <span className="prayer-toast__text">{toastText}</span>
              </p>
            )}
          </div>
        </div>
        <LiveSide
          runId={runId} agents={live?.agents ?? []} feed={feed} following={following} hasBoard={setup?.hasBoard ?? false}
          missed={linesMissed(live)} resetsLeft={live?.nextReset != null} powers={setup?.powers} onFollow={follow}
          onInspect={inspectLine}
          onInspectLatest={(agentId, opener) => setInspecting({ agentId, t: live?.simSeconds ?? 0, opener })}
        />
      </div>
      {inboxOpen && <Inbox items={inbox} agents={live?.agents ?? []} announce={toastText} onReply={reply} onClose={closeInbox} />}
      {composer && <MessageComposer runId={runId} agents={live?.agents ?? []} draft={composer} announce={toastText} onClose={closeComposer} />}
      {inspecting && inspected && <DecisionDrawer runId={runId} agent={inspected} t={inspecting.t} onClose={closeInspector} />}
      {confirmStop && (
        <StopDialog
          runId={runId} status={status} interviewing={interviewing} interviewAtEnd={setup?.interviewAtEnd === true} stopping={stopping} busy={busy}
          onConfirm={() => { void stop(); }} onCancel={() => setConfirmStop(false)}
        />
      )}
    </div>
  );
}
