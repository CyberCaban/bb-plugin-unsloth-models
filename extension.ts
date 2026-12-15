export const extensionSource = `// Managed by BB llama.cpp integration, version 1.
import { readFile } from "node:fs/promises";
import { openAICompletionsApi } from "@earendil-works/pi-ai";

export default function (pi) {
  const { stream, streamSimple } = openAICompletionsApi();
  let models = [];
  async function connection() {
    const config = JSON.parse(await readFile(new URL("./connection.json", import.meta.url), "utf8"));
    const url = new URL(config.url);
    if (url.protocol !== "http:" || url.hostname !== "127.0.0.1" || !url.port
      || !/^[a-f0-9]{64}$/.test(config.token)) throw new Error("Invalid local llama.cpp connection.");
    return config;
  }
  async function localFetch(input, init) {
    const config = await connection();
    if (config.enabled === false) throw new Error("llama.cpp connection is disabled in BB.");
    const request = new Request(input, init);
    const url = new URL(request.url);
    const path = url.pathname;
    if (path !== "/v1/chat/completions" && path !== "/models") throw new Error("Unsupported llama.cpp endpoint.");
    const headers = new Headers(request.headers);
    headers.set("authorization", "Bearer " + config.token);
    return fetch(config.url + path, {
      method: request.method, headers, signal: request.signal, redirect: "error",
      ...(request.method === "POST" ? { body: await request.arrayBuffer() } : {}),
    });
  }
  async function refresh(signal) {
    if ((await connection()).enabled === false) return [];
    const response = await localFetch("http://127.0.0.1/models", { signal });
    if (response.status === 503) return [];
    if (!response.ok) throw new Error("llama.cpp discovery failed. Check the server in the BB plugin.");
    const result = await response.json();
    return result.models;
  }
  const provider = {
    id: "bb-llama-cpp", name: "llama.cpp (BB)",
    auth: { apiKey: { name: "Local connection", resolve: async () => ({ auth: { apiKey: "local" } }) } },
    getModels: () => models,
    async refreshModels(context) {
      // Loopback discovery is local work even when Pi requests a cache-only refresh.
      const next = await refresh(context.signal);
      await context.publish({ update: () => { models = next; } });
    },
    stream: (model, context, options) => stream(model, context, { ...options, fetch: localFetch }),
    streamSimple: (model, context, options) => streamSimple(model, context, { ...options, fetch: localFetch }),
  };
  pi.registerProvider(provider);
}
`;
