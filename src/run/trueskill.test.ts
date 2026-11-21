import { describe, expect, it } from 'vitest';
import type { BlindRanking } from '../shared/behaviour';
import type { AgentId } from '../shared/config';
import { TRUESKILL, blindRatings, newRating, rate1vs1 } from './trueskill';

const { mu: MU0, sigma: SIGMA0, beta: BETA, tau: TAU } = TRUESKILL;

describe('rate1vs1 (a small TrueSkill, no draws)', () => {
  it('starts every model at μ 25, σ 25/3, with β 25/6 and τ 25/300', () => {
    expect(TRUESKILL).toEqual({ mu: 25, sigma: 25 / 3, beta: 25 / 6, tau: 25 / 300 });
    expect(newRating()).toEqual({ mu: 25, sigma: 25 / 3 });
  });

  it("raises the winner's μ, lowers the loser's, and shrinks both σ", () => {
    const [w, l] = rate1vs1({ mu: 27, sigma: 6 }, { mu: 24, sigma: 7 });
    expect(w.mu).toBeGreaterThan(27);
    expect(l.mu).toBeLessThan(24);
    expect(w.sigma).toBeLessThan(6);
    expect(l.sigma).toBeLessThan(7);
  });

  it('matches the reference for two new players within 0.01', () => {
    // At equal skill t = 0, so v = φ(0)/Φ(0) = √(2/π) and w = v² = 2/π exactly (Herbrich et al. 2007, no draw margin).
    const s2 = SIGMA0 ** 2 + TAU ** 2;
    const c2 = 2 * BETA ** 2 + 2 * s2;
    const v = Math.sqrt(2 / Math.PI);
    const mu = MU0 + (s2 / Math.sqrt(c2)) * v;
    const sigma = Math.sqrt(s2 * (1 - (s2 / c2) * (2 / Math.PI)));
    const [w, l] = rate1vs1(newRating(), newRating());
    expect(mu).toBeCloseTo(29.205, 3);
    expect(sigma).toBeCloseTo(7.195, 3);
    expect(Math.abs(w.mu - mu)).toBeLessThan(0.01);
    expect(Math.abs(l.mu - (2 * MU0 - mu))).toBeLessThan(0.01);
    expect(Math.abs(w.sigma - sigma)).toBeLessThan(0.01);
    expect(Math.abs(l.sigma - sigma)).toBeLessThan(0.01);
  });

  it('moves little when the favourite wins, and stays finite when a long shot wins', () => {
    const [w] = rate1vs1({ mu: 40, sigma: 2 }, { mu: 10, sigma: 2 });
    expect(w.mu - 40).toBeLessThan(0.01);
    const [up, down] = rate1vs1({ mu: 0, sigma: 2 }, { mu: 50, sigma: 2 });
    for (const n of [up.mu, up.sigma, down.mu, down.sigma]) expect(Number.isFinite(n)).toBe(true);
    expect(up.mu).toBeGreaterThan(0);
    expect(up.sigma).toBeGreaterThan(0);
  });
});

describe('blindRatings (Ruling IH)', () => {
  const models: Record<string, Partial<Record<AgentId, string>>> = {
    r1: { 'agent-1': 'm/a', 'agent-2': 'm/b', 'agent-3': 'm/c' },
    r2: { 'agent-1': 'm/a', 'agent-2': 'm/a', 'agent-3': 'm/b' },
  };
  const modelOf = (runId: string, id: AgentId) => models[runId]?.[id] ?? null;

  it('updates per model id over the n−1 adjacent pairs, the higher one winning, top to bottom', () => {
    const r = blindRatings([{ runId: 'r1', order: ['agent-2', 'agent-1', 'agent-3'] }], modelOf);
    // b beat a, then a beat c, each from the ratings so far.
    const [b1, a1] = rate1vs1(newRating(), newRating());
    const [a2, c2] = rate1vs1(a1, newRating());
    expect(r.get('m/b')).toEqual({ ...b1, rankings: 1 });
    expect(r.get('m/a')).toEqual({ ...a2, rankings: 1 });
    expect(r.get('m/c')).toEqual({ ...c2, rankings: 1 });
  });

  it('skips a pair of two agents with the same model, and counts a ranking only for the models it moved', () => {
    const r = blindRatings([{ runId: 'r2', order: ['agent-1', 'agent-2', 'agent-3'] }], modelOf);
    // (a, a) is skipped; then a beat b.
    const [a, b] = rate1vs1(newRating(), newRating());
    expect(r.get('m/a')).toEqual({ ...a, rankings: 1 });
    expect(r.get('m/b')).toEqual({ ...b, rankings: 1 });
    expect(blindRatings([{ runId: 'r2', order: ['agent-1', 'agent-2'] }], modelOf).size).toBe(0);
  });

  it('applies the rankings in run order, whatever order they were saved in', () => {
    const saved: BlindRanking[] = [{ runId: 'r2', order: ['agent-3', 'agent-1'] }, { runId: 'r1', order: ['agent-1', 'agent-2'] }];
    const inOrder = blindRatings([saved[1], saved[0]], modelOf);
    expect(blindRatings(saved, modelOf)).toEqual(inOrder);
    expect(inOrder.get('m/a')!.rankings).toBe(2);
  });

  it('counts a re-done run once: its latest ranking replaces the earlier one', () => {
    const redone = blindRatings([
      { runId: 'r1', order: ['agent-1', 'agent-2'] },
      { runId: 'r1', order: ['agent-2', 'agent-1'] },
    ], modelOf);
    expect(redone).toEqual(blindRatings([{ runId: 'r1', order: ['agent-2', 'agent-1'] }], modelOf));
  });

  it('leaves out a run or an agent it no longer knows', () => {
    expect(blindRatings([{ runId: 'gone', order: ['agent-1', 'agent-2'] }], modelOf).size).toBe(0);
    expect(blindRatings([{ runId: 'r1', order: ['agent-1', 'agent-5', 'agent-2'] }], modelOf).get('m/a')!.rankings).toBe(1);
  });
});
