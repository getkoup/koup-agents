import { readFileSync } from "node:fs";
import { statfs } from "node:fs/promises";
import { cpus, totalmem } from "node:os";
import { config } from "./config.ts";
import { all, one, run, type User } from "./db.ts";

/** How much of the server one terminal may use at most. It is not kept free for it. `ram` is in GB. */
export type Power = { cpu: number; ram: number };
export const CORES = cpus().length, MEMORY = Math.round(totalmem() / 2 ** 30);
const START: Power = { cpu: 3, ram: 3 };
export const defaultPower = (): Power => { const row = one<{ value: string }>("SELECT value FROM settings WHERE name = 'power'"); return row ? JSON.parse(row.value) : START; };
/** A person's own limit, else the one for everyone. Docker refuses more cores than the server has. */
export const powerOf = (user: User): Power => { const base = defaultPower(); return { cpu: Math.min(user.cpu ?? base.cpu, CORES), ram: user.ram ?? base.ram }; };

async function docker(...args: string[]) {
  const child = Bun.spawn(["docker", ...args], { stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  const [code, out, error] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
  if (code) throw new Error(error.slice(-300));
  return out.split("\n").filter(Boolean);
}
const boxes = (user: Pick<User, "profile">) => docker("ps", "-aq", "--filter", `label=hermes-profile=${user.profile}`, "--filter", "label=koup-agents.image=sandbox");
/** Gives terminals that are there already the new limit while they go on working. New ones get it from the profile. */
export async function applyPower(user: User) {
  const ids = await boxes(user), { cpu, ram } = powerOf(user);
  // Docker counts memory and swap together, so both are set.
  if (ids.length) await docker("update", "--cpu-shares", "256", "--cpus", String(cpu), "--memory", `${Math.round(ram * 1024)}m`, "--memory-swap", `${Math.round(ram * 1024)}m`, ...ids);
}
export function saveDefault(power: Power) { run("INSERT INTO settings (name, value) VALUES ('power', ?) ON CONFLICT DO UPDATE SET value = excluded.value", JSON.stringify(power)); }

const busy = () => cpus().reduce((sum, { times }) => ({ idle: sum.idle + times.idle, all: sum.all + times.user + times.nice + times.sys + times.idle + times.irq }), { idle: 0, all: 0 });
/** MemAvailable counts what Linux only keeps as a cache as free, which is what matters here. */
const freeMemory = () => { try { return Number(readFileSync("/proc/meminfo", "utf8").match(/^MemAvailable:\s+(\d+)/m)![1]) * 1024; } catch { return 0; } };
/** What the whole server and each terminal use now. */
export async function serverNow() {
  const before = busy(), names = new Map(all<User>("SELECT * FROM users").map((user) => [user.profile, user.id])), use: Record<string, { cpu: number; ram: number }> = {};
  const listed = docker("ps", "--filter", "label=koup-agents.image=sandbox", "--format", '{{.ID}} {{.Label "hermes-profile"}}').then(async (rows) => {
    const mine = new Map(rows.map((row) => row.split(" ") as [string, string]).filter(([, profile]) => names.has(profile)));
    if (mine.size) for (const line of await docker("stats", "--no-stream", "--format", "{{.ID}} {{.CPUPerc}} {{.MemUsage}}", ...mine.keys())) {
      const [id, cpu, ram] = line.split(" "), owner = names.get(mine.get(id!) ?? ""), amount = ram!.match(/^([\d.]+)(\w+)$/);
      if (!owner) continue;
      const size = Number(amount?.[1] ?? 0) * ({ KiB: 2 ** 10, MiB: 2 ** 20, GiB: 2 ** 30 }[amount?.[2] ?? ""] ?? 1), sum = use[owner] ??= { cpu: 0, ram: 0 };
      sum.cpu += parseFloat(cpu!) || 0; sum.ram += size;
    }
  }).catch((error) => console.error(`docker stats: ${(error as Error).message}`));
  await Promise.all([listed, Bun.sleep(500)]);
  const after = busy(), disk = await statfs(config.root), free = freeMemory();
  return { cpu: Math.round((1 - (after.idle - before.idle) / Math.max(1, after.all - before.all)) * 100), ram: { used: totalmem() - free, all: totalmem() }, disk: { used: (disk.blocks - disk.bavail) * disk.bsize, all: disk.blocks * disk.bsize }, use };
}
