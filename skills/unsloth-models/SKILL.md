---
name: unsloth-models
description: Use llama.cpp, Basalt or Strata in Pi and BB Harness Local.
---

Open **llama.cpp for Pi** in BB and select the machine running Pi.

- Select Basalt for local port 18762 or enter the server port. Loaded models advertise context and reasoning via /v1/models.
- The optional **BB Harness Local** companion uses the same bridge on the bb server machine. Check its catalog with `bb provider models llama-harness`. See README.md for version-specific setup.

- Start a model in llama-server and click **Enable in Pi**. Start a new Pi session and select a model under **llama.cpp (BB)**, provider ID `bb-llama-cpp`.
- **Server URL** defaults to http://127.0.0.1. Use a trusted HTTP(S) base URL without /v1. An inline port overrides **Server port**. Remote URLs default to 80 or 443 and receive no local credentials.
- For llama.cpp, Auto on Windows discovers one llama-server process and validates Studio key files. Use **Server port** for several servers or other operating systems.
- For Strata, choose **Server → Strata**. The default local API port is 8080. For a different port, use the value shown by Strata. If Strata requires authentication, set `STRATA_API_KEY` in the BB host environment.
- The extension adds a separate provider. It never writes Pi's `models.json` or changes existing models. Old entries remain available.
- Pi's catalog refresh discovers current models, context and thinking capabilities. BB may temporarily display its cached catalog until the provider refreshes it.
- Each model request resolves the current endpoint and reads its current key. Restarting llama-server with the same model requires no reconnection in Auto mode. A manually configured port stays fixed.
- A different loaded model must be selected from Pi's catalog. For binary thinking, **None** is off and **High** is on. Advertised effort levels are retained.
- First installation or an extension code update requires a new Pi session or Pi's `/reload`. **Disable** turns off this connection.
