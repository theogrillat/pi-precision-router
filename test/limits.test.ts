import { test } from "node:test";
import assert from "node:assert/strict";
import { retryDeadline, usageFailure } from "../src/limits.ts";

test("Claude reset times use the named zone, summer offset and next year", () => {
  const failure = (date: string, now: string) =>
    usageFailure(
      `You've used 86% of your weekly limit • resets ${date}`,
      Date.parse(now),
    );
  assert.deepEqual(failure("Jul 5, 12:15pm (Europe/Paris)", "2026-07-01"), {
    reset: Date.parse("2026-07-05T10:15Z"),
  });
  assert.deepEqual(failure("Jan 1, 12am (America/New_York)", "2026-12-30"), {
    reset: Date.parse("2027-01-01T05:00Z"),
  });
  for (const date of [
    "Jul 5, 10pm (Unknown)",
    "Jun 30, 10pm (Europe/Paris)",
    "Jul 45, 10pm (UTC)",
  ]) {
    assert.deepEqual(failure(date, "2026-07-01"), { reset: undefined });
  }
});

test("distinguishes usage failures from unrelated provider errors", () => {
  const now = Date.parse("2026-12-15T12:00Z");
  assert.equal(
    usageFailure(
      "You have hit your ChatGPT usage limit (pro plan). Try again in ~90 min.",
      now,
    )?.reset,
    now + 90 * 60_000,
  );
  assert.ok(usageFailure("subscription_sharing_usage_limit_exceeded", now));
  for (const message of [
    "4290 tokens over context limit",
    "503 upstream overloaded",
    "invalid API key",
    "context length exceeded",
  ]) {
    assert.equal(usageFailure(message, now), undefined);
  }
  for (const header of [
    undefined,
    "",
    "0",
    "-3",
    "invalid",
    new Date(now - 1000).toUTCString(),
  ]) {
    assert.equal(retryDeadline(header, now), undefined);
  }
});
