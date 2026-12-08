---
kataster: adopt-questions
version: 1
run: 2026-12-07
branch: adopt/2026-12-07
generated: 2026-12-07T21:40:12Z
open: 4
talk: 0
applied: 0
---

# Adoption questions – run 2026-12-07

Three slices were drafted from the code. Each question below is something the code could not settle.

- Write after **Answer:** – nothing else in this file is read, and everything else is regenerated.
- `ok` accepts the recommendation. A letter (`B`) picks that option. Anything else is your own answer.
- `talk` (with a note if you like) puts the question into the live round of `/adopt answers`.
- Empty stays open. The order is by impact: the first questions settle the most.
- When you are done, or want to stop: run `/adopt answers`. It can run as often as you like.

## Slices of this run

| Slice | Scope | Status | Open | Builds on |
|---|---|---|---:|---|
| `shared-kernel` | package `libs/shared-kernel` | drafted | 1 | – |
| `order` | concept `order` – 14 files in `api`, `services`, `repositories`, `db` | drafted | 2 | `shared-kernel` (Q-001) |
| `billing` | concept `invoice` – 9 files in `api`, `services`, `db` | drafted | 1 | `order` (Q-002) |

## Open

### Q-002 · term · slice `order` · impact 12

**One concept with three names. The code says `Order`, `Purchase` and `Checkout` – is it one concept, and which is the domain word?**

Evidence
- `src/services/orderService.ts:12` – class `OrderService`, 31 uses of "order"
- `src/api/checkout.ts:8` – `POST /checkout` creates the same row
- `db/migrations/0004_purchases.sql:3` – the table is `purchases`
- `messages/en.json:118` – the UI says "Your order"

Recommended: **A**

Options
- **A** – One concept, "Order". `Checkout` is the UI action, `Purchase` is avoided.
  → The draft stays as it is.
- **B** – One concept, "Purchase" (the name of the table).
  → `AGG-Order`, `CMD-PlaceOrder` and `EVT-OrderPlaced` are renamed; the slice `billing` is revised.
- **C** – Two concepts: an Order is what the customer places, a Purchase is what was paid.
  → A second aggregate in `order`; the slice `billing` is revised.

Depends on it: `AGG-Order`, `CMD-PlaceOrder`, `EVT-OrderPlaced` · terms: Order · slices: `order`, `billing` · questions: Q-003
Impact 12 = 1 other slice · 1 question · 4 elements
Term: Order

**Answer:**

---

### Q-003 · boundary · slice `order` · impact 6

**Does an order own its lines, or are order lines changed on their own?**

Evidence
- `src/repositories/orderRepository.ts:44` – `save(order)` writes `purchases` and `purchase_lines` in one transaction
- `src/api/orderLines.ts:19` – `PATCH /order-lines/:id` changes one line without loading the order
- commit `3f2a9c1` – added that route, "quick fix for support"

Recommended: **A**

Options
- **A** – The order owns its lines: `AGG-Order` is the factual consistency boundary (`as-is`); the `PATCH` route is a candidate for the gap register.
  → The draft stays as it is.
- **B** – Unclear for now: `AGG-Order` becomes `unresolved` and the hotspot stays open.
  → No story on this aggregate can become ready until it is decided.
- **C** – Lines are their own aggregate, and that is the boundary you want (`target`).
  → A second aggregate `AGG-OrderLine`; your decision, recorded as such.

Depends on it: `AGG-Order` · slices: `order`, `billing`
Impact 6 = 1 other slice · 0 questions · 1 element
Hotspot: HS-12 · After: Q-002 – answer that one first

**Answer:**

---

### Q-001 · architecture · slice `shared-kernel` · impact 5

**Every service reads the clock through `libs/shared-kernel/src/clock.ts` – a decision, or a habit?**

Evidence
- `libs/shared-kernel/src/clock.ts:1` – `export const now = () => new Date()`
- 23 imports of `clock` in `src/services/`, 4 direct `new Date()` calls in `src/api/`

Recommended: **A**

Options
- **A** – A decision: ADR 0007 "Time is read through the kernel's clock" is accepted.
  → The draft stays as it is; the four direct calls are candidates for the gap register.
- **B** – A habit: ADR 0007 is rejected.
  → The convention is removed from `conventions.md`; the slice `order` is revised.

Depends on it: slices: `shared-kernel`, `order`
Impact 5 = 1 other slice · 0 questions · 0 elements
ADR: 0007

**Answer:**

---

### Q-004 · invariant · slice `billing` · impact 2

**The code never creates an invoice for an order without lines – is that a rule, or has it just never happened?**

Evidence
- `src/services/invoiceService.ts:61` – `if (!order.lines.length) return null`, no error, no log
- `test/invoice.test.ts` – no test for an empty order

Recommended: **A**

Options
- **A** – A rule: "An invoice has at least one line." It is an invariant of `AGG-Invoice`.
  → The draft stays as it is; `/adopt answers` pins it with a characterization test.
- **B** – An accident: an empty order cannot exist, the check is dead code.
  → The invariant is removed; the check is a candidate for the gap register (dead).

Depends on it: `AGG-Invoice`, `CMD-IssueInvoice` · slices: `billing`
Impact 2 = 0 other slices · 0 questions · 2 elements
Hotspot: HS-17

**Answer:**

---

## Answered

None yet.
