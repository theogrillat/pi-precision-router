const minute = 60_000;
const maxResetDelay = 32 * 24 * 60 * minute;

export function retryDeadline(header: string | undefined, now: number) {
  const value = header?.trim() ?? "";
  const reset = /^\d+$/.test(value)
    ? now + Number(value) * 1000
    : /GMT$/i.test(value)
      ? Date.parse(value)
      : NaN;
  return reset > now && Number.isFinite(new Date(reset).getTime())
    ? reset
    : undefined;
}

// Claude reports a wall-clock time without a year. Resolve it in the named
// zone, not the machine's zone, including when a reset crosses New Year.
function claudeReset(message: string, now: number) {
  const match =
    /\bresets?\s+([a-z]{3})\s+(\d{1,2}),\s*(\d{1,2})(?::([0-5]\d))?\s*(am|pm)\s*\(([^)]+)\)/i.exec(
      message,
    );
  if (!match) return;
  const [, month, day, hour, minutes, period, timeZone] = match;
  const index = "jan feb mar apr may jun jul aug sep oct nov dec"
    .split(" ")
    .indexOf(month.toLowerCase());
  if (index < 0 || +hour < 1 || +hour > 12) return;
  const hours = (+hour % 12) + (period.toLowerCase() === "pm" ? 12 : 0);
  const year = new Date(now).getUTCFullYear();
  try {
    const zone = new Intl.DateTimeFormat("en-US", {
      timeZone,
      timeZoneName: "longOffset",
    });
    for (const y of [year - 1, year, year + 1]) {
      const wall = Date.UTC(y, index, +day, hours, Number(minutes ?? 0));
      if (new Date(wall).getUTCMonth() !== index) continue;
      let reset = wall;
      // Recheck the offset at the converted instant for DST changes.
      for (let i = 0; i < 2; i++) {
        const offset = zone
          .formatToParts(reset)
          .find((p) => p.type === "timeZoneName")?.value;
        if (!offset) return;
        reset = Date.parse(
          new Date(wall).toISOString().replace("Z", offset.slice(3) || "Z"),
        );
      }
      if (reset > now && reset - now <= maxResetDelay) return reset;
    }
  } catch {
    // Unknown time zone: use the ordinary cooldown instead.
  }
}

export function usageFailure(message: string, now: number) {
  const percentage =
    /\byou['’]ve used \d+(?:\.\d+)?%+ of your (?:weekly|daily|session|monthly) limit\b/i;
  const exhausted =
    /\b(?:hit|reached|exceeded) (?:your |the |a )?(?:claude |codex |chatgpt (?:workspace['’]s )?)?(?:usage |weekly |daily |session |monthly )?limit\b/i;
  const quota =
    /(?:usage[_ ]limit[_ ](?:reached|exceeded)|insufficient_quota|quota exceeded)\b/i;
  const rateLimit =
    /\brate_limit_(?:error|exceeded)\b|^(?:Error:\s*)?(?:HTTP\s+)?429\b/i;
  if (
    ![percentage, exhausted, quota, rateLimit].some((pattern) =>
      pattern.test(message),
    )
  )
    return;
  const retry = /try again in ~?(\d+) min\b/i.exec(message);
  const delay = Number(retry?.[1]) * minute;
  return {
    reset:
      delay > 0 && delay <= maxResetDelay
        ? now + delay
        : claudeReset(message, now),
  };
}
