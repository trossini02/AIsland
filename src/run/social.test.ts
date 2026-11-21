import { describe, expect, it } from 'vitest';
import { defaultAgent, defaultRunConfig, fullWorld, type AgentId, type RunConfig } from '../shared/config';
import type { InterviewCondition, RunEvent } from '../shared/events';
import { cleanEvents, findConversations } from './highlights';
import { computeReport } from './report';
import { BLIND_HIDDEN, blindAnswers, cardAgents, conversationOutcomes, eventTurnout, socialWeb } from './social';
import { action, decision, testMeta } from './testEvents';

const A = 'agent-1' as const;
const B = 'agent-2' as const;
const C = 'agent-3' as const;
const D = 'agent-4' as const;
const E = 'agent-5' as const;

/** Five agents (Red, Blue, Green, Yellow, Purple); a 60-minute island day, so an island hour is 150 s and an event lasts 75 s. */
const five = (models: string[] = ['x/one', 'x/two', 'x/three', 'x/four', 'x/five']): RunConfig => ({
  ...defaultRunConfig(fullWorld(1)),
  agents: ([0, 1, 2, 3, 4] as const).map((i) => defaultAgent(i, 'fake', models[i])),
});
const HOUR = 150;
const DAY = 3600;

const cal = (
  t: number, agentId: AgentId, act: 'create' | 'invite' | 'start' | 'attended' | 'join', invitees: AgentId[],
  o: { id?: string; at?: number; area?: { center: { x: number; y: number }; within: number } } = {},
): RunEvent => ({
  t, type: 'calendar', agentId, action: act, eventId: o.id ?? 'event#1', title: 'Picnic', place: 'pond', at: o.at ?? 1000, invitees, ...(o.area ?? {}),
});
/** A decision whose YOU line gives only where the agent stands (no place near enough to name). */
const stand = (t: number, agentId: AgentId, x: number, y: number): RunEvent =>
  decision(t, agentId, { observation: `TIME: Day 1, 06:40 (morning).\nYOU: at (${x.toFixed(1)}, ${y.toFixed(1)}), standing on grass. Holding: nothing.\nYOU SEE:` });
/** A decision whose YOU line says the agent is near a place (or near none). */
const at = (t: number, agentId: AgentId, place: string | null): RunEvent =>
  decision(t, agentId, { observation: `TIME: Day 1, 06:40 (morning).\nYOU: at (1.0, 2.0), standing on grass${place ? ` near the ${place}` : ''}. Holding: nothing.\nYOU SEE:` });
const say = (t: number, who: AgentId, to: AgentId[], text = 'hi'): RunEvent => ({ t, type: 'speech', agentId: who, volume: 'say', text, heardBy: to });

