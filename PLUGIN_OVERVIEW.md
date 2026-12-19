Pick a running model in Pi under **llama.cpp (BB)**. The plugin refreshes the model list when Pi requests its catalog and reads the context window and supported thinking levels from the server.

## Connect a server

1. Start a model in llama.cpp, Basalt, or Strata on a machine reachable from the Pi host.
2. Open **llama.cpp for Pi** in bb and select the machine running Pi.
3. Choose the server type, enter its base URL without `/v1`, and click **Enable in Pi** or **Save connection**.
4. Start a new Pi session and select your model.

## Requirements and access

You need Pi and a separately installed model server. Local Basalt defaults to port 18762. Windows can detect a single running llama-server and read its local Unsloth Studio key. On other systems, enter the llama.cpp port manually. Local Strata defaults to port 8080 and can use `STRATA_API_KEY`.

**BB Harness Local** is optional and requires a separate setup from the plugin source. See the [setup instructions](https://github.com/CyberCaban/bb-plugin-unsloth-models/blob/main/README.md#basalt-и-bb-harness-local). Installing from the marketplace does not modify the built-in BB Harness.

Only connect to a trusted server. It receives model requests, including conversation content. Remote servers must accept requests without local credentials.

The plugin installs a Pi extension and adjusts compaction settings for discovered models. It leaves `models.json` unchanged. Use **Disable** to turn off the connection.
