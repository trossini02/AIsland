import { describe, expect, it } from 'vitest';
import { TOOL_CATALOGUE, TOOL_GROUPS, type ToolInfo } from '../../shared/toolCatalogue';
import { TOOL_COUNT, onCount, toolGroups } from './toolsStep';

const info = (name: string, over: Partial<ToolInfo> = {}): ToolInfo => ({
  name, group: TOOL_CATALOGUE[name].group, summary: TOOL_CATALOGUE[name].summary, available: true, reason: null, on: true,
  locked: false, perAgent: false, ...over,
});

describe('the Tools step (Task 7.9)', () => {
  it('counts every tool in the catalogue (Ruling GT: never a number written by hand)', () => {
    expect(TOOL_COUNT).toBe(Object.keys(TOOL_CATALOGUE).length);
    expect(TOOL_COUNT).toBeGreaterThanOrEqual(112);
  });

  it('lists the groups in TOOL_GROUPS order, each with its tools in catalogue order', () => {
    const groups = toolGroups([], null, '');
    expect(groups.map((g) => g.id)).toEqual(TOOL_GROUPS.map((g) => g.id));
    expect(groups.reduce((n, g) => n + g.rows.length, 0)).toBe(TOOL_COUNT);
    const look = groups[0];
    expect(look).toMatchObject({ label: 'Look and learn', total: 5, on: 5 });
    expect(look.rows.map((r) => r.name)).toEqual(['look_around', 'examine', 'check_map', 'read_book', 'listen']);
    expect(look.rows[0]).toMatchObject({ locked: true, on: true });
  });

  it('reads each switch from the setup at once, and availability from the latest list', () => {
    const list = new Map([['kick', info('kick', { available: false, reason: 'Needs more than one agent.' })]]);
    const play = toolGroups(['kick', 'tag'], list, '').find((g) => g.id === 'play')!;
    expect(play).toMatchObject({ total: 6, on: 4 });
    expect(play.rows.find((r) => r.name === 'kick')).toMatchObject({ on: false, available: false, needs: 'Needs more than one agent.' });
    expect(play.rows.find((r) => r.name === 'juggle')).toMatchObject({ on: true, available: true, needs: null });
    expect(onCount(play)).toBe('4 of 6 on');
  });

  it('a locked tool counts as on even when an old setup names it', () => {
    const look = toolGroups(['look_around'], null, '')[0];
    expect(look.on).toBe(5);
    expect(look.rows[0].on).toBe(true);
  });

  it('marks the superpowers as chosen per agent, with no switches', () => {
    const powers = toolGroups([], null, '').find((g) => g.id === 'powers')!;
    expect(powers.perAgent).toBe(true);
    expect(powers.rows.map((r) => r.name)).toEqual(['read_mind', 'shoot_fire', 'sway_mood']);
    expect(powers.rows.every((r) => r.perAgent)).toBe(true);
  });

  it('finds tools by name or by summary, ignoring case and treating spaces as underscores', () => {
    const found = (q: string) => toolGroups([], null, q).flatMap((g) => g.shown.map((r) => r.name));
    expect(found('kick')).toEqual(['kick']);
    expect(found('KICK')).toEqual(['kick']);
    expect(found('skip stone')).toEqual(['skip_stone']);
    expect(found('drum')).toEqual(['make_instrument', 'play_music']);
    expect(found('zzz')).toEqual([]);
    // With nothing typed every tool shows; a group's count is always its whole group.
    const play = toolGroups(['kick'], null, 'kick').find((g) => g.id === 'play')!;
    expect(play.shown).toHaveLength(1);
    expect(onCount(play)).toBe('5 of 6 on');
    expect(toolGroups([], null, '').every((g) => g.shown.length === g.rows.length)).toBe(true);
  });
});
