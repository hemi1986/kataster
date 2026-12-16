# Simulation and property tests

Read this when the story is a process over many steps, or a rule of the form "whatever happens, X holds".

## When

- Many commands arrive in many orders on the same state: rounds, queues, schedules, state machines. Example: bookings that are placed, moved and cancelled.
- A rule that must survive every order. Example: "a slot never holds two bookings".

A single calculation or plain CRUD does not need it; there an example test says more.

## Property test

Generated input, and an assertion about an invariant of the aggregate in `docs/domain/events.yaml`. An invariant has no ID of its own: the test title is the aggregate's ID and the rule (`AGG-Booking: a slot never holds two bookings`). Never `ST-NNN: …` – that prefix belongs to scenarios; only a test that proves one carries its title. The assertion states the invariant itself – never a second copy of the calculation (see *Tautological* in `SKILL.md`).

## Simulation

A seeded random source plays valid commands through the public interface until the process ends or a step limit is reached. After every step it checks the invariants. It also checks that the process **ends**: reaching the step limit is a failure, because that is how a hang shows. An order that is never completed, a queue that never drains and a retry that never stops all pass every single-step test.

## Replayable

- Seed and clock are injected; the simulation reads neither the system clock nor an unseeded source.
- A failure prints the seed and the steps taken, so anyone can replay it.
- The suite runs a fixed list of seeds. Unseeded randomness in the gate is a flaky test. A larger search over many seeds runs outside the gate.

## A found failure

It becomes an ordinary example test with a readable title ("a cancelled booking frees its slot"). The seed stays in the list.

## Library

Use what the project has. A new one is a decision for the user. A loop with a seeded generator is enough to start.
