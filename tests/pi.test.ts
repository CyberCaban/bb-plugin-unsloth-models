import { expect, test } from "bun:test";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { compactionFor, configureCompaction, installExtension, piModel, readSettings } from "../pi";
import { createBridge } from "../bridge";
import { extensionSource } from "../extension";
import { resolveBasalt, resolveLlama, resolveStrata } from "../llama";

test("Basalt discovery preserves the loaded ID, context, reasoning and off mode", async () => {
  expect(resolveBasalt(null).port).toBe(18762);
  expect(resolveBasalt(null, "https://example.org").port).toBe(443);
  const model = {
    id: "Qwen4-35B-A3B", owned_by: "basalt", status: { value: "loaded" },
    context_length: 131072, meta: { n_ctx: 4096 },
    reasoning: { supported_efforts: ["max", "high", "low", "none"], default_effort: "high" },
  };
  const requests: unknown[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    async fetch(request) {
      if (new URL(request.url).pathname === "/v1/models") return Response.json({
        data: [model, { ...model, id: "other", status: { value: "unloaded" } }],
      });
      requests.push(await request.json());
      return Response.json({});
    },
  });
  const bridge = createBridge(async () => resolveBasalt(server.port!));
  const legacy = createBridge(signal => resolveLlama(server.port!, signal));
  try {
    const models = await bridge.models(AbortSignal.timeout(5000));
    expect(models).toMatchObject([{
      id: model.id, name: model.id + " (Basalt)", contextWindow: 131072, defaultEffort: "high",
      thinkingLevelMap: { off: "none", low: "low", medium: null, high: "high", xhigh: null, max: "max" },
    }]);
    expect(await legacy.models(AbortSignal.timeout(5000))).toEqual(models);
    const connection = await bridge.listen();
    for (const effort of [undefined, "max"]) {
      const response = await fetch(connection.url + "/v1/chat/completions", {
        method: "POST", headers: { authorization: "Bearer " + connection.token },
        body: JSON.stringify({ model: model.id, reasoning_effort: effort }),
      });
      expect(response.status).toBe(200);
      await response.text();
    }
    expect(requests).toEqual(["none", "max"].map(reasoning_effort => ({ model: model.id, reasoning_effort })));
  } finally {
    bridge.close();
    legacy.close();
    server.stop(true);
  }
});

