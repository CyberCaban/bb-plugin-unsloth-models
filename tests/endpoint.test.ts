import { test, expect } from "bun:test";
import { connectionSettings } from "../contract";
import { listLlama, resolveLlama, resolveStrata } from "../llama";

test("connection accepts HTTP(S) bases and rejects invalid settings", async () => {
  for (const url of ["ftp://host", "http://host:0", "https://host:65536", "http://user@host", "https://host?key=x", "http://host/#x"]) {
    expect(connectionSettings.safeParse({ enabled: true, url, port: null }).success).toBe(false);
  }
  expect(resolveStrata(null, "").url).toBe("http://127.0.0.1:8080");
  expect(resolveStrata(8080, "https://example.org:443/api/").url).toBe("https://example.org/api");
  expect(resolveStrata(9090, "https://example.org/api/").url).toBe("https://example.org:9090/api");
  expect(resolveStrata(null, "https://example.org").apiKey).toBeUndefined();
  expect((await resolveLlama(null, new AbortController().signal, "http://example.org:8000")).keyFile).toBeNull();
});

test("local Strata keeps its default port and key behind a path prefix", () => {
  const previous = process.env.STRATA_API_KEY;
  try {
    process.env.STRATA_API_KEY = "test-key";
    const target = resolveStrata(null, "http://127.0.0.1/proxy");
    expect(target.url).toBe("http://127.0.0.1:8080/proxy");
    expect(target.apiKey).toBe("test-key");
    expect(resolveStrata(null, "https://example.org/proxy").apiKey).toBeUndefined();
  } finally {
    if (previous === undefined) delete process.env.STRATA_API_KEY;
    else process.env.STRATA_API_KEY = previous;
  }
});

test("model discovery uses the configured path on both servers", async () => {
  const server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    fetch(req) {
      if (new URL(req.url).pathname !== "/proxy/v1/models" || req.headers.has("authorization")) return new Response(null, { status: 400 });
      return Response.json({ data: [{ id: "demo" }] });
    }
  });
  try {
    const signal = new AbortController().signal;
    const url = "http://127.0.0.1/proxy/";
    for (const target of [{ ...resolveStrata(server.port!, url), apiKey: undefined }, { ...await resolveLlama(server.port!, signal, url), keyFile: null }]) {
      expect((await listLlama(target, signal))[0]?.id).toBe("demo");
    }
  } finally { server.stop(true); }
});
