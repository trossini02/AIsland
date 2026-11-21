import fs from 'node:fs';
import type { ProviderId } from '../shared/config';

/** The part of Electron's safeStorage that we use. */
export interface SafeStorageLike {
  isEncryptionAvailable(): boolean;
  encryptString(s: string): Buffer;
  decryptString(b: Buffer): string;
}

const PROVIDERS: ProviderId[] = ['openrouter', 'ollama', 'anthropic', 'openai', 'fake'];
const NO_STORAGE = "This computer's secure storage isn't available, so AIsland can't save keys safely.";

/** API keys, encrypted with the operating system's secure storage. The file holds base64 ciphertext only. */
export class KeyStore {
  constructor(private readonly file: string, private readonly safe: SafeStorageLike) {}

  set(p: ProviderId, key: string): { ok: boolean; error?: string } {
    const clean = key.trim();
    if (clean === '') return { ok: false, error: 'Paste your key first.' };
    if (!this.safe.isEncryptionAvailable()) return { ok: false, error: NO_STORAGE };
    const all = this.read();
    all[p] = this.safe.encryptString(clean).toString('base64');
    this.write(all);
    return { ok: true };
  }

  get(p: ProviderId): string | null {
    const stored = this.read()[p];
    if (!stored || !this.safe.isEncryptionAvailable()) return null;
    try {
      return this.safe.decryptString(Buffer.from(stored, 'base64'));
    } catch {
      return null;   // saved on another machine or account: treat as not saved
    }
  }

  has(p: ProviderId): boolean { return typeof this.read()[p] === 'string'; }

  clear(p: ProviderId): void {
    const all = this.read();
    if (!(p in all)) return;
    delete all[p];
    this.write(all);
  }

  status(): Record<ProviderId, boolean> {
    return Object.fromEntries(PROVIDERS.map((p) => [p, this.has(p)])) as Record<ProviderId, boolean>;
  }

  private read(): Partial<Record<ProviderId, string>> {
    try {
      const v: unknown = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      return v && typeof v === 'object' && !Array.isArray(v) ? { ...(v as Record<string, string>) } : {};
    } catch {
      return {};
    }
  }

  private write(all: Partial<Record<ProviderId, string>>): void {
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(all), 'utf8');
    fs.renameSync(tmp, this.file);
  }
}

/**
 * Where each provider makes its keys (audit P1-7), opened in the browser from Settings. Fixed here, so the renderer can only
 * name a provider, never an address. Checked 2026-11-14: OpenRouter's and Anthropic's answer (OpenRouter's goes on to the
 * workspace's key page); OpenAI's turns away scripts but is its documented key page.
 */
export const KEY_PAGES: Partial<Record<ProviderId, string>> = {
  openrouter: 'https://openrouter.ai/settings/keys',
  anthropic: 'https://platform.claude.com/settings/keys',
  openai: 'https://platform.openai.com/api-keys',
};

const usd = (n: unknown): string => `$${(typeof n === 'number' && Number.isFinite(n) ? n : 0).toFixed(2)}`;
const amount = (n: unknown): number | null => (typeof n === 'number' && Number.isFinite(n) ? n : null);

/** What OpenRouter's GET /api/v1/key answers about a key's spending (its `data`; any field may be missing). */
export interface OpenRouterKeyData {
  /** Credit used over the key's whole life. */
  usage?: unknown;
  usage_daily?: unknown;
  usage_weekly?: unknown;
  usage_monthly?: unknown;
  /** The key's spending limit, or null for none. */
  limit?: unknown;
  limit_remaining?: unknown;
  /** How often the limit starts again: "daily", "weekly", "monthly", or null when it never does. */
  limit_reset?: unknown;
}

/** Each way OpenRouter resets a key's limit: the use it counts against it, and how Settings names the period. */
const RESETS: Record<string, { usage: 'usage_daily' | 'usage_weekly' | 'usage_monthly'; period: string }> = {
  daily: { usage: 'usage_daily', period: 'Today' },
  weekly: { usage: 'usage_weekly', period: 'This week' },
  monthly: { usage: 'usage_monthly', period: 'This month' },
};

