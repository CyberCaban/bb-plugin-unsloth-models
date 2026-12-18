import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { createHash } from "node:crypto";
import { hostContract, rpcContract } from "./contract";
import { extensionSource } from "./extension";

export default function plugin(bb: BbPluginApi) {
  const host = bb.hosts.experimental_client({ contract: hostContract });
  bb.rpc.register(rpcContract, {
    async ensureLocal() {
      const connected = (await bb.sdk.hosts.list()).filter(h => h.status === "connected");
      if (connected.length !== 1) return false;
      return host.call("ensure", null, { hostId: connected[0]!.id, timeoutMs: 10000 });
    },
    hosts: async () => (await bb.sdk.hosts.list()).map(({ id, name, status }) => ({ id, name, connected: status === "connected" })),
    state: ({ hostId }, { experimental_signal: signal }) => host.call("state", null, { hostId, signal, timeoutMs: 20000 }),
    setup: ({ hostId, ...input }, { experimental_signal: signal }) => host.call("setup", input, { hostId, signal, timeoutMs: 20000 }),
  });
  bb.providers.experimental_contributeEnv("pi", async ({ hostId }) => {
    const enabled = await host.call("ensure", null, { hostId, timeoutMs: 10000 }).catch(() => false);
    return enabled ? [{
      name: "BB_LLAMA_CPP_EXTENSION", value: createHash("sha256").update(extensionSource).digest("hex"),
      reason: "Load the current local llama.cpp model extension",
    }] : [];
  });
}
