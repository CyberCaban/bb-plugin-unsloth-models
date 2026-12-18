import { defaultUrl, parseEndpoint } from "./endpoint";
import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

export const contextLength = z.number().int().min(1024).max(1048576);
export const llamaPort = z.number().int().min(1).max(65535).nullable();
export const connectionSettings = z.object({
  enabled: z.boolean(),
  url: z.string().trim().refine(value => !!parseEndpoint(value), "Invalid server URL").default(defaultUrl),
  port: llamaPort,
  backend: z.enum(["llama.cpp", "strata", "basalt"]).default("llama.cpp"),
});
export type ServerBackend = z.infer<typeof connectionSettings>["backend"];
export const llamaModel = z.string().max(250).regex(/^[a-zA-Z0-9][a-zA-Z0-9_.\/@:+-]*$/);
export const effortLevel = z.enum(["low", "medium", "high", "xhigh", "max"]);
export type EffortLevel = z.infer<typeof effortLevel>;
export const hostIdSchema = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/);
const state = connectionSettings.extend({
  models: z.array(z.string()), error: z.string().nullable(),
});
export const hostContract = defineRpcContract({
  state: { input: z.null(), output: state, experimental_retryable: true },
  ensure: { input: z.null(), output: z.boolean() },
  setup: { input: connectionSettings.strict(), output: state },
});
export const rpcContract = defineRpcContract({
  ensureLocal: { input: z.null(), output: z.boolean() },
  hosts: { input: z.null(), output: z.array(z.object({ id: hostIdSchema, name: z.string(), connected: z.boolean() })) },
  state: { input: z.object({ hostId: hostIdSchema }), output: state },
  setup: { input: connectionSettings.extend({ hostId: hostIdSchema }), output: state },
});
export type ConnectionState = z.infer<typeof state>;
export type Machine = z.infer<(typeof rpcContract)["hosts"]["output"]>[number];
