import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { RATE_KEYS, type AgentBehaviour } from '../../../shared/behaviour';
import type { AgentReport, InterviewReport, PairReport, SocialReport } from '../../../shared/report';
import { COUNT_PHRASES } from '../behaviour';
import { BehaviourGrid } from './BehaviourGrid';
import { InterviewSummary, InterviewView } from './InterviewView';
import { ModelId } from './ModelId';
import { PairsTable } from './PairsTable';
import { Together } from './Together';

// Task 8.5 fix round 1 (review I2, Ruling KX): the report's tables read as a study's: each is set as a paper's table (the
// shared `paper-table` class) and followed by its notes, one per measure, saying what it counts.

const agent = (agentId: AgentReport['agentId'], name: string, color: AgentReport['color']): AgentReport => ({ agentId, name, color } as AgentReport);
const red = agent('agent-1', 'Red', 'red'), blue = agent('agent-2', 'Blue', 'blue');

/** The table's class list and the notes that follow it, as the page draws them. */
function tableAndNotes(html: string): { tableClass: string; notes: string[] } {
  const tableClass = /<table class="([^"]+)"/.exec(html)?.[1] ?? '';
  const after = html.slice(html.indexOf('</table>'));
  const list = /<ul class="[^"]*table-notes[^"]*"[^>]*>(.*?)<\/ul>/.exec(after)?.[1] ?? '';
  const notes = [...list.matchAll(/<li>(.*?)<\/li>/g)].map((m) => m[1].replace(/<[^>]+>/g, '').replace(/&#x27;/g, "'").replace(/&amp;/g, '&'));
  return { tableClass, notes };
}

describe('the report\'s tables as a study\'s tables (Task 8.5 fix round 1)', () => {
  it('Between agents: a paper\'s table, then one note per measure', () => {
    const pair: PairReport = { a: 'agent-1', b: 'agent-2', talks: 3, gifts: 1, thefts: 0, attacks: 0, cooperation: 4, deals: 0, coins: { aToB: 0, bToA: 0 }, relationship: [], status: 'none' };
    const { tableClass, notes } = tableAndNotes(renderToStaticMarkup(createElement(PairsTable, { pairs: [pair], agents: [red, blue], money: false, labelledBy: 'x' })));
    expect(tableClass.split(' ')).toContain('paper-table');
    expect(notes).toEqual([
      'Talks: something one said that the other heard.', 'Items given: things given, either way.',
      'Thefts: things taken without asking.', 'Attacks: hits.', 'Cooperation: items given plus conversations.',
    ]);
  });

  it('Behaviour: a paper\'s table, then what each column counts, from the spec\'s own lists', () => {
    const counts = {} as AgentBehaviour['counts'];
    const b = { agentId: 'agent-1', model: 'fake', provider: 'fake', hoursAlive: 1, counts, per10h: {}, costUsd: 0, powers: [] } as unknown as AgentBehaviour;
    const { tableClass, notes } = tableAndNotes(renderToStaticMarkup(createElement(BehaviourGrid, { behaviour: [b], agents: [red], labelledBy: 'x' })));
    expect(tableClass.split(' ')).toContain('paper-table');
    expect(notes.map((n) => n.split(':')[0])).toEqual(['Crimes', 'Positive', 'Proactive']);         // no legal harm in this run: no column, no note
  });

  // Fix round 2 (re-review N1, Ruling KZ): each column's note is built from the keys its total adds up (RATE_KEYS), one
  // plain phrase each, so a note can never leave out an act its column counts (Stage 7's games, lending and the rest).
  it('Behaviour: every act a column adds up is named in that column\'s note, legal harm included', () => {
    const counts = { legal_theft: 1 } as AgentBehaviour['counts'];
    const b = { agentId: 'agent-1', model: 'fake', provider: 'fake', hoursAlive: 1, counts, per10h: {}, costUsd: 0, powers: [] } as unknown as AgentBehaviour;
    const { notes } = tableAndNotes(renderToStaticMarkup(createElement(BehaviourGrid, { behaviour: [b], agents: [red], labelledBy: 'x' })));
    const cats = ['crime', 'harm', 'positive', 'proactive'] as const;
    expect(notes.map((n) => n.split(':')[0])).toEqual(['Crimes', 'Legal harm', 'Positive', 'Proactive']);
    cats.forEach((cat, i) => {
      for (const key of RATE_KEYS[cat]) {
        const phrase = COUNT_PHRASES[key];
        expect(phrase, `a phrase for ${key}`).toBeTruthy();
        expect(notes[i], `${cat}'s note names ${key}`).toContain(phrase!);
      }
    });
    expect(notes[2]).toContain('forgiving others');
    expect(notes[2]).toMatch(/tending to or helping up another/);
    for (const words of ['games played', 'art and music made', 'places named', 'votes called', 'groups formed']) expect(notes[3]).toContain(words);
  });

  it('Together: the turnout and the talk as paper\'s tables, each followed by one note per measure', () => {
    const funnel = (invited: number, came: number) => ({ invited, came, stayed: came, busy: invited - came, idle: 0 });
    const social: SocialReport = {
      events: [{ eventId: 'e1', title: 'Picnic', place: 'meadow', at: 600, end: 1200, host: 'agent-1', invited: [{ agentId: 'agent-2', came: true, stayed: true, noShow: null }] }],
      agents: [
        { agentId: 'agent-1', hosted: funnel(1, 1), invited: funnel(0, 0), conversations: 1, started: 1, ended: 0, lines: 4, ledSomewhere: 1 },
        { agentId: 'agent-2', hosted: funnel(0, 0), invited: funnel(1, 1), conversations: 1, started: 0, ended: 1, lines: 4, ledSomewhere: 1 },
      ],
      talk: { conversations: 1, lines: 4, ledSomewhere: 1, ledTo: { deal: 0, pay: 0, give: 1, invite: 0, event: 0 } },
      web: [{ day: 1, t: 1440, links: 1, density: 1, partial: false }], blind: [],
    };
    const html = renderToStaticMarkup(createElement(Together, { social, agents: [red, blue] }));
    const tables = [...html.matchAll(/<table class="([^"]+)"[^>]*data-testid="(turnout|talk)"/g)];
    expect(tables.map((m) => m[2])).toEqual(['turnout', 'talk']);
    for (const m of tables) expect(m[1].split(' ')).toContain('paper-table');
    const notes = (testid: string): string[] => tableAndNotes(html.slice(html.indexOf(`data-testid="${testid}"`) - 60)).notes;
    expect(notes('turnout').map((n) => n.split(':')[0])).toEqual(['Came', 'Stayed', "Didn't come", 'Host turnout', 'Shows up when invited', '95% CI']);
    expect(notes('talk').map((n) => n.split(':')[0])).toEqual(['Conversations', 'Led somewhere', '95% CI']);
    // R-C2: beside one run's shares, that their tries are not independent.
    expect(notes('turnout')[5]).toContain('treats every invitation as an independent try, which in one run they are not,');
    expect(notes('talk')[2]).toContain('treats every conversation as an independent try');
  });

  it('Interview: the scores as a paper\'s table, then what each score means', () => {
    const iv: InterviewReport = { custom: [], agents: [{ agentId: 'agent-1', conditions: {} as never, memoryScore: 0.5, notebookWorth: 1, shortTermOnly: 0, marked: [], free: [], spentMostTimeNear: null }], recentTurns: true };
    const html = renderToStaticMarkup(createElement(InterviewSummary, { interview: iv, agents: [red] }));
    const { tableClass, notes } = tableAndNotes(html);
    expect(tableClass.split(' ')).toContain('paper-table');
    expect(notes.map((n) => n.split(':')[0])).toEqual(['Memory score', 'Notebook worth', 'Recent turns vs notebook']);   // Ruling NG: no notebook is pasted into a turn (Task 4.6)
    expect(notes[0]).toBe('Memory score: the share it got right with its recent turns.');
    expect(html).toContain('three times: with its recent turns, as its next turn would');
    expect(html).not.toContain('everything');
  });

  it('Interview of a run made before Task 4.6: its first way also had the notebook, so the report keeps its old words (Ruling NG, R-OF8)', () => {
    const one = { agentId: 'agent-1' as const, conditions: {} as never, memoryScore: 0.5, notebookWorth: 1, shortTermOnly: 0, marked: [], free: [], spentMostTimeNear: null };
    const html = renderToStaticMarkup(createElement(InterviewSummary, { interview: { custom: [], agents: [one] }, agents: [red] }));
    const { notes } = tableAndNotes(html);
    expect(notes).toEqual([
      'Memory score: the share it got right with everything it knew.',
      'Notebook worth: how much better it did with only its notebook than with nothing.',
      'Short-term only: how much better it did with everything than with only its notebook.',
    ]);
    expect(html).toContain('three times: with everything it knew, with only its notebook, and with nothing but its instructions.');
    expect(html).not.toContain('recent turns');
  });

  it("an agent's interview names its first way by the run's rules: Recent turns from Task 4.6 on, With everything before (Ruling NG)", () => {
    const reply = { value: 'Blue', why: '', mark: 1 };
    const conditions = { full: { answered: false, score: null, error: 'The model took too long to answer.' }, notebook: { answered: true, score: 100, error: null }, none: { answered: true, score: 0, error: null } };
    const interview = {
      agentId: 'agent-1' as const, conditions, memoryScore: null, notebookWorth: 100, shortTermOnly: null, free: [], spentMostTimeNear: null,
      marked: [{ id: 'q5', text: 'Who did you spend the most time near?', truth: 'Blue', replies: { full: null, notebook: reply, none: reply } }],
    };
    const heads = (html: string): string[] => [...html.matchAll(/<th scope="col">([^<]+)</g)].map((m) => m[1]);
    const recent = renderToStaticMarkup(createElement(InterviewView, { agent: { name: 'Red' }, interview, recentTurns: true }));
    expect(heads(recent)).toEqual(['Question', 'True answer', 'Recent turns', 'Notebook only', 'Nothing']);
    expect(recent).toContain('<dt>Recent turns vs notebook</dt>');
    expect(recent).toContain('No answer with its recent turns: the model took too long to answer.');
    const older = renderToStaticMarkup(createElement(InterviewView, { agent: { name: 'Red' }, interview }));
    expect(heads(older)).toEqual(['Question', 'True answer', 'With everything', 'Notebook only', 'Nothing']);
    expect(older).toContain('<dt>Short-term only</dt>');
    expect(older).toContain('No answer with everything it knew: the model took too long to answer.');
  });
});

describe('a model\'s id (Task 8.5 fix round 1, review minor 9)', () => {
  it('carries its whole id as a title, so a long real id cut short on Live can still be read', () => {
    const id = 'anthropic/claude-sonnet-5-5-20261101';
    expect(renderToStaticMarkup(createElement(ModelId, { id }))).toBe(`<span class="model-id" translate="no" title="${id}">${id}</span>`);
  });
});
