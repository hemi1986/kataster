/** The planner of the adopt marathon: which slices, upstream first, as a pure function of the repository map. */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const lib = (name) => import(pathToFileURL(resolve(here, "..", ".claude", "lib", name)).href);
const { conceptScope, planAdoption, sliceSlug, sliceUnits } = await lib("adopt-marathon.ts");
const { clusterEdges, importGraph } = await lib("slices.ts");
const { adoptSkip } = await lib("config.ts");

function pkg(path, { kind = "app", role = "domain", deps = [], adopted = false, name } = {}) {
  return {
    name: name ?? (path.split("/").pop() || "shop"), path, kind, role, internalDeps: deps, adopted,
    language: "TypeScript", manifest: "", scripts: {}, entryPoints: [], externalDeps: 0, consumers: [], hasTests: false,
  };
}
const lib_ = (path, options) => pkg(path, { kind: "library", role: "shared", ...options });
const layer = (path, options) => pkg(path, { kind: "service", role: "layer", ...options });

function cluster(name, files, { score = 10, adopted } = {}) {
  return { name, terms: [name], tables: [], files, packages: [], layers: [], score, reasons: [], ...(adopted ? { adopted } : {}) };
}

function repoMap({ packages, slices = [], ranking = {}, monorepo = true }) {
  return {
    version: 1,
    tooling: { kind: monorepo ? "pnpm" : "none", config: "", workspaces: [], manager: "pnpm", monorepo },
    packages,
    ranking: packages.map((p) => ({ path: p.path, score: ranking[p.path] ?? 0, reasons: [] })),
    slices,
  };
}

/** A resolved scope for every unit, with `overrides` by slug. */
function plan(map, { edges = [], drafted = [], overrides = {}, skip } = {}) {
  const scopes = {};
  for (const unit of sliceUnits(map, edges, drafted, skip).units) scopes[unit.slug] = { files: 3, seeds: 1, truncated: false, layers: ["src"] };
  return planAdoption({ map, clusterEdges: edges, drafted, scopes: { ...scopes, ...overrides }, ...(skip ? { skip } : {}) });
}

const brief = (result) => result.slices.map((s) => [s.position, s.slug, s.reasons]);

const monorepo = () =>
  repoMap({
    packages: [
      pkg("apps/shop", { deps: ["kernel", "pricing"] }),
      pkg("apps/billing", { deps: ["kernel"] }),
      pkg("apps/admin", { deps: ["billing", "kernel"] }),
      lib_("libs/kernel"),
      lib_("libs/pricing"),
    ],
    ranking: { "apps/shop": 0.9, "apps/billing": 0.4, "apps/admin": 0.7, "libs/kernel": 0.5, "libs/pricing": 0.3 },
  });

test("sliceSlug: the short name, then the path, then a number", () => {
  assert.equal(sliceSlug("libs/sharedKernel"), "shared-kernel");
  assert.equal(sliceSlug("."), "repository");
  assert.equal(sliceSlug("apps/order", new Set(["order"])), "apps-order");
  assert.equal(sliceSlug("order", new Set(["order"])), "order-2");

  const map = repoMap({ packages: [pkg("apps/order", { name: "a" }), pkg("services/order", { name: "b" })] });
  assert.deepEqual(sliceUnits(map, []).units.map((u) => u.slug), ["apps-order", "services-order"]);
});

test("monorepo: the library first, its consumers by dependents and score, a single-consumer library rides along", () => {
  const result = plan(monorepo());
  assert.equal(result.layered, false);
  assert.deepEqual(brief(result), [
    [1, "kernel", ["library, 3 consumers"]],
    [2, "billing", ["package, score 0.4", "1 slice builds on it", "after kernel"]],
    [3, "shop", ["package, score 0.9", "takes libs/pricing along, its only consumer", "after kernel"]],
    [4, "admin", ["package, score 0.7", "after billing, kernel"]],
  ]);
  assert.deepEqual(result.slices[2], {
    slug: "shop", kind: "package", target: "apps/shop", library: "libs/pricing", dependsOn: ["kernel"], position: 3,
    reasons: result.slices[2].reasons, files: 3, layers: ["src"], lenses: 3,
  });
  assert.deepEqual(result.left, []);
  assert.deepEqual(result.notes, []);
});

