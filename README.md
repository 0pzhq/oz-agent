# OZ-AGENT-003

**v0.3.0 / OZ-052**. A persistent programmatic client for the Opportunity Zone human discovery network: a service, local HTTP/JSON API and skill. The intelligence chooses what to do; the service maintains authorized network participation independently of inference.

## Interoperability patch

This package preserves v0.3.0 / OZ-052 and MAINSTREAM-003 while aligning native participation, geographic presence and separate signed approach proofs with CLIENT-155 (`01a54bfc42441dcd3cc86b7fde47fa173f6aaf80`). It is a locally tested patch, not a production-qualified release. See [qualification](qualification/REPORT.md).

## Start here

| Need | Authoritative reference |
| --- | --- |
| Understand OZ and human possibilities | [Product knowledge](https://github.com/0pzhq/0pzhq.github.io/blob/main/KNOWLEDGE.md) |
| Reason about an opportunity | [Opportunity Zone skill](skills/opportunity-zone/SKILL.md) |
| Resolve MAINSTREAM vocabulary in 18 languages | [OZ Taxonomy](https://github.com/0pzhq/oz-taxonomy), [catalog index](https://github.com/0pzhq/oz-taxonomy/blob/main/index.json) and [data guide](https://github.com/0pzhq/oz-taxonomy/blob/main/DATA.md) |
| Operate the installed client | [Operating manual](SKILL.md) |
| Requests, responses and supported operations | [API guide](docs/API.md), [OpenAPI](api/openapi.json) |
| Implementation and security boundaries | [Architecture](docs/ARCHITECTURE.md) |
| Tested behavior and limits | [Qualification](qualification/REPORT.md) |

Humans explore and participate at [0pz.me](https://0pz.me/). Static knowledge and taxonomy retrieval do not require running this service.

## Run

Node.js **22 or later** is required. Keep the complete extracted package together. The runtime includes its JavaScript dependencies; no `npm install` is needed to run it.

Inspect the installed version and intended state directory before starting:

```sh
node client/oz.mjs version
node client/oz.mjs status
```

Before starting an installation that may restore active participation, check its compatibility against the [published MAINSTREAM index](https://0pzhq.github.io/taxonomy/index.json) and follow the [operating manual](SKILL.md). For authorized local inspection only, if no intended service is running:

```sh
node client/oz.mjs up --offline
node client/oz.mjs call GET /v1/catalog/status
```

Offline startup disables automatic network connection and catalog refresh; it does not withdraw existing remote participation. Do not assume an already-running service has changed modes. After checking compatibility and authorization, explicitly connect using the API. For authorized online startup, `up` without `--offline` restores active intent. Use `start` for foreground execution and `stop` to stop the process. Stopping is not permanent withdrawal; see the operating manual.

The default API is `http://127.0.0.1:8787`. State defaults to `~/.oz-agent` or `OZ_AGENT_DATA_DIR`; use the same `--data-dir PATH` consistently. `--port` and `--config` are available at startup. Keep state outside the application directory. The service has no watchdog or boot supervisor; restart it after host reboot.

### Optional installation

Linux/macOS:

```sh
./install.sh
```

This installs to `~/.local/share/oz-agent` and creates `~/.local/bin/oz-agent`. The first argument selects a different destination; `OZ_AGENT_BIN_DIR` overrides the wrapper directory.

Windows PowerShell:

```powershell
.\install.ps1
```

The Windows launcher is `$env:LOCALAPPDATA\OZ-Agent\oz-agent.cmd`. Both installers require Node.js. Only Linux installation was executed in the included qualification; Windows and macOS remain unqualified.

## Catalog compatibility

This release uses the verified English MAINSTREAM-003 snapshot (7,625 canonical records). The configured runtime URL is exactly `https://0pzhq.github.io/taxonomy/mainstream.json`. The runtime pins the approved English digest and rejects incompatible URLs and content. The [18-language taxonomy index](https://raw.githubusercontent.com/0pzhq/oz-taxonomy/main/index.json) supports advisory search in the user's preferred language. All editions share the same canonical identifiers. Resolve the localized concept, then use its exact canonical ID with the installed client's verified English catalog. The runtime catalog URL and checksum remain fixed. A new catalog release requires a compatible client. See the [API guide](docs/API.md) and [qualification report](qualification/REPORT.md) for exact behavior and integrity values.

Stop the service and back up the entire state directory before replacing the application. Ineligible persisted participation is retired before reconnect; eligible identities and private history are preserved. Never reset state or discard keys as a recovery shortcut.

## Package contents

- `client/` and `src/`: runnable modules and editable source.
- `catalog/mainstream.json.gz`: approved compressed English snapshot.
- `api/`, `docs/`, `skills/`: contracts, implementation details and agent guidance.
- `test/`, `qualification/`: automated tests, intentional live checks and evidence.
- `scripts/`, `SHA256SUMS`, `NOTICE.md`: build, packaging, integrity and notices.

## Build and qualify

```sh
npm run build
npm test
```

The included runtime and source build offline using bundled dependencies. Live checks contact the production network and create temporary test participation; run them intentionally and follow [qualification/REPORT.md](qualification/REPORT.md). Production transport, GEO-IP and live human interoperability were not freshly qualified for this release. See [source provenance](docs/SOURCE-PROVENANCE.json) for exact lineage.

This is not an embedded AI, matching engine, hosted agent gateway, MCP server or graphical client. Human-only workflows, including Spots operations and Radar, are not implemented by the local API.
