import { test } from "node:test";
import assert from "node:assert/strict";

import { daysUntil, dueWarning, isLegacyFreeRow, isNoPlanRow, noPlanPhase, noPlanTimeline } from "./no-plan.js";

const DAY = 86_400_000;
const CUTOFF = new Date("2026-12-06T00:00:00Z");
const RETIRED = { retired: true, freeRetiredAt: CUTOFF };
const ON = { retired: false, freeRetiredAt: CUTOFF };
const after = new Date(CUTOFF.getTime() + DAY);
const before = new Date(CUTOFF.getTime() - DAY);
const free = (createdAt: Date, status = "ACTIVE") => ({ status, createdAt, plan: { isFree: true } });

test("a free row is a no-plan row only when the plan is retired and the row is newer than the retirement", () => {
  assert.equal(isNoPlanRow(free(after), RETIRED), true);
  assert.equal(isNoPlanRow(free(CUTOFF), RETIRED), true);
  assert.equal(isNoPlanRow(free(before), RETIRED), false);
  assert.equal(isNoPlanRow(free(after), ON), false);
  assert.equal(isNoPlanRow({ status: "ACTIVE", createdAt: after, plan: { isFree: false } }, RETIRED), false);
  assert.equal(isNoPlanRow(free(after, "CANCELED"), RETIRED), false);
});

test("a free row from before the retirement is legacy, and never both legacy and no-plan", () => {
  assert.equal(isLegacyFreeRow(free(before), RETIRED), true);
  assert.equal(isLegacyFreeRow(free(after), RETIRED), false);
  assert.equal(isLegacyFreeRow(free(before), ON), false);
  for (const at of [before, CUTOFF, after]) {
    assert.equal(isLegacyFreeRow(free(at), RETIRED) && isNoPlanRow(free(at), RETIRED), false);
  }
});

test("the timeline is 30 days read-only and deletion at day 60, and the phases change on those instants", () => {
  const since = new Date("2026-12-10T08:00:00Z");
  const t = noPlanTimeline(since);
  assert.equal(t.readOnlyUntil.toISOString(), "2027-01-09T08:00:00.000Z");
  assert.equal(t.deleteAt.toISOString(), "2027-02-08T08:00:00.000Z");
  assert.equal(noPlanPhase(t, since), "READ_ONLY");
  assert.equal(noPlanPhase(t, new Date(t.readOnlyUntil.getTime() - 1)), "READ_ONLY");
  assert.equal(noPlanPhase(t, t.readOnlyUntil), "LOCKED");
  assert.equal(noPlanPhase(t, new Date(t.deleteAt.getTime() - 1)), "LOCKED");
  assert.equal(noPlanPhase(t, t.deleteAt), "DELETE_DUE");
});

test("days until rounds up and never goes negative", () => {
  const at = new Date("2026-12-10T00:00:00Z");
  assert.equal(daysUntil(at, new Date(at.getTime() - 3 * DAY)), 3);
  assert.equal(daysUntil(at, new Date(at.getTime() - 2 * DAY - 1)), 3);
  assert.equal(daysUntil(at, new Date(at.getTime() - 1)), 1);
  assert.equal(daysUntil(at, at), 0);
  assert.equal(daysUntil(at, new Date(at.getTime() + DAY)), 0);
});

test("the due warning is the most urgent threshold reached, and none before the first or after the date", () => {
  const at = new Date("2026-12-10T00:00:00Z");
  const ago = (d: number) => new Date(at.getTime() - d * DAY);
  assert.equal(dueWarning([7, 1], at, ago(8)), null);
  assert.equal(dueWarning([7, 1], at, ago(7)), 7);
  assert.equal(dueWarning([7, 1], at, ago(2)), 7);
  assert.equal(dueWarning([7, 1], at, ago(1)), 1);
  assert.equal(dueWarning([7, 1], at, ago(0.5)), 1);
  assert.equal(dueWarning([7, 1], at, at), null);
  assert.equal(dueWarning([7, 1], at, ago(-1)), null);
});