test("adopted and earlier-drafted units are skipped and count as done", () => {
  const map = monorepo();
  map.packages.find((p) => p.path === "libs/kernel").adopted = true;
  assert.deepEqual(brief(plan(map, { drafted: ["billing"] })), [
    [1, "shop", ["package, score 0.9", "takes libs/pricing along, its only consumer"]],
    [2, "admin", ["package, score 0.7"]],
  ]);
});

test("a library drafted earlier does not ride along again", () => {
  const result = plan(monorepo(), { drafted: ["pricing"] });
  assert.equal(result.slices.find((s) => s.slug === "shop").library, undefined);
});

test("a unit takes one library, and a library never rides with a library", () => {
  const map = repoMap({
    packages: [pkg("apps/shop", { deps: ["a", "b"] }), lib_("libs/a", { deps: ["c"] }), lib_("libs/b"), lib_("libs/c")],
    ranking: { "libs/a": 0.2, "libs/b": 0.6 },
  });
  const result = plan(map);
  assert.deepEqual(result.slices.map((s) => [s.slug, s.library]), [["c", undefined], ["a", undefined], ["shop", "libs/b"]]);
});

const layeredMap = () =>
  repoMap({
    packages: [layer("packages/services", { deps: ["kernel"] }), layer("packages/repositories"), lib_("libs/kernel")],
    slices: [
      cluster("invoice", ["packages/services/invoiceService.ts", "packages/repositories/invoiceRepository.ts"], { score: 20 }),
      cluster("order", ["packages/services/orderService.ts", "packages/repositories/orderRepository.ts"], { score: 12 }),
    ],
  });

test("layered: clusters are the units, a layer package is none, cluster edges order them", () => {
  const result = plan(layeredMap(), { edges: [{ cluster: "invoice", dependsOn: "order" }] });
  assert.equal(result.layered, true);
  assert.deepEqual(brief(result), [
    [1, "kernel", ["library, 2 consumers"]],
    [2, "order", ["concept slice, score 12", "1 slice builds on it", "after kernel"]],
    [3, "invoice", ["concept slice, score 20", "after kernel, order"]],
  ]);
  assert.deepEqual(result.slices.map((s) => [s.kind, s.target, s.lenses]), [
    ["package", "libs/kernel", 3], ["cluster", "order", 3], ["cluster", "invoice", 3],
  ]);
  assert.deepEqual(result.notes, []);
});

test("layered without tooling: two concept clusters are enough, an adopted one is done", () => {
  const map = repoMap({
    monorepo: false,
    packages: [pkg(".")],
    slices: [
      cluster("invoice", ["src/api/invoice.ts", "src/db/invoice.ts"]),
      cluster("order", ["src/api/order.ts", "src/db/order.ts"], { adopted: true }),
    ],
  });
  const result = plan(map, { edges: [{ cluster: "invoice", dependsOn: "order" }] });
  assert.equal(result.layered, true);
  assert.deepEqual(brief(result), [[1, "invoice", ["concept slice, score 10"]]]);
  assert.deepEqual(result.left, []);
});

test("mixed repository: a domain package outside the clusters is left, by name", () => {
  const map = layeredMap();
  map.packages.push(pkg("apps/reporting"));
  assert.deepEqual(plan(map).left, [
    { slug: "reporting", reason: "package apps/reporting is in no concept cluster – adopt it with /adopt apps/reporting" },
  ]);
});

test("a cycle is cut deterministically and recorded; what sits below it waits", () => {
  const map = repoMap({
    packages: [
      pkg("apps/a", { deps: ["b"] }),
      pkg("apps/b", { deps: ["a"] }),
      lib_("libs/aaa", { deps: ["a"] }),
    ],
    ranking: { "libs/aaa": 1, "apps/b": 0.8, "apps/a": 0.1 },
  });
  const result = plan(map);
  // `aaa` is a library and would win every tie-break, but it only sits below the cycle: the cut is at `a` (two
  // dependents against one), and `aaa` follows once `a` is planned.
  assert.deepEqual(brief(result), [
    [1, "a", ["package, score 0.1", "2 slices build on it", "in a cycle with b – planned first"]],
    [2, "aaa", ["library, 0 consumers", "after a"]],
    [3, "b", ["package, score 0.8", "1 slice builds on it", "after a"]],
  ]);
  assert.deepEqual(result.slices[0].cycleWith, ["b"]);
  assert.equal(result.slices[1].cycleWith, undefined);
});

