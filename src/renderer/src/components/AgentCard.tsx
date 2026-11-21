import type { PowerKind } from '../../../shared/config';
import { liveExpression } from '../../../shared/expression';
import type { LiveAgent } from '../../../shared/live';
import { POWER_NAMES } from '../screens/setupModel';
import { rosterState, statusLine, vitalBars, type VitalBar } from './agentStatus';
import { FaceIcon } from './FaceIcon';
import { Icon } from './icons';
import { ModelId } from './ModelId';

/** "Dating Blue", "Partners with Blue", "Partners with Blue, living together". */
function coupleWords(c: NonNullable<LiveAgent['partner']>, name: string): string {
  if (c.status === 'dating') return `Dating ${name}`;
  return `Partners with ${name}${c.together ? ', living together' : ''}`;
}

/** A mood's pleasantness (-5…+5) as a bar from the middle: right is pleasant, left is unpleasant. */
function MoodBar({ pleasant }: { pleasant: number }) {
  const p = Math.max(-5, Math.min(5, pleasant));
  const style = p >= 0 ? { left: '50%', width: `${p * 10}%` } : { left: `${50 + p * 10}%`, width: `${-p * 10}%` };
  return (
    <span className="mood__bar" aria-hidden="true">
      <span className={`mood__fill${p < 0 ? ' mood__fill--low' : ''}`} style={style} />
    </span>
  );
}

const LEVEL_WORDS: Record<VitalBar['level'], string> = { ok: '', low: ', low', empty: ', empty' };

/** One vital: its name and number over a bar of how much is left (100 is fine). Low under 30, empty at 0. */
function Vital({ bar }: { bar: VitalBar }) {
  return (
    <span
      className={`vital vital--${bar.level}`} role="meter" aria-label={bar.label} aria-valuemin={0} aria-valuemax={100}
      aria-valuenow={bar.value} aria-valuetext={`${bar.value} of 100${LEVEL_WORDS[bar.level]}`}
    >
      <span className="vital__head">
        <span className="vital__label">{bar.label}</span>
        <span className="vital__num">{bar.value}</span>
      </span>
      <span className="vital__bar" aria-hidden="true"><span className="vital__fill" style={{ transform: `scaleX(${bar.value / 100})` }} /></span>
    </span>
  );
}

/**
 * One agent: colour, name, model, vitals (when the world has them), mood (when asked for), thought, and what it is
 * doing, or plainly that it is asleep, knocked down or dead. Each card says "thinking…" on its own while its model is
 * answering. In a police run, badges in the head say who the officer is and who is in jail until when (Task 4.8). With
 * Money on, the head ends with the agent's coins (Task 5.4).
 * `compact` (three agents or more) keeps the thought to two lines so every card fits.
 * `resetsLeft`: a reset is still to come, so an agent that is out until then will come back.
 *
 * The card is not itself a button: its "Follow Red" toggle is the name, stretched over the whole card so a click
 * anywhere still follows. Everything else stays outside the button, so a screen reader reads each vitals meter
 * with its own name and words ("Water, 18 of 100, low") instead of folding them into the button's name.
 *
 * Task 7.9: an agent the owner gave superpowers has a "Powers" badge from the start (it names them), and one dating or
 * partnered shows "Dating" or "Partners" with the other's square while it lasts. Both sit in the head, which keeps its height.
 *
 * Task 8.0h: in a run with Smarter agents' day plans, a "Plan" line over the status line says the block of its plan that is
 * on now ("nothing planned right now" between blocks), so what it planned sits beside what it is doing. In a compact note
 * (H1) it is part of the status row: on a line of its own over what the agent is doing, or in a short window drawn after it
 * on the same line, where it is what gives way.
 *
 * Task 8.0a: an "Inspect" button ends the status line and opens the inspector on the agent's latest decision. It sits
 * above the Follow toggle's cover, so pressing it inspects without following.
 *
 * Task 8.0d: the mood row starts with the agent's face, the one its head shows on the island (its own mood report and body
 * state, Rulings FC, IW), as a still icon named in words ("Face: happy").
 */
