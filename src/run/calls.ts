import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import type { CallLine } from '../shared/calls';

/** The run's log of model calls (Line A1): append-only, one JSON line each, beside events.jsonl. */
export const CALLS_FILE = 'calls.jsonl';

/** A text at least this long is written once, as a blob, and named by its sha256 wherever it comes again. */
export const BLOB_MIN = 256;
/**
 * An object or list whose JSON is at least this long, once its long texts are named, is written once the same way: the
 * answer schema, the same in every call, would otherwise be most of each line (about 30 KB of a 33 KB line).
 */
export const BLOB_JSON_MIN = 4096;

/** Fields that could carry a key, by name: never written, whatever a request or reply holds (Line A1). */
const SECRET_FIELD = /^(authorization|proxy-authorization|x-api-key|api[-_]?key|x-goog-api-key)$/i;

export type CallEntry = Extract<CallLine, { kind: 'call' }>;
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex');

/** A request's message list as last written for one agent's kind of call: its name, and each item's JSON as written. */
interface WrittenList { sha: string; items: string[] }

/**
 * Packs calls for calls.jsonl, one session of a run's store (Line A1). It remembers what is already in the file this
 * session, so that each long text, large object and message is written once.
 *
 * A call's lines are a blob line for each long text not written before, then the call itself, with `{"$blob": sha256}`
 * in each long text's place, `{"$blobJson": sha256}` in each large object's, and no field that could carry a key.
 *
 * The request's `messages` (the rolling window, which every request sends again with a turn or two more) is written as
 * a list blob (review I5): `{"kind":"blob","sha256":S,"list":{"base":B,"keep":k,"add":[...]}}` means "the first k items
 * of list B, then `add`", with B the list last written for the same agent and kind of call (null, and k 0, for none),
 * and S the sha256 of the whole list's JSON as packed. The request names it `{"$blobList": S}`. A window that drops its
 * oldest turns, or an Anthropic request whose cache mark moved, keeps what it shares from the start.
 *
 * `pack` changes nothing: `commit()` is called once its lines are really on the disk, so a write that fails never
 * leaves a later call naming a text or list that isn't in the file (review I1).
 */
/** How many written blobs a session remembers (CallPacker). */
const BLOBS_KEPT = 100_000;

export class CallPacker {
  private readonly seen = new Set<string>();
  private readonly lists = new Map<string, WrittenList>();

  /**
   * `keep`: how many written blobs it remembers (final review M4: a week-long run writes about a million). Past that the
   * oldest are forgotten, and one that comes back is written again: a second copy of a blob reads back the same.
   */
  constructor(private readonly keep = BLOBS_KEPT) {}

  pack(c: CallEntry): { lines: string[]; commit: () => void } {
    const { lines, written, list } = packCall(c, this.seen, this.lists);
    return {
      lines,
      commit: () => {
        for (const k of written) this.seen.add(k);
        for (const k of this.seen) {
          if (this.seen.size <= this.keep) break;
          this.seen.delete(k);
        }
        if (list) this.lists.set(list.slot, list.written);
      },
    };
  }
}

/** Which earlier list a request's messages are written against: the same agent's, for the same kind of call. */
const slotOf = (c: CallEntry): string => `${c.agentId} ${c.purpose} ${c.condition ?? ''}`;

function packCall(c: CallEntry, seen: ReadonlySet<string>, lists: ReadonlyMap<string, WrittenList>): {
  lines: string[]; written: string[]; list: { slot: string; written: WrittenList } | null;
} {
  const blobs: string[] = [];
  const fresh = new Set<string>();
  let list: { slot: string; written: WrittenList } | null = null;
  // A text is named {"$blob": sha256 of the text}; an object or list {"$blobJson": sha256 of its JSON}, so the two never mix.
  const named = (field: 'text' | 'json', value: unknown, json: string): Record<string, string> => {
    const sha = sha256(json);
    const key = `${field} ${sha}`;
    if (!seen.has(key) && !fresh.has(key)) {
      fresh.add(key);
      blobs.push(`{"kind":"blob","sha256":"${sha}","${field}":${field === 'text' ? JSON.stringify(value) : json}}`);
    }
    return field === 'text' ? { $blob: sha } : { $blobJson: sha };
  };
  // Inside out: a long text is named first, then an object or list still long with its texts named.
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string') return v.length < BLOB_MIN ? v : named('text', v, v);
    let packed: unknown;
    if (Array.isArray(v)) packed = v.map(walk);
    else if (isObject(v)) packed = Object.fromEntries(Object.entries(v).filter(([k]) => !SECRET_FIELD.test(k)).map(([k, x]) => [k, walk(x)]));
    else return v;
    const json = JSON.stringify(packed);
    return json.length < BLOB_JSON_MIN ? packed : named('json', packed, json);
  };
  // The request's messages: what they share from the start with the list last written for this slot, then the rest.
  const messages = (items: unknown[]): Record<string, string> => {
    const json = items.map((x) => JSON.stringify(walk(x)) ?? 'null');
    const sha = sha256(`[${json.join(',')}]`);
    const key = `list ${sha}`;
    const slot = slotOf(c);
    if (!seen.has(key) && !fresh.has(key)) {
      const before = lists.get(slot);
      let keep = 0;
      while (before && keep < before.items.length && keep < json.length && before.items[keep] === json[keep]) keep++;
      const base = before && keep > 0 ? `"${before.sha}"` : 'null';
      fresh.add(key);
      blobs.push(`{"kind":"blob","sha256":"${sha}","list":{"base":${base},"keep":${keep},"add":[${json.slice(keep).join(',')}]}}`);
    }
    list = { slot, written: { sha, items: json } };
    return { $blobList: sha };
  };
  const request = (v: unknown): unknown => {
    if (!isObject(v) || !Array.isArray(v.messages)) return walk(v);
    const packed = Object.fromEntries(Object.entries(v).filter(([k]) => !SECRET_FIELD.test(k))
      .map(([k, x]) => [k, k === 'messages' ? messages(x as unknown[]) : walk(x)]));
    const json = JSON.stringify(packed);
    return json.length < BLOB_JSON_MIN ? packed : named('json', packed, json);
  };
  const { kind, ...rest } = c;
  const top = Object.fromEntries(Object.entries(rest).filter(([k]) => !SECRET_FIELD.test(k)).map(([k, x]) => [k, k === 'request' ? request(x) : walk(x)]));
  return { lines: [...blobs, JSON.stringify({ kind, ...top })], written: [...fresh], list };
}