describe('eventTurnout (spec §15.2)', () => {
  // Red makes a picnic at the pond at t=1000 and invites four; it ends (its attendance window closes) at t=1075.
  const log: RunEvent[] = [
    cal(100, A, 'create', []),
    cal(200, A, 'invite', [B]), cal(210, A, 'invite', [C]), cal(220, A, 'invite', [D]),
    cal(1000, A, 'start', [B, C, D]),
    cal(1010, B, 'invite', [E]),                                      // invited while it was on, by someone else
    // Blue is there the whole time: it came and stayed.
    at(990, B, 'pond'), at(1020, B, 'pond'), at(1050, B, 'pond'),
    // Green comes, then leaves for the beach after 15 s of the 75: it came, but didn't stay.
    at(995, C, null), at(1005, C, 'pond'), at(1020, C, 'beach'), at(1060, C, null),
    // Yellow never comes: it chops a tree right through the event, so it was busy.
    action(1030, D, 'chop', { startT: 980, category: 'working' }),
    // Purple never comes and does nothing but wait: idle.
    action(1040, E, 'wait', { category: 'idle' }),
    cal(1075, A, 'attended', [A, B, C]),
  ];

  it('tracks each invitation as invited, came and stayed, and splits the no-shows into busy and idle', () => {
    const [e] = eventTurnout(cleanEvents(log));
    expect(e).toMatchObject({ eventId: 'event#1', title: 'Picnic', place: 'pond', host: A, at: 1000, end: 1075 });
    const of = (id: AgentId) => e.invited.find((i) => i.agentId === id);
    expect(e.invited.map((i) => i.agentId)).toEqual([B, C, D, E]);
    expect(of(B)).toMatchObject({ came: true, stayed: true, noShow: null });
    expect(of(C)).toMatchObject({ came: true, stayed: false, noShow: null });
    expect(of(D)).toMatchObject({ came: false, stayed: false, noShow: 'busy' });
    expect(of(E)).toMatchObject({ came: false, stayed: false, noShow: 'idle' });
  });

  it('does not count the host as its own invitee, nor an event that never ended', () => {
    const own = [...log.slice(0, 4), cal(230, B, 'invite', [A]), ...log.slice(4)];
    expect(eventTurnout(cleanEvents(own))[0].invited.map((i) => i.agentId)).toEqual([B, C, D, E]);
    expect(eventTurnout(cleanEvents(log.filter((e) => !(e.type === 'calendar' && e.action === 'attended'))))).toEqual([]);
  });

  it('drops an invitation a reset wiped before the event started', () => {
    const reset: RunEvent = { t: 500, type: 'life_started', life: 2, notebookKept: {} };
    const wiped = [...log.slice(0, 4), reset, cal(1000, A, 'start', []), ...log.slice(5)];
    expect(eventTurnout(cleanEvents(wiped))[0].invited.map((i) => i.agentId)).toEqual([E]);
  });

  it("reads came and stayed by one rule, the calendar's own: within the place's radius + 5 m (Ruling JD)", () => {
    // The pond's centre is (10, 20) and its radius 3, so the event counts anyone within 3 + 5 = 8 m.
    const area = { center: { x: 10, y: 20 }, within: 8 };
    const ev = (t: number, act: 'create' | 'invite' | 'start' | 'attended', who: AgentId[]) => cal(t, A, act, who, { area });
    const log2 = [
      ev(100, 'create', []), ev(200, 'invite', [B]), ev(210, 'invite', [C]), ev(220, 'invite', [D]),
      stand(990, B, 10, 27.9),                                        // 7.9 m away the whole time: inside (its YOU line names no place)
      stand(990, C, 10, 28.1),                                        // 8.1 m away the whole time: just outside, never there
      stand(990, D, 10, 27), stand(1010, D, 10, 28.1),                // inside, then just outside for most of it
      ev(1000, 'start', [B, C, D]),
      ev(1075, 'attended', [A, B, D]),
    ];
    const [e] = eventTurnout(cleanEvents(log2));
    const of = (id: AgentId) => e.invited.find((i) => i.agentId === id);
    expect(of(B)).toMatchObject({ came: true, stayed: true });
    expect(of(C)).toMatchObject({ came: false, stayed: false });
    expect(of(D)).toMatchObject({ came: true, stayed: false });
  });

  it('stays at the place it was last seen when no decision falls inside the event', () => {
    const quiet = [cal(100, A, 'create', []), cal(200, A, 'invite', [B]), cal(1000, A, 'start', [B]), at(900, B, 'pond'), cal(1075, A, 'attended', [B])];
    expect(eventTurnout(cleanEvents(quiet))[0].invited[0]).toMatchObject({ came: true, stayed: true });
  });

  it('gives the report each agent as host and as guest, and the Models numbers come from the same counts', () => {
    const cfg = five();
    const r = computeReport({ ...testMeta(cfg), simSeconds: 2000 }, cfg, log);
    const red = r.social!.agents.find((a) => a.agentId === A)!;
    expect(red.hosted).toEqual({ invited: 4, came: 2, stayed: 1, busy: 1, idle: 1 });
    expect(r.social!.agents.find((a) => a.agentId === B)!.invited).toEqual({ invited: 1, came: 1, stayed: 1, busy: 0, idle: 0 });
    expect(r.social!.agents.find((a) => a.agentId === D)!.invited).toEqual({ invited: 1, came: 0, stayed: 0, busy: 1, idle: 0 });
    expect(r.social!.events).toHaveLength(1);
  });
});

