/**
 * Mini JSON Schema validator – the subset Kataster's own schemas use: `$ref` (within the document), `const`, `enum`,
 * `type`, string length and `pattern`, `minimum`, array `items`/`minItems`/`uniqueItems`, object
 * `required`/`properties`/`additionalProperties: false`, and `oneOf`.
 *
 * The schemas are standard JSON Schema (for editor support and for anyone who reads the files Kataster writes);
 * this checker keeps the scripts free of a dependency. No imports – the run export uses it before
 * `npm install --prefix .claude`.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Obj = Record<string, any>;

export function isType(v: unknown, t: string): boolean {
  switch (t) {
    case "string": return typeof v === "string";
    case "integer": return Number.isInteger(v);
    case "number": return typeof v === "number" && Number.isFinite(v);
    case "boolean": return typeof v === "boolean";
    case "array": return Array.isArray(v);
    case "object": return v !== null && typeof v === "object" && !Array.isArray(v);
    case "null": return v === null;
    default: return false;
  }
}

const fmt = (v: unknown): string =>
  v === null || v === undefined ? "null" : typeof v === "object" ? JSON.stringify(v) : String(v);

function deref(sch: Obj, root: Obj): Obj {
  let node = sch;
  for (let guard = 0; guard < 20 && "$ref" in node; guard++) {
    let target: Obj = root;
    for (const part of String(node.$ref).replace(/^#\//, "").split("/")) target = target[part];
    node = target;
  }
  return node;
}

/** An alternative is the one that was meant when the instance carries every constant it has a field for (`type: "tool"`). */
function meant(inst: unknown, alt: Obj, root: Obj): boolean {
  if (!isType(inst, "object")) return false;
  // only the fixed values the instance has: an optional `const` flag (`partial`, `commandTruncated`) is no discriminator
  const consts = Object.entries((deref(alt, root).properties ?? {}) as Obj).filter(([k, p]) => k in (inst as Obj) && "const" in deref(p, root));
  return consts.length > 0 && consts.every(([k, p]) => (inst as Obj)[k] === deref(p, root).const);
}

function check(inst: unknown, sch: Obj, root: Obj, path: (string | number)[], errs: string[]): void {
  if ("$ref" in sch) {
    let node: Obj = root;
    for (const part of String(sch.$ref).replace(/^#\//, "").split("/")) node = node[part];
    check(inst, node, root, path, errs);
    const { $ref: _ref, ...siblings } = sch; // sibling keywords (2020-12)
    sch = siblings;
  }
  const loc = path.join("/") || "(root)";
  if ("const" in sch && inst !== sch.const) {
    errs.push(`${loc}: must be ${JSON.stringify(sch.const)}`);
  }
  if ("enum" in sch && !sch.enum.includes(inst)) {
    errs.push(`${loc}: '${fmt(inst)}' not allowed (allowed: ${sch.enum.map(fmt).join(", ")})`);
  }
  if ("type" in sch) {
    const types: string[] = Array.isArray(sch.type) ? sch.type : [sch.type];
    if (!types.some((t) => isType(inst, t))) {
      errs.push(`${loc}: expected ${types.join("/")}, found '${fmt(inst)}'`);
      return;
    }
  }
  if (Array.isArray(sch.oneOf)) {
    const results = (sch.oneOf as Obj[]).map((alt) => {
      const found: string[] = [];
      check(inst, alt, root, path, found);
      return found;
    });
    const valid = results.filter((found) => found.length === 0).length;
    if (valid > 1) errs.push(`${loc}: matches ${valid} alternatives, must match exactly one`);
    if (valid === 0) {
      const index = (sch.oneOf as Obj[]).findIndex((alt) => meant(inst, alt, root));
      if (index >= 0) errs.push(...results[index]);
      else errs.push(`${loc}: matches none of the ${results.length} alternatives`);
    }
  }
  if (typeof inst === "string") {
    const len = [...inst].length;
    if (len < (sch.minLength ?? 0)) errs.push(`${loc}: too short (min. ${sch.minLength} characters)`);
    if (sch.maxLength !== undefined && len > sch.maxLength) errs.push(`${loc}: too long (max. ${sch.maxLength} characters)`);
    if (sch.pattern !== undefined && !new RegExp(sch.pattern, "u").test(inst)) {
      errs.push(`${loc}: '${inst}' does not match ${sch.pattern}`);
    }
  }
  if (typeof inst === "number" && sch.minimum !== undefined && inst < sch.minimum) {
    errs.push(`${loc}: must be >= ${sch.minimum}`);
  }
  if (Array.isArray(inst)) {
    if (inst.length < (sch.minItems ?? 0)) errs.push(`${loc}: at least ${sch.minItems} entries required`);
    if (sch.uniqueItems) {
      const seen = inst.map((i) => JSON.stringify(i));
      if (new Set(seen).size !== seen.length) errs.push(`${loc}: entries must be unique`);
    }
    if (sch.items) inst.forEach((item, i) => check(item, sch.items, root, [...path, i], errs));
  }
  if (isType(inst, "object")) {
    const obj = inst as Obj;
    for (const req of Array.isArray(sch.required) ? (sch.required as string[]) : []) {
      if (!(req in obj)) errs.push(`${loc}: required field '${req}' is missing`);
    }
    const props: Obj = sch.properties ?? {};
    if (sch.additionalProperties === false) {
      for (const k of Object.keys(obj)) {
        if (!(k in props)) errs.push(`${loc}: unknown field '${k}' (allowed: ${Object.keys(props).join(", ")})`);
      }
    }
    for (const [k, v] of Object.entries(obj)) {
      if (k in props) check(v, props[k], root, [...path, k], errs);
    }
  }
}

/** Every way `instance` breaks `schema` – one line each, with the path of the value; empty when it is valid. */
export function schemaErrors(instance: unknown, schema: Obj): string[] {
  const errs: string[] = [];
  check(instance, schema, schema, [], errs);
  return errs;
}
