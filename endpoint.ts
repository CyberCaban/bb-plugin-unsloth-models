export const defaultUrl = "http://127.0.0.1";

export function parseEndpoint(value: string) {
  const raw = value.trim() || defaultUrl;
  if (!/^https?:\/\/[^/\s?#@\\]+(?:\/[^\s?#\\]*)?$/i.test(raw)) return null;
  try {
    const url = new URL(raw);
    // URL.port drops explicit 80 and 443 when they match the protocol.
    const inline = raw.split("/")[2]!.match(/:(\d+)$/);
    if (inline && !Number(inline[1])) return null;
    const port = inline ? Number(inline[1]) : null;
    url.port = "";
    const base = url.href.replace(/\/+$/, "");
    return { base, port, local: url.origin === defaultUrl || url.origin === "http://localhost" };
  } catch {
    return null;
  }
}

export function endpoint(value: string, port: number | null, localDefault?: number) {
  const parsed = parseEndpoint(value);
  if (!parsed) throw new Error("Invalid server URL.");
  const url = new URL(parsed.base);
  const configuredPort = parsed.port ?? port;
  const resolved = configuredPort ?? (parsed.local ? localDefault : undefined) ?? (url.protocol === "https:" ? 443 : 80);
  url.port = String(resolved);
  return { url: url.href.replace(/\/+$/, ""), port: resolved, configuredPort, local: parsed.local };
}
