import type { AgentId, RunConfig } from '../../shared/config';
import type { AgentBody, Item } from '../../shared/entities';
import { dist2 } from '../../shared/geometry';
import { DEAL, itemText, parseSide, sideEmpty, sideKinds, sideText, type DealSide, type Offer } from '../deals';
import { coinsText } from '../economy';
import { letGo } from '../law/ownership';
import { mayUse } from '../owned';
import { agentByName, type Refusal } from '../sight';
import { REACH } from '../world';
import { bagFull } from '../bag';
import { grab, handReach, stoppedShort, walkUpTo } from './hands';
import { AGENT_PARAM } from './params';
import { hasTool, type ToolContext, type ToolDef, type ToolResult } from './registry';

/**
 * Spec §12.1: paying and trading exist with Money on and more than one agent, the same tools for every agent; a lone
 * agent has nobody to pay or trade with (Ruling DH).
 */
export const moneyRun = (run: RunConfig): boolean => run.world.money === true && run.agents.length > 1;
const BROKEN: ToolResult = { ok: false, message: "That didn't work." };

/** Any agent by name, alive or dead, the caller included; a hider more than 4 m off is refused (agentByName, Ruling GH). */
const agentNamed = (ctx: ToolContext, raw: string): AgentBody | Refusal | null => agentByName(ctx.world, ctx.agent.pos, raw);
const nobody = (raw: string): ToolResult => ({ ok: false, message: `There's nobody called ${raw.trim()} here.` });

// ---------- pay ----------

/** Why `payer` can't pay `coins` to `to` now (wherever they stand), or null. */
function payRefusal(payer: AgentBody, to: AgentBody, coins: number): string | null {
  if (to.id === payer.id) return "You can't pay yourself.";
  if (!to.alive) return `${to.name} isn't alive.`;
  if (payer.coins < coins) return `You have only ${coinsText(payer.coins)}.`;
  return null;
}

function handOverCoins(ctx: ToolContext, to: AgentBody, coins: number): ToolResult {
  const { agent } = ctx;
  agent.coins -= coins;
  to.coins += coins;
  ctx.emit({ type: 'pay', from: agent.id, to: to.id, coins });
  ctx.sys.sightings?.tell(to.id, `${agent.name} paid you ${coinsText(coins)}.`);
  return { ok: true, message: `You paid ${to.name} ${coinsText(coins)}.` };
}

function pay(ctx: ToolContext, args: Record<string, unknown>): ToolResult {
  const { agent } = ctx;
  const raw = String(args.agent);
  const coins = Number(args.coins);
  if (!Number.isInteger(coins)) return { ok: false, message: 'coins must be a whole number.' };
  const to = agentNamed(ctx, raw);
  if (to && 'message' in to) return to;
  if (!to) return nobody(raw);
  const no = payRefusal(agent, to, coins);
  if (no) return { ok: false, message: no };
  const reach = handReach(agent, to);                           // Ruling GN: a climber is out of reach from the ground
  if (typeof reach === 'object') return reach;
  if (reach === 'near') return handOverCoins(ctx, to, coins);
  // Out of reach: walk to where they stand now, then pay only if they are still close (no endless chase).
  return walkUpTo(ctx, to.pos, to.name, REACH, () => {
    const near = handReach(agent, to);
    if (typeof near === 'object') return near;
    if (near === 'far') return stoppedShort(dist2(agent.pos, to.pos));
    const again = payRefusal(agent, to, coins);
    return again ? { ok: false, message: again } : handOverCoins(ctx, to, coins);
  });
}

// ---------- the goods on one side of a trade ----------

/** Held and the holder's own, or nobody's: what a trade may move (Ruling BU: stolen goods can't be traded on). */
const ownedBy = (ctx: ToolContext, item: Item, holder: AgentId): boolean => mayUse(item, holder, ctx.sys.homes);   // Ruling GQ's one check

type Picked = { items: Item[] } | { missing: string } | { notOwn: Item };

