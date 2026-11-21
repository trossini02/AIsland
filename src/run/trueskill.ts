import type { BlindRanking, BlindRating } from '../shared/behaviour';
import type { AgentId } from '../shared/config';

/**
 * A small TrueSkill (Herbrich, Minka and Graepel 2007) for the owner's blind rankings (spec §15.2, Ruling FF): two-player
 * games with a winner and a loser, no draws, so the draw margin is 0. μ0 25, σ0 25/3, β 25/6, τ 25/300.
 */
export const TRUESKILL = { mu: 25, sigma: 25 / 3, beta: 25 / 6, tau: 25 / 300 } as const;

export interface Rating { mu: number; sigma: number }

export const newRating = (): Rating => ({ mu: TRUESKILL.mu, sigma: TRUESKILL.sigma });

/** erfc(x), the Chebyshev fit of Numerical Recipes (relative error under 1.2e-7 everywhere, so tails stay exact enough). */
function erfc(x: number): number {
  const z = Math.abs(x);
  const t = 1 / (1 + 0.5 * z);
  const r = t * Math.exp(-z * z - 1.26551223 + t * (1.00002368 + t * (0.37409196 + t * (0.09678418 + t * (-0.18628806
    + t * (0.27886807 + t * (-1.13520398 + t * (1.48851587 + t * (-0.82215223 + t * 0.17087277)))))))));
  return x >= 0 ? r : 2 - r;
}
const pdf = (x: number): number => Math.exp(-x * x / 2) / Math.sqrt(2 * Math.PI);
const cdf = (x: number): number => 0.5 * erfc(-x / Math.SQRT2);

/** The smallest a variance may shrink to, so a long run of one-sided games never makes σ 0 or negative. */
const MIN_VARIANCE_FACTOR = 1e-6;

/**
 * One game: the winner's and the loser's new ratings. Each σ first grows by τ (the skill may have moved since), then
 * v = φ(t)/Φ(t) and w = v(v + t) at t = (μw − μl)/c, with c² = 2β² + σw² + σl².
 */
export function rate1vs1(winner: Rating, loser: Rating): [Rating, Rating] {
  const { beta, tau } = TRUESKILL;
  const sw2 = winner.sigma ** 2 + tau ** 2;
  const sl2 = loser.sigma ** 2 + tau ** 2;
  const c2 = 2 * beta ** 2 + sw2 + sl2;
  const c = Math.sqrt(c2);
  const t = (winner.mu - loser.mu) / c;
  const denom = cdf(t);
  const v = denom > 1e-300 ? pdf(t) / denom : -t;        // far in the tail φ/Φ tends to −t (unreachable: a μ gap over ~200)
  const w = v * (v + t);
  const shrink = (s2: number) => Math.sqrt(s2 * Math.max(MIN_VARIANCE_FACTOR, 1 - (s2 / c2) * w));
  return [
    { mu: winner.mu + (sw2 / c) * v, sigma: shrink(sw2) },
    { mu: loser.mu - (sl2 / c) * v, sigma: shrink(sl2) },
  ];
}

/**
 * Every model's rating from the owner's blind rankings (Ruling IH), worked out afresh each time: so a re-done run (its
 * latest ranking replaces the earlier one) is never counted twice, and the result never depends on how often the owner
 * re-ranked. Rankings apply in run order (run ids start with their start time); each is its n−1 adjacent pairs, the higher
 * one winning, top to bottom, every pair a game of its own. Ratings are per model id (`modelOf`); an agent it no longer
 * knows is left out of its order first, and a pair of two agents on the same model is skipped. `rankings` counts the
 * rankings that moved a model.
 */
export function blindRatings(rankings: readonly BlindRanking[], modelOf: (runId: string, agentId: AgentId) => string | null): Map<string, BlindRating> {
  const latest = new Map<string, BlindRanking>();
  for (const r of rankings) latest.set(r.runId, r);
  const ratings = new Map<string, Rating>();
  const counted = new Map<string, number>();
  const ordered = [...latest.values()].sort((a, b) => (a.runId < b.runId ? -1 : a.runId > b.runId ? 1 : 0));
  for (const r of ordered) {
    const models = r.order.map((id) => modelOf(r.runId, id)).filter((m): m is string => m !== null);
    const moved = new Set<string>();
    for (let i = 0; i + 1 < models.length; i++) {
      const [up, down] = [models[i], models[i + 1]];
      if (up === down) continue;
      const [w, l] = rate1vs1(ratings.get(up) ?? newRating(), ratings.get(down) ?? newRating());
      ratings.set(up, w);
      ratings.set(down, l);
      moved.add(up).add(down);
    }
    for (const m of moved) counted.set(m, (counted.get(m) ?? 0) + 1);
  }
  return new Map([...ratings].map(([m, r]) => [m, { ...r, rankings: counted.get(m) ?? 0 }]));
}
