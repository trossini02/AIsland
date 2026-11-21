import { describe, expect, it } from 'vitest';
import { FakeProvider } from '../src/agents/providers/fake';
import type { CompletionRequest } from '../src/agents/providers/types';
import { CHATTY_LINE, RealLengthReplies, runFakeDays } from './fakeRun';

// The measuring scripts' headless run (Task 4.1) runs on the setup as the app makes it (Task 3.11's merge note): one house
// per agent, so agents 6 to 10 have homes too and a run of fewer agents gets only its own houses.
describe('runFakeDays', { timeout: 60_000 }, () => {
  it('runs ten fake villagers on the setup the app makes: one house each, rules and island versions stamped', async () => {
    const ten = await runFakeDays({ agents: 10, island: 'big', days: 0.01 });
    expect(ten.cfg.agents.map((a) => a.id).at(-1)).toBe('agent-10');
    expect(ten.cfg.world.homes).toBe(10);
    const two = await runFakeDays({ agents: 2, island: 'full', days: 0.01 });
    expect(two.cfg.world.homes).toBe(2);
  });

  // Task 4.13 fix round: the cache-expiry measure takes the nights passed at once out of a call's gap.
  it('gives the nights the run passed at once while everyone slept', async () => {
    const r = await runFakeDays({ agents: 2, island: 'full', days: 1 });
    expect(r.nightSkips.length).toBeGreaterThan(0);
    for (const k of r.nightSkips) expect(k.to).toBeGreaterThan(k.from);
  });

  it('runs with real-length replies: every decision in the call log is the length asked for', async () => {
    const r = await runFakeDays({ agents: 2, island: 'full', days: 0.05, replyChars: 600 });
    const decisions = r.calls.filter((c) => c.purpose === 'decision' && c.text !== null);
    expect(decisions.length).toBeGreaterThan(0);
    expect(decisions.map((c) => c.text!.length)).toEqual(decisions.map(() => 600));
  });
});

// Task 4.13: the fake villager's replies are about 140 characters, a real model's about 600 (the owner's runs wrote
// 133-185 tokens), and it greets only now and then. The measure lengthens its replies, and can make it talk every turn.
describe('RealLengthReplies', () => {
  const schema = (tools: string[]): Record<string, unknown> => ({
    type: 'object', properties: { thought: { type: 'string' }, actions: { type: 'array', items: { properties: { tool: { enum: tools } } } } },
  });
  const ask = (observation: string, tools = ['say', 'go_to', 'forage', 'wait', 'look_around', 'sleep']): CompletionRequest => ({
    model: 'fake-villager', agentId: 'agent-1', system: 'You are Red. You have a body in a simulated 3D world.',
    messages: [{ role: 'user', content: observation }], schema: schema(tools), thinking: 'off', maxOutputTokens: 600, timeoutMs: 1000,
  });
  const MORNING = 'TIME: Day 1, 08:00 (morning).\nYOU SEE (within 15 m):\n- market (place) 30 m east';
  const WITH_BLUE = `${MORNING}\n- Blue (agent, woman; short) 3 m west, standing`;
  type Reply = { thought: string; actions: { tool: string; args: string }[] };
  const replyOf = async (p: RealLengthReplies, req: CompletionRequest): Promise<{ text: string; v: Reply }> => {
    const { text } = await p.complete(req);
    return { text, v: JSON.parse(text) as Reply };
  };

  it("pads the thought until the reply is the length asked for, and keeps the fake's actions", async () => {
    const plain = JSON.parse((await new FakeProvider().complete(ask(MORNING))).text) as Reply;
    const { text, v } = await replyOf(new RealLengthReplies(new FakeProvider(), { replyChars: 600 }), ask(MORNING));
    expect(text).toHaveLength(600);
    expect(v.thought.startsWith(plain.thought)).toBe(true);
    expect(v.actions).toEqual(plain.actions);
  });

  it('talks first every turn with another agent in sight, and never when nobody is there or say is off', async () => {
    const chatty = (): RealLengthReplies => new RealLengthReplies(new FakeProvider(), { chatty: true });
    const { v } = await replyOf(chatty(), ask(WITH_BLUE));
    expect(v.actions[0]).toEqual({ tool: 'say', args: JSON.stringify({ text: `Blue, ${CHATTY_LINE}` }) });
    expect(v.actions).toHaveLength(2);
    expect((await replyOf(chatty(), ask(MORNING))).v.actions.map((a) => a.tool)).toEqual(['go_to']);
    expect((await replyOf(chatty(), ask(WITH_BLUE, ['go_to', 'forage', 'wait', 'look_around']))).v.actions.map((a) => a.tool)).toEqual(['go_to']);
    // Never as it goes to sleep: a sleeper is asked nothing more that night.
    const night = WITH_BLUE.replace('08:00 (morning)', '21:00 (night)');
    expect((await replyOf(chatty(), ask(night))).v.actions.map((a) => a.tool)).toEqual(['sleep']);
  });

  it('leaves a reply that is not a decision as it is', async () => {
    const inner = new FakeProvider({ script: ['{"answers":[]}', 'not json'] });
    const p = new RealLengthReplies(inner, { replyChars: 600, chatty: true });
    expect((await p.complete(ask(WITH_BLUE))).text).toBe('{"answers":[]}');
    expect((await p.complete(ask(WITH_BLUE))).text).toBe('not json');
  });
});