/**
 * The distinct held items `holder` would hand over for `side`, in order: an id must be held, a kind takes any one held
 * item of that kind not named or picked already, its own first. The first that can't be had says why (`missing`: the
 * word as a sentence names it; `notOwn`: the held item that isn't the holder's).
 */
function pickItems(ctx: ToolContext, holder: AgentBody, side: DealSide): Picked {
  const held = holder.inventory.map((id) => ctx.world.items.get(id)).filter((it): it is Item => !!it);
  const named = new Set(side.items.filter((i) => i.includes('#')));
  const used = new Set<string>();
  const out: Item[] = [];
  for (const want of side.items) {
    let item: Item | undefined;
    if (want.includes('#')) item = used.has(want) ? undefined : held.find((it) => it.id === want);
    else {
      const free = held.filter((it) => it.kind === want && !used.has(it.id) && !named.has(it.id));
      item = free.find((it) => ownedBy(ctx, it, holder.id)) ?? free[0];
    }
    if (!item) return { missing: itemText(want) };
    if (!ownedBy(ctx, item, holder.id)) return { notOwn: item };
    used.add(item.id);
    out.push(item);
  }
  return { items: out };
}

// ---------- offer_trade ----------

/** How the one offered a trade can answer: only with the answer tools the run has (Ruling GB). */
function answerLine(ctx: ToolContext): string {
  const tools = ['accept_trade', 'decline_trade'].filter((n) => hasTool(ctx, n));
  return tools.length ? ` Answer with ${tools.join(' or ')} within an island hour.` : '';
}

function offerTrade(ctx: ToolContext, args: Record<string, unknown>): ToolResult {
  const { world, agent } = ctx;
  const deals = ctx.sys.deals;
  if (!deals) return BROKEN;
  const give = parseSide(String(args.give));
  if ('error' in give) return { ok: false, message: give.error };
  const want = parseSide(String(args.want));
  if ('error' in want) return { ok: false, message: want.error };
  if (sideEmpty(give) || sideEmpty(want)) return { ok: false, message: 'Say what you give and what you want.' };
  const raw = String(args.agent);
  const to = agentNamed(ctx, raw);
  if (to && 'message' in to) return to;
  if (!to) return nobody(raw);
  if (to.id === agent.id) return { ok: false, message: "You can't trade with yourself." };
  if (!to.alive) return { ok: false, message: `${to.name} isn't alive.` };
  const d = dist2(agent.pos, to.pos);
  if (d > DEAL.offerRange) {
    return { ok: false, message: `${to.name} is too far away to hear your offer (${Math.round(d)} m). Get within ${DEAL.offerRange} m.` };
  }
  if (deals.openFrom(agent.id).length >= DEAL.maxOpen) return { ok: false, message: `You already have ${DEAL.maxOpen} open offers.` };
  const mine = pickItems(ctx, agent, give);
  if ('missing' in mine) return { ok: false, message: `You aren't holding ${mine.missing}.` };
  if ('notOwn' in mine) return { ok: false, message: `${mine.notOwn.id} isn't yours to trade.` };
  if (agent.coins < give.coins) return { ok: false, message: `You have only ${coinsText(agent.coins)}.` };

  const until = world.t + (DEAL.lastsIslandHours / 24) * world.clock.dayLengthSec;
  const o = deals.offer({ from: agent.id, to: to.id, give, want, until });
  ctx.emit({ type: 'deal', id: o.id, action: 'offer', from: o.from, to: o.to, give: sideKinds(give), want: sideKinds(want) });
  const terms = `${sideText(give)} for ${sideText(want)} (${o.id})`;
  ctx.sys.sightings?.tell(to.id, `${agent.name} offers you ${terms}.${answerLine(ctx)}`);
  return { ok: true, message: `You offered ${to.name} ${terms}.` };
}

// ---------- accept_trade and decline_trade ----------

/** "offer#4" (also "4" or "#4"). */
const offerId = (raw: unknown): string => {
  const s = String(raw ?? '').trim().toLowerCase();
  return /^#?\d+$/.test(s) ? `offer#${s.replace('#', '')}` : s;
};

