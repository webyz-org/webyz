import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  defaultMonitorName,
  localDays,
  minIntervalSeconds,
  uptimePercent,
  validateMonitorInput,
} from "./monitors.service.js";

describe("minIntervalSeconds", () => {
  it("turns checks per hour into the shortest interval", () => {
    assert.equal(minIntervalSeconds(60), 60);
    assert.equal(minIntervalSeconds(12), 300);
    assert.equal(minIntervalSeconds(1), 3_600);
  });
});

describe("uptimePercent", () => {
  it("is null without checks", () => {
    assert.equal(uptimePercent(0, 0), null);
  });

  it("never rounds a failure up to 100", () => {
    assert.equal(uptimePercent(1_440, 0), 100);
    assert.equal(uptimePercent(100_000, 1), 99.99);
    assert.equal(uptimePercent(1_440, 1), 99.93);
    assert.equal(uptimePercent(2, 2), 0);
  });
});

describe("validateMonitorInput", () => {
  it("normalises a full, valid monitor", () => {
    const out = validateMonitorInput(
      {
        name: "  Checkout ",
        url: " https://Example.com/health#top ",
        method: "HEAD",
        intervalSeconds: 300,
        timeoutMs: 5_000,
        degradedMs: 1_500,
        failureThreshold: 3,
        recipients: [" Ops@Example.com ", "ops@example.com"],
        paused: false,
      },
      60,
    );
    assert.deepEqual(out, {
      name: "Checkout",
      url: "https://example.com/health",
      method: "HEAD",
      intervalSeconds: 300,
      timeoutMs: 5_000,
      degradedMs: 1_500,
      failureThreshold: 3,
      recipients: ["ops@example.com"],
      paused: false,
    });
  });

  it("returns only the fields that were sent", () => {
    assert.deepEqual(validateMonitorInput({ paused: true }, 60), { paused: true });
  });

  it("refuses internal targets", () => {
    assert.throws(() => validateMonitorInput({ url: "http://localhost/" }, 60), /not reachable/);
    assert.throws(() => validateMonitorInput({ url: "http://169.254.169.254/" }, 60), /not reachable/);
    assert.throws(() => validateMonitorInput({ url: "http://example.com:6379/" }, 60), /ports 80 and 443/);
  });

  it("holds the interval to the listed values and to the plan's floor", () => {
    assert.throws(() => validateMonitorInput({ intervalSeconds: 61 }, 60), /must be one of/);
    assert.throws(() => validateMonitorInput({ intervalSeconds: 60 }, 300), /at most every 5 minutes/);
    assert.equal(validateMonitorInput({ intervalSeconds: 300 }, 300).intervalSeconds, 300);
  });

  it("bounds the numbers", () => {
    assert.throws(() => validateMonitorInput({ timeoutMs: 500 }, 60), /timeoutMs/);
    assert.throws(() => validateMonitorInput({ timeoutMs: 60_000 }, 60), /timeoutMs/);
    assert.throws(() => validateMonitorInput({ failureThreshold: 0 }, 60), /failureThreshold/);
    assert.throws(() => validateMonitorInput({ degradedMs: 5 }, 60), /degradedMs/);
    assert.equal(validateMonitorInput({ degradedMs: null }, 60).degradedMs, null);
  });

  it("allows no recipients, and rejects a bad address", () => {
    assert.deepEqual(validateMonitorInput({ recipients: [] }, 60).recipients, []);
    assert.throws(() => validateMonitorInput({ recipients: ["nope"] }, 60), /not a valid email/);
  });
});

describe("defaultMonitorName", () => {
  it("is the host, with the path when there is one", () => {
    assert.equal(defaultMonitorName("https://example.com/"), "example.com");
    assert.equal(defaultMonitorName("https://example.com/api/health?x=1"), "example.com/api/health");
  });
});

describe("localDays", () => {
  it("lists local dates oldest first, ending on the local today", () => {
    // 23:30 UTC on the 4th is already the 5th in Kolkata.
    const now = new Date("2026-12-04T23:30:00Z");
    assert.deepEqual(localDays(now, "Asia/Kolkata", 3), ["2026-12-03", "2026-12-04", "2026-12-05"]);
    assert.deepEqual(localDays(now, "America/New_York", 2), ["2026-12-03", "2026-12-04"]);
  });

  it("crosses a month boundary and a DST change without skipping a day", () => {
    const days = localDays(new Date("2026-11-02T12:00:00Z"), "America/New_York", 4);
    assert.deepEqual(days, ["2026-10-30", "2026-10-31", "2026-11-01", "2026-11-02"]);
  });
});