/** Every line of a JSONL file that parses, in order; a damaged or cut-off line is skipped. */
function jsonLines(file: string): unknown[] {
  const out: unknown[] = [];
  const take = (line: string): void => {
    if (!line.trim()) return;
    try { out.push(JSON.parse(line)); } catch { /* cut off by a crash, or damaged */ }
  };
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(1 << 16);
    const decoder = new StringDecoder('utf8');
    let rest = '';
    for (;;) {
      const n = fs.readSync(fd, buf, 0, buf.length, null);
      if (n === 0) break;
      const lines = (rest + decoder.write(buf.subarray(0, n))).split('\n');
      rest = lines.pop() ?? '';
      lines.forEach(take);
    }
    take(rest + decoder.end());
  } finally {
    fs.closeSync(fd);
  }
  return out;
}

/**
 * Every call in a run folder's calls.jsonl, in the order written, rebuilt whole: each blob's text, object and message list
 * back in its place, so each `request` is the full body that was sent (review I5), exactly as it was recorded (less any
 * field that could carry a key). None without the file (a run from before Line A1). A name whose blob isn't in the file
 * (it can't be, unless the file was damaged) is left as it is written, `{"$blob": ...}`, so it shows.
 *
 * A large object (the answer schema) is rebuilt once and the same object is given to every call that names it, so a
 * long run reads back without a copy per call: change a call's copy of it, and the others' change too.
 */
export function readCalls(dir: string): CallEntry[] {
  const file = path.join(dir, CALLS_FILE);
  if (!fs.existsSync(file)) return [];
  const texts = new Map<string, string>();
  const objects = new Map<string, unknown>();
  const rebuilt = new Map<string, unknown>();
  /** Each message list's items as written (texts still named); null when its base isn't in the file. */
  const lists = new Map<string, unknown[] | null>();
  const calls: CallEntry[] = [];
  const restore = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(restore);
    if (isObject(v)) {
      const keys = Object.keys(v);
      if (keys.length === 1 && typeof v.$blob === 'string' && texts.has(v.$blob)) return texts.get(v.$blob);
      if (keys.length === 1 && typeof v.$blobJson === 'string' && objects.has(v.$blobJson)) {
        if (!rebuilt.has(v.$blobJson)) rebuilt.set(v.$blobJson, restore(objects.get(v.$blobJson)));   // may name texts in turn
        return rebuilt.get(v.$blobJson);
      }
      if (keys.length === 1 && typeof v.$blobList === 'string' && lists.get(v.$blobList)) return lists.get(v.$blobList)!.map(restore);
      return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, restore(x)]));
    }
    return v;
  };
  for (const line of jsonLines(file)) {
    if (!isObject(line)) continue;
    if (line.kind === 'blob' && typeof line.sha256 === 'string') {
      if (typeof line.text === 'string') texts.set(line.sha256, line.text);
      else if ('json' in line) objects.set(line.sha256, line.json);
      else if (isObject(line.list) && !lists.get(line.sha256)) {
        const { base, keep, add } = line.list;
        const head = base === null ? [] : typeof base === 'string' ? lists.get(base) : null;
        lists.set(line.sha256, head && Array.isArray(add) && typeof keep === 'number' ? [...head.slice(0, keep), ...add] : null);
      }
    } else if (line.kind === 'call') calls.push(restore(line) as CallEntry);
  }
  return calls;
}