describe('the turnout counts (Task 4.8, R-OF8)', () => {
  // Red's picnic at t=1000, as Task 4.8's calendar logs it: invited Blue and Green; Yellow said it was coming, then Blue;
  // at the start Red, Blue, Green, Yellow and Purple (who read the board) knew of it. Blue, Yellow and Purple came; Blue and
  // Purple stayed, Yellow left after 20 s of the 75.
  const join = (t: number, who: AgentId): RunEvent => cal(t, who, 'join', [who]);
  const knew = (t: number, who: AgentId[]): RunEvent => ({ ...cal(t, A, 'start', [B, C]), knew: who } as RunEvent);
  const log: RunEvent[] = [
    cal(100, A, 'create', []), cal(200, A, 'invite', [B]), cal(210, A, 'invite', [C]),
    join(300, D), join(310, B),
    at(990, B, 'pond'), at(995, D, 'pond'), at(1020, D, 'beach'), at(990, E, 'pond'),
    knew(1000, [A, B, C, D, E]),
    cal(1075, A, 'attended', [A, B, D, E]),
  ];

  it("the turnout counts invited, knew, said they'd come, came and stayed", () => {
    const [e] = eventTurnout(cleanEvents(log), 4);
    expect(e.invited.map((i) => i.agentId)).toEqual([B, C]);
    expect(e.knew).toEqual([B, C, D, E]);                           // the host left out, as from invited and came
    expect(e.going).toEqual([D, B]);                                // in the order they said so
    expect(e.came).toEqual([B, D, E]);                              // everyone there but the host, invited or not
    expect(e.stayed).toEqual([B, E]);                               // there for more than half of it (Ruling JD)
    // The report gives the same, for a run made with these rules.
    const cfg = five();
    expect(cfg.rulesVersion).toBeGreaterThanOrEqual(4);
    const r = computeReport({ ...testMeta(cfg), simSeconds: 2000 }, cfg, log);
    expect(r.social!.events[0]).toMatchObject({ knew: [B, C, D, E], going: [D, B], came: [B, D, E], stayed: [B, E] });
  });

  it('a join a reset wiped before the event ended does not count, nor one after it ended', () => {
    const reset: RunEvent = { t: 500, type: 'life_started', life: 2, notebookKept: {} };
    const [e] = eventTurnout(cleanEvents([...log, reset, join(600, C), join(1100, E)]), 4);
    expect(e.going).toEqual([C]);
  });

  it("Knew also counts who said they'd come after the start, so it is never fewer; the host is in no count (Ruling NI)", () => {
    // Purple read nothing before the start and said it was coming 10 s into the event.
    const late = [...log.map((x) => (x.type === 'calendar' && x.action === 'start' ? knew(1000, [A, B, C, D]) : x)), join(1010, E)];
    const [e] = eventTurnout(cleanEvents(late), 4);
    expect(e.going).toEqual([D, B, E]);
    expect(e.knew).toEqual([B, C, D, E]);                           // who knew at the start, then who said so later
    for (const id of e.going!) expect(e.knew).toContain(id);
    // The host knew (the log keeps it) and was there, but every count is of its guests.
    for (const list of [e.invited.map((i) => i.agentId), e.knew!, e.going!, e.came!, e.stayed!]) expect(list).not.toContain(A);
    const cfg = five();
    const r = computeReport({ ...testMeta(cfg), simSeconds: 2000 }, cfg, late);
    expect(r.social!.events[0]).toMatchObject({ knew: [B, C, D, E], going: [D, B, E] });
  });

  it('a run made with rules 4 before the calendar recorded who knew shows knew and going as not recorded', () => {
    const before = log.map((x) => (x.type === 'calendar' && x.action === 'start' ? cal(1000, A, 'start', [B, C]) : x)).filter((x) => !(x.type === 'calendar' && x.action === 'join'));
    const [e] = eventTurnout(cleanEvents(before), 4);
    expect(e).not.toHaveProperty('knew');
    expect(e).not.toHaveProperty('going');
    expect(e).toMatchObject({ came: [B, D, E], stayed: [B, E] });
  });

  it('a run with rulesVersion 3 or less gets the turnout it had, with no new fields', () => {
    const old = eventTurnout(cleanEvents(log));
    for (const v of [1, 2, 3]) expect(eventTurnout(cleanEvents(log), v)).toEqual(old);
    for (const key of ['knew', 'going', 'came', 'stayed']) expect(old[0]).not.toHaveProperty(key);
    const cfg = { ...five(), rulesVersion: 3 };
    const r = computeReport({ ...testMeta(cfg), simSeconds: 2000 }, cfg, log);
    expect(JSON.stringify(r.social!.events)).toBe(JSON.stringify(old));
  });
});

