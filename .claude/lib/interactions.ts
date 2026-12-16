/**
 * Candidates for the interactions of a feature (`interactions.ts` in the `user-stories` skill, F4 of
 * `docs/plans/feature-spec.md`). Pure: the script reads the files and hands over what is in them.
 *
 * A pair of stories is a candidate for one of three reasons the model knows:
 *   policy      – a policy has an event of one story in `when` and the command of the other in `then`
 *   read model  – an event of each story is in `fed_by` of the same read model
 *   aggregate   – both name the same aggregate
 * An interaction the model does not know is not found – the output says so.
 */

export const MAX_OUTSIDE = 10;

export interface CandidateStory {
  id: string;
  feature: string | null;
  type: string;
  status: string;
  aggregate: string | null;
  command: string | null;
  events: string[];
}

export interface CandidateModel {
  policies: { id: string; when: string[]; then: string[] }[];
  readModels: { id: string; fedBy: string[] }[];
  /** Command ID → the events it produces, so a story that names only its command still has its events. */
  produces: Map<string, string[]>;
}

export type ReasonKind = "policy" | "read model" | "aggregate";
export interface Reason { kind: ReasonKind; id: string }

export interface Pair {
  /** In ID order. */
  stories: [string, string];
  reasons: Reason[];
  /** Both stories are in a spec interaction already. */
  noted: boolean;
  /** One of them is a `done` story of another feature or of none. */
  outside: boolean;
}
/** What was left out for one story: `count` outside stories whose strongest reason is this one. */
export interface Left { story: string; reason: Reason; count: number }
export interface Candidates { pairs: Pair[]; left: Left[] }

const RANK: Record<ReasonKind, number> = { policy: 0, "read model": 1, aggregate: 2 };
const byId = (a: string, b: string): number => a.localeCompare(b);

/** The reasons two stories interact, strongest first; empty when the model knows none. */
export function reasonsOf(a: CandidateStory, b: CandidateStory, model: CandidateModel): Reason[] {
  const eventsOf = (s: CandidateStory): Set<string> => new Set([...s.events, ...(s.command ? model.produces.get(s.command) ?? [] : [])]);
  const ea = eventsOf(a);
  const eb = eventsOf(b);
  const out: Reason[] = [];
  const add = (r: Reason): void => {
    if (!out.some((o) => o.kind === r.kind && o.id === r.id)) out.push(r);
  };
  for (const p of model.policies) {
    const forward = p.when.some((e) => ea.has(e)) && !!b.command && p.then.includes(b.command);
    const back = p.when.some((e) => eb.has(e)) && !!a.command && p.then.includes(a.command);
    if (forward || back) add({ kind: "policy", id: p.id });
  }
  for (const r of model.readModels) {
    if (r.fedBy.some((e) => ea.has(e)) && r.fedBy.some((e) => eb.has(e))) add({ kind: "read model", id: r.id });
  }
  if (a.aggregate && a.aggregate === b.aggregate) add({ kind: "aggregate", id: a.aggregate });
  return out.sort((x, y) => RANK[x.kind] - RANK[y.kind] || byId(x.id, y.id));
}

/**
 * The candidates of one feature. `S` is an open story of the feature that is not its closing story; `T` is another such
 * story with a higher ID, or a `done` story outside the feature. Of the outside stories at most `MAX_OUTSIDE` per `S`:
 * policy before read model before aggregate, then the higher ID; the rest is counted in `left`, under its strongest
 * reason. `noted` holds the pairs a spec names (`"ST-041|ST-044"`, in ID order). Superseded stories take no part.
 */
export function candidates(slug: string, stories: CandidateStory[], model: CandidateModel, noted: Set<string>): Candidates {
  const open = (s: CandidateStory): boolean => s.status !== "done" && s.status !== "superseded";
  const own = stories.filter((s) => s.feature === slug && s.type !== "feature-check" && open(s)).sort((a, b) => byId(a.id, b.id));
  const outside = stories.filter((s) => s.feature !== slug && s.status === "done");
  const pairOf = (a: CandidateStory, b: CandidateStory, reasons: Reason[], isOutside: boolean): Pair => {
    const ids = [a.id, b.id].sort(byId) as [string, string];
    return { stories: ids, reasons, noted: noted.has(ids.join("|")), outside: isOutside };
  };

  const inside: Pair[] = [];
  const beyond: Pair[] = [];
  const left: Left[] = [];
  for (const s of own) {
    for (const t of own) {
      if (byId(t.id, s.id) <= 0) continue;
      const reasons = reasonsOf(s, t, model);
      if (reasons.length) inside.push(pairOf(s, t, reasons, false));
    }
    const found = outside
      .map((t) => ({ t, reasons: reasonsOf(s, t, model) }))
      .filter((x) => x.reasons.length)
      .sort((x, y) => RANK[x.reasons[0].kind] - RANK[y.reasons[0].kind] || byId(y.t.id, x.t.id));
    for (const x of found.slice(0, MAX_OUTSIDE)) beyond.push(pairOf(s, x.t, x.reasons, true));
    const counts = new Map<string, Left>();
    for (const x of found.slice(MAX_OUTSIDE)) {
      const key = `${x.reasons[0].kind}|${x.reasons[0].id}`;
      const known = counts.get(key);
      if (known) known.count++;
      else counts.set(key, { story: s.id, reason: x.reasons[0], count: 1 });
    }
    left.push(...counts.values());
  }
  const order = (a: Pair, b: Pair): number => byId(a.stories[0], b.stories[0]) || byId(a.stories[1], b.stories[1]);
  return { pairs: [...inside.sort(order), ...beyond], left };
}

/** `ST-041 + ST-044 – policy POL-RestockOnRefund; aggregate AGG-Order`, with `(noted)` for a pair a spec has. */
export const pairLine = (p: Pair): string =>
  `${p.stories[0]} + ${p.stories[1]} – ${p.reasons.map((r) => `${r.kind} ${r.id}`).join("; ")}${p.noted ? " (noted)" : ""}`;

export const leftLine = (l: Left): string =>
  `${l.story}: ${l.count} more ${l.reason.kind === "aggregate" ? `share ${l.reason.id}` : l.reason.kind === "policy" ? `are linked by ${l.reason.id}` : `feed ${l.reason.id}`}`;

export const DISCLAIMER = "Candidates from the model only – an interaction the model does not know is not listed.";
