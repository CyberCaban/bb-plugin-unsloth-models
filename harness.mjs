// Default to a companion. The explicit built-in mode only supports the tested BB build.
import { readFileSync as read, writeFileSync as write, mkdirSync, cpSync, existsSync, renameSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { execFileSync } from "node:child_process";

const mode = process.argv[2];
const builtin = ["--builtin", "--restore", "--preview"].includes(mode);
const root = (!builtin && mode) || join(process.env.LOCALAPPDATA, "Programs/bb/resources/app.asar.unpacked/node_modules/bb-app/server/dist/builtin-plugins/bb-harness");
const target = ".harness-local";
const dist = join(root, "dist");
const manifest = JSON.parse(read(join(root, "package.json")));
const file = join(dist, "server.js");
const backup = file + ".before-basalt";
const installed = read(file, "utf8");
let source = existsSync(backup) ? read(backup, "utf8") : installed;
const original = source;
const hash = text => createHash("sha256").update(text).digest("hex");
if (builtin && hash(source) !== "d69f65c230991a0397ed041004f31048a9f8a4888a59346aa536fc8aeb4de2da")
  throw Error("Unsupported original BB Harness bundle");
function replace(before, after) {
  if (source.split(before).length !== 2) throw Error("Unsupported Harness build at " + before);
  source = source.replace(before, () => after);
}
// Reuse the Pi transport including its loopback validation and token rotation.
const extension = read("extension.ts", "utf8").split("`")[1];
const provider = extension.slice(extension.indexOf("  const { stream"), extension.indexOf("  pi.registerProvider"))
  .replace("openAICompletionsApi()", "vt()")
  .replace('new URL("./connection.json", import.meta.url)', 'localPath(localAgent, "extensions/bb-llama-cpp/connection.json")');
const adapter = `
import { readFile as localRead } from "node:fs/promises";
import { homedir as localHome } from "node:os";
import { resolve as localPath } from "node:path";
import { z as localSchema } from "zod";
function localCatalog(bb, original) {
  const readFile = localRead;
  const localAgent = localPath(localHome(), (process.env.PI_CODING_AGENT_DIR?.trim() || ".pi/agent").replace(/^~[\\\\/]/, ""));
  ${provider}
  const id = provider.id;
  const key = {type:"api_key", key:"local"};
  const localStore = {
    records: () => ({[id]:key}), accounts: name => name === id ? [{id,type:"api_key"}] : [],
    defaultAccount: () => id, read: async name => name === id ? key : undefined,
  };
  // Keep the built-in sign-in store intact. Only the local transport uses the placeholder.
  const store = original ? new Proxy(original.store, {
    get(target, prop) {
      if (prop === "records") return () => ({...target.records(), ...localStore.records()});
      if (["accounts", "defaultAccount", "read"].includes(prop))
        return (name, ...args) => (name === id ? localStore : target)[prop](name, ...args);
      const value = target[prop];
      return typeof value === "function" ? value.bind(target) : value;
    },
  }) : localStore;
  async function load() {
    try {
      await bb.sdk.plugins.callRpc({pluginId:"unsloth-models", method:"ensureLocal", input:null,
        outputSchema:localSchema.boolean(), signal:AbortSignal.timeout(10000)});
      models = await refresh(AbortSignal.timeout(10000));
    } catch (error) {
      models = [];
      bb.log.warn("Local catalog unavailable: " + error.message);
    }
  }
  let pending;
  function refreshOnce() {
    return pending ??= load().finally(() => { pending = undefined; });
  }
  function prepare(bridge) {
    const ready = refreshOnce();
    const wrapped = {...bridge};
    for (const method of ["threadStart", "threadResume", "recoverThreads", "turnStart"]) {
      wrapped[method] = async (...args) => {
        const selected = args[0]?.options?.model ?? args[0]?.model;
        if (!original || selected?.startsWith?.(id + "/")) {
          await ready;
          if (!models.length) await refreshOnce();
        }
        return bridge[method](...args);
      };
    }
    return wrapped;
  }
  return {providers:()=>[...(original?.providers() ?? []), provider], store, load:refreshOnce, prepare};
}
`;
if (builtin) {
  replace("xWe(t,o);let s=", "xWe(t,o);const local=localCatalog(t,o);let s=");
} else {
replace('xbt="bb-harness"', 'xbt="llama-harness"');
replace('I4="bb-harness"', 'I4="llama-harness"');
replace('aY={id:I4,displayName:"bb harness"', 'aY={id:I4,displayName:"BB Harness Local"');
replace("xWe(t,o);let s=", "const local=localCatalog(t);let s=");
replace("t.experimental_aiServices.register(t2e(s));", "");
}
replace("providers:o.providers,store:o.store", "providers:local.providers,store:local.store");
// Restore the model registry before the durable harness reopens existing sessions.
replace("ne.add(me),{...ie,listModels:", "ne.add(me),{...local.prepare(ie),listModels:");
replace("async()=>s.listCatalog()", "async()=>{await local.load();return s.listCatalog()}");
replace('defaultReasoningEffort:k.includes("medium")', 'defaultReasoningEffort:k.includes(x.defaultEffort)?x.defaultEffort:k.includes("medium")');
mkdirSync(target, {recursive:true});
if (builtin) {
  const patched = source + "\n" + adapter;
  const preview = join(target, "native-preview.mjs");
  write(preview, patched);
  execFileSync(process.execPath, ["--check", preview]);
  if (mode === "--preview") process.exit(0);
  if (installed !== original && installed !== patched) throw Error("Unexpected installed bundle, refusing to overwrite");
  const next = mode === "--restore" ? original : patched;
  if (next !== installed) {
    if (!existsSync(backup)) write(backup, original, {flag:"wx"});
    write(file + ".basalt.tmp", next, {flag:"wx"});
    renameSync(file + ".basalt.tmp", file);
  }
  process.exit(0);
}
write(join(target,"package.json"), JSON.stringify({
  name:"bb-plugin-llama-harness", version:manifest.version, engines:manifest.engines,
  type:"module", private:true, keywords:["bb-plugin"],
  bb:{branding:{icon:"Cpu"},name:"BB Harness Local", description:"Local models via llama.cpp for Pi", server:"./server.js", host:"./host.js"},
},null,2));
write(join(target,"server.js"), source + "\n" + adapter);
cpSync(join(dist,"host.js"), join(target,"host.js"));
cpSync(join(root,"skills"), join(target,"skills"), {recursive:true});
execFileSync("bb plugin build " + target, {shell:true,stdio:"inherit"});
for (const asset of ["quickjs.wasm","codemode-worker.js"]) cpSync(join(dist,asset), join(target,"dist",asset));
