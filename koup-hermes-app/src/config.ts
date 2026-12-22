import { homedir } from "node:os";
import { join } from "node:path";

const root = process.env.KOUP_HERMES_ROOT ?? join(homedir(), ".local/share/koup-hermes");

export const config = {
  port: Number(process.env.KOUP_PORT ?? 4500),
  /** 0.0.0.0 also lets phones on the same Wi-Fi open the app. Use 127.0.0.1 for this computer only. */
  host: process.env.KOUP_HOST ?? "0.0.0.0",
  publicUrl: process.env.KOUP_PUBLIC_URL ?? `http://localhost:${process.env.KOUP_PORT ?? 4500}`,
  root,
  hermesUrl: process.env.KOUP_HERMES_URL ?? "http://127.0.0.1:4520",
  /** Runs a command of Hermes. On a server it goes into the container of Hermes. */
  hermesCommand: process.env.KOUP_HERMES_COMMAND ?? join(root, "h"),
  /** The Hermes whose Python and app connections Koup uses. A test copy can point to the installed one, which is only read. */
  connectRoot: process.env.KOUP_CONNECT_ROOT ?? root,
  connectCommand: process.env.KOUP_CONNECT_COMMAND ?? (process.env.KOUP_CONNECT_ROOT ? undefined : process.env.KOUP_HERMES_COMMAND),
  /** Where Hermes finds Koup. */
  mcpUrl: process.env.KOUP_MCP_URL ?? `http://127.0.0.1:${process.env.KOUP_PORT ?? 4500}/mcp`,
  profilesDir: join(root, "data/profiles"),
  dataDir: process.env.KOUP_DATA_DIR ?? join(root, "koup"),
  /** Holds the read-only login for the Koup Platform database. Only names may ever be printed. */
  liveEnvFile: process.env.KOUP_LIVE_ENV ?? join(homedir(), ".config/koup-agents/production-live.env"),
  timezone: "Asia/Kolkata",
  /** The container each person's agent works in. It is built from sandbox/Dockerfile. */
  sandboxImage: "koup-agents-sandbox:1",
  /** On a server the terminals have a Docker network of their own, which the firewall keeps away from the server. */
  terminalNetwork: process.env.KOUP_TERMINAL_NETWORK,
  /** The hidden browser that takes pictures of artifacts. It is built from browser/Dockerfile. */
  browserImage: "koup-browser:1",
  maxUploadBytes: 25 * 1024 * 1024,
};

export const EFFORTS = ["low", "medium", "high"] as const;

/** Hermes toolsets a person can have. Browser and Hermes's own MCP installer are left out: both run outside Docker. */
export const TOOLS = [
  { id: "terminal", label: "Terminal and code", sets: ["terminal", "code_execution"] },
  { id: "file", label: "Files", sets: ["file"] },
  { id: "web", label: "Web search", sets: ["web"] },
  { id: "images", label: "Images", sets: ["vision", "image_gen"] },
  { id: "memory", label: "Memory and past chats", sets: ["memory", "session_search"] },
  { id: "skills", label: "Skills", sets: ["skills"] },
  { id: "schedules", label: "Schedules", sets: ["cronjob"] },
  { id: "helpers", label: "Helpers", sets: ["delegation"] },
] as const;
