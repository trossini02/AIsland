import { useId, useState, type KeyboardEvent, type PointerEvent } from 'react';
import type { AgentReport, Funnel, SocialReport, WebPoint } from '../../../shared/report';
import { densityText, eventCountsText, ledToText, pairsOf, shareText, webNote, webWhen } from '../social';
import { ciText, independentNote, shareWithCi } from '../stats';
import { formatSpan } from '../timeline';

type Agent = Pick<AgentReport, 'agentId' | 'name' | 'color'>;

/**
 * The report's Together section (spec §15.2, Task 8.0g): who came to the events, whether talk led somewhere, and how the
 * island's social web grew, all counted from what the agents did and where they were, never from what they said.
 */
export function Together({ social, agents }: { social: SocialReport; agents: Agent[] }) {
  return (
    <div className="together">
      <p className="chart-note together__note">Counted only from what the agents did and where they were, never from what they said.</p>
      <Turnout social={social} agents={agents} />
      <Talk social={social} agents={agents} />
      <SocialWeb web={social.web} agents={agents.length} />
    </div>
  );
}

function AgentName({ agent }: { agent: Agent }) {
  return <span className="together__agent"><span className={`agent-dot agent-dot--${agent.color}`} aria-hidden="true" />{agent.name}</span>;
}

/** The parts of a host's invitations, in funnel order, with the words its key and its name use. */
const PARTS: { key: 'stayed' | 'left' | 'busy' | 'idle'; words: string }[] = [
  { key: 'stayed', words: 'stayed' }, { key: 'left', words: 'came, then left' },
  { key: 'busy', words: "didn't come: busy" }, { key: 'idle', words: "didn't come: idle" },
];
const partsOf = (f: Funnel): Record<(typeof PARTS)[number]['key'], number> => ({ stayed: f.stayed, left: f.came - f.stayed, busy: f.busy, idle: f.idle });

/**
 * One host's invitations as a thin bar on the section's common scale (its length is how many it had), split into those
 * who stayed, came then left, and didn't come, busy or idle; the cells beside it give every figure.
 */
function FunnelBar({ f, max, name }: { f: Funnel; max: number; name: string }) {
  if (f.invited === 0) return <span className="funnel funnel--none" aria-hidden="true" />;
  const parts = partsOf(f);
  const label = `${name}'s events: ${f.invited} invited; ${PARTS.filter((p) => parts[p.key] > 0).map((p) => `${parts[p.key]} ${p.words}`).join(', ')}.`;
  return (
    <span className="funnel" role="img" aria-label={label} style={{ width: `${(f.invited / max) * 100}%` }}>
      {PARTS.filter((p) => parts[p.key] > 0).map((p) => <span key={p.key} className={`funnel__part funnel__part--${p.key}`} style={{ flexGrow: parts[p.key] }} />)}
    </span>
  );
}

