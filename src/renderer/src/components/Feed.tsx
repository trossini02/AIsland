import { memo, useId, useRef, useState, type KeyboardEvent } from 'react';
import type { FeedItem, LiveAgent } from '../../../shared/live';
import { rovingIndex } from '../roving';
import { formatSpanExact } from '../timeline';
import { actionWords } from '../toolWords';
import { hoursMinutes } from './TopBar';

export const FEED_CAP = 200;
export type KeyedFeedItem = FeedItem & { key: number };

/**
 * The quiet word after the agent's name; gesture, notice, crime, harm, life and prayer lines read on from the name, so they
 * have none, and the owner's own lines ("You to Red: …", Task 7.5) have no agent.
 */
const KIND: Record<FeedItem['kind'], string | null> = {
  thought: 'thinks', action: 'does', speech: 'says', event: 'event', notebook: 'writes', outcome: 'result', gesture: null, notice: null, crime: null,
  harm: null, life: null, owner: null, prayer: null, goal: null,
};

/**
 * Lines worth a second look sit on a tint: a crime on the danger tint, in danger ink (Task 4.8); a zombie's hit, a death,
 * a return or a release from jail on the quiet neutral tint, and so do the owner's own messages and the agents' prayers
 * (Task 7.9), and a life reaching the shared goal (Task 8.0i), in semibold. Legal harm (spec §12.6) is no crime, so it stays plain.
 */
const MARK: Partial<Record<FeedItem['kind'], string>> = {
  crime: ' feed__item--marked feed__item--crime', life: ' feed__item--marked', owner: ' feed__item--marked', prayer: ' feed__item--marked',
  goal: ' feed__item--marked feed__item--goal',
};

/** A speech line's word follows its volume: says, shouts, whispers or sings. */
const VOLUME_WORD = { say: 'says', shout: 'shouts', whisper: 'whispers', sing: 'sings' } as const;

/**
 * What a speech line says after the agent's name. Say and shout read "says …"; a whisper names whom it was for and a song
 * is sung, both with the words quoted, as the owner reads them (Task 7.9, Ruling HO): `whispers to Blue: "…"`, `sings: "…"`.
 * Words into a walkie-talkie are said on the radio (Task 3.10): `says on the radio: "…"`.
 */
function SpeechText({ it, nameOf }: { it: FeedItem; nameOf: (id: string) => string }) {
  if (it.volume === 'whisper') {
    return <><span className="feed__kind feed__kind--speech">whispers to</span> {it.to ? nameOf(it.to) : 'someone'}: &quot;{it.text}&quot;</>;
  }
  if (it.volume === 'sing') return <><span className="feed__kind feed__kind--speech">sings:</span> &quot;{it.text}&quot;</>;
  if (it.volume === 'radio') return <><span className="feed__kind feed__kind--speech">says on the radio:</span> &quot;{it.text}&quot;</>;
  return <><span className="feed__kind feed__kind--speech">{VOLUME_WORD[it.volume ?? 'say']}</span> <span className="feed__quote">{it.text}</span></>;
}

/**
 * An action line in plain words (audit P1-4): "Purple looks around: You are standing on grass." The tool's own name rides
 * along as `data-tool` (for tests and tools), never on screen. A name no tool has (a model's own invention) keeps "does".
 */
function ActionText({ text }: { text: string }) {
  const a = actionWords(text);
  if (!a) return <><span className="feed__kind feed__kind--action">does</span> {text}</>;
  return <><span className="feed__kind feed__kind--action" data-tool={a.tool}>{a.verb}:</span> {a.rest}</>;
}

export interface FeedProps {
  items: KeyedFeedItem[]; agents: LiveAgent[]; titled?: boolean;
  /** The run had lines before the feed was kept: an empty feed then means nothing came since the screen opened (Bug check 2026-11-14 F1). */
  missed?: boolean;
  onInspect?: (agentId: LiveAgent['id'], decisionT: number, opener: HTMLElement) => void;
}

/**
 * Whether the feed would draw the same (renderer M7): the same lines, and the same name and colour for each agent. Each
 * live push brings new agent objects (their thoughts, vitals, where they are), which the feed doesn't show, so it isn't
 * drawn again for those, only for a new line or a change it shows.
 */
export function feedPropsEqual(a: FeedProps, b: FeedProps): boolean {
  if (a.items !== b.items || a.titled !== b.titled || a.missed !== b.missed || a.onInspect !== b.onInspect) return false;
  if (a.agents.length !== b.agents.length) return false;
  return a.agents.every((x, i) => x.id === b.agents[i].id && x.name === b.agents[i].name && x.color === b.agents[i].color);
}

