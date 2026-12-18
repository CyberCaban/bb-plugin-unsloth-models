import { mkdir, readFile, readdir, rename, unlink, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { z } from "zod";
import { connectionSettings, type EffortLevel } from "./contract";
import { extensionSource } from "./extension";

export const PI_LOCAL_PROVIDER = "bb-llama-cpp";
const marker = "// Managed by BB llama.cpp integration, version 1.";

export function piModel(input: {
  basalt?: boolean; defaultEffort?: string; model: string; context: number; outputLimit?: number; thinkingToggle: boolean; efforts: EffortLevel[];
}) {
  const { model, context, outputLimit, thinkingToggle, efforts } = input;
  const thinkingLevelMap = Object.fromEntries(
    ["off", "minimal", "low", "medium", "high", "xhigh", "max"].map((level) => [level,
      level === "off" ? "none"
        : thinkingToggle && efforts.length === 0 ? (level === "high" ? "high" : null)
        : efforts.includes(level as EffortLevel) ? level : null,
    ]),
  );
  return {
    id: model, name: input.basalt ? model + " (Basalt)" : model,
    ...(input.defaultEffort && efforts.includes(input.defaultEffort as EffortLevel) ? { defaultEffort: input.defaultEffort } : {}), provider: PI_LOCAL_PROVIDER,
    api: "openai-completions", baseUrl: "http://127.0.0.1:1/v1",
    contextWindow: context,
    maxTokens: Math.min(context - 1, outputLimit ?? Math.min(16384, Math.floor(context / 4))),
    input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    reasoning: thinkingToggle || efforts.length > 0, thinkingLevelMap,
    ...(thinkingToggle && efforts.length ? {
      samplingParamsByThinkingLevel: Object.fromEntries(efforts.map((level) => [level, { reasoning_effort: level }])),
    } : {}),
    compat: {
      supportsStore: false, supportsDeveloperRole: false, supportsReasoningEffort: efforts.length > 0,
      ...(thinkingToggle ? { thinkingFormat: "qwen-chat-template" } : {}),
    },
  };
}

/**
 * Compaction limits for a local model. Pi compacts once the input passes
 * `contextWindow - reserveTokens` and keeps `keepRecentTokens` of history afterwards.
 * Its defaults (16384 / 20000) assume a hosted model with a large window: on a local
 * model a nearly full window leaves fewer tokens for the answer than Pi's own 16384
 * output cap, and a single large tool result can exceed `keepRecentTokens`, so a
 * compaction keeps almost the whole history and frees nothing.
 *
 * Reserve a third of the window (16k–64k) so compaction starts while a full answer
 * still fits, and keep the tail small (2k–8k) so compaction always shrinks it.
 */
export function compactionFor(contextWindow: number) {
  const output = Math.min(16384, Math.floor(contextWindow / 4));
  const reserveTokens = Math.min(65536, Math.max(16384, Math.ceil(contextWindow / 3)));
  const keepRecentTokens = Math.max(2048, Math.min(8000, Math.floor(contextWindow / 12)));
  return {
    reserveTokens: Math.min(reserveTokens, Math.max(1024, contextWindow - output)),
    keepRecentTokens,
  };
}

export function compactionKey(model: string) {
  return `${PI_LOCAL_PROVIDER}/${model}`;
}

/**
 * Record compaction limits for every local model in Pi's own settings.json, merged
 * around whatever the user already configured there. Nothing else in the file is
 * touched, and the file is rewritten only when a value actually changes.
 */
export async function configureCompaction(agentDirectory: string, models: { id: string; contextWindow: number }[]) {
  const wanted = models.filter((model) => Number.isFinite(model.contextWindow) && model.contextWindow > 1024);
  if (wanted.length === 0) return false;
  const path = join(agentDirectory, "settings.json");
  let settings: Record<string, any>;
  try {
    settings = JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    settings = {};
  }
  if (!settings || typeof settings !== "object" || Array.isArray(settings)) settings = {};
  if (!settings.compaction || typeof settings.compaction !== "object" || Array.isArray(settings.compaction)) {
    settings.compaction = {};
  }
  const compaction = settings.compaction;
  if (!compaction.modelOverrides || typeof compaction.modelOverrides !== "object" || Array.isArray(compaction.modelOverrides)) {
    compaction.modelOverrides = {};
  }
  const overrides = compaction.modelOverrides;
  let changed = false;
  for (const model of wanted) {
    const key = compactionKey(model.id);
    const next = compactionFor(model.contextWindow);
    const current = overrides[key];
    if (current && typeof current === "object" && !Array.isArray(current)
      && current.reserveTokens === next.reserveTokens && current.keepRecentTokens === next.keepRecentTokens) continue;
    overrides[key] = {
      ...(current && typeof current === "object" && !Array.isArray(current) ? current : {}),
      ...next,
    };
    changed = true;
  }
  if (changed) await writeJson(path, settings);
  return changed;
}

export async function writeJson(path: string, value: unknown) {
  return writeText(path, JSON.stringify(value, null, 2) + "\n");
}

async function writeText(path: string, value: string) {
  const temporary = path + "." + randomUUID() + ".tmp";
  try {
    await writeFile(temporary, value, { mode: 0o600 });
    await rename(temporary, path);
  } finally {
    await unlink(temporary).catch(() => undefined);
  }
}

export async function readSettings(directory: string) {
  try {
    return connectionSettings.parse(JSON.parse(await readFile(join(directory, "settings.json"), "utf8")));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return connectionSettings.parse({ enabled: false, port: null });
  }
}

export async function installExtension(agentDirectory: string) {
  // Only install our own extension. Pi's models.json remains byte-for-byte intact.
  let providers: Record<string, unknown> = {};
  try {
    const config = z.object({ providers: z.record(z.string(), z.unknown()).optional() })
      .parse(JSON.parse(await readFile(join(agentDirectory, "models.json"), "utf8")));
    providers = config.providers ?? {};
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  if (Object.hasOwn(providers, PI_LOCAL_PROVIDER)) {
    throw new Error("Pi already has a configured bb-llama-cpp provider. Choose a different ID for that entry first.");
  }
  const directory = join(agentDirectory, "extensions", PI_LOCAL_PROVIDER);
  await mkdir(directory, { recursive: true });
  const path = join(directory, "index.ts");
  try {
    if (!(await readFile(path, "utf8")).startsWith(marker)) throw new Error("The Pi extension path belongs to another extension.");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    if ((await readdir(directory)).length) throw new Error("The Pi extension directory is already in use.");
  }
  await writeText(path, extensionSource);
  return directory;
}
