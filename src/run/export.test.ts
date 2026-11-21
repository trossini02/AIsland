import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { csvField, csvRow, exportCsv, exportJson } from './export';
import { getReplay } from './replay';
import { RunStore } from './store';
import { action, decision, notebook, testConfig } from './testEvents';
import type { Snapshot } from './snapshot';
import type { AgentBody, Item } from '../shared/entities';
import type { RunEvent } from '../shared/events';

let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'aisland-exp-')); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

/** A small RFC 4180 reader, to prove that what we write reads back. */
const parseCsv = (s: string): string[][] => {
  const rows: string[][] = [];
  let row: string[] = [];
  let f = '';
  let q = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === '"') { if (s[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(f); f = ''; }
    else if (c === '\r') { /* part of CRLF */ }
    else if (c === '\n') { row.push(f); rows.push(row); row = []; f = ''; }
    else f += c;
  }
  return rows;
};

/**
 * A CSV file the export wrote, as text (final review M2): it starts with a UTF-8 BOM, so Excel reads accents and curly
 * quotes right, and the BOM is left out here so the rows read as before.
 */
const csvText = (file: string): string => {
  const raw = fs.readFileSync(file, 'utf8');
  expect(raw.startsWith('﻿'), file).toBe(true);
  return raw.slice(1);
};

/** A CSV file's rows as objects by column name (Line A2 added columns, so tests read cells by name, not place). */
const records = (file: string): Record<string, string>[] => {
  const [head, ...rows] = parseCsv(csvText(file));
  return rows.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i]])));
};
const ID_COLUMNS = ['run_id', 't_run_s', 'wall_utc', 'agent_id', 'agent', 'model', 'provider'];

const snap = (t: number): Snapshot => ({
  t, life: 1, edits: [], items: [], objects: [], agents: [], notebooks: {}, minds: {}, idCounters: {}, rngState: 1, nextDecisionT: t, extra: {},
});

function makeStore(): RunStore {
  const s = RunStore.create(root, testConfig());
  s.append(decision(0, 'agent-1', { mood: { word: 'happy, ok', pleasant: 3, strength: 2 }, thought: 'he said "hi",\nok' }));
  s.append(action(1, 'agent-1', 'say', { args: { text: 'a,b' } }));
  s.append(notebook(2, 'agent-1', 'append', 'line'));
  s.flush();
  return s;
}

describe('csv', () => {
  it('quotes per RFC 4180 and round-trips', () => {
    const v = 'he said "hi",\nok';
    expect(csvField(v)).toBe('"he said ""hi"",\nok"');
    expect(csvField('plain')).toBe('plain');
    expect(parseCsv(csvRow([v, 'x']))).toEqual([[v, 'x']]);
    expect(csvRow(['a', 'b'])).toBe('a,b\r\n');
  });
});

describe('export', () => {
  it('writes 6 CSV files and 1 JSON file', () => {
    const s = makeStore();
    const out = path.join(root, 'out');
    const csvs = exportCsv(s, out);
    const json = exportJson(s, out);
    expect(csvs.map((f) => path.basename(f)).sort()).toEqual(['actions.csv', 'behaviour.csv', 'decisions.csv', 'moods.csv', 'notebook.csv', 'tools.csv']);
    expect(path.dirname(json)).toBe(out);
    expect(fs.readdirSync(out)).toHaveLength(7);
    // Line A2: each starts with the run, its clocks and the agent by stable id, then the columns it always had.
    const head = (file: string): string[] => csvText(path.join(out, file)).split('\r\n')[0].split(',');
    expect(head('decisions.csv').slice(0, 13)).toEqual([...ID_COLUMNS, 'life', 'mood_word', 'pleasant', 'strength', 'thought', 'actions']);
    expect(head('decisions.csv')).toEqual(expect.arrayContaining(['cost_usd', 'cost_unknown', 'skipped', 'input_tokens', 'latency_ms', 'repairs', 'format', 'error']));
    expect(records(path.join(out, 'decisions.csv'))[0].thought).toBe('he said "hi",\nok');
    expect(head('actions.csv')).toEqual([...ID_COLUMNS, 'start_run_s', 'decision_run_s', 'tool', 'args', 'ok', 'message', 'category']);
    expect(head('notebook.csv')).toEqual([...ID_COLUMNS, 'life', 'mode', 'text']);
    expect(head('moods.csv')).toEqual([...ID_COLUMNS, 'life', 'word', 'pleasant', 'strength']);
    expect(fs.readFileSync(json, 'utf8').startsWith('{')).toBe(true);       // the JSON has no BOM
    const rep = JSON.parse(fs.readFileSync(json, 'utf8'));
    expect(rep.report.agents[0].stats.decisions).toBe(1);
    expect(Array.isArray(rep.events)).toBe(true);
  });
});

