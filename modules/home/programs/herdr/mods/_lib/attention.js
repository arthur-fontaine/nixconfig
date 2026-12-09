// What needs the person (O8): agents blocked, then done (finished while unseen), most recent
// first. nix-status's jump reads the same order; pure, `attention` prefix. The statuses' rank and
// meaning are conventions/status.js's.

import { CONV_RANK, convNeedsYou } from "../../conventions/status.js";

export const attentionWants = convNeedsYou;

// The ones that need the person, in the order jump visits them. seq: higher = changed later.
export function attentionList(list) {
  return list.filter((a) => attentionWants(a.status)).sort((a, b) => CONV_RANK[b.status] - CONV_RANK[a.status] || (b.seq ?? 0) - (a.seq ?? 0));
}

// Jump's target: the first one not already focused, else the first.
export function attentionNext(list) {
  const wanted = attentionList(list);
  return wanted.find((a) => !a.focused) ?? wanted[0] ?? null;
}

// What the registry adds to jump (E22), as a digest the sidebar, which reads it, publishes: the
// cards that wait for the person or are in Review, and the proposals that wait. Pure.
export function attentionRegistry(cards, proposals) {
  return {
    cards: (cards ?? []).filter((c) => c.needsYou || c.column === "review").map((c) => ({ id: c.id, column: c.column, needsYou: Boolean(c.needsYou), address: c.thread?.terminal ?? null })),
    proposals: (proposals ?? []).filter((p) => p.needsYou).map((p) => ({ id: p.id, parent: p.parent })),
  };
}

// Jump's whole walk, in order: agents blocked or done, the cards and proposals that need the
// person, then the cards in Review. A card whose Pi is live gets its pane (address); the rest and
// the proposals (they open their parent card) get card. A card whose Pi is already an agent
// above is not listed twice. [{ key, address?, card?, bucket }]
export function attentionTargets(agents, registry) {
  const out = attentionList(agents).map((a) => ({ key: `agent:${a.address}`, address: a.address, bucket: "need_you" }));
  const listed = new Set(out.map((t) => t.address));
  const live = new Set((agents ?? []).map((a) => a.address));
  const cards = (registry?.cards ?? []).filter((c) => !listed.has(c.address));
  const card = (c, bucket) => ({ key: `card:${c.id}`, address: live.has(c.address) ? c.address : null, card: c.id, bucket });
  out.push(...cards.filter((c) => c.needsYou).map((c) => card(c, "need_you")));
  out.push(...(registry?.proposals ?? []).map((p) => ({ key: `proposal:${p.id}`, address: null, card: p.parent, bucket: "need_you" })));
  out.push(...cards.filter((c) => !c.needsYou && c.column === "review").map((c) => card(c, "review")));
  return out;
}

// The stop after `last` (the key of the one jump went to), wrapping; with no usable last stop, after
// the focused agent, else the first. Null on an empty list.
export function attentionAfter(list, last, focusedAddress) {
  if (!list.length) return null;
  let i = list.findIndex((t) => t.key === last);
  if (i < 0 && focusedAddress) i = list.findIndex((t) => t.address === focusedAddress);
  return list[(i + 1) % list.length];
}
