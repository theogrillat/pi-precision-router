import { randomUUID } from "node:crypto";
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { agentDir, loadConfig } from "./config.ts";

const directory = () => join(agentDir(), "pi-precision-router-pauses");
const file = (provider: string) =>
  join(directory(), `provider-${encodeURIComponent(provider)}.json`);

export function activePauses(now = Date.now()) {
  const pauses = new Map<string, number>();
  let files: string[];
  try {
    files = readdirSync(directory());
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return pauses;
    throw error;
  }
  for (const name of files) {
    const match = /^provider-(.+)\.json$/.exec(name);
    if (!match) continue;
    let until: number;
    try {
      until = Number(readFileSync(join(directory(), name), "utf8"));
    } catch (error) {
      // Another Pi session can resume a provider while we're listing it.
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw error;
    }
    if (
      !Number.isSafeInteger(until) ||
      !Number.isFinite(new Date(until).getTime())
    )
      throw new Error(`Invalid provider pause: ${name}`);
    if (until > now) pauses.set(decodeURIComponent(match[1]), until);
  }
  return pauses;
}

// Separate files keep concurrent updates for different providers independent.
function save(provider: string, until: number) {
  mkdirSync(directory(), { recursive: true, mode: 0o700 });
  const temp = join(directory(), randomUUID());
  try {
    writeFileSync(temp, String(until), { mode: 0o600 });
    renameSync(temp, file(provider));
  } finally {
    rmSync(temp, { force: true });
  }
  return `${provider} paused until ${new Date(until).toLocaleString()}`;
}

export function pauseCommand(value: string, cwd: string) {
  if (value === "pauses") {
    const lines = Array.from(
      activePauses(),
      ([provider, until]) =>
        `${provider} paused until ${new Date(until).toLocaleString()}`,
    );
    return lines.join("\n") || "no paused providers";
  }
  const resume = /^resume\s+(\S+)$/.exec(value);
  if (resume) {
    rmSync(file(resume[1]), { force: true });
    return `${resume[1]} resumed`;
  }
  const pause = /^pause\s+(\S+)\s+([1-9]\d*)([smhd])$/.exec(value);
  if (!pause)
    throw new Error("usage: pause <provider> 5h | resume <provider> | pauses");
  const [, provider, amount, unit] = pause;
  const seconds: Record<string, number> = { s: 1, m: 60, h: 3600, d: 86400 };
  const until = Date.now() + Number(amount) * seconds[unit] * 1000;
  if (!Number.isFinite(new Date(until).getTime()))
    throw new Error("Invalid pause duration");
  if (!loadConfig(cwd).models.some((model) => model.provider === provider))
    throw new Error(`Provider not in router config: ${provider}`);
  return save(provider, until);
}

export function pauseOnLimit(provider: string, cwd: string, reset?: number) {
  const now = Date.now();
  const until = reset ?? now + 5 * 60_000;
  const existing = activePauses(now).get(provider);
  // An error message can follow a 429 with a more precise Retry-After.
  if (existing && (!reset || existing >= until)) return;
  if (!loadConfig(cwd).models.some((model) => model.provider === provider))
    return;
  return save(provider, until);
}