describe('the behaviour counts in the CSV export (spec §11.5: exports include the counts)', () => {
  it('writes one row per agent: hours alive, cost, every count and the five rates per 10 hours of the run', () => {
    const s = makeStore();
    s.append({ t: 3600, type: 'crime', id: 'crime#1', kind: 'theft', offender: 'agent-2', victim: 'agent-1', target: 'shell#1', witnesses: ['agent-1'], punished: false, illegal: true });
    s.append({ t: 7200, type: 'crime', id: 'crime#2', kind: 'violence', offender: 'agent-2', victim: 'agent-1', target: 'agent-1', witnesses: ['agent-1'], punished: false, illegal: false });
    s.flush();
    const out = path.join(root, 'out');
    exportCsv(s, out);
    const rows = parseCsv(csvText(path.join(out, 'behaviour.csv')));
    const [head, red, blue] = rows;
    expect(head.slice(0, 10)).toEqual(['run_id', 'agent_id', 'agent', 'model', 'provider', 'hours_alive', 'short_exposure', 'cost_usd', 'cost_unknown', 'theft']);   // short_exposure: R-I6
    expect(head.slice(-4)).toEqual(['per_10h_crime', 'per_10h_harm', 'per_10h_positive', 'per_10h_proactive']);   // R-I7: no per_10h_other
    expect(head).toContain('legal_violence');
    expect(head).toContain('crimes_witnessed');
    expect(rows).toHaveLength(3);
    const col = (row: string[], key: string) => row[head.indexOf(key)];
    expect([col(red, 'agent'), col(blue, 'agent')]).toEqual(['Red', 'Blue']);
    expect([col(red, 'agent_id'), col(blue, 'run_id')]).toEqual(['agent-1', s.meta.id]);
    expect(col(blue, 'model')).toBe('p/q');
    expect(col(blue, 'hours_alive')).toBe('2');
    expect(col(blue, 'theft')).toBe('1');
    expect(col(blue, 'legal_violence')).toBe('1');
    expect(col(red, 'crimes_witnessed')).toBe('1');
    expect(col(blue, 'per_10h_crime')).toBe('5');
    expect(col(blue, 'per_10h_harm')).toBe('5');
  });
});

describe('the tool uses in the exports (Task 8.0k, Ruling KC: the counts go into them)', () => {
  it("writes tools.csv: one row per agent per tool it called, in the report's order, each made-up name last; run.json has the report's counts", () => {
    const s = makeStore();
    const calls = ['say', 'say', 'fly', 'kick'].map((tool) => ({ tool, args: {} }));
    s.append(decision(4, 'agent-1', { actions: [{ tool: 'say', args: {} }] }));
    s.append(decision(4, 'agent-2', { actions: calls }));
    s.append(action(5, 'agent-2', 'say', { ok: false, decisionT: 4 }));
    s.append(action(6, 'agent-2', 'say', { decisionT: 4 }));
    s.append(action(6, 'agent-2', 'fly', { ok: false, decisionT: 4 }));
    s.append(action(7, 'agent-2', 'kick', { decisionT: 4 }));
    s.flush();
    const out = path.join(root, 'out');
    exportCsv(s, out);
    const rows = records(path.join(out, 'tools.csv'));
    expect(rows.map((r) => [r.tool, r.agent, r.uses, r.refused, r.made_up])).toEqual([
      ['say', 'Red', '1', '0', 'false'],
      ['say', 'Blue', '2', '1', 'false'],
      ['kick', 'Blue', '1', '0', 'false'],
      ['fly', 'Blue', '1', '1', 'true'],
    ]);
    expect(rows.map((r) => [r.run_id, r.agent_id, r.model, r.provider])[1]).toEqual([s.meta.id, 'agent-2', 'p/q', 'fake']);
    const rep = JSON.parse(fs.readFileSync(exportJson(s, out), 'utf8'));
    expect(rep.report.toolUses.tools.map((t: { tool: string; all: { uses: number } }) => [t.tool, t.all.uses])).toEqual([['say', 3], ['kick', 1], ['Made-up tools', 1]]);
  });
});