/**
 * The open offer made to the caller under that id, or the words saying there is none, followed by the caller's open
 * offers by id when it has any (an offer named by its terms, 7.10B).
 */
function openOfferFor(ctx: ToolContext, raw: unknown): Offer | ToolResult {
  const id = offerId(raw);
  const open = (o: Offer | undefined): o is Offer => o !== undefined && o.to === ctx.agent.id && ctx.world.t < o.until;
  const o = ctx.sys.deals?.get(id);
  if (open(o)) return o;
  const mine = (ctx.sys.deals?.openTo(ctx.agent.id) ?? []).filter(open);
  const ids = mine.map((m) => `${m.id} (${ctx.world.agents.get(m.from)?.name ?? m.from} offers you ${sideText(m.give)} for ${sideText(m.want)})`);
  const hint = ids.length ? ` Name an offer by its id: ${ids.join('; ')}.` : '';
  return { ok: false, message: `There's no open offer called ${id || raw} for you.${hint}` };
}

/** What both sides would hand over now, or why the trade falls through (in words both agents are told). */
function settle(ctx: ToolContext, o: Offer, from: AgentBody, to: AgentBody): { give: Item[]; want: Item[] } | string {
  if (!from.alive) return `${from.name} isn't alive.`;
  const give = pickItems(ctx, from, o.give);
  if ('missing' in give) return `${from.name} no longer has ${give.missing}.`;
  if ('notOwn' in give) return `${give.notOwn.id} isn't ${from.name}'s to trade.`;
  if (from.coins < o.give.coins) return `${from.name} no longer has ${coinsText(o.give.coins)}.`;
  const want = pickItems(ctx, to, o.want);
  if ('missing' in want) return `${to.name} doesn't have ${want.missing}.`;
  if ('notOwn' in want) return `${want.notOwn.id} isn't ${to.name}'s to trade.`;
  if (to.coins < o.want.coins) return `${to.name} doesn't have ${coinsText(o.want.coins)}.`;
  return { give: give.items, want: want.items };
}

/**
 * Moves the items, each becoming its receiver's: into its bag if there's room, otherwise let go of at its feet (`letGo`,
 * Task 3.8: nobody's outside the receiver's home).
 */
function receiveAll(ctx: ToolContext, receiver: AgentBody, items: Item[]): void {
  for (const it of items) {
    it.owner = receiver.id;
    if (bagFull(ctx.world, receiver, it.kind)) letGo(ctx.world, receiver, it, ctx.sys.homes);
    else grab(ctx.world, receiver, it);
  }
}

/**
 * Checks both sides once more and swaps everything at once, or nothing: a trade that can't complete moves nothing,
 * closes the offer, logs a `fail` and tells both agents why (Review Focus 6).
 */
function swap(ctx: ToolContext, o: Offer, from: AgentBody): ToolResult {
  const to = ctx.agent;
  const deals = ctx.sys.deals!;
  const kinds = { give: sideKinds(o.give), want: sideKinds(o.want) };
  const ready = settle(ctx, o, from, to);
  deals.close(o.id);
  if (typeof ready === 'string') {
    const why = `The trade fell through: ${ready}`;
    ctx.emit({ type: 'deal', id: o.id, action: 'fail', from: o.from, to: o.to, ...kinds });
    ctx.sys.sightings?.tell(from.id, why);
    return { ok: false, message: why };
  }
  // Everything leaves both pairs of hands before anything arrives, so a full-handed one-for-one swap fits.
  const out = new Set([...ready.give, ...ready.want].map((it) => it.id));
  for (const a of [from, to]) a.inventory = a.inventory.filter((id) => !out.has(id));
  receiveAll(ctx, to, ready.give);
  receiveAll(ctx, from, ready.want);
  from.coins += o.want.coins - o.give.coins;
  to.coins += o.give.coins - o.want.coins;
  ctx.emit({
    type: 'deal', id: o.id, action: 'accept', from: o.from, to: o.to,
    give: { items: ready.give.map((it) => it.kind), coins: o.give.coins }, want: { items: ready.want.map((it) => it.kind), coins: o.want.coins },
  });
  const [gave, got] = [sideText(o.want), sideText(o.give)];
  ctx.sys.sightings?.tell(from.id, `${to.name} accepted your offer (${o.id}): you gave ${got} and got ${gave}.`);
  return { ok: true, message: `You traded with ${from.name}: you gave ${gave} and got ${got}.` };
}