test("installing llama.cpp preserves models.json exactly and refuses a provider collision", async () => {
  const root = await mkdtemp(join(tmpdir(), "bb-pi-"));
  const file = join(root, "models.json");
  const original = '{ "providers": { "custom": { "models": [{"id":"my-model"}] }, "unsloth-local": {"name":"Unsloth Models (managed by BB)"} } }\n';
  try {
    await writeFile(file, original);
    const directory = await installExtension(root);
    await writeFile(join(directory, "settings.json"), '{"enabled":true,"port":8081}');
    expect(await readSettings(directory)).toEqual({ enabled: true, url: "http://127.0.0.1", port: 8081, backend: "llama.cpp" });
    expect(await readFile(file, "utf8")).toBe(original);
    expect(await readFile(join(directory, "index.ts"), "utf8")).toContain("refreshModels");
    await writeFile(file, '{"providers":{"bb-llama-cpp":{"models":[{"id":"owned"}]}}}');
    await expect(installExtension(root)).rejects.toThrow("already has");
    expect(await readFile(file, "utf8")).toContain('"owned"');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("llama.cpp binary thinking offers off and on without invented effort levels", () => {
  const model = piModel({ model: "local/Qwen", context: 32768, thinkingToggle: true, efforts: [] });
  expect(model.thinkingLevelMap).toEqual({ off: "none", minimal: null, low: null, medium: null, high: "high", xhigh: null, max: null });
  expect(model.compat.supportsReasoningEffort).toBe(false);
});

test("compaction leaves room for a full answer and a tail smaller than one tool result", () => {
  const small = compactionFor(32768);
  expect(small).toEqual({ reserveTokens: 16384, keepRecentTokens: 2730 });
  const local = compactionFor(79360);
  expect(local).toEqual({ reserveTokens: 26454, keepRecentTokens: 6613 });
  const huge = compactionFor(1048576);
  expect(huge).toEqual({ reserveTokens: 65536, keepRecentTokens: 8000 });
  for (const context of [8192, 16384, 32768, 79360, 131072, 1048576]) {
    const { reserveTokens, keepRecentTokens } = compactionFor(context);
    expect(reserveTokens + Math.min(16384, Math.floor(context / 4))).toBeLessThanOrEqual(context);
    expect(keepRecentTokens).toBeLessThan(context);
  }
});

test("adding a model writes compaction limits into Pi settings without touching other keys", async () => {
  const root = await mkdtemp(join(tmpdir(), "bb-pi-settings-"));
  const file = join(root, "settings.json");
  const original = {
    compaction: { modelOverrides: {
      "other/model": { reserveTokens: 1, keepRecentTokens: 2 },
      "bb-llama-cpp/unsloth/Inkling-2-Mini-GGUF": { reserveTokens: 1, keepRecentTokens: 2, note: "mine" },
    } },
    theme: "dark",
    terminal: { showImages: true },
  };
  try {
    await writeFile(file, JSON.stringify(original));
    const models = [{ id: "unsloth/Inkling-2-Mini-GGUF", contextWindow: 79360 }];
    expect(await configureCompaction(root, models)).toBe(true);
    const written = JSON.parse(await readFile(file, "utf8"));
    expect(written.theme).toBe("dark");
    expect(written.terminal).toEqual({ showImages: true });
    expect(written.compaction.modelOverrides["other/model"]).toEqual({ reserveTokens: 1, keepRecentTokens: 2 });
    expect(written.compaction.modelOverrides["bb-llama-cpp/unsloth/Inkling-2-Mini-GGUF"])
      .toEqual({ note: "mine", ...compactionFor(79360) });
    // An unchanged model list must not rewrite the file.
    const before = await readFile(file, "utf8");
    expect(await configureCompaction(root, models)).toBe(false);
    expect(await readFile(file, "utf8")).toBe(before);
    // A different window updates the same entry and keeps user keys in it.
    expect(await configureCompaction(root, [{ id: "unsloth/Inkling-2-Mini-GGUF", contextWindow: 32768 }])).toBe(true);
    expect(JSON.parse(await readFile(file, "utf8")).compaction.modelOverrides["bb-llama-cpp/unsloth/Inkling-2-Mini-GGUF"])
      .toEqual({ note: "mine", ...compactionFor(32768) });
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("catalog and requests follow a restarted server with a new port and key", async () => {
  const root = await mkdtemp(join(tmpdir(), "bb-llama-"));
  let generation = 1;
  const received: string[] = [];
  const servers = [1, 2].map((version) => Bun.serve({
    port: 0,
    fetch(request) {
      if (request.headers.get("authorization") !== "Bearer secret" + version) return new Response("bad key", { status: 401 });
      const path = new URL(request.url).pathname;
      if (path === "/v1/models") return Response.json({ data: [{ id: version === 1 ? "old-model" : "new-model", meta: { n_ctx: 32768 } }] });
      if (path === "/props") return Response.json({ default_generation_settings: { n_ctx: 32768 } });
      received.push("server" + version);
      return new Response('data: {"choices":[]}\n\ndata: [DONE]\n\n', { headers: { "content-type": "text/event-stream" } });
    },
  }));
  const files = [join(root, "key1"), join(root, "key2")];
  await Promise.all(files.map((file, index) => writeFile(file, "secret" + (index + 1))));
  const bridge = createBridge(async () => {
    if (generation === 0) throw new Error("No running llama-server found.");
    return {
      backend: "llama.cpp", port: servers[generation - 1]!.port!, url: "http://127.0.0.1:" + servers[generation - 1]!.port,
      keyFile: files[generation - 1]!,
    };
  });
  const connection = await bridge.listen();
  const headers = { authorization: "Bearer " + connection.token, "content-type": "application/json" };
  try {
    expect((await fetch(connection.url + "/models")).status).toBe(401);
    const first = await (await fetch(connection.url + "/models", { headers })).json();
    expect(first.models.map((model: { id: string }) => model.id)).toEqual(["old-model"]);
    generation = 0;
    const stopped = await fetch(connection.url + "/models", { headers });
    expect(stopped.status).toBe(503);
    expect(await stopped.text()).toContain("No running llama-server");
    generation = 2;
    await rm(files[0]!);
    const next = await (await fetch(connection.url + "/models", { headers })).json();
    expect(next.models.map((model: { id: string }) => model.id)).toEqual(["new-model"]);
    const response = await fetch(connection.url + "/v1/chat/completions", {
      method: "POST", headers, body: JSON.stringify({ model: "new-model", messages: [], stream: true }),
    });
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("[DONE]");
    expect(received).toEqual(["server2"]);
    const stale = await fetch(connection.url + "/v1/chat/completions", {
      method: "POST", headers, body: JSON.stringify({ model: "old-model", messages: [] }),
    });
    expect(stale.status).toBe(503);
    expect(await stale.text()).toContain("no longer available");
  } finally {
    bridge.close();
    for (const server of servers) server.stop(true);
    await rm(root, { recursive: true, force: true });
  }
});

test("Strata discovery uses the model's limits and forwards streamed chat", async () => {
  let loaded = false;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      expect(request.headers.get("authorization")).toBe("Bearer strata-test");
      switch (new URL(request.url).pathname) {
        case "/v1/models":
          return Response.json({ data: loaded ? [
            { id: "local-strata", context_length: 0, max_model_len: 65536, limit: { output: 8192 } },
          ] : [] });
        case "/props":
          return new Response("Not found", { status: 404 });
        case "/v1/chat/completions":
          expect(await request.json()).toMatchObject({ model: "local-strata", stream: true });
          return new Response('data: {"choices":[]}\n\ndata: [DONE]\n\n', {
            headers: { "content-type": "text/event-stream" },
          });
        default:
          return new Response("Not found", { status: 404 });
      }
    },
  });
  const bridge = createBridge(async () => ({ ...resolveStrata(server.port!), apiKey: "strata-test" }));
  try {
    const connection = await bridge.listen();
    const headers = { authorization: "Bearer " + connection.token, "content-type": "application/json" };
    expect(resolveStrata(null).port).toBe(8080);
    expect(await bridge.models(AbortSignal.timeout(2000))).toEqual([]);
    loaded = true;
    const catalog = await (await fetch(connection.url + "/models", { headers })).json();
    expect(catalog.models).toMatchObject([{ id: "local-strata", contextWindow: 65536, maxTokens: 8192 }]);
    const response = await fetch(connection.url + "/v1/chat/completions", {
      method: "POST", headers, body: JSON.stringify({ model: "local-strata", messages: [], stream: true }),
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    expect(await response.text()).toContain("[DONE]");
  } finally {
    bridge.close();
    server.stop(true);
  }
});

test("Pi extension refreshes its catalog and rereads bridge access for an existing session", async () => {
  const root = await mkdtemp(join(tmpdir(), "bb-extension-"));
  let available = true;
  const servers = [1, 2].map((version) => Bun.serve({
    port: 0,
    fetch(request) {
      expect(request.headers.get("authorization")).toBe("Bearer " + String(version).repeat(64));
      if (!available) return new Response("Server unavailable", { status: 503 });
      if (new URL(request.url).pathname === "/models") return Response.json({ models: [{ id: "model" + version }] });
      return Response.json({ version });
    },
  }));
  const config = (version: number) => ({
    url: "http://127.0.0.1:" + servers[version - 1]!.port,
    token: String(version).repeat(64), enabled: true,
  });
  const source = extensionSource.replace(
    'import { openAICompletionsApi } from "@earendil-works/pi-ai";',
    `function openAICompletionsApi() {
      const request = (_model, _context, options) => options.fetch("http://127.0.0.1:1/v1/chat/completions", {
        method: "POST", body: "{}",
      });
      return { stream: request, streamSimple: request };
    }`,
  );
  const file = join(root, "index.mjs");
  try {
    await writeFile(file, source);
    await writeFile(join(root, "connection.json"), JSON.stringify(config(1)));
    const extension = await import(pathToFileURL(file).href);
    let provider: any;
    extension.default({ registerProvider(value: unknown) { provider = value; } });
    const context = { signal: AbortSignal.timeout(2000), publish: async ({ update }: { update: () => void }) => { update(); return true; } };
    await provider.refreshModels(context);
    expect(provider.getModels()).toEqual([{ id: "model1" }]);
    available = false;
    await provider.refreshModels(context);
    expect(provider.getModels()).toEqual([]);
    available = true;
    await provider.refreshModels(context);
    expect(provider.getModels()).toEqual([{ id: "model1" }]);
    await writeFile(join(root, "connection.json"), JSON.stringify(config(2)));
    await provider.refreshModels(context);
    expect(provider.getModels()).toEqual([{ id: "model2" }]);
    expect(await (await provider.streamSimple({}, {}, {})).json()).toEqual({ version: 2 });
    await writeFile(join(root, "connection.json"), JSON.stringify({ ...config(2), enabled: false }));
    await provider.refreshModels(context);
    expect(provider.getModels()).toEqual([]);
  } finally {
    for (const server of servers) server.stop(true);
    await rm(root, { recursive: true, force: true });
  }
});