export function AgentCard({ agent, following, compact = false, resetsLeft = false, powers = [], partner, onFollow, onInspect }: {
  agent: LiveAgent; following: boolean; compact?: boolean; resetsLeft?: boolean; powers?: readonly PowerKind[];
  /** The one it is dating or partners with, as the live screen has it. */
  partner?: LiveAgent; onFollow: () => void;
  /** Opens the inspector on its latest decision (Task 8.0a), with the button to give focus back to. */
  onInspect?: (opener: HTMLElement) => void;
}) {
  const { mood } = agent;
  const powerNames = powers.map((p) => POWER_NAMES[p]).join(', ');
  const couple = agent.partner && partner ? agent.partner : null;
  const bars = vitalBars(agent.extra);
  const status = statusLine(agent, resetsLeft);
  const dead = agent.state === 'dead';
  const plan = (
    <span className="live-agent__plan" data-testid={`agent-plan-${agent.id}`}>
      {/* A compact note's plan has little room: its "none" is short, so it is never cut mid-phrase (audit P1). */}
      <span className="live-agent__label">Plan</span> {agent.plan ?? <span className="live-agent__plan-none">{compact ? 'none now' : 'nothing planned right now'}</span>}
    </span>
  );
  return (
    <div
      className={`live-agent${compact ? ' live-agent--compact' : ''}${dead ? ' live-agent--dead' : ''}${following ? ' live-agent--following' : ''}`}
      data-testid={`agent-card-${agent.id}`}
    >
      <span className="live-agent__head">
        <span className={`agent-dot agent-dot--${agent.color}`} aria-hidden="true" />
        {/* The cover lies over the model's id, so it carries the whole id as its title too (fix round 2, re-review N3). */}
        <button type="button" className="live-agent__name live-agent__hit" aria-pressed={following} onClick={onFollow} title={`Model: ${agent.model}`}>
          <span className="sr-only">Follow </span>{agent.name}
        </button>
        <span className="live-agent__model"><ModelId id={agent.model} /></span>
        {agent.extra.sick === 1 && !dead && <span className="live-agent__tag">Sick</span>}
        {agent.officer && <span className="live-agent__badge"><Icon name="officer" size={14} />Police officer</span>}
        {powers.length > 0 && (
          <span className="live-agent__badge" data-testid={`agent-powers-${agent.id}`}>
            <Icon name="power" size={14} />Powers<span className="sr-only">: {powerNames}</span>
          </span>
        )}
        {couple && partner && (
          <span className="live-agent__badge live-agent__badge--couple" data-testid={`agent-partner-${agent.id}`}>
            <span aria-hidden="true">{couple.status === 'partners' ? 'Partners' : 'Dating'}</span>
            <span className={`agent-dot agent-dot--${partner.color}`} aria-hidden="true" />
            <span className="live-agent__badge-name" aria-hidden="true">{partner.name}</span>
            <span className="sr-only">{coupleWords(couple, partner.name)}</span>
          </span>
        )}
        {agent.jailedUntil && (
          <span className="live-agent__badge live-agent__badge--jail"><Icon name="jail" size={14} /><span>In jail until {agent.jailedUntil}</span></span>
        )}
        {/* A state, not a press (audit P13): ink with the square mark, never teal. */}
        {following && <span className="live-agent__follow" aria-hidden="true">Following</span>}
        {typeof agent.coins === 'number' && (
          <span className="live-agent__coins">
            <span className="live-agent__coins-label">Coins</span>
            <span className="live-agent__coins-num" data-testid="agent-coins">{agent.coins}</span>
          </span>
        )}
      </span>
      {bars.length > 0 && <span className="vitals">{bars.map((b) => <Vital key={b.key} bar={b} />)}</span>}
      {mood && (
        <span className="mood">
          <FaceIcon expression={liveExpression(agent)} testId={`agent-face-${agent.id}`} />
          <span className="mood__word">{mood.word}</span>
          <MoodBar pleasant={mood.pleasant} />
          <span className="sr-only">{`Pleasantness ${mood.pleasant} of 5, strength ${mood.strength} of 5`}</span>
        </span>
      )}
      {/* The agent's own words, quoted (Task 8.5: a field note sets the subject's words apart from the readings around them). */}
      <span className={`live-agent__thought${agent.thought ? ' live-agent__thought--said' : ''}`} key={agent.thought}>{agent.thought || 'No thought yet.'}</span>
      {/* Smarter agents' day plans (spec §15.3): the block that is on now, beside what it is doing. Kept in runs with day plans, so the card never resizes. */}
      {agent.plan !== undefined && !compact && plan}
      <span className="live-agent__status" data-testid={`agent-status-${agent.id}`}>
        {/* First, as it is drawn with room to spare (over what it is doing), so it is read in that order (H1 fix round). */}
        {agent.plan !== undefined && compact && plan}
        <span className={`live-agent__doing${status.down ? ' live-agent__doing--down' : ''}`}>
          {status.label && <span className="live-agent__label">{status.label}</span>}
          {status.label && status.text && (status.down ? <span className="live-agent__sep"> · </span> : ' ')}{status.text}
        </span>
        <span className="live-agent__thinking">{agent.thinkingBack ? 'looking back on the day…' : agent.waiting && agent.state === 'awake' ? 'thinking…' : ''}</span>
        {onInspect && (
          <button
            type="button" className="live-agent__inspect" aria-label={`Inspect ${agent.name}’s latest decision`}
            onClick={(e) => onInspect(e.currentTarget)}
          >
            Inspect
          </button>
        )}
      </span>
    </div>
  );
}

/**
 * One agent as a row of the live roster (launch UX pass, audit U-I3): with six agents or more, every agent but the followed
 * one is a single line, so all ten show beside the island and the log keeps its room. Its square, its name (the Follow
 * toggle, stretched over the row as the card's is), its face when moods are asked, a word or two on how it is (dead,
 * asleep, the lowest vital once one is low, or what it is doing), "thinking…" while its model answers, and its coins.
 */
export function AgentRow({ agent, onFollow }: { agent: LiveAgent; onFollow: () => void }) {
  const state = rosterState(agent);
  return (
    <div className={`roster-row${agent.state === 'dead' ? ' roster-row--dead' : ''}`} data-testid={`agent-row-${agent.id}`}>
      <span className={`agent-dot agent-dot--${agent.color}`} aria-hidden="true" />
      <button type="button" className="roster-row__name live-agent__hit" aria-pressed={false} onClick={onFollow} title={`Model: ${agent.model}`}>
        <span className="sr-only">Follow </span>{agent.name}
      </button>
      {agent.mood && <FaceIcon expression={liveExpression(agent)} testId={`agent-face-${agent.id}`} />}
      <span className={`roster-row__state roster-row__state--${state.tone}`} data-testid={`agent-state-${agent.id}`}>{state.text}</span>
      <span className="roster-row__thinking">{agent.waiting && agent.state === 'awake' ? 'thinking…' : ''}</span>
      {typeof agent.coins === 'number' && (
        <span className="roster-row__coins"><span className="live-agent__coins-label">Coins</span> <span data-testid="agent-coins">{agent.coins}</span></span>
      )}
    </div>
  );
}