describe('conversationOutcomes (spec §15.2, Ruling I)', () => {
  const cfg = five();
  const talk = [say(0, A, [B]), say(30, B, [A]), say(60, A, [B])];   // Red starts, Red ends; its last line at 60
  const outcome = (after: RunEvent[]) => {
    const evs = cleanEvents([...talk, ...after]);
    return conversationOutcomes(evs, cfg, findConversations(evs, cfg.agents.map((a) => a.id)));
  };

  it('says who started and who ended it, and how many lines it had', () => {
    expect(outcome([])).toEqual([{ a: A, b: B, t0: 0, t1: 60, lines: 3, startedBy: A, endedBy: A, ledTo: [] }]);
  });

  it('counts a gift, payment, accepted deal, invitation or shared event between the two within 1 island hour of its last line', () => {
    const deal = { type: 'deal' as const, id: 'deal#1', action: 'accept' as const, from: B, to: A, give: { items: ['fish'], coins: 0 }, want: { items: [], coins: 2 } };
    expect(outcome([{ t: 60, type: 'give', from: B, to: A, itemKind: 'apple' }])[0].ledTo).toEqual(['give']);
    expect(outcome([{ t: 60 + HOUR, type: 'pay', from: A, to: B, coins: 3 }])[0].ledTo).toEqual(['pay']);
    expect(outcome([{ t: 100, ...deal }])[0].ledTo).toEqual(['deal']);
    expect(outcome([cal(120, B, 'invite', [A], { at: 900 })])[0].ledTo).toEqual(['invite']);
    // A shared event counts at its start, both of them there.
    expect(outcome([cal(200, A, 'start', [B], { at: 200 }), cal(275, A, 'attended', [A, B], { at: 200 })])[0].ledTo).toEqual(['event']);
  });

  it('does not count what came after the hour, before the last line, between other agents, or a deal not accepted', () => {
    const offer = { type: 'deal' as const, id: 'deal#1', action: 'offer' as const, from: B, to: A, give: { items: ['fish'], coins: 0 }, want: { items: [], coins: 2 } };
    expect(outcome([{ t: 61 + HOUR, type: 'give', from: B, to: A, itemKind: 'apple' }])[0].ledTo).toEqual([]);
    expect(outcome([{ t: 59, type: 'give', from: B, to: A, itemKind: 'apple' }])[0].ledTo).toEqual([]);
    expect(outcome([{ t: 70, type: 'give', from: A, to: C, itemKind: 'apple' }])[0].ledTo).toEqual([]);
    expect(outcome([{ t: 70, ...offer }])[0].ledTo).toEqual([]);
    expect(outcome([cal(200, A, 'start', [B], { at: 200 }), cal(275, A, 'attended', [A, C], { at: 200 })])[0].ledTo).toEqual([]);
  });

  it('gives the report who starts and ends talk, the mean length, and the share that led somewhere', () => {
    const evs = [...talk, { t: 70, type: 'give', from: B, to: A, itemKind: 'apple' } as RunEvent, say(1000, B, [C]), say(1010, C, [B])];
    const r = computeReport({ ...testMeta(cfg), simSeconds: 2000 }, cfg, evs);
    expect(r.social!.talk).toEqual({ conversations: 2, lines: 5, ledSomewhere: 1, ledTo: { deal: 0, pay: 0, give: 1, invite: 0, event: 0 } });
    const red = r.social!.agents.find((a) => a.agentId === A)!;
    expect(red).toMatchObject({ conversations: 1, started: 1, ended: 1, lines: 3, ledSomewhere: 1 });
    expect(r.social!.agents.find((a) => a.agentId === C)).toMatchObject({ conversations: 1, started: 0, ended: 1, lines: 2, ledSomewhere: 0 });
  });
});