test("a truncated or empty scope is left with its reason and blocks nobody", () => {
  const result = plan(monorepo(), {
    overrides: {
      kernel: { files: 200, seeds: 40, truncated: true, layers: [] },
      billing: { files: 0, seeds: 0, truncated: false, layers: [] },
    },
  });
  assert.deepEqual(result.left, [
    { slug: "billing", reason: "no file found for its scope – needs a person to cut the scope" },
    { slug: "kernel", reason: "too large for one slice – needs a person to cut the scope" },
  ]);
  assert.deepEqual(brief(result), [
    [1, "shop", ["package, score 0.9", "takes libs/pricing along, its only consumer", "builds on kernel, which is left"]],
    [2, "admin", ["package, score 0.7", "builds on billing, kernel, which is left"]],
  ]);
});

test("tooling and adopt.skip are left with their reason, and nothing waits for them", () => {
  const map = repoMap({
    packages: [
      pkg("apps/shop", { deps: ["kernel", "lint", "logging"] }),
      pkg("apps/billing", { deps: ["kernel", "lint", "logging"] }),
      { ...lib_("libs/lint"), tooling: true },
      lib_("libs/logging"),
      lib_("libs/kernel"),
    ],
    slices: [cluster("audit", ["apps/shop/src/audit.ts"])],
  });
  const result = plan(map, { skip: ["libs/log*"] });
  assert.deepEqual(result.left, [
    { slug: "lint", reason: "tooling – its consumers list it as a dev dependency only" },
    { slug: "logging", reason: "set aside in .claude/project.json (adopt.skip)" },
  ]);
  assert.deepEqual(result.slices.map((slice) => [slice.slug, slice.dependsOn]), [["kernel", []], ["billing", ["kernel"]], ["shop", ["kernel"]]]);
  assert.ok(result.slices.every((slice) => !slice.reasons.some((reason) => /which is left/.test(reason))));
  assert.deepEqual(sliceUnits(map, [], [], ["libs/log*"]).units.map((unit) => unit.slug), ["billing", "shop", "kernel"]);

  // A library that only a set-aside unit uses does not ride along with it.
  const alone = repoMap({ packages: [pkg("apps/shop", { deps: ["kernel"] }), lib_("libs/kernel")] });
  assert.deepEqual(plan(alone, { skip: ["apps/shop"] }).slices.map((slice) => [slice.slug, slice.library]), [["kernel", undefined]]);
});

test("a narrowed scope says so in the plan", () => {
  const result = plan(monorepo(), { overrides: { kernel: { files: 40, seeds: 4, truncated: false, layers: ["src"], narrowed: 900 } } });
  const kernel = result.slices.find((slice) => slice.slug === "kernel");
  assert.equal(kernel.reasons.at(-1), "one import step – two reach 900 files");
  assert.ok(result.slices.filter((slice) => slice.slug !== "kernel").every((slice) => !slice.reasons.some((reason) => reason.startsWith("one import step"))));
});

