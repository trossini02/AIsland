import { beforeEach, describe, expect, it } from 'vitest';
import { classicWorld, defaultRunConfig } from '../../shared/config';
import { ALL_TOOLS, toolsFor } from './index';
import { executeCall } from './registry';
import { makeRig, type Rig } from './testkit';

let rig: Rig;
beforeEach(() => { rig = makeRig(); });
const call = (tool: string, args: Record<string, unknown> = {}) => executeCall(rig.ctx, { tool, args }, ALL_TOOLS);

describe('notebook tools', () => {
  it('write_notebook stores the text and emits a notebook event', () => {
    expect(call('write_notebook', { text: 'Hello' }).ok).toBe(true);
    expect(call('write_notebook', { text: 'More' }).ok).toBe(true);
    expect(rig.ctx.notebook.text).toBe('Hello\nMore');
    expect(rig.events.filter((e) => e.type === 'notebook').at(-1)).toMatchObject({
      type: 'notebook', agentId: 'agent-1', mode: 'append', text: 'More', length: 10,
    });
    call('write_notebook', { text: 'Fresh', mode: 'replace' });
    expect(rig.ctx.notebook.text).toBe('Fresh');
  });
  it('returns the full-notebook message on overflow and writes nothing', () => {
    const r = call('write_notebook', { text: 'x'.repeat(6001) });
    expect(r).toEqual({ ok: false, message: 'Your notebook is full (6000 characters). Rewrite it shorter with mode "replace".' });
    expect(rig.events.filter((e) => e.type === 'notebook')).toHaveLength(0);
  });
  it('read_notebook takes no parameters and returns the text or says it is empty', () => {
    const run = defaultRunConfig(classicWorld(1));
    expect(toolsFor(run).find((t) => t.name === 'read_notebook')!.params).toEqual({});
    expect(call('read_notebook').message).toBe('Your notebook is empty.');
    call('write_notebook', { text: 'Remember the pond.' });
    expect(call('read_notebook').message).toBe('Remember the pond.');
  });
});

describe('tool list', () => {
  it('Classic with one agent offers exactly these tools, sorted', () => {
    const classicRun = defaultRunConfig(classicWorld(1));
    // Task 4.7: Smarter agents is on in every preset, so plan_day is there too. Task 3.7: and the chests, as the Classic
    // island has a house with a chest and a common chest (world version 2).
    expect(toolsFor(classicRun).map((t) => t.name)).toEqual([
      'check_map', 'drop', 'examine', 'go_to', 'jump', 'look_around', 'pick_up', 'place_block', 'plan_day', 'put_in', 'read_notebook',
      'stop', 'take_from', 'throw', 'use', 'wait', 'write_in_sand', 'write_notebook', 'write_sign',
    ]);
  });
});
