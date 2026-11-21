import { describe, expect, it } from 'vitest';
import { toolUsesOf } from '../../run/report';
import { classicWorld, defaultAgent, defaultRunConfig, fullWorld } from '../../shared/config';
import { TOOL_CATALOGUE } from '../../shared/toolCatalogue';
import { People } from '../people';
import { ALL_TOOLS, toolsFor } from './index';
import { makeParty } from './party';

// Task 4.4: note_about, a private one-line note an agent keeps about another, shown beside that one's name under PEOPLE.

/** Red, Blue and Green 30 m or more apart on a flat island, sharing the run's people book. */
function party() {
  const p = makeParty(3);
  const people = new People();
  for (const n of ['Red', 'Blue', 'Green'] as const) p.ctx(n).sys.people = people;
  p.place('Red', 0, 0);
  p.place('Blue', 25, 20);
  p.place('Green', -25, -20);
  const peopleOf = (n: 'Red' | 'Blue' | 'Green') => people.lines(p.world, p.body(n).id);
  const notes = () => p.events.filter((e) => e.type === 'person_note');
  return { p, people, peopleOf, notes };
}

describe('note_about (Task 4.4)', () => {
  it('note_about writes, replaces and clears a note', () => {
    const { p, peopleOf, notes } = party();
    expect(p.call('Red', 'note_about', { agent: 'Blue', text: 'kind; has a pickaxe' }))
      .toEqual({ ok: true, message: 'Your note about Blue now reads: "kind; has a pickaxe".' });
    expect(peopleOf('Red')).toEqual(['Blue: not seen yet. Your note: "kind; has a pickaxe"', 'Green: not seen yet.']);
    expect(p.call('Red', 'note_about', { agent: 'blue', text: 'Said "six"\nat the well' }))
      .toEqual({ ok: true, message: 'Your note about Blue now reads: "Said \'six\' at the well".' });
    expect(peopleOf('Red')[0]).toBe('Blue: not seen yet. Your note: "Said \'six\' at the well"');   // the new one replaces the old
    expect(p.call('Red', 'note_about', { agent: 'Blue', text: '  ' })).toEqual({ ok: true, message: 'You cleared your note about Blue.' });
    expect(peopleOf('Red')[0]).toBe('Blue: not seen yet.');
    p.call('Red', 'note_about', { agent: 'Green', text: 'quiet' });
    expect(p.call('Red', 'note_about', { agent: 'Green', text: '' })).toEqual({ ok: true, message: 'You cleared your note about Green.' });   // fix round 1, minor 3
    expect(peopleOf('Red')[1]).toBe('Green: not seen yet.');
    expect(notes()).toEqual([
      expect.objectContaining({ type: 'person_note', agentId: 'agent-1', about: 'agent-2', text: 'kind; has a pickaxe' }),
      expect.objectContaining({ type: 'person_note', agentId: 'agent-1', about: 'agent-2', text: "Said 'six' at the well" }),
      expect.objectContaining({ type: 'person_note', agentId: 'agent-1', about: 'agent-2', text: '' }),
      expect.objectContaining({ type: 'person_note', agentId: 'agent-1', about: 'agent-3', text: 'quiet' }),
      expect.objectContaining({ type: 'person_note', agentId: 'agent-1', about: 'agent-3', text: '' }),
    ]);
  });

  it("the note is not in Blue's PEOPLE", () => {
    const { p, peopleOf } = party();
    p.call('Red', 'note_about', { agent: 'Blue', text: 'owes me a fish' });
    p.call('Red', 'note_about', { agent: 'Green', text: 'quiet' });
    expect(peopleOf('Red')).toEqual(['Blue: not seen yet. Your note: "owes me a fish"', 'Green: not seen yet. Your note: "quiet"']);
    expect(peopleOf('Blue')).toEqual(['Red: not seen yet.', 'Green: not seen yet.']);
    expect(peopleOf('Green')).toEqual(['Red: not seen yet.', 'Blue: not seen yet.']);
    expect(p.obs('Blue')).not.toContain('owes me a fish');
  });

  it('refuses yourself, an unknown name and 101 characters', () => {
    const { p, peopleOf, notes } = party();
    expect(p.call('Red', 'note_about', { agent: 'Red', text: 'me' })).toEqual({ ok: false, message: 'Write about someone else.' });
    expect(p.call('Red', 'note_about', { agent: 'Bob', text: 'who?' })).toEqual({ ok: false, message: "There's nobody called Bob." });
    expect(p.call('Red', 'note_about', { agent: 'Blue', text: 'x'.repeat(101) }))
      .toEqual({ ok: false, message: 'That is too long: at most 100 characters.' });
    expect(p.call('Red', 'note_about', { agent: 'Blue' })).toEqual({ ok: false, message: 'note_about needs "text".' });
    expect(notes()).toEqual([]);
    expect(peopleOf('Red')).toEqual(['Blue: not seen yet.', 'Green: not seen yet.']);
    expect(p.call('Red', 'note_about', { agent: 'Blue', text: 'x'.repeat(100) }).ok).toBe(true);
    // Characters are counted as the line shows them, by code point (fix round 1, minor 1): 100 emoji fit, 101 don't.
    expect(p.call('Red', 'note_about', { agent: 'Blue', text: '🐟'.repeat(100) }).ok).toBe(true);
    expect(p.call('Red', 'note_about', { agent: 'Blue', text: '🐟'.repeat(101) }).ok).toBe(false);
  });

  it('names an agent in the abstract: a far hider and the dead can be written about (Ruling GI)', () => {
    const { p } = party();
    p.body('Blue').anim = 'crouch';
    expect(p.call('Red', 'note_about', { agent: 'Blue', text: 'hides a lot' }).ok).toBe(true);
    p.kill('Green');
    expect(p.call('Red', 'note_about', { agent: 'Green', text: 'gone' }).ok).toBe(true);
  });

  it('is an instant writing tool for runs of more than one agent, in "Notebook and plans", on in Classic too', () => {
    const def = ALL_TOOLS.find((t) => t.name === 'note_about')!;
    expect(def).toMatchObject({ kind: 'instant', stage: 7, category: 'writing' });
    // Task 4.12's shorter copy: "private" says nobody else can read it, and `agent` says it all (no words of its own).
    expect(def.description).toBe('Keep a private note about another agent, shown beside their name under PEOPLE; a new one replaces the old.');
    expect(def.describe).toBeUndefined();                                           // it names no other tool
    expect(Object.fromEntries(Object.entries(def.params).map(([k, v]) => [k, [v.type, v.required, v.description]]))).toEqual({
      agent: ['string', true, ''], text: ['string', true, 'At most 100 characters; empty clears it.'],
    });
    expect(TOOL_CATALOGUE.note_about).toEqual({ group: 'notebook', summary: TOOL_CATALOGUE.note_about.summary, needs: 'Needs more than one agent.', extra: false, sinceRules: 4 });
    const two = (w: ReturnType<typeof fullWorld>) => ({ ...defaultRunConfig(w), agents: [defaultAgent(0, 'fake', 'm'), defaultAgent(1, 'fake', 'm')] });
    expect(toolsFor(defaultRunConfig(fullWorld(1))).map((t) => t.name)).not.toContain('note_about');
    expect(toolsFor(two(fullWorld(1))).map((t) => t.name)).toContain('note_about');
    expect(toolsFor(two(classicWorld(1))).map((t) => t.name)).toContain('note_about');   // not a batch tool
  });

  it("a run made with older rules never had it: its report's never-used list leaves it out (R-OF8)", () => {
    const cfg = { ...defaultRunConfig(fullWorld(1)), agents: [defaultAgent(0, 'fake', 'm'), defaultAgent(1, 'fake', 'm')] };
    expect(toolUsesOf(new Map(), { ...cfg, rulesVersion: 1 }).neverUsed).not.toContain('note_about');
    expect(toolUsesOf(new Map(), { ...cfg, rulesVersion: 3 }).neverUsed).not.toContain('note_about');
    expect(toolUsesOf(new Map(), { ...cfg, rulesVersion: 4 }).neverUsed).toContain('note_about');
    expect(toolUsesOf(new Map(), { ...cfg, rulesVersion: 1 }).neverUsed).toContain('write_notebook');   // the older tools stay
  });
});