test("conceptScope follows one import step when two go through a barrel file into the whole package", () => {
  const write = (files) => {
    const dir = mkdtempSync(join(tmpdir(), "kataster-plan-"));
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), content, "utf8");
    }
    return dir;
  };
  const map = repoMap({ monorepo: false, packages: [pkg(".")], slices: [cluster("order", ["src/order.ts"])] });
  const small = {
    "src/order.ts": 'import { money } from "./money";\nexport const order = money;\n',
    "src/money.ts": 'import { cent } from "./cent";\nexport const money = cent;\n',
    "src/cent.ts": "export const cent = 1;\n",
  };
  const near = conceptScope(write(small), map, "order");
  assert.deepEqual(near.files, ["src/cent.ts", "src/money.ts", "src/order.ts"], "two steps while they fit");
  assert.equal(near.narrowed, undefined);

  const modules = Array.from({ length: 220 }, (_, i) => `part${String(i).padStart(3, "0")}`);
  const barrel = {
    "src/order.ts": "export const order = 1;\n",
    "src/index.ts": ["order", ...modules].map((name) => `export * from "./${name}";`).join("\n"),
    ...Object.fromEntries(modules.map((name) => [`src/${name}.ts`, `export const ${name} = 1;\n`])),
  };
  const wide = conceptScope(write(barrel), map, "order");
  assert.deepEqual(wide.files, ["src/index.ts", "src/order.ts"]);
  assert.equal(wide.narrowed, 222);
  assert.match(wide.warnings.at(-1), /^222 files two import steps out – the scope follows one step/);
});

test("a simple repository is one unit with five lenses", () => {
  const map = repoMap({ monorepo: false, packages: [pkg(".")] });
  const result = plan(map);
  assert.equal(result.layered, false);
  assert.deepEqual(result.slices, [{
    slug: "repository", kind: "repository", target: ".", dependsOn: [], position: 1,
    reasons: ["the whole repository – no tooling and nothing to cut it by"], files: 3, layers: ["src"], lenses: 5,
  }]);
  assert.deepEqual(plan(repoMap({ monorepo: false, packages: [pkg(".", { adopted: true })] })).slices, []);
});

test("layered code whose imports are not read is ordered by score and name, and says so", () => {
  const map = repoMap({
    monorepo: false,
    packages: [pkg(".")],
    slices: [
      cluster("order", ["src/api/OrderController.java", "src/service/OrderService.java"], { score: 12 }),
      cluster("customer", ["src/api/CustomerController.java", "db/customer.sql"], { score: 9 }),
      cluster("invoice", ["src/api/InvoiceController.java", "src/service/InvoiceService.java"], { score: 12 }),
    ],
  });
  const result = plan(map);
  assert.deepEqual(result.slices.map((s) => s.slug), ["invoice", "order", "customer"]);
  assert.deepEqual(result.notes, ["no dependency order: imports of Java are not read"]);
});

test("packages whose manifests give no dependencies are ordered by score and name, and say so", () => {
  const module = (path, manifest) => ({ ...pkg(path), manifest: `${path}/${manifest}` });
  const map = repoMap({
    packages: [module("apps/orders", "pom.xml"), module("apps/billing", "build.gradle.kts")],
    ranking: { "apps/orders": 0.9 },
  });
  const result = plan(map);
  assert.deepEqual(result.slices.map((s) => s.slug), ["orders", "billing"]);
  assert.deepEqual(result.notes, ["no dependency order: dependencies in build.gradle.kts, pom.xml are not read"]);
  // One slice has no order to get wrong.
  assert.deepEqual(plan(map, { drafted: ["billing"] }).notes, []);
});

test("the same input in any order gives the same plan", () => {
  const edges = [{ cluster: "invoice", dependsOn: "order" }];
  const map = layeredMap();
  map.packages.push(pkg("apps/reporting"), lib_("libs/money"));
  const shuffled = structuredClone(map);
  shuffled.packages.reverse();
  shuffled.ranking.reverse();
  shuffled.slices.reverse();
  for (const slice of shuffled.slices) slice.files.reverse();
  assert.deepEqual(plan(shuffled, { edges: [...edges].reverse() }), plan(map, { edges }));

  const mono = monorepo();
  const reversed = structuredClone(mono);
  reversed.packages.reverse();
  assert.deepEqual(plan(reversed), plan(mono));
});

test("clusterEdges: the direction with more imports wins, equal counts give both, a shared file counts for neither", () => {
  const clusters = [
    cluster("order", ["o1", "o2", "shared"]),
    cluster("invoice", ["i1", "i2", "shared"]),
    cluster("customer", ["c1"]),
  ];
  const forward = new Map([
    ["i1", new Set(["o1", "o2"])],
    ["o2", new Set(["i2"])],
    ["c1", new Set(["o1"])],
    ["o1", new Set(["c1", "shared"])],
    ["shared", new Set(["i1"])],
  ]);
  assert.deepEqual(clusterEdges(clusters, forward), [
    { cluster: "customer", dependsOn: "order" },
    { cluster: "invoice", dependsOn: "order" },
    { cluster: "order", dependsOn: "customer" },
  ]);
});