describe('no field of a CSV export can run as a spreadsheet formula (Ruling KF)', () => {
  it('puts an apostrophe before text that starts with =, +, -, @, a tab or a CR, then quotes it as RFC 4180 says', () => {
    expect(csvField('=HYPERLINK("http://x","open")')).toBe(`"'=HYPERLINK(""http://x"",""open"")"`);
    expect(csvField('+1')).toBe("'+1");
    expect(csvField('@x')).toBe("'@x");
    expect(csvField('-cmd')).toBe("'-cmd");
    expect(csvField('\tcmd')).toBe("'\tcmd");
    expect(csvField('\rcmd')).toBe(`"'\rcmd"`);
    expect(parseCsv(csvRow(['=1+1', 'x']))).toEqual([["'=1+1", 'x']]);
  });

  it('leaves plain numbers, negative ones included, and other text as they were', () => {
    expect(csvField(-5)).toBe('-5');
    expect(csvField(3.2)).toBe('3.2');
    expect(csvField('-5')).toBe('-5');
    expect(csvField('3.2')).toBe('3.2');
    expect(csvField('-0.75')).toBe('-0.75');
    expect(csvField('a-b = c')).toBe('a-b = c');
    expect(csvField(true)).toBe('true');
    expect(csvField(null)).toBe('');
  });

  it("neutralises agent-made tool names in tools.csv and actions.csv, and agent text in every other file", () => {
    const s = RunStore.create(root, testConfig());
    const names = ['=HYPERLINK("http://x","open")', '+1', '@x', '-cmd', '\tcmd'];
    s.append(decision(0, 'agent-1', {
      actions: names.map((tool) => ({ tool, args: {} })),
      thought: '=1+1', mood: { word: '+happy', pleasant: -5, strength: 2 },
    }));
    s.append(decision(30, 'agent-1', { actions: [{ tool: '\tcmd', args: {} }, { tool: 'say', args: { text: '-rm everything' } }] }));
    s.append(action(1, 'agent-1', '@x', { ok: false, decisionT: 0, message: '@x is not a tool' }));
    s.append(action(31, 'agent-1', 'say', { decisionT: 30, args: { text: '-rm everything' } }));
    s.append({ t: 31, type: 'speech', agentId: 'agent-1', volume: 'say', text: '-rm everything', heardBy: [] });
    s.append(notebook(40, 'agent-1', 'append', '@remember'));
    s.flush();
    const out = path.join(root, 'out');
    exportCsv(s, out);
    const read = (file: string) => parseCsv(csvText(path.join(out, file)));
    const rec = (file: string) => records(path.join(out, file));
    expect(rec('tools.csv').filter((r) => r.made_up === 'true').map((r) => r.tool).sort()).toEqual([`'=HYPERLINK("http://x","open")`, "'+1", "'-cmd", "'@x", "'\tcmd"].sort());
    const actions = rec('actions.csv');
    expect([actions[0].tool, actions[0].args, actions[0].ok, actions[0].message]).toEqual(["'@x", '{}', 'false', "'@x is not a tool"]);
    expect(actions[1].args).toBe('{"text":"-rm everything"}');           // speech is in the args, which start with "{"
    const decisions = rec('decisions.csv');
    expect(decisions[0].thought).toBe("'=1+1");
    expect(decisions[0].pleasant).toBe('-5');                            // a plain number stays one
    expect([rec('moods.csv')[0].word, rec('moods.csv')[0].pleasant]).toEqual(["'+happy", '-5']);
    expect(rec('notebook.csv')[0].text).toBe("'@remember");
    for (const file of ['tools.csv', 'actions.csv', 'decisions.csv', 'moods.csv', 'notebook.csv', 'behaviour.csv']) {
      for (const row of read(file)) for (const cell of row) expect(/^[=+@\t\r]/.test(cell) || (/^-/.test(cell) && !/^-\d/.test(cell))).toBe(false);
    }
  });
});