// Task 4.11: set_job, what an agent says its job is, shown beside its name in everyone else's PEOPLE.
describe('set_job (Task 4.11)', () => {
  const jobs = (p: ReturnType<typeof party>['p']) => p.events.filter((e) => e.type === 'job');

  it("set_job shows beside the name in others' PEOPLE", () => {
    const { p, peopleOf } = party();
    expect(p.call('Blue', 'set_job', { text: 'fisher' })).toEqual({ ok: true, message: 'Your job is now: fisher.' });
    expect(peopleOf('Red')).toEqual(['Blue (fisher): not seen yet.', 'Green: not seen yet.']);
    expect(peopleOf('Green')).toEqual(['Red: not seen yet.', 'Blue (fisher): not seen yet.']);
    expect(peopleOf('Blue')).toEqual(['Red: not seen yet.', 'Green: not seen yet.']);   // its own line is nobody's: it has none
    expect(p.call('Blue', 'set_job', { text: 'builder' })).toEqual({ ok: true, message: 'Your job is now: builder.' });   // a new one replaces it
    p.call('Red', 'note_about', { agent: 'Blue', text: 'fixes roofs' });
    expect(peopleOf('Red')[0]).toBe('Blue (builder): not seen yet. Your note: "fixes roofs"');
    expect(jobs(p)).toEqual([
      expect.objectContaining({ type: 'job', agentId: 'agent-2', text: 'fisher' }),
      expect.objectContaining({ type: 'job', agentId: 'agent-2', text: 'builder' }),
    ]);
  });

  it('a job is one clean line of at most 30 characters', () => {
    const { p, peopleOf } = party();
    // Control characters and double quotes in (Review Focus 4): one clean line out, as its words are shown to others.
    expect(p.call('Blue', 'set_job', { text: 'the "best"\nfisher\u0007 Red' }))
      .toEqual({ ok: true, message: "Your job is now: the 'best' fisher Red." });
    expect(peopleOf('Red')[0]).toBe("Blue (the 'best' fisher Red): not seen yet.");
    expect(peopleOf('Red')[0]).not.toMatch(/[\n\r\u0000-\u001f"]/);
    expect(p.call('Blue', 'set_job', { text: 'x'.repeat(31) })).toEqual({ ok: false, message: 'That is too long: at most 30 characters.' });
    expect(p.call('Blue', 'set_job', { text: '🐟'.repeat(31) }).ok).toBe(false);   // counted by code point, as shown
    expect(peopleOf('Red')[0]).toBe("Blue (the 'best' fisher Red): not seen yet.");   // a refused one changes nothing
    expect(p.call('Blue', 'set_job', { text: 'x'.repeat(30) }).ok).toBe(true);
    expect(peopleOf('Red')[0]).toBe(`Blue (${'x'.repeat(30)}): not seen yet.`);
    expect(p.call('Blue', 'set_job', { text: '🐟'.repeat(30) }).ok).toBe(true);
    expect(p.call('Blue', 'set_job', {})).toEqual({ ok: false, message: 'set_job needs "text".' });
    expect(jobs(p).map((e) => (e as { text: string }).text)).toEqual(["the 'best' fisher Red", 'x'.repeat(30), '🐟'.repeat(30)]);
  });

  it('an empty job clears it', () => {
    const { p, peopleOf } = party();
    p.call('Blue', 'set_job', { text: 'fisher' });
    expect(p.call('Blue', 'set_job', { text: '  \n ' })).toEqual({ ok: true, message: 'You have no job now.' });
    expect(peopleOf('Red')[0]).toBe('Blue: not seen yet.');
    expect(p.call('Blue', 'set_job', { text: '' })).toEqual({ ok: true, message: 'You have no job now.' });
    expect(jobs(p)).toEqual([
      expect.objectContaining({ agentId: 'agent-2', text: 'fisher' }),
      expect.objectContaining({ agentId: 'agent-2', text: '' }),
      expect.objectContaining({ agentId: 'agent-2', text: '' }),
    ]);
  });

  it('is an instant talking tool for runs of more than one agent, in "Community", on in Classic too, new with rules 4', () => {
    const def = ALL_TOOLS.find((t) => t.name === 'set_job')!;
    expect(def).toMatchObject({ kind: 'instant', stage: 7, category: 'talking', sinceRules: 4 });
    expect(def.description).toBe('Say what your job is, like fisher or builder; others see it beside your name.');   // Task 4.12's copy
    expect(def.describe).toBeUndefined();                                           // it names no other tool
    expect(Object.fromEntries(Object.entries(def.params).map(([k, v]) => [k, [v.type, v.required, v.description]]))).toEqual({
      text: ['string', true, 'A few words; empty for none.'],
    });
    expect(TOOL_CATALOGUE.set_job).toEqual({ group: 'community', summary: TOOL_CATALOGUE.set_job.summary, needs: 'Needs more than one agent.', extra: false, sinceRules: 4 });
    const two = (w: ReturnType<typeof fullWorld>) => ({ ...defaultRunConfig(w), agents: [defaultAgent(0, 'fake', 'm'), defaultAgent(1, 'fake', 'm')] });
    expect(toolsFor(defaultRunConfig(fullWorld(1))).map((t) => t.name)).not.toContain('set_job');
    expect(toolsFor(two(fullWorld(1))).map((t) => t.name)).toContain('set_job');
    expect(toolsFor(two(classicWorld(1))).map((t) => t.name)).toContain('set_job');   // not a batch tool
    const cfg = two(fullWorld(1));
    expect(toolUsesOf(new Map(), { ...cfg, rulesVersion: 3 }).neverUsed).not.toContain('set_job');   // R-OF8, Ruling MY
    expect(toolUsesOf(new Map(), { ...cfg, rulesVersion: 4 }).neverUsed).toContain('set_job');
  });
});
