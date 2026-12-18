import { defaultUrl, parseEndpoint } from "./endpoint";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { definePluginApp, useRpc } from "@get-bb/plugin-sdk/app";
import { Button } from "./components/ui/button";
import { Input } from "./components/ui/input";
import type { ConnectionState, Machine, ServerBackend, rpcContract } from "./contract";

const selectClass = "h-9 w-full rounded-md border border-input bg-card px-3 text-sm";

function Connection({ hostId }: { hostId: string }) {
  const rpc = useRpc<typeof rpcContract>();
  const [state, setState] = useState<ConnectionState | null>(null);
  const [backend, setBackend] = useState<ServerBackend>("llama.cpp");
  const [url, setUrl] = useState(defaultUrl);
  const parsed = parseEndpoint(url);
  const [port, setPort] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const refresh = useCallback(async () => {
    setBusy(true);
    try {
      const next = await rpc.call("state", { hostId });
      setState(next);
      setBackend(next.backend);
      setUrl(next.url);
      setPort(next.port === null ? "" : String(next.port));
      setError("");
    } catch (error) { setError(error instanceof Error ? error.message : String(error)); }
    finally { setBusy(false); }
  }, [rpc, hostId]);
  useEffect(() => { void refresh(); }, [refresh]);
  async function setup(settings: Pick<ConnectionState, "enabled" | "backend" | "url" | "port">) {
    setBusy(true);
    try {
      const next = await rpc.call("setup", { hostId, ...settings });
      setState(next);
      setBackend(next.backend);
      setUrl(next.url);
      setPort(next.port === null ? "" : String(next.port));
      setError("");
    } catch (error) { setError(error instanceof Error ? error.message : String(error)); }
    finally { setBusy(false); }
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    if (!parsed) return setError("Enter an HTTP or HTTPS server URL without credentials, query or fragment.");
    void setup({ enabled: true, backend, url: parsed.base, port: parsed.port ?? (port === "" ? null : Number(port)) });
  }
  return <section className="grid gap-4 rounded-lg border border-border bg-card p-4">
    <div className="flex items-center justify-between gap-3">
      <h2 className="font-medium">Local models in Pi and BB Harness</h2>
      <Button variant="outline" size="sm" disabled={busy} onClick={() => void refresh()}>Refresh</Button>
    </div>
    <p className="text-sm text-muted-foreground">
      Start a model on your local server, then select it under Pi → llama.cpp (BB) or BB Harness Local.
    </p>
    <form className="grid gap-3" onSubmit={submit}>
      <label className="grid gap-2 text-sm">Server
        <select className={selectClass} value={backend} disabled={busy} onChange={(event) => {
          const next = event.target.value as ServerBackend;
          setBackend(next);
          setPort(state?.backend === next && state.port !== null ? String(state.port) : "");
        }}>
          <option value="llama.cpp">llama.cpp</option>
          <option value="basalt">Basalt</option>
          <option value="strata">Strata</option>
        </select>
      </label>
      <label className="grid gap-2 text-sm">Server URL
        <Input type="url" value={url} placeholder={defaultUrl} disabled={busy}
          onChange={(event) => setUrl(event.target.value)} />
      </label>
      {parsed && !parsed.local && <p className="text-sm text-muted-foreground">Use a trusted server. Local API keys are not sent to this URL.</p>}
      <label className="grid gap-2 text-sm">Server port
        <Input type="number" min={1} max={65535} value={parsed?.port ?? port}
          placeholder={!parsed?.local ? "HTTP: 80 / HTTPS: 443" : backend === "basalt" ? "Default: 18762" : backend === "strata" ? "Default: 8080" : "Auto on Windows"}
          onChange={(event) => setPort(event.target.value)} disabled={busy || !!parsed?.port} />
      </label>
      <div className="flex gap-2">
        <Button type="submit" disabled={busy}>{state?.enabled ? "Save connection" : "Enable in Pi"}</Button>
        {state?.enabled && <Button type="button" variant="outline" disabled={busy}
          onClick={() => void setup({ enabled: false, backend: state.backend, url: state.url, port: state.port })}>Disable</Button>}
      </div>
    </form>
    {(error || state?.error) && <p role="alert" className="text-sm text-destructive">{error || state?.error}</p>}
    {state?.enabled && <p role="status" className="text-sm">Connection enabled</p>}
    {state?.models.map((model) => <p key={model} className="break-all font-mono text-xs">{model}</p>)}
    <p className="text-sm text-muted-foreground">
      Models refresh when Pi requests its catalog. Requests follow the saved server URL and port.
      After enabling for the first time, start a new Pi session to load the extension.
    </p>
  </section>;
}

function ModelsPage() {
  const rpc = useRpc<typeof rpcContract>();
  const [machines, setMachines] = useState<Machine[]>([]);
  const [hostId, setHostId] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    void rpc.call("hosts").then((next) => {
      if (!active) return;
      setMachines(next);
      setHostId(next.find(({ connected }) => connected)?.id ?? "");
    }, (error) => { if (active) setError(error instanceof Error ? error.message : String(error)); });
    return () => { active = false; };
  }, [rpc]);
  return <main className="h-full min-h-0 flex-1 overflow-y-auto">
    <div className="mx-auto grid w-full max-w-2xl gap-4 px-4 py-6">
      <h1 className="text-xl font-semibold">llama.cpp for Pi</h1>
      <label className="grid gap-2 text-sm">BB machine
        <select className={selectClass} value={hostId} onChange={(event) => setHostId(event.target.value)}>
          <option value="">Select a machine</option>
          {machines.map(({ id, name, connected }) => <option key={id} value={id}>{name}{connected ? "" : " (offline)"}</option>)}
        </select>
      </label>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {hostId && <Connection key={hostId} hostId={hostId} />}
    </div>
  </main>;
}

export default definePluginApp((app) => {
  app.slots.navPanel({ id: "models", title: "llama.cpp for Pi", icon: "Cpu", path: "models", component: ModelsPage });
});
