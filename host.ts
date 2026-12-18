import { experimental_defineHostEntry, type ExperimentalHostRpcContext } from "@get-bb/plugin-sdk";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { hostContract } from "./contract";
import { createBridge } from "./bridge";
import { resolveBasalt, resolveLlama, resolveStrata } from "./llama";
import { configureCompaction, installExtension, readSettings, writeJson } from "./pi";

function agentDirectory() {
  const configured = process.env.PI_CODING_AGENT_DIR?.trim().replace(/^~(?=[\\/]|$)/, homedir());
  return configured ? (isAbsolute(configured) ? configured : resolve(homedir(), configured)) : join(homedir(), ".pi", "agent");
}

let active: { bridge: ReturnType<typeof createBridge>; release: () => Promise<void> } | undefined;
let starting: Promise<void> | undefined;
let changing = false;
async function close() {
  await starting?.catch(() => undefined);
  active?.bridge.close();
  await active?.release();
  active = undefined;
}

export default experimental_defineHostEntry({
  contract: hostContract,
  dispose: close,
  handlers: (() => {
    const directory = () => join(agentDirectory(), "extensions", "bb-llama-cpp");
    async function ensure(context: ExperimentalHostRpcContext) {
      if (active) return;
      if (starting) return starting;
      starting = (async () => {
        const path = directory();
        const bridge = createBridge(async (signal) => {
          const { backend, port, url } = await readSettings(path);
          if (backend === "basalt") return resolveBasalt(port, url);
          return backend === "strata" ? resolveStrata(port, url) : resolveLlama(port, signal, url);
        });
        const lease = context.experimental_retainWorker();
        try {
          const connection = await bridge.listen();
          await writeJson(join(path, "connection.json"), connection);
          active = { bridge, release: () => lease.dispose() };
        } catch (error) {
          bridge.close();
          await lease.dispose();
          throw error;
        }
      })().finally(() => { starting = undefined; });
      return starting;
    }
    async function state(context: ExperimentalHostRpcContext) {
      const settings = await readSettings(directory());
      if (!settings.enabled) return { ...settings, models: [], error: null };
      try {
        await ensure(context);
        const models = await active!.bridge.models(context.signal);
        // Fit Pi's compaction limits to the running model, so a nearly full window
        // cannot starve the answer. Settings are the user's file: a write failure
        // must not break model discovery, so it is ignored here.
        await configureCompaction(agentDirectory(), models).catch(() => undefined);
        const error = models.length === 0 && settings.backend === "basalt"
          ? "Start a model in Basalt, then refresh the connection."
          : settings.backend === "strata" && models.length === 0
          ? "Start a model in Strata, then refresh the connection."
          : null;
        return { ...settings, models: models.map(({ id }) => id), error };
      } catch (error) {
        context.signal.throwIfAborted();
        return { ...settings, models: [], error: (error instanceof Error ? error.message : String(error)).slice(0, 400) };
      }
    }
    return {
      state: (_input, context) => state(context),
      async ensure(_input, context) {
        const { enabled } = await readSettings(directory());
        if (enabled) await ensure(context);
        return enabled;
      },
      async setup(input, context) {
        if (changing) throw new Error("The llama.cpp connection is being updated.");
        changing = true;
        try {
          const path = await installExtension(agentDirectory());
          await writeJson(join(path, "settings.json"), input);
          if (!input.enabled) {
            await close();
            await writeJson(join(path, "connection.json"), { url: "http://127.0.0.1:1", token: "0".repeat(64), enabled: false });
          }
          return await state(context);
        } finally { changing = false; }
      },
    } satisfies import("@get-bb/plugin-sdk").ExperimentalHostRpcHandlers<typeof hostContract>;
  })(),
});