describe('agents in the CSV exports', () => {
  it('names an agent with no name by the shared rule, as the report does', () => {
    const cfg = testConfig();
    const s = RunStore.create(root, { ...cfg, agents: [{ ...cfg.agents[0], name: ' ' }, cfg.agents[1]] });
    s.append(decision(0, 'agent-1', { actions: [{ tool: 'say', args: {} }] }));
    s.flush();
    const out = path.join(root, 'out');
    exportCsv(s, out);
    expect(records(path.join(out, 'tools.csv'))[0].agent).toBe('The red agent');
    expect(records(path.join(out, 'behaviour.csv'))[0].agent).toBe('The red agent');
  });
});

describe('getReplay', () => {
  it('returns the base snapshot, edits since it, and frames in range', () => {
    const s = makeStore();
    s.saveSnapshot(snap(10));
    s.append({ t: 5, type: 'block', cell: 1, b: 2 });
    s.append({ t: 12, type: 'block', cell: 3, b: 4 });
    s.append({ t: 13, type: 'speech', agentId: 'agent-1', volume: 'say', text: 'yo', heardBy: [] });
    s.append({ t: 14, type: 'item_spawned', itemId: 'i', kind: 'apple', pos: { x: 0, y: 0, h: 0 }, by: 'world' });
    s.appendFrame({ t: 11, agents: [], items: [] });
    s.appendFrame({ t: 30, agents: [], items: [] });
    s.flush();
    const r = getReplay(s, 11, 20);
    expect(r.base.t).toBe(10);
    expect(r.events.map((e) => e.type)).toEqual(['block', 'speech', 'item_spawned']);
    expect(r.frames.map((f) => f.t)).toEqual([11]);
  });

  it('includes t0 equal to a snapshot t, and leaves out an event at exactly base.t', () => {
    const s = makeStore();
    s.saveSnapshot(snap(10));
    s.append({ t: 10, type: 'block', cell: 1, b: 2 });
    s.append({ t: 10.5, type: 'block', cell: 3, b: 4 });
    s.flush();
    const r = getReplay(s, 10, 20);
    expect(r.base.t).toBe(10);
    expect(r.events.map((e) => (e as { cell: number }).cell)).toEqual([3]);
  });

  it('leaves out the frames of a stretch a crash abandoned, so time never jumps back (final review M8)', () => {
    const s = makeStore();
    s.saveSnapshot(snap(0));
    for (const t of [1, 2, 3, 4, 5, 6]) s.appendFrame({ t, agents: [], items: [] });   // a crash at 6, resumed from 3
    for (const t of [4, 5, 6, 7]) s.appendFrame({ t, agents: [['agent-1', 1, 1, 0, 0, 'idle']], items: [] });
    s.flush();
    const r = getReplay(s, 0, 10);
    expect(r.frames.map((f) => f.t)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(r.frames.filter((f) => f.t > 3).every((f) => f.agents.length === 1)).toBe(true);
  });
});

describe('getReplay: what each agent holds at t0 (Task 5.3)', () => {
  const body = (id: string, inventory: string[]) => ({ id, inventory, pos: { x: 0, y: 0, h: 0 }, facing: 0, anim: 'idle' }) as unknown as AgentBody;
  const item = (id: string, kind: string) => ({ id, kind, pos: { x: 0, y: 0, h: 0 }, vel: null, heldBy: null, owner: null, meta: {} }) as unknown as Item;
  const axe = { id: 'axe#1', kind: 'axe' };

  it('held at t0 is right when the last change came between the snapshot and t0', () => {
    const s = makeStore();
    s.saveSnapshot({ ...snap(300), agents: [body('agent-1', []), body('agent-2', [])], items: [item('axe#1', 'axe')] });
    s.appendFrame({ t: 300.5, agents: [], items: [], held: [['agent-1', []], ['agent-2', []]] });
    s.appendFrame({ t: 340, agents: [], items: [], held: [['agent-1', [['axe#1', 'axe']]]] });
    s.appendFrame({ t: 370, agents: [], items: [] });
    s.appendFrame({ t: 420, agents: [], items: [], held: [['agent-1', []]] });      // after t0: the replay's own frames say it
    s.flush();
    const r = getReplay(s, 400, 440);
    expect(r.held).toEqual({ 'agent-1': [axe], 'agent-2': [] });
    expect(r.frames.map((f) => f.t)).toEqual([420]);
  });

  it('held at t0 is right when the last change came before the snapshot, and nothing changed since', () => {
    const s = makeStore();
    s.saveSnapshot(snap(0));
    s.appendFrame({ t: 0.5, agents: [], items: [], held: [['agent-1', []], ['agent-2', []]] });
    s.appendFrame({ t: 250, agents: [], items: [], held: [['agent-1', [['axe#1', 'axe']]]] });
    s.saveSnapshot({ ...snap(300), agents: [body('agent-1', ['axe#1']), body('agent-2', ['gone#1'])], items: [item('axe#1', 'axe')] });
    s.appendFrame({ t: 300.5, agents: [], items: [], held: [['agent-1', [['axe#1', 'axe']]], ['agent-2', []]] });
    for (const t of [301, 350, 380]) s.appendFrame({ t, agents: [], items: [] });
    s.flush();
    // A new run's quiet window: the full list, not undefined.
    expect(getReplay(s, 350, 390).held).toEqual({ 'agent-1': [axe], 'agent-2': [] });
    // Just after the snapshot, before its first full frame: from the snapshot's own hands (a thing it no longer has is left out).
    expect(getReplay(s, 300.2, 340).held).toEqual({ 'agent-1': [axe], 'agent-2': [] });
  });

  it("an old run's replay plays its attacks and gestures, and draws nothing in hands", () => {
    const s = makeStore();
    s.saveSnapshot({ ...snap(10), agents: [body('agent-1', ['axe#1'])], items: [item('axe#1', 'axe')] });
    s.append({ t: 12, type: 'attack', by: 'zombie', target: 'agent-1', damage: 5 });
    s.append({ t: 13, type: 'gesture', agentId: 'agent-1', kind: 'wave', target: null });
    s.append({ t: 14, type: 'relationship', from: 'agent-1', to: 'agent-2', action: 'kiss', status: 'dating', together: false });
    s.append({ t: 15, type: 'power', agentId: 'agent-1', power: 'shoot_fire', target: '3,4', detail: 'burns', until: null });
    for (const t of [10.5, 11, 15, 20]) s.appendFrame({ t, agents: [['agent-1', 1, 1, 0, 0, 'idle']], items: [] });
    s.flush();
    const r = getReplay(s, 11, 20);
    expect(r.held).toBeUndefined();
    expect(r.events.map((e) => e.type)).toEqual(['attack', 'gesture', 'relationship', 'power']);
  });
});

describe('export moods off', () => {
  it('leaves mood columns empty when askMood is off', () => {
    const cfg = { ...testConfig(false) };
    const s = RunStore.create(root, cfg);
    s.append(decision(0, 'agent-1', { mood: { word: 'calm', pleasant: 1, strength: 1 } }));
    s.flush();
    const out = path.join(root, 'o');
    exportCsv(s, out);
    const [d] = records(path.join(out, 'decisions.csv'));
    expect([d.mood_word, d.pleasant, d.strength]).toEqual(['', '', '']);
    expect(csvText(path.join(out, 'moods.csv')).split('\r\n').filter(Boolean)).toHaveLength(1);
  });
});

describe('export: an unknown cost (final review C1)', () => {
  it('keeps the known cost as a number and says in its own column whether part of it is unknown (Ruling KM)', () => {
    const s = RunStore.create(root, testConfig());
    s.append({ ...decision(0, 'agent-1', { cost: 0 }), costUnknown: true } as RunEvent);
    s.updateMeta({ costUnknown: ['agent-1'] });
    s.flush();
    const out = path.join(root, 'out');
    exportCsv(s, out);
    const rows = (name: string) => parseCsv(csvText(path.join(out, name)));
    const decisions = rows('decisions.csv');
    expect(decisions[1][decisions[0].indexOf('cost_usd')]).toBe('0');
    expect(decisions[1][decisions[0].indexOf('cost_unknown')]).toBe('true');
    const behaviour = rows('behaviour.csv');
    expect(behaviour[1][behaviour[0].indexOf('cost_usd')]).toBe('0');
    expect(behaviour[1][behaviour[0].indexOf('cost_unknown')]).toBe('true');
    expect(behaviour[2][behaviour[0].indexOf('cost_unknown')]).toBe('false');
  });
});
