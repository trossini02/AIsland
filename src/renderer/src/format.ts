/** A cost the app couldn't count (final review C1): a paid model's price is unknown. */
export const PRICE_UNKNOWN = 'price unknown';

/**
 * A cost as every screen shows it (Ruling KM): when part of it couldn't be counted, the part that is known with
 * "+ price unknown" beside it ("price unknown" alone when nothing is known), never $0.00; else dollars with cents.
 */
export function costText(usd: number, unknown: boolean): string {
  if (!unknown) return formatUsd(usd);
  return usd > 0 ? `${formatUsd(usd)} + ${PRICE_UNKNOWN}` : PRICE_UNKNOWN;
}

/**
 * A model's cost per hour on Models (re-review 2 M4): with part of its cost unknown, the rate where it was priced, said so;
 * none priced is "price unknown", never $0.
 */
export function perHourText(usd: number | null, unknown: boolean): string {
  if (usd === null) return unknown ? PRICE_UNKNOWN : 'unknown';
  return unknown ? `${formatUsd(usd)} where priced` : formatUsd(usd);
}

/**
 * The same cost split into its figure and its words (Task 8.3 review), for a cell that sets figures large: the dollars are
 * the figure, "+ price unknown" (or "price unknown" alone) are words and are set as words. Joined with a space they read
 * exactly as costText.
 */
export function costParts(usd: number, unknown: boolean): { figure: string | null; words: string | null } {
  if (!unknown) return { figure: formatUsd(usd), words: null };
  return usd > 0 ? { figure: formatUsd(usd), words: `+ ${PRICE_UNKNOWN}` } : { figure: null, words: PRICE_UNKNOWN };
}

/** Dollars with cents; a real cost below one cent never reads as $0.00. */
export function formatUsd(usd: number): string {
  if (usd > 0 && usd < 0.005) return 'under $0.01';
  return `$${usd.toFixed(2)}`;
}

const perMillion = (n: number): string => `$${Number(n.toFixed(n < 1 ? 3 : 2))}`;

/** A model price in plain words: "free", "price unknown", or dollars per million tokens in and out. */
export function formatPrice(price: { input: number; output: number } | null): string {
  if (price === null) return 'price unknown';
  if (price.input === 0 && price.output === 0) return 'free';
  return `${perMillion(price.input)} in / ${perMillion(price.output)} out per million`;
}

export interface IslandClock { day: number; time: string; hour: number }

const CLOCK = /^Day (\d+), (\d{2}):(\d{2})$/;

/** Splits the island clock label ("Day 2, 14:30") into its parts; null for anything else. */
export function parseClock(label: string | undefined): IslandClock | null {
  const m = CLOCK.exec(label ?? '');
  if (!m) return null;
  const [hh, mm] = [Number(m[2]), Number(m[3])];
  return { day: Number(m[1]), time: `${m[2]}:${m[3]}`, hour: hh + mm / 60 };
}

/** How long a run has gone in real time, in words (audit P2-9: "0:00" read as broken): "under 1 min", "4 min", "2 h 05 min". */
export function runningFor(seconds: number): string {
  const m = Math.floor(Math.max(0, seconds) / 60);
  if (m < 1) return 'under 1 min';
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min`;
}