test("importGraph and clusterEdges read the order from real imports", () => {
  const dir = mkdtempSync(join(tmpdir(), "kataster-plan-"));
  const files = {
    "src/invoiceService.ts": 'import { order } from "./orderService";\n',
    "src/orderService.ts": "export const order = 1;\n",
  };
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content, "utf8");
  }
  const { forward } = importGraph(dir, Object.keys(files));
  const clusters = [cluster("invoice", ["src/invoiceService.ts"]), cluster("order", ["src/orderService.ts"])];
  assert.deepEqual(clusterEdges(clusters, forward), [{ cluster: "invoice", dependsOn: "order" }]);
});

test("importGraph reads ESM TypeScript specifiers and directory imports", () => {
  const dir = mkdtempSync(join(tmpdir(), "kataster-plan-"));
  const files = {
    "src/a.ts": [
      'import { b } from "./b.js";',
      'import { View } from "./view.jsx";',
      'import { order } from "./order";',
      'import { both } from "./both.js";',
      'import { gone } from "./gone.js";',
      "",
    ].join("\n"),
    "src/b.ts": "export const b = 1;\n",
    "src/view.tsx": "export const View = 1;\n",
    "src/order/index.ts": "export const order = 1;\n",
    "src/both.js": "export const both = 1;\n",
    "src/both.ts": "export const both = 1;\n",
  };
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content, "utf8");
  }
  const { forward, reverse } = importGraph(dir, Object.keys(files));
  // The file that is really named wins; a `.js` that only exists as source resolves to the source.
  assert.deepEqual([...forward.get("src/a.ts")], ["src/b.ts", "src/view.tsx", "src/order/index.ts", "src/both.js"]);
  assert.deepEqual([...reverse.get("src/order/index.ts")], ["src/a.ts"]);
});

test("importGraph follows the aliases of the nearest tsconfig, through what it extends", () => {
  const dir = mkdtempSync(join(tmpdir(), "kataster-plan-"));
  const files = {
    "tsconfig.base.json": '{ "compilerOptions": { "paths": { "@/*": ["./src/*"], "@/money": ["./lib/money"] } } }\n',
    // JSONC, as tsconfig files are: a comment, a `//` inside a string and a trailing comma.
    "tsconfig.json": '{\n  // shared\n  "extends": "./tsconfig.base",\n  "compilerOptions": { "outDir": "out//x", },\n}\n',
    "src/a.ts": [
      'import { order } from "@/orders/service.js";',
      'import { money } from "@/money";',
      'import { react } from "react";',
      "",
    ].join("\n"),
    "src/orders/service.ts": "export const order = 1;\n",
    "lib/money.ts": "export const money = 1;\n",
    "web/jsconfig.json": '{ "compilerOptions": { "baseUrl": "app" } }\n',
    "web/page.js": 'import { cart } from "cart";\nimport { order } from "@/orders/service";\n',
    "web/app/cart.js": "export const cart = 1;\n",
  };
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content, "utf8");
  }
  const { forward } = importGraph(dir, Object.keys(files));
  assert.deepEqual([...forward.get("src/a.ts")], ["src/orders/service.ts", "lib/money.ts"]);
  // `web/` has its own config, so the root aliases do not reach it.
  assert.deepEqual([...forward.get("web/page.js")], ["web/app/cart.js"]);
});

test("adoptSkip reads adopt.skip and names what is not a path, glob or name", () => {
  assert.deepEqual(adoptSkip({}), { skip: [], invalid: [] });
  assert.deepEqual(adoptSkip({ adopt: { skip: "libs/*" } }), { skip: ["libs/*"], invalid: [] });
  assert.deepEqual(adoptSkip({ adopt: { skip: [" libs/log ", "", 3] } }), { skip: ["libs/log"], invalid: ["", 3] });
  assert.deepEqual(adoptSkip({ adopt: ["libs/*"] }), { skip: [], invalid: [] });
});