/**
 * Settings' words on an OpenRouter key's credit (follow-up F1). A limit that starts again each day, week or month is set
 * against that period's use, never the key's lifetime use, so a key with $3.56 used in all and a $5.00 daily limit doesn't
 * read as nearly spent. Without the period's own figure, its use is the limit less what is left; without that either, the
 * lifetime use is named as such. A limit that never resets keeps the lifetime wording; with no limit, it says so.
 */
export function openRouterCredit(d: OpenRouterKeyData): string {
  const lifetime = amount(d.usage);
  const limit = amount(d.limit);
  if (limit === null) return `${lifetime === null ? '' : `Credit used: ${usd(lifetime)}. `}This key has no spending limit.`;
  if (d.limit_reset === null || d.limit_reset === undefined) {
    return lifetime === null ? `Limit: ${usd(limit)}.` : `Credit used: ${usd(lifetime)} (limit: ${usd(limit)}).`;
  }
  const reset = typeof d.limit_reset === 'string' && Object.hasOwn(RESETS, d.limit_reset) ? RESETS[d.limit_reset] : null;
  const resets = reset ? `resets ${d.limit_reset as string}` : 'it resets';
  const remaining = amount(d.limit_remaining);
  const used = (reset ? amount(d[reset.usage]) : null) ?? (remaining === null ? null : Math.max(0, limit - remaining));
  if (used === null) return lifetime === null ? `Limit: ${usd(limit)} (${resets}).` : `Credit used in all: ${usd(lifetime)} (limit: ${usd(limit)}, ${resets}).`;
  const left = Math.max(0, remaining ?? limit - used);
  return `${reset?.period ?? 'This period'}: ${usd(used)} of ${usd(limit)} used, ${usd(left)} left (${resets}).`;
}

/** Asks the provider whether a key works. The message never contains the key. */
export async function testKey(p: ProviderId, key: string, fetchFn: typeof fetch = fetch): Promise<{ ok: boolean; message: string }> {
  if (p === 'anthropic') return testAnthropicKey(key, fetchFn);
  if (p === 'openai') return testOpenAIKey(key, fetchFn);
  if (p !== 'openrouter') return { ok: false, message: "Testing a key isn't available for this provider yet." };
  try {
    const res = await fetchFn('https://openrouter.ai/api/v1/key', {
      method: 'GET', headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(15000),
    });
    if (res.status === 401 || res.status === 403) return { ok: false, message: 'OpenRouter did not accept this key.' };
    if (!res.ok) return { ok: false, message: `OpenRouter answered with an error (${res.status}). Try again in a moment.` };
    const data = ((await res.json()) as { data?: OpenRouterKeyData | null } | null)?.data ?? {};
    return { ok: true, message: `Key works. ${openRouterCredit(data)}` };
  } catch {
    return { ok: false, message: 'Could not reach OpenRouter. Check your internet connection.' };
  }
}

/** Lists models with the key (free, no tokens used). Never follows a redirect, so the key stays with OpenAI. */
async function testOpenAIKey(key: string, fetchFn: typeof fetch): Promise<{ ok: boolean; message: string }> {
  try {
    const res = await fetchFn('https://api.openai.com/v1/models', {
      method: 'GET', headers: { Authorization: `Bearer ${key}` }, redirect: 'error', signal: AbortSignal.timeout(15000),
    });
    if (res.status === 401 || res.status === 403) return { ok: false, message: 'OpenAI did not accept this key.' };
    if (!res.ok) return { ok: false, message: `OpenAI answered with an error (${res.status}). Try again in a moment.` };
    return { ok: true, message: 'Key works.' };
  } catch {
    return { ok: false, message: 'Could not reach OpenAI. Check your internet connection.' };
  }
}

/** Lists models with the key (free, no tokens used). The message never contains the key. */
async function testAnthropicKey(key: string, fetchFn: typeof fetch): Promise<{ ok: boolean; message: string }> {
  try {
    const res = await fetchFn('https://api.anthropic.com/v1/models?limit=1', {
      method: 'GET', headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' }, redirect: 'error', signal: AbortSignal.timeout(15000),
    });
    if (res.status === 401 || res.status === 403) return { ok: false, message: 'Anthropic did not accept this key.' };
    if (!res.ok) return { ok: false, message: `Anthropic answered with an error (${res.status}). Try again in a moment.` };
    return { ok: true, message: 'Key works.' };
  } catch {
    return { ok: false, message: 'Could not reach Anthropic. Check your internet connection.' };
  }
}