function acceptTrade(ctx: ToolContext, args: Record<string, unknown>): ToolResult {
  const { world, agent } = ctx;
  if (!ctx.sys.deals) return BROKEN;
  const o = openOfferFor(ctx, args.offer);
  if (!('id' in o)) return o;
  const from = world.agents.get(o.from);
  if (!from) return BROKEN;
  // A trade that can't complete falls through now, before any walk; one that can is checked again on arrival.
  if (!from.alive || typeof settle(ctx, o, from, agent) === 'string') return swap(ctx, o, from);
  const reach = handReach(agent, from);                         // Ruling GN: hand to hand
  if (typeof reach === 'object') return reach;
  if (reach === 'near') return swap(ctx, o, from);
  return walkUpTo(ctx, from.pos, from.name, REACH, () => {
    const again = handReach(agent, from);
    if (typeof again === 'object') return again;
    if (again === 'far') return stoppedShort(dist2(agent.pos, from.pos));
    const still = openOfferFor(ctx, o.id);
    return 'id' in still ? swap(ctx, still, from) : still;
  });
}

function declineTrade(ctx: ToolContext, args: Record<string, unknown>): ToolResult {
  const { world, agent } = ctx;
  if (!ctx.sys.deals) return BROKEN;
  const o = openOfferFor(ctx, args.offer);
  if (!('id' in o)) return o;
  ctx.sys.deals.close(o.id);
  ctx.emit({ type: 'deal', id: o.id, action: 'decline', from: o.from, to: o.to, give: sideKinds(o.give), want: sideKinds(o.want) });
  const fromName = world.agents.get(o.from)?.name ?? 'Someone';
  ctx.sys.sightings?.tell(o.from, `${agent.name} declined your offer (${o.id}).`);
  return { ok: true, message: `You declined ${fromName}'s offer (${o.id}).` };
}

const OFFER_PARAM = { type: 'string' as const, required: true, description: 'Like offer#4.' };

export const MONEY_TOOLS: ToolDef[] = [
  {
    name: 'pay', stage: 5, kind: 'activity', category: 'talking', available: moneyRun,
    params: {
      agent: AGENT_PARAM,
      coins: { type: 'number', required: true, min: 1, description: 'How many of yours, a whole number.' },
    },
    description: 'Give coins to another agent.',
    run: pay,
  },
  {
    name: 'offer_trade', stage: 5, kind: 'instant', category: 'talking', available: moneyRun,
    params: {
      agent: AGENT_PARAM,
      give: {
        type: 'string', required: true,
        description: `Up to ${DEAL.maxItems} of your own held items (ids or kinds) and/or coins, comma-separated, like "shell#3, 2 coins".`,
      },
      want: {
        type: 'string', required: true,
        description: 'The same from them, like "fish".',
      },
    },
    description: `They must be within ${DEAL.offerRange} m. They can accept or decline within an island hour; nothing changes hands until they accept. Up to ${DEAL.maxOpen} open offers.`,
    run: offerTrade,
  },
  {
    name: 'accept_trade', stage: 5, kind: 'activity', category: 'talking', available: moneyRun,
    params: { offer: OFFER_PARAM },
    description: 'Walks up to whoever offered it; both sides change hands at once.',
    run: acceptTrade,
  },
  {
    name: 'decline_trade', stage: 5, kind: 'instant', category: 'talking', available: moneyRun,
    params: { offer: OFFER_PARAM },
    description: 'Turn down a trade offered to you.',
    run: declineTrade,
  },
];