/**
 * The newest 200 things that happened, newest first. Inside a tab, the tab is its title. A line from a decision (a
 * thought, a skipped turn, or an action it made; Ruling IE) has an Inspect button (Task 8.0a) that opens that very
 * decision: `onInspect` gets the agent, the decision's own time and what to give focus back to.
 *
 * The feed is one tab stop (Ruling IJ): its lines take focus in turn (a roving tabindex), the up and down arrows move
 * between them (Home and End to either end), and Enter on a decision's line inspects it. The Inspect buttons stay out of
 * the tab order but keep their names, for the pointer and for a screen reader's own list of buttons. A new line coming in
 * never moves the stop: it stays on its line while that line is in the feed, and is the newest line otherwise.
 */
function FeedList({ items, agents, titled = true, missed = false, onInspect }: FeedProps) {
  const byId = new Map(agents.map((a) => [a.id, a]));
  const nameOf = (id: string): string => byId.get(id as LiveAgent['id'])?.name ?? id;
  const [active, setActive] = useState<number | null>(null);
  const lineRefs = useRef(new Map<number, HTMLLIElement>());
  const helpId = useId();
  const titleId = useId();
  const stop = items.some((it) => it.key === active) ? active : items[0]?.key ?? null;
  const inspectable = (it: KeyedFeedItem): LiveAgent | undefined =>
    onInspect && it.agentId && it.decisionT !== undefined ? byId.get(it.agentId) : undefined;

  const onLineKey = (e: KeyboardEvent<HTMLLIElement>, i: number, it: KeyedFeedItem): void => {
    if (e.key === 'Enter') {
      const a = inspectable(it);
      if (e.target !== e.currentTarget || !a) return;           // Enter on the Inspect button is the button's own click
      e.preventDefault();
      onInspect!(a.id, it.decisionT!, e.currentTarget);
      return;
    }
    const next = rovingIndex(e.key, i, items.length, 'column');
    if (next < 0) return;
    e.preventDefault();
    setActive(items[next].key);
    lineRefs.current.get(items[next].key)?.focus();
  };

  return (
    // Named as it is titled (Task 8.5 fix round 1): by its own heading, or, inside the tab that titles it, in the same words.
    <section className="feed" data-testid="feed" aria-labelledby={titled ? titleId : undefined} aria-label={titled ? undefined : 'Observation log'}>
      {titled && <h3 className="feed__title" id={titleId}>Observation log</h3>}
      {items.length === 0 ? (
        <p className="muted feed__empty">
          {missed ? 'Nothing new since you opened this screen. The report has everything so far.' : 'Nothing yet. The first thoughts show up here.'}
        </p>
      ) : (
        <>
          <p id={helpId} className="sr-only">
            Newest first. The up and down arrows move between lines{onInspect ? '; Enter on a decision’s line inspects it' : ''}.
          </p>
          <ul className="feed__list" aria-describedby={helpId}>
            {items.map((it, i) => {
              const a = it.agentId ? byId.get(it.agentId) : undefined;
              const word = KIND[it.kind];
              const target = inspectable(it);
              return (
                <li
                  key={it.key} ref={(el) => { if (el) lineRefs.current.set(it.key, el); else lineRefs.current.delete(it.key); }}
                  className={`feed__item${MARK[it.kind] ?? ''}`} data-kind={it.kind} tabIndex={it.key === stop ? 0 : -1}
                  aria-keyshortcuts={target ? 'Enter' : undefined}
                  onFocus={() => setActive(it.key)} onKeyDown={(e) => onLineKey(e, i, it)}
                >
                  <span className="feed__time">{hoursMinutes(it.t)}</span>
                  <span className="feed__text">
                    {a && <><span className={`agent-dot agent-dot--${a.color}`} aria-hidden="true" /> <strong>{a.name}</strong> </>}
                    {it.kind === 'speech' ? <SpeechText it={it} nameOf={nameOf} /> : it.kind === 'action' ? <ActionText text={it.text} /> : (
                      // A thought is the agent's own words, quoted (Task 8.5), as speech is.
                      <>{word && <><span className={`feed__kind feed__kind--${it.kind}`}>{word}</span> </>}{it.kind === 'thought' ? <span className="feed__quote">{it.text}</span> : it.text}</>
                    )}
                  </span>
                  {target && (
                    <button
                      type="button" className="feed__inspect" tabIndex={-1}
                      aria-label={`Inspect ${target.name}’s decision at ${formatSpanExact(it.decisionT!)}`}
                      onClick={(e) => onInspect!(target.id, it.decisionT!, e.currentTarget)}
                    >
                      Inspect
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}
    </section>
  );
}

export const Feed = memo(FeedList, feedPropsEqual);
