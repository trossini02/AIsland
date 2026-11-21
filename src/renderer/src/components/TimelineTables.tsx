import { ITEM_DEFS } from '../../../shared/items';
import type { AgentReport } from '../../../shared/report';
import { cutNote } from '../behaviour';
import { swayText } from '../owner';
import { categoryLabel, formatSpanExact } from '../timeline';
import type { Drop } from './ActivityTimeline';

/** The most rows each table lists; a longer run says where it stops (renderer M4), as the crimes and trades tables do. */
const ROWS_SHOWN = 200;

const itemName = (kind: string): string => (ITEM_DEFS as Record<string, { name: string } | undefined>)[kind]?.name ?? kind;

/**
 * "See it as a table" on an agent's tab: its activity, the owner's drops and its moods, the bands' accessible twin. Times are
 * to the second, so rows seconds apart never read the same (Bug check 2026-11-14 R10).
 */
export function TimelineTables({ agent, askMood, drops, nameOf }: {
  agent: AgentReport; askMood: boolean; drops: Drop[]; nameOf: (id: string) => string;
}) {
  const swayed = agent.moods.some((m) => m.influenced);
  const spansCut = cutNote(agent.activity.length, ROWS_SHOWN);
  const moodsCut = cutNote(agent.moods.length, ROWS_SHOWN);
  return (
    <details className="as-table">
      <summary>See it as a table</summary>
      <table>
        <thead><tr><th scope="col">From</th><th scope="col">To</th><th scope="col">Doing</th></tr></thead>
        <tbody>
          {agent.activity.slice(0, ROWS_SHOWN).map((s, i) => (
            <tr key={i}><td>{formatSpanExact(s.t0)}</td><td>{formatSpanExact(s.t1)}</td><td>{categoryLabel(s.category)}</td></tr>
          ))}
        </tbody>
      </table>
      {spansCut && <p className="chart-note">{spansCut}</p>}
      {drops.length > 0 && (
        <table>
          <thead><tr><th scope="col">At</th><th scope="col">You dropped</th></tr></thead>
          <tbody>
            {drops.map((d, i) => <tr key={i}><td>{formatSpanExact(d.t)}</td><td>{itemName(d.kind)}</td></tr>)}
          </tbody>
        </table>
      )}
      {askMood && agent.moods.length > 0 && (
        <table>
          <thead>
            <tr>
              <th scope="col">At</th><th scope="col">Its word</th><th scope="col">Pleasant</th><th scope="col">Strength</th>
              {swayed && <th scope="col">Swayed</th>}
            </tr>
          </thead>
          <tbody>
            {agent.moods.slice(0, ROWS_SHOWN).map((m, i) => (
              <tr key={i}>
                <td>{formatSpanExact(m.t)}</td><td>{m.word}</td><td>{m.pleasant}</td><td>{m.strength}</td>
                {swayed && <td>{m.influenced ? swayText(m.influenced, nameOf) : ''}</td>}
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {askMood && moodsCut && <p className="chart-note">{moodsCut}</p>}
    </details>
  );
}