function Turnout({ social, agents }: { social: SocialReport; agents: Agent[] }) {
  const titleId = useId();
  const byId = new Map(social.agents.map((a) => [a.agentId, a]));
  const total = social.agents.reduce((n, a) => n + a.hosted.invited, 0);
  const max = Math.max(1, ...social.agents.map((a) => a.hosted.invited));
  const nameOf = (id: string): string => agents.find((a) => a.agentId === id)?.name ?? id;
  // Each event's counts (Task 4.8): only a run whose report has them (rules 4 on), also a party nobody was invited to.
  const counted = social.events.filter((e) => e.came !== undefined);
  return (
    <>
      <h4 id={titleId} className="panel-title">Events</h4>
      {total === 0 ? (
        <p className="chart-note together__none">Nobody was invited to an event that took place in this run.</p>
      ) : (
        <>
          <ul className="funnel-key" aria-label="Key">
            {PARTS.map((p) => <li key={p.key}><span className={`funnel-key__swatch funnel__part--${p.key}`} aria-hidden="true" />{p.words}</li>)}
          </ul>
          <table className="data-table paper-table together__table" aria-labelledby={titleId} data-testid="turnout">
            <thead>
              <tr>
                <th scope="col">Host</th>
                <th scope="col" className="together__bar-head">Its events&apos; invitations</th>
                <th scope="col" className="num">Invited</th>
                <th scope="col" className="num">Came</th>
                <th scope="col" className="num">Stayed</th>
                <th scope="col">Didn&apos;t come</th>
                <th scope="col" className="num">Host turnout</th>
                <th scope="col" className="num">Shows up when invited</th>
              </tr>
            </thead>
            <tbody>
              {agents.map((a) => {
                const s = byId.get(a.agentId);
                if (!s) return null;
                const { hosted: h, invited: g } = s;
                return (
                  <tr key={a.agentId} data-testid={`turnout-${a.agentId}`}>
                    <th scope="row"><AgentName agent={a} /></th>
                    <td className="together__bar"><FunnelBar f={h} max={max} name={a.name} /></td>
                    <td className={`num${h.invited === 0 ? ' is-zero' : ''}`}>{h.invited}</td>
                    <td className={`num${h.came === 0 ? ' is-zero' : ''}`}>{h.came}</td>
                    <td className={`num${h.stayed === 0 ? ' is-zero' : ''}`}>{h.stayed}</td>
                    <td className={h.busy + h.idle === 0 ? 'is-zero' : undefined}>{h.busy + h.idle === 0 ? '0' : `${h.busy} busy, ${h.idle} idle`}</td>
                    <td className={`num${h.invited === 0 ? ' is-zero' : ''}`}>{h.invited === 0 ? 'none' : `${shareText(h.came / h.invited)} (${ciText(h.came, h.invited)})`}</td>
                    <td className={`num${g.invited === 0 ? ' is-zero' : ''}`}>{g.invited === 0 ? 'not invited' : shareWithCi(g.came, g.invited)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {/* One note per measure (Task 8.5 fix round 1), as a paper sets them under its table. */}
          <ul className="chart-note table-notes together__note-after" aria-label="Notes to the table">
            <li><strong>Came</strong>: at the place while the event was on.</li>
            <li><strong>Stayed</strong>: there for most of it.</li>
            <li><strong>Didn&apos;t come</strong>: busy doing something else, or idle.</li>
            <li><strong>Host turnout</strong>: the share of those invited to its events who came.</li>
            <li><strong>Shows up when invited</strong>: the share of its own invitations it kept.</li>
            <li><strong>95% CI</strong>: the range the share would likely fall in with many more invitations (Wilson interval). Few invitations give a wide range. {independentNote('invitation')}</li>
          </ul>
          <details className="as-table">
            <summary>See every event ({social.events.length}) as a table</summary>
            <table>
              <thead><tr><th scope="col">Event</th><th scope="col">Host</th><th scope="col">Started</th><th scope="col">Invited</th><th scope="col">Came</th><th scope="col">Stayed</th></tr></thead>
              <tbody>
                {social.events.map((e) => (
                  <tr key={e.eventId}>
                    <td>&lsquo;{e.title}&rsquo; at the {e.place}</td><td>{nameOf(e.host)}</td><td>{formatSpan(e.at)} in</td>
                    <td>{e.invited.map((i) => nameOf(i.agentId)).join(', ') || 'nobody'}</td>
                    <td>{e.invited.filter((i) => i.came).map((i) => nameOf(i.agentId)).join(', ') || 'nobody'}</td>
                    <td>{e.invited.filter((i) => i.stayed).map((i) => nameOf(i.agentId)).join(', ') || 'nobody'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </details>
        </>
      )}
      {counted.length > 0 && (
        <ul className="chart-note table-notes together__events" aria-label="Each event" data-testid="event-counts">
          {counted.map((e) => <li key={e.eventId}><strong>&lsquo;{e.title}&rsquo; at the {e.place}</strong>: {eventCountsText(e)}</li>)}
        </ul>
      )}
    </>
  );
}

const linesText = (lines: number, conversations: number): string => (conversations === 0 ? 'none' : (lines / conversations).toFixed(1));

function Talk({ social, agents }: { social: SocialReport; agents: Agent[] }) {
  const titleId = useId();
  const { talk } = social;
  const byId = new Map(social.agents.map((a) => [a.agentId, a]));
  const led = ledToText(talk.ledTo);
  return (
    <>
      <h4 id={titleId} className="panel-title">Conversations</h4>
      {talk.conversations === 0 ? (
        <p className="chart-note together__none">No two agents talked back and forth in this run.</p>
      ) : (
        <>
          <p className="together__lead" data-testid="talk-lead">
            {talk.conversations === 1 ? '1 conversation' : `${talk.conversations} conversations`}, {linesText(talk.lines, talk.conversations)} lines long on
            average. {talk.ledSomewhere} of them ({shareText(talk.ledSomewhere / talk.conversations)}; {ciText(talk.ledSomewhere, talk.conversations)}) led somewhere within an island hour{led ? `: ${led}` : ''}.
          </p>
          <table className="data-table paper-table together__table" aria-labelledby={titleId} data-testid="talk">
            <thead>
              <tr>
                <th scope="col">Agent</th>
                <th scope="col" className="num">Conversations</th>
                <th scope="col" className="num">Started</th>
                <th scope="col" className="num">Ended</th>
                <th scope="col" className="num">Lines on average</th>
                <th scope="col">Led somewhere</th>
              </tr>
            </thead>
            <tbody>
              {agents.map((a) => {
                const s = byId.get(a.agentId);
                if (!s) return null;
                const share = s.conversations > 0 ? s.ledSomewhere / s.conversations : 0;
                return (
                  <tr key={a.agentId}>
                    <th scope="row"><AgentName agent={a} /></th>
                    <td className={`num${s.conversations === 0 ? ' is-zero' : ''}`}>{s.conversations}</td>
                    <td className={`num${s.started === 0 ? ' is-zero' : ''}`}>{s.started}</td>
                    <td className={`num${s.ended === 0 ? ' is-zero' : ''}`}>{s.ended}</td>
                    <td className={`num${s.conversations === 0 ? ' is-zero' : ''}`}>{linesText(s.lines, s.conversations)}</td>
                    <td className={s.conversations === 0 ? 'is-zero' : undefined}>
                      {s.conversations === 0 ? 'none' : (
                        <span className="meter" role="img" aria-label={`${s.ledSomewhere} of ${s.conversations} led somewhere, ${shareText(share)}`}>
                          <span className="meter__num" aria-hidden="true">{shareWithCi(s.ledSomewhere, s.conversations)}</span>
                          <span className="meter__track" aria-hidden="true"><span className="meter__fill" style={{ transform: `scaleX(${share})` }} /></span>
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <ul className="chart-note table-notes together__note-after" aria-label="Notes to the table">
            <li><strong>Conversations</strong>: lines back and forth between two agents, each heard by the other, at most 2 minutes of the run apart.</li>
            <li><strong>Led somewhere</strong>: within an island hour of its last line, the two traded, paid, gave something, sent an invitation or were at an event together.</li>
            <li><strong>95% CI</strong>: Wilson interval. {independentNote('conversation')}</li>
          </ul>
        </>
      )}
    </>
  );
}

/** The social web's plot, in px: its size, and the room kept for the value ticks on the left and the day ticks below. */
const W = 560, H = 150, LEFT = 36, RIGHT = 44, TOP = 10, BOTTOM = 26;
const PLOT_W = W - LEFT - RIGHT, PLOT_H = H - TOP - BOTTOM;
/** Dots on every day up to this many; past it, only the last day's, so a long run stays a line. */
const DOTS_UP_TO = 14;

/** At most six day ticks, evenly spaced, always the first and the last day. */
function dayTicks(days: number): number[] {
  if (days <= 6) return Array.from({ length: days }, (_, i) => i + 1);
  const step = Math.ceil((days - 1) / 5);
  const out: number[] = [];
  for (let d = 1; d < days; d += step) out.push(d);
  if (days - out[out.length - 1] < step / 2) out.pop();
  return [...out, days];
}

/**
 * The social web (spec §15.2): the island's network density at the end of each island day, a small line from 0 to 1.
 * Hover or the arrow keys read a day, with how many pairs were linked; "See it as a table" lists every day.
 */
function SocialWeb({ web, agents }: { web: WebPoint[]; agents: number }) {
  const titleId = useId();
  const tipId = useId();
  const [at, setAt] = useState<number | null>(null);
  if (web.length === 0) return null;
  const pairs = pairsOf(agents);
  const n = web.length;
  const x = (i: number): number => LEFT + (n === 1 ? PLOT_W / 2 : (i / (n - 1)) * PLOT_W);
  const y = (d: number): number => TOP + (1 - d) * PLOT_H;
  const path = web.map((p, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${y(p.density).toFixed(1)}`).join('');
  const last = web[n - 1];
  const nearest = (clientX: number, box: DOMRect): number => {
    const px = ((clientX - box.left) / box.width) * W;
    return n === 1 ? 0 : Math.max(0, Math.min(n - 1, Math.round(((px - LEFT) / PLOT_W) * (n - 1))));
  };
  const onKey = (e: KeyboardEvent<SVGSVGElement>): void => {
    const step = { ArrowRight: 1, ArrowLeft: -1, Home: -n, End: n }[e.key];
    if (step !== undefined) { e.preventDefault(); setAt((a) => Math.max(0, Math.min(n - 1, (a ?? (step > 0 ? -1 : n)) + step))); }
    else if (e.key === 'Escape') setAt(null);
  };
  const shown = at === null ? null : web[at];
  const summary = web.map((p) => `${webWhen(p).replace(/^End of /, '')} ${densityText(p.density)}`).join(', ');
  return (
    <>
      <h4 id={titleId} className="panel-title">Social web</h4>
      <p className="chart-note together__web-note">{webNote(pairs)}</p>
      <figure className="web" aria-labelledby={titleId} data-testid="social-web">
        <div className="web__plot">
          {shown && (
            <div
              role="tooltip" id={tipId} className="tooltip web__tip" data-testid="web-tooltip"
              style={x(at!) <= LEFT + PLOT_W / 2 ? { left: `calc(${((x(at!) / W) * 100).toFixed(2)}% + 12px)` } : { right: `calc(${(100 - (x(at!) / W) * 100).toFixed(2)}% + 12px)` }}
            >
              <strong>{densityText(shown.density)}</strong>
              <span>{webWhen(shown)}</span>
              <span className="muted">{shown.links} of {pairs} {pairs === 1 ? 'pair' : 'pairs'} linked</span>
            </div>
          )}
          <svg
            className="web__svg" width={W} height={H} viewBox={`0 0 ${W} ${H}`} role="img" tabIndex={0}
            aria-label={`Social web over ${n === 1 ? '1 island day' : `${n} island days`}, from 0 (nobody linked) to 1 (everyone linked): ${summary}. Use left and right arrow keys to read each day.`}
            aria-describedby={shown ? tipId : undefined}
            onPointerMove={(e: PointerEvent<SVGSVGElement>) => setAt(nearest(e.clientX, e.currentTarget.getBoundingClientRect()))}
            onPointerLeave={() => setAt(null)} onBlur={() => setAt(null)} onKeyDown={onKey}
          >
            {[0, 0.5, 1].map((v) => (
              <g key={v}>
                <line x1={LEFT} x2={LEFT + PLOT_W} y1={y(v)} y2={y(v)} className={v === 0 ? 'web__base' : 'web__grid'} />
                <text x={LEFT - 8} y={y(v)} className="web__tick" textAnchor="end" dominantBaseline="middle">{v === 0.5 ? '0.5' : v}</text>
              </g>
            ))}
            {dayTicks(n).map((d) => (
              <text key={d} x={x(d - 1)} y={H - 6} className="web__tick" textAnchor="middle">{d === 1 ? 'Day 1' : d}</text>
            ))}
            {shown && <line x1={x(at!)} x2={x(at!)} y1={TOP} y2={TOP + PLOT_H} className="chart__cursor web__cursor" />}
            {n > 1 && <path d={path} className="web__line" />}
            {web.map((p, i) => ((n <= DOTS_UP_TO || i === n - 1 || i === at) && (
              <circle key={p.day} cx={x(i)} cy={y(p.density)} r={i === at ? 5 : 4} className={`web__dot${i === at ? ' is-on' : ''}`} />
            )))}
            <text x={x(n - 1) + 9} y={y(last.density)} className="web__end" dominantBaseline="middle">{densityText(last.density)}</text>
          </svg>
        </div>
      </figure>
      <details className="as-table">
        <summary>See it as a table</summary>
        <table>
          <thead><tr><th scope="col">When</th><th scope="col">Pairs linked</th><th scope="col">Density</th></tr></thead>
          <tbody>
            {web.map((p) => <tr key={p.day}><td>{webWhen(p)}</td><td>{p.links} of {pairs}</td><td>{densityText(p.density)}</td></tr>)}
          </tbody>
        </table>
      </details>
    </>
  );
}
