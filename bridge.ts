import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { Readable } from "node:stream";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import { pipeline } from "node:stream/promises";
import { contextLength, effortLevel, llamaModel } from "./contract";
import { getLlamaCapabilities, listLlama, llamaFetch, upstreamName, type Upstream } from "./llama";
import { piModel } from "./pi";

export function createBridge(upstream: (signal: AbortSignal) => Promise<Upstream>) {
  const token = randomBytes(32).toString("hex");
  const controllers = new Set<AbortController>();
  async function catalog(source: Upstream, signal: AbortSignal) {
    const listed = await listLlama(source, signal);
    return Promise.all(listed.map(async ({ id, owned_by, reasoning, meta, context_length, max_context_length, max_model_len, limit }) => {
      const basalt = source.backend === "basalt" || owned_by === "basalt";
      const caps = basalt ? {
        context: null, thinkingToggle: false,
        efforts: effortLevel.options.filter(level => reasoning?.supported_efforts.includes(level)),
      } : await getLlamaCapabilities(source, id, signal);
      const strata = source.backend === "strata";
      const advertisedContext = basalt || strata
        ? [context_length, max_context_length, max_model_len, meta?.n_ctx]
          .find((value) => contextLength.safeParse(value).success)
        : undefined;
      const context = contextLength.safeParse(advertisedContext ?? caps.context ?? meta?.n_ctx).data;
      if (!context) throw new Error(upstreamName(source) + " did not report the context window for " + id + ".");
      const outputLimit = basalt || strata ? limit?.output ?? meta?.llamaswap?.max_output_tokens : undefined;
      return piModel({ model: id, basalt, defaultEffort: basalt ? reasoning?.default_effort : undefined, context, outputLimit, thinkingToggle: caps.thinkingToggle, efforts: caps.efforts });
    }));
  }
  const server = createServer(async (req, res) => {
    const authorization = Buffer.from(req.headers.authorization ?? "");
    const expected = Buffer.from("Bearer " + token);
    if (authorization.length !== expected.length || !timingSafeEqual(authorization, expected)) {
      res.writeHead(401).end();
      return;
    }
    const controller = new AbortController();
    controllers.add(controller);
    const abort = () => controller.abort();
    res.on("close", abort);
    try {
      const signal = controller.signal;
      const source = await upstream(signal);
      if (req.method === "GET" && req.url === "/models") {
        const models = await catalog(source, signal);
        res.writeHead(200, { "content-type": "application/json" })
          .end(JSON.stringify({ models }));
        return;
      }
      if (req.method !== "POST" || req.url !== "/v1/chat/completions") {
        res.writeHead(404).end();
        return;
      }
      const body = await readBody(req);
      const model = llamaModel.parse(body.model);
      const listed = await listLlama(source, signal);
      const entry = listed.find(({ id }) => id === model);
      if (!entry) throw new Error("This model is no longer available. Open the Pi model picker and select a loaded model.");
      if (source.backend === "basalt" || entry.owned_by === "basalt") {
        const supported = entry.reasoning?.supported_efforts;
        if (supported?.length && body.reasoning_effort == null && supported.includes("none")) {
          body.reasoning_effort = "none";
        }
      }
      const response = await llamaFetch(source, "/v1/chat/completions", signal, body);
      res.writeHead(response.status, { "content-type": response.headers.get("content-type") ?? "application/json" });
      if (response.body) await pipeline(Readable.fromWeb(response.body as unknown as NodeReadableStream<Uint8Array>), res, { signal });
      else res.end();
    } catch (error) {
      if (!res.headersSent) {
        res.writeHead(503, { "content-type": "application/json" }).end(JSON.stringify({
          error: { message: error instanceof Error ? error.message : "Local llama.cpp connection failed.", type: "local_connection_error" },
        }));
      } else res.destroy();
    } finally {
      res.off("close", abort);
      controllers.delete(controller);
    }
  });
  return {
    async listen() {
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", () => { server.off("error", reject); resolve(); });
      });
      return { url: "http://127.0.0.1:" + (server.address() as AddressInfo).port, token, enabled: true };
    },
    async models(signal: AbortSignal) { return catalog(await upstream(signal), signal); },
    close() {
      for (const controller of controllers) controller.abort();
      server.close();
      server.closeAllConnections();
    },
  };
}

async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of req) {
    const buffer = Buffer.from(chunk);
    length += buffer.length;
    if (length > 32 * 1024 ** 2) throw new Error("The local model request is too large.");
    chunks.push(buffer);
  }
  const body: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("Invalid model request.");
  return body as Record<string, unknown>;
}
