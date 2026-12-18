import { defaultUrl, endpoint } from "./endpoint";
import { execFile } from "node:child_process";
import { open, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { contextLength, effortLevel, llamaModel, llamaPort } from "./contract";

const exec = promisify(execFile);
const studioProcesses = String.raw`
$ErrorActionPreference = 'Stop'
$rows = @(Get-CimInstance Win32_Process -Filter "Name = 'llama-server.exe'" | ForEach-Object {
  $port = [regex]::Match($_.CommandLine, '(?:^|\s)--port(?:=|\s+)(\d+)(?:\s|$)')
  $file = [regex]::Match($_.CommandLine, '(?:^|\s)--api-key-file(?:=|\s+)(?:"([^"]+)"|([^\s"]+))')
  if ($port.Success) {
    @{port = [int]$port.Groups[1].Value; file = $file.Groups[1].Value + $file.Groups[2].Value}
  }
})
ConvertTo-Json -InputObject $rows -Compress
`;

const processEntries = z.array(z.object({ port: llamaPort.unwrap(), file: z.string() }));
const modelList = z.object({
  data: z.array(z.object({
    id: z.string(),
    owned_by: z.string().optional().catch(undefined),
    status: z.object({ value: z.string() }).optional().catch(undefined),
    reasoning: z.object({
      supported_efforts: z.array(z.string()),
      default_effort: z.string().optional(),
    }).optional().catch(undefined),
    context_length: z.number().optional().catch(undefined),
    max_context_length: z.number().optional().catch(undefined),
    max_model_len: z.number().optional().catch(undefined),
    limit: z.object({ output: z.number().int().positive().optional() }).optional().catch(undefined),
    meta: z.object({
      n_ctx: z.number().optional(),
      llamaswap: z.object({ max_output_tokens: z.number().int().positive().optional() }).optional().catch(undefined),
    }).optional(),
  })),
});
const llamaProps = z.object({
  default_generation_settings: z.object({ n_ctx: z.number().optional() }).optional(),
  chat_template: z.string().optional(),
  chat_template_caps: z.object({
    supports_preserve_reasoning: z.boolean().optional(),
    supports_reasoning_effort: z.boolean().optional(),
    reasoning_effort_levels: z.array(z.string()).optional(),
    reasoning_effort_rejected: z.array(z.string()).optional(),
  }).optional(),
});

export async function resolveLlama(port: number | null, signal: AbortSignal, url = defaultUrl) {
  const target = endpoint(url, port);
  if (!target.local) return { backend: "llama.cpp" as const, ...target, keyFile: null };
  port = target.configuredPort;
  let matches: z.infer<typeof processEntries> = [];
  if (process.platform === "win32") {
    try {
      const { stdout } = await exec("powershell.exe", [
        "-NoProfile", "-NonInteractive", "-Command", studioProcesses,
      ], { signal, windowsHide: true, timeout: 3500, maxBuffer: 64 * 1024 });
      matches = processEntries.parse(JSON.parse(stdout))
        .filter((entry) => port === null || entry.port === port);
    } catch {
      signal.throwIfAborted();
      if (port === null) throw new Error("Could not discover Unsloth Studio. Enter the llama-server port.");
    }
  }
  if (port === null && matches.length === 0) {
    throw new Error("No running llama-server found. Start a model or enter its local port.");
  }
  if (matches.length > 1) {
    throw new Error("Several llama-server processes are running. Enter the local port to use.");
  }

  const file = matches[0]?.file;
  let keyFile: string | null = null;
  if (file) {
    const auth = await realpath(join(homedir(), ".unsloth", "studio", "auth")).catch(() => null);
    const resolved = await realpath(file).catch(() => null);
    if (auth === null || resolved === null || dirname(resolved).toLowerCase() !== auth.toLowerCase()
      || !/^llama_api_key_[a-z0-9._-]+$/i.test(basename(resolved))) {
      throw new Error("The server key file is outside the Unsloth Studio auth directory.");
    }
    keyFile = resolved;
  }
  const resolvedPort = port ?? matches[0]!.port;
  return { backend: "llama.cpp" as const, ...endpoint(url, resolvedPort), keyFile };
}

export function resolveStrata(port: number | null, url = defaultUrl) {
  const target = endpoint(url, port, 8080);
  return {
    backend: "strata" as const,
    ...target,
    apiKey: target.local ? process.env.STRATA_API_KEY?.trim() : undefined,
  };
}

export function resolveBasalt(port: number | null, url = defaultUrl) {
  return { backend: "basalt" as const, ...endpoint(url, port, 18762), keyFile: null };
}

export type Upstream = ReturnType<typeof resolveBasalt> | Awaited<ReturnType<typeof resolveLlama>> | ReturnType<typeof resolveStrata>;

export function upstreamName(source: Upstream) {
  return source.backend === "basalt" ? "Basalt" : source.backend === "strata" ? "Strata" : "llama-server";
}

async function readKey(file: string) {
  const handle = await open(file, "r");
  try {
    const buffer = Buffer.alloc(1025);
    const { bytesRead } = await handle.read(buffer);
    const key = buffer.toString("utf8", 0, bytesRead).trim();
    if (bytesRead > 1024 || !/^[a-zA-Z0-9_.~+/=-]+$/.test(key)) throw new Error("Invalid Studio key file.");
    return key;
  } finally {
    await handle.close();
  }
}

export async function llamaFetch(upstream: Upstream, path: string, signal: AbortSignal, body?: object) {
  const key = upstream.backend === "strata" ? upstream.apiKey : upstream.keyFile && await readKey(upstream.keyFile);
  let response: Response;
  try {
    response = await fetch(upstream.url + path, {
      method: body ? "POST" : "GET",
      headers: {
        ...(body ? { "content-type": "application/json" } : {}),
        ...(key ? { authorization: "Bearer " + key } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal,
      redirect: "error",
    });
  } catch {
    signal.throwIfAborted();
    throw new Error("Cannot reach " + upstreamName(upstream) + " at " + upstream.url + ".");
  }
  return response;
}

async function api(upstream: Upstream, path: string, signal: AbortSignal): Promise<unknown> {
  const response = await llamaFetch(upstream, path, AbortSignal.any([signal, AbortSignal.timeout(4500)]));
  if (!response.ok) {
    await response.body?.cancel();
    if (response.status === 401 || response.status === 403) {
      if (!upstream.local) throw new Error("Authentication required. Local credentials are only used on localhost.");
      throw new Error(upstream.backend === "strata"
        ? "Strata requires a valid API key. Set STRATA_API_KEY in the BB host environment."
        : "llama-server requires authentication. Windows Unsloth Studio key files are discovered automatically.");
    }
    throw new Error(upstreamName(upstream) + " returned HTTP " + response.status + " for " + path + ".");
  }
  return response.json();
}

export async function listLlama(upstream: Upstream, signal: AbortSignal) {
  const { data } = modelList.parse(await api(upstream, "/v1/models", signal));
  return data.filter(({ id, owned_by, status }) => llamaModel.safeParse(id).success
    && (!(upstream.backend === "basalt" || owned_by === "basalt") || !status || status.value === "loaded"));
}

export async function getLlamaCapabilities(upstream: Upstream, model: string, signal: AbortSignal) {
  const query = new URLSearchParams({ model, autoload: "false" });
  try {
    const props = llamaProps.parse(await api(upstream, "/props?" + query,
      AbortSignal.any([signal, AbortSignal.timeout(600)])));
    const caps = props.chat_template_caps;
    const thinkingToggle = props.chat_template?.includes("enable_thinking") === true
      && props.chat_template.includes("</think>");
    return {
      context: contextLength.safeParse(props.default_generation_settings?.n_ctx).data ?? null,
      thinking: caps?.supports_reasoning_effort === true || caps?.supports_preserve_reasoning === true || thinkingToggle,
      thinkingToggle,
      efforts: effortLevel.options.filter((level) =>
        caps?.reasoning_effort_levels?.includes(level) && !caps.reasoning_effort_rejected?.includes(level)),
    };
  } catch {
    signal.throwIfAborted();
    return { context: null, thinking: false, thinkingToggle: false, efforts: [] };
  }
}