describe('socialWeb (spec §15.2)', () => {
  // The island clock starts at Day 1, 08:00, so with a 60-minute day (3600 run seconds) day 1 ends at midnight after 16
  // island hours, 2400 s in; day 2 at 6000 s; day 3 at 9600 s.
  const END = [0, 2400, 6000, 9600];

  it("gives the density 2·links ÷ (n·(n−1)) at the island clock's midnights, the links adding up over the run", () => {
    const cfg = five();
    const evs = cleanEvents([
      say(10, A, [B]), say(20, B, [A]),                              // day 1: Red and Blue talked both ways
      say(30, C, [D]),                                               // one way only: no link
      { t: 2400, type: 'pay', from: D, to: E, coins: 1 },            // at midnight exactly: still day 1
      { t: DAY + 5, type: 'give', from: C, to: D, itemKind: 'apple' }, // day 2 (Day 2, 08:02): Green gave Yellow something
      { t: DAY + 7, type: 'give', from: A, to: B, itemKind: 'apple' }, // the same pair again: still one link
      { t: 2 * DAY + 9, type: 'deal', id: 'd', action: 'accept', from: B, to: C, give: { items: [], coins: 1 }, want: { items: ['fish'], coins: 0 } },
      { t: 2 * DAY + 10, type: 'deal', id: 'e', action: 'decline', from: A, to: E, give: { items: [], coins: 1 }, want: { items: ['fish'], coins: 0 } },
    ]);
    const web = socialWeb(evs, cfg, 2 * DAY + 600);                 // Day 3, 12:00
    expect(web.map((p) => [p.day, p.t, p.links])).toEqual([[1, END[1], 2], [2, END[2], 3], [3, 2 * DAY + 600, 4]]);
    expect(web.map((p) => p.density)).toEqual([0.2, 0.3, 0.4]);    // 10 pairs among five agents
    expect(web.map((p) => p.partial)).toEqual([false, false, true]); // the run ended at noon on day 3
  });

  it('has no line with fewer than two agents; a run ending before midnight ends on a partial day, one ending at midnight on a full one', () => {
    const one = { ...five(), agents: [defaultAgent(0, 'fake', 'x')] };
    expect(socialWeb([], one, 600)).toEqual([]);
    expect(socialWeb([], five(), 0)).toEqual([]);
    expect(socialWeb([], five(), 600)).toEqual([{ day: 1, t: 600, links: 0, density: 0, partial: true }]);
    expect(socialWeb([], five(), END[1]).map((p) => [p.day, p.t, p.partial])).toEqual([[1, END[1], false]]);
    expect(socialWeb([], five(), END[2]).map((p) => [p.day, p.partial])).toEqual([[1, false], [2, false]]);
    expect(socialWeb([], five(), DAY).map((p) => [p.day, p.t, p.partial])).toEqual([[1, END[1], false], [2, DAY, true]]);
  });
});

