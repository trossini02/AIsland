import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { END_OF_DAY_HEADING } from '../agents/endOfDay';
import { FakeProvider } from '../agents/providers/fake';
import { defaultAgent, defaultRunConfig, fullWorld, type RunConfig } from '../shared/config';
import { readCalls, type CallEntry } from './calls';
import { RunController, runFor, type Driver } from './controller';
import { callSizes } from './promptSize';
import { RunStore } from './store';

/**
 * Task 4.6 (Ruling LI P2): in a whole run, each past turn is sent in its short form and only the newest observation whole,
 * so every call reads back from the prompt cache all that the agent's call before it wrote.
 */
let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'aisland-history-')); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

const manualDriver = (): Driver => ({ start() {}, stop() {} });
type Msg = { role: string; content: string };

/** Two fake villagers on the Full island, 30-minute days at the 10 s pace, starting `at` an hour and minute of day 1. */
async function villagers(seconds: number, at?: { hour: number; minute: number }): Promise<CallEntry[]> {
  const cfg: RunConfig = {
    ...defaultRunConfig(fullWorld(1)), agents: [0, 1].map((i) => defaultAgent(i as 0 | 1, 'fake', 'fake-villager')),
    dayLengthMinutes: 30, paceSeconds: 10, spendingLimitUsd: null, interview: { atEnd: false, custom: [] },
  };
  const store = RunStore.create(root, cfg);
  const provider = new FakeProvider();
  const c = new RunController(cfg, { store, driver: manualDriver(), sleep: async () => {}, providerFor: () => provider, realNow: () => 0 });
  if (at) c.world.clock.t = c.world.clock.tAt(1, at.hour, at.minute);
  c.start();
  await runFor(c, seconds, 100_000);
  await c.stop();
  store.flush();
  return readCalls(store.dir).filter((x) => x.attempt === 1 && x.repair === 0 && (x.purpose === 'decision' || x.purpose === 'end_of_day'));
}

const messagesOf = (x: CallEntry): Msg[] => (x.request as { messages: Msg[] }).messages;
const seesNow = (text: string): boolean => /^YOU SEE /m.test(text);

describe('a run sends past turns short and the newest whole (Task 4.6)', () => {
  it('two villagers for 200 island seconds: earlier observations short, the newest whole, and every call reads what the last one wrote', { timeout: 120_000 }, async () => {
    const calls = await villagers(200);
    expect(calls.length).toBeGreaterThan(10);
    for (const x of calls) {
      const users = messagesOf(x).filter((m) => m.role === 'user');
      expect(users.slice(0, -1).some((m) => seesNow(m.content))).toBe(false);
      expect(seesNow(users[users.length - 1].content)).toBe(true);
    }
    const sizes = callSizes(calls);
    for (const id of ['agent-1', 'agent-2']) {
      const own = sizes.filter((s) => s.agentId === id);
      expect(own.length).toBeGreaterThan(3);
      expect(own.every((s) => s.historyTurns < 48)).toBe(true);    // no cut this early
      for (let i = 1; i < own.length; i++) {
        expect(own[i].readChars).toBeGreaterThan(0);
        // Cache-stable: the whole prefix the call before sent is read back; only that call's turn and its reply are written,
        // and the turn is written short: less than the observation it was sent as.
        expect(own[i].readChars).toBe(own[i].systemChars + own[i - 1].historyChars);
        const lastReply = own[i].replyChars - own[i - 1].replyChars;
        expect(own[i].writeChars - lastReply).toBeLessThan(own[i - 1].freshChars);
      }
    }
  });

  it("an end-of-day turn's block is in its short form: the morning call's history has it, after the turn's short lines", { timeout: 120_000 }, async () => {
    const calls = await villagers(1000, { hour: 18, minute: 45 });   // 18:45: an hour's turns, sleep at 19:00, the night skipped, the morning
    for (const id of ['agent-1', 'agent-2']) {
      const own = calls.filter((x) => x.agentId === id);
      const evening = own.findIndex((x) => x.purpose === 'end_of_day');
      expect(evening).toBeGreaterThan(0);
      const asked = messagesOf(own[evening]).at(-1)!.content;
      expect(asked).toContain(`\n${END_OF_DAY_HEADING} `);
      expect(seesNow(asked)).toBe(true);                         // asked with the whole observation
      const morning = own[evening + 1];
      expect(morning).toBeDefined();
      const kept = messagesOf(morning).at(-3)!;                  // the evening's turn, then its reply, then the morning's observation
      expect(kept.role).toBe('user');
      expect(kept.content.endsWith(asked.slice(asked.indexOf(`\n${END_OF_DAY_HEADING} `)))).toBe(true);
      expect(kept.content).toMatch(/^TIME: Day 1, \d\d:\d\d \(.+\)\.\nYOU: at /);
      expect(kept.content).toMatch(/\nRESULTS OF YOUR LAST ACTIONS:\n(?:- .*\n)*- sleep: /);   // its results kept, with where it lay down (Ruling MF)
      expect(seesNow(kept.content)).toBe(false);
      expect(kept.content).not.toContain('PEOPLE:');
      expect(kept.content.length).toBeLessThan(asked.length);
    }
  });
});
