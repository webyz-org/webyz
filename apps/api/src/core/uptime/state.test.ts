import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  applyCheck,
  classifyCheck,
  formatDuration,
  nextCheckDelaySeconds,
  type MonitorState,
} from "./state.js";

const t0 = new Date("2026-12-05T10:00:00Z");
const t1 = new Date("2026-12-05T10:01:00Z");
const fresh: MonitorState = { status: "PENDING", consecutiveFailures: 0, failingSince: null };
const up: MonitorState = { status: "UP", consecutiveFailures: 0, failingSince: null };

describe("applyCheck", () => {
  it("a first good check makes a pending monitor up, without a transition", () => {
    assert.deepEqual(applyCheck(fresh, "up", 2, t0), {
      status: "UP",
      consecutiveFailures: 0,
      failingSince: null,
      transition: null,
    });
  });

  it("one failure below the threshold changes nothing the customer sees", () => {
    const next = applyCheck(up, "down", 2, t0);
    assert.equal(next.status, "UP");
    assert.equal(next.consecutiveFailures, 1);
    assert.equal(next.transition, null);
    assert.deepEqual(next.failingSince, t0);
  });

  it("goes down at the threshold and dates the outage from the first failure", () => {
    const first = applyCheck(up, "down", 2, t0);
    const second = applyCheck(first, "down", 2, t1);
    assert.equal(second.status, "DOWN");
    assert.equal(second.transition, "went_down");
    assert.deepEqual(second.failingSince, t0);
  });

  it("announces going down once, not on every later failure", () => {
    const down = applyCheck(applyCheck(up, "down", 2, t0), "down", 2, t1);
    const again = applyCheck(down, "down", 2, t1);
    assert.equal(again.status, "DOWN");
    assert.equal(again.transition, null);
    assert.equal(again.consecutiveFailures, 3);
  });

  it("a good check between failures resets the count", () => {
    const failing = applyCheck(up, "down", 2, t0);
    const ok = applyCheck(failing, "up", 2, t1);
    assert.equal(ok.consecutiveFailures, 0);
    assert.equal(ok.failingSince, null);
    assert.equal(ok.transition, null);
    assert.equal(applyCheck(ok, "down", 2, t1).status, "UP");
  });

  it("recovers from down on the first good check, degraded included", () => {
    const down: MonitorState = { status: "DOWN", consecutiveFailures: 4, failingSince: t0 };
    assert.equal(applyCheck(down, "up", 2, t1).transition, "recovered");
    const viaDegraded = applyCheck(down, "degraded", 2, t1);
    assert.equal(viaDegraded.transition, "recovered");
    assert.equal(viaDegraded.status, "UP");
  });

  it("a pending monitor that never answered goes down at the threshold", () => {
    const second = applyCheck(applyCheck(fresh, "down", 2, t0), "down", 2, t1);
    assert.equal(second.status, "DOWN");
    assert.equal(second.transition, "went_down");
  });

  it("a threshold of one goes down on the first failure", () => {
    assert.equal(applyCheck(up, "down", 1, t0).transition, "went_down");
  });
});

describe("nextCheckDelaySeconds", () => {
  it("uses the interval while healthy", () => {
    assert.equal(nextCheckDelaySeconds({ status: "UP", consecutiveFailures: 0 }, 300), 300);
  });

  it("confirms an unconfirmed failure after a minute", () => {
    assert.equal(nextCheckDelaySeconds({ status: "UP", consecutiveFailures: 1 }, 300), 60);
    assert.equal(nextCheckDelaySeconds({ status: "PENDING", consecutiveFailures: 1 }, 86_400), 60);
  });

  it("rechecks a down monitor at least every five minutes", () => {
    assert.equal(nextCheckDelaySeconds({ status: "DOWN", consecutiveFailures: 5 }, 86_400), 300);
    assert.equal(nextCheckDelaySeconds({ status: "DOWN", consecutiveFailures: 5 }, 60), 60);
  });
});

describe("classifyCheck", () => {
  it("separates up, degraded and down", () => {
    assert.equal(classifyCheck({ ok: true, responseMs: 200 }, 1000), "up");
    assert.equal(classifyCheck({ ok: true, responseMs: 1500 }, 1000), "degraded");
    assert.equal(classifyCheck({ ok: true, responseMs: 1500 }, null), "up");
    assert.equal(classifyCheck({ ok: false, responseMs: 10 }, 1000), "down");
  });
});

describe("formatDuration", () => {
  it("reads naturally at each scale", () => {
    assert.equal(formatDuration(20_000), "1 minute");
    assert.equal(formatDuration(5 * 60_000), "5 minutes");
    assert.equal(formatDuration(60 * 60_000), "1 hour");
    assert.equal(formatDuration(95 * 60_000), "1 h 35 min");
    assert.equal(formatDuration(26 * 60 * 60_000), "1 d 2 h");
    assert.equal(formatDuration(48 * 60 * 60_000), "2 days");
  });
});
