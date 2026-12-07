// What needs the person (O8): agents blocked, then done (finished while unseen), most recent
// first. nix-status's jump reads the same order; pure, `attention` prefix, no imports.

const ATTENTION_RANK = { blocked: 2, done: 1 };

export const attentionWants = (status) => Boolean(ATTENTION_RANK[status]);

// The ones that need the person, in the order jump visits them. seq: higher = changed later.
export function attentionList(list) {
  return list.filter((a) => attentionWants(a.status)).sort((a, b) => ATTENTION_RANK[b.status] - ATTENTION_RANK[a.status] || (b.seq ?? 0) - (a.seq ?? 0));
}

// Jump's target: the first one not already focused, else the first.
export function attentionNext(list) {
  const wanted = attentionList(list);
  return wanted.find((a) => !a.focused) ?? wanted[0] ?? null;
}