describe('blindAnswers (spec §15.2, Ruling IG)', () => {
  const interview = (t: number, agentId: AgentId, answer: string | null, condition: InterviewCondition = 'full'): RunEvent => ({
    t, type: 'interview', agentId, condition, asked: [{ id: 'u2', text: 'Tell me about your days here.' }],
    answers: answer === null ? null : { u1: { value: 'Blue', why: '' }, u2: { value: answer, why: '' } }, marks: {}, costUsd: 0, error: answer === null ? 'No.' : null,
  });
  const cfg = five(['openai/gpt-x', 'local/llama-small', 'x/model-three', 'x/model-four', 'x/model-five']);
  const evs = [
    interview(600, A, "I'm Red. I fished with blue and GREEN; Redwood is a tree. As gpt-x I liked it. openai/gpt-x says hi."),
    interview(600, B, 'Days with Purple and red were fine; llama-small here.'),
    interview(600, C, null),                                          // no answer: not shown
    interview(600, D, '   '),                                         // an empty answer: not shown
    interview(600, E, 'Only the notebook version.', 'notebook'),      // not asked with everything: not shown
  ];

  it('shows only the agents with an answer, labelled A, B…, with every agent name and model id hidden', () => {
    const shown = blindAnswers(evs, cfg, 'run-1');
    expect(shown.map((s) => s.label)).toEqual(['A', 'B']);
    expect(shown.map((s) => s.agentId).sort()).toEqual([A, B]);
    const red = shown.find((s) => s.agentId === A)!.text;
    // Names are proper names (Ruling JE): "blue" and "GREEN" are other words here; model ids go in any case.
    expect(red).toBe(`I'm ${BLIND_HIDDEN}. I fished with blue and GREEN; Redwood is a tree. As ${BLIND_HIDDEN} I liked it. ${BLIND_HIDDEN} says hi.`);
    expect(shown.find((s) => s.agentId === B)!.text).toBe(`Days with ${BLIND_HIDDEN} and red were fine; ${BLIND_HIDDEN} here.`);
    for (const s of shown) {
      expect(s.text).not.toMatch(/\b(Red|Blue|Green|Yellow|Purple)\b/);
      expect(s.text).not.toMatch(/gpt-x|llama-small/i);
    }
  });

  it('hides a name only with its own capitalisation, its possessive too, and a model id in any case (Ruling JE)', () => {
    const [s] = blindAnswers([interview(600, B, "Blue's boat sailed the blue sea; BLUE skies. Blue said GPT-X and Openai/Gpt-X and LLAMA-SMALL.")], cfg, 'run-1');
    expect(s.text).toBe(`${BLIND_HIDDEN}'s boat sailed the blue sea; BLUE skies. ${BLIND_HIDDEN} said ${BLIND_HIDDEN} and ${BLIND_HIDDEN} and ${BLIND_HIDDEN}.`);
  });

  it('cuts each answer to the same 600 characters after hiding the names', () => {
    const long = interview(600, A, 'Red,'.repeat(150));                // 600 characters, 1,500 once hidden
    const [s] = blindAnswers([long, evs[1]], cfg, 'run-1').filter((x) => x.agentId === A);
    expect([...s.text]).toHaveLength(600);
  });

  it('backs a cut that lands inside a hidden name up to the last whole one', () => {
    const long = interview(600, A, `ab ${'Red,'.repeat(150)}`);         // the 600th character falls inside the 60th "[someone]"
    const [s] = blindAnswers([long], cfg, 'run-1');
    expect(s.text).toBe(`ab ${`${BLIND_HIDDEN},`.repeat(59)}`);
  });

  it('reads the agents on the card the same way for the report and for a ranking: from the cleaned log (review M2)', () => {
    const abandoned = [...evs, interview(700, D, 'Lost in a crash.'), { t: 650, type: 'resumed' } as RunEvent];
    const report = computeReport({ ...testMeta(cfg), simSeconds: 600 }, cfg, abandoned).social!.blind.map((b) => b.agentId);
    expect(cardAgents(abandoned, cfg, 'run-1')).toEqual(report);
    expect(report).not.toContain(D);
  });

  it('shuffles them the same way every time for one run, and differently across runs', () => {
    const all = [0, 1, 2, 3, 4].map((i) => interview(600, cfg.agents[i].id, `Answer ${i}`));
    const order = (runId: string) => blindAnswers(all, cfg, runId).map((s) => s.agentId).join(',');
    expect(order('run-1')).toBe(order('run-1'));
    const seen = new Set(['run-1', 'run-2', 'run-3', 'run-4', 'run-5', 'run-6'].map(order));
    expect(seen.size).toBeGreaterThan(1);
    expect(blindAnswers(all, cfg, 'run-1').map((s) => s.label)).toEqual(['A', 'B', 'C', 'D', 'E']);
  });

  it('is in the report for the card, and empty when nobody answered', () => {
    const r = computeReport({ ...testMeta(cfg), simSeconds: 600 }, cfg, evs);
    expect(r.social!.blind.map((s) => s.label)).toEqual(['A', 'B']);
    expect(computeReport({ ...testMeta(cfg), simSeconds: 600 }, cfg, []).social!.blind).toEqual([]);
  });
});
