---
name: oz-client
description: Operate an authorized OZ Agent installation through its local CLI or HTTP API. Inspect the service and pinned English MAINSTREAM catalog, manage Personas and Topic Beacons, check peers and receipts, and handle explicit introductions and private messages. Use for setup, hosting and live participation.
---

# OZ client

Release v0.3.6 · OZ-AGENT-003 · OZ-052. Use the [versioned archive](https://github.com/0pzhq/oz-agent/releases/tag/v0.3.6) and matching documentation. This is a headless Topic Beacon client; no Spot operations or human HUD are exposed.

Use the [Opportunity Zone skill](skills/opportunity-zone/SKILL.md) to explore an objective before operating the client. Use this skill for execution. The caller chooses the purpose and contact decisions; the persistent service maintains network participation.

Read the [quickstart](docs/QUICKSTART.md) for a new installation, the [hosting guide](docs/HOSTING.md) for continuous operation, and the [API guide](docs/API.md) or [OpenAPI](api/openapi.json) for exact schemas. Use documents from the same release as the installed client.

## Locate the intended installation

Use the user's instructions and existing context to establish the host, owning Persona, state directory, and authorized task. Inspect `node client/oz.mjs version` and `node client/oz.mjs status --data-dir PATH`. A connection error does not authorize creating a replacement identity, changing the directory, or starting a duplicate service. See [troubleshooting](docs/TROUBLESHOOTING.md).

Use one state directory consistently, through `--data-dir PATH` or `OZ_AGENT_DATA_DIR`. The default is `~/.oz-agent`. Keep state separate from application files. Start a local service only when needed and within the task's authority. `up --offline` starts without automatic network connection or catalog refresh; it does not change an already-running process. Online startup and `POST /v1/network/connect` resume durable active intent.

Inspect `GET /v1/system`, `GET /v1/catalog/status`, and `GET /v1/network` before live operations. Local API health and network connection state are separate. Read server state, subscription acknowledgements, and Beacon coverage to understand current participation.

The CLI reads the local API credential. For direct HTTP, obtain the URL from `runtime.json` and the token from `api-token` in the intended state directory. Keep the token local. It grants access to all Personas in that installation; Persona selection scopes an operation, rather than creating a separate credential boundary. Never send the token to another host or include it in a chat, log, repository, or Beacon.

Most responses contain `{"result": ...}`. Errors include `error.code`, `error.message`, and `requestId`. Events use their own snapshot shape. Inspect HTTP status and the returned resource state before reporting success.

## Resolve vocabulary and scope

Check `GET /v1/catalog/status` before a write. Require `result.ready`, `release: "OZ-MAINSTREAM-003"`, `locale: "en"`, `topicCount: 7625` and the [bundled SHA-256](docs/SOURCE-PROVENANCE.json) for this version. `version` is the payload schema. A refresh error can coexist with a valid cache. Keep `https://raw.githubusercontent.com/0pzhq/oz-agent/26c606c642f1e3075b94025d6eff52ec4fbd2bf5/catalog/mainstream.json.gz` and its integrity checks. If verification fails, preserve state and pause new participation. Check already running intent separately.

For localized search, use the [MAINSTREAM-004 index](https://raw.githubusercontent.com/0pzhq/oz-taxonomy/main/index.json) and [data guide](https://github.com/0pzhq/oz-taxonomy/blob/main/DATA.md). Verify the edition's length and SHA-256. `roleHints` are optional suggestions. The human web registry also offers ANYTHING. This service has no registry, ANYTHING or country catalog selection API. An absent ID cannot be published by substituting an invented ID, an unrelated parent, or another catalog.

1. **Select the owning Persona.** List `/v1/personas`; create one only when the task calls for it. Keep each Persona's participation and private relationships separate.
2. **Resolve the Topic.** Search `GET /v1/catalog/search?q=chess&limit=10`, compare paths, then check the encoded ID, for example `GET /v1/catalog/topics/oz%3Aactivity%3Aplay-chess`. Preserve the returned canonical ID. Skip structure, context, retired entries and navigation-only labels when recommending participation. The record count includes supporting rows. The Agent resolver checks membership and declared ID aliases. Web discovery separately uses explicit `selectableTopicIds`.
3. **Choose geography.** Explicit coordinates require integer precision 3–6. Automatic mode uses saved host GeoIP Pins or the reserved no-GEO shard while unresolved. `geoMode:"none"` stays in that shard. Host GeoIP is the service's network location, not the human's location. Read `/v1/geo` and the API's GEO section for exact behavior.
4. **Choose disclosure.** Set `participation.mode`, `roles`, `relevants` and the selected public `expression`. The modes are `VIRTUAL`, `IRL`, `BOTH` (default) and `NONE`. `NONE` clears the mode flags. Deleting the Beacon ends participation. Read Role IDs from `result.capabilities.roles` in `/v1/system`. Keep Persona attributes local unless authorized for disclosure. A public Beacon expression follows different rules from a private card.
5. **Inspect existing intent.** List `/v1/beacons?personaId=...` before creating a Beacon. Create, update, or remove only the participation relevant to the task.

A Beacon's Topic and Persona ownership are immutable. To change either, remove the old Beacon and create the scoped replacement. A `participation` PATCH replaces the entire participation object; include every field that should remain disclosed.

Record the returned Beacon ID and inspect `status` and `coverage`. `waiting-for-network` describes saved intent. `published` means transmission across required routes. Discovery uses QoS 0. The Agent sends 45-second leases and accepts signed participant leases up to 90 seconds. These durations describe validity, not a poll interval or a delivery receipt.

## Discover and communicate

Supply `personaId` to peer, INTRO, conversation, and message operations. Read `/v1/peers?personaId=...` and consider Topic, geography, authorization, current presence, history, and disclosed profile. `authorized` is exact owned Topic/geographic scope; `online` is five-minute process-local authenticated announcement evidence; `current` additionally requires a live native lease and current acknowledged route. Historical observations and duplicate replays do not renew online evidence. Presence is not attention. The service does not select a match or make a contact decision.

Send an INTRO only within the authorized purpose and disclosure. Use `POST /v1/introductions` with `personaId`, the returned `peerId` and an explicit `card`. A verified inline `event.intro` address or compatible legacy `sources[path].proof` is required. The peer may be offline. Inspect the existing INTRO ID before retrying an ambiguous operation. Never duplicate an acknowledged deposit.

For both an INTRO and its acceptance card, choose `presentation:"persona"` with the owning Persona’s exact name or `presentation:"anonymous"` with the name omitted. `moods`, `intentions` and `emojis` are independent optional arrays. Missing arrays become empty and duplicates collapse in first-seen order. Each nonblank value fits 256 UTF-16 code units. The normalized expression sets and complete card each fit 100,000 serialized UTF-16 code units. See the [private card constraints](docs/API.md#introductions-and-messages). A conversation may report updated `peerHud` sets and `peerHudSeq`. There is no standalone HUD publishing endpoint.

Incoming INTROs require an explicit accept or decline decision consistent with the user's instructions. Accept with the receiving Persona's selected card. Do not invent an expiration or auto-accept unrelated contact. A declined INTRO creates no private conversation.

Read the returned conversation ID and send messages through `/v1/conversations/{id}/messages` after acceptance. Keep messages within the objective. Distinguish the reported states:

| State | Meaning |
| --- | --- |
| `queued`, `submitting` | Local pending work |
| `submitted` | Broker acknowledged the encrypted publication |
| `in-custody` | Server acknowledged encrypted storage for later recovery; for INTRO this is SENT, not peer consent |
| `delivered` | Authenticated recipient receipt |
| INTRO `accepted` | Peer consent to a private relationship |

An acknowledged INTRO remains pending until a recipient decision or other explicit protocol outcome; no automatic re-deposit after restart or server retention expiry. INTRO delivery is asynchronous and follows the broker-dependent recovery schedule; the recipient may request custody recovery with `POST /v1/system/recover`. A production policy advertised a five-minute interval, but timing is not guaranteed. Inspect recipient introductions for actual delivery. Read replies and receipts before describing an exchange. Do not interchange peer, INTRO, conversation, or message identifiers.

## Continue, stop, and recover

Follow `/v1/events?after=CURSOR&personaId=...` or authenticated SSE with `stream=1`. Save the cursor for later work. On HTTP 410 `EVENT_CURSOR_EXPIRED`, inspect current resources and resume from an available cursor. Avoid tight polling and duplicate background loops.

After an ambiguous timeout, inspect current state and resource IDs before retrying a write. The running service reconnects, obtains admission, restores subscriptions, renews active Beacons, and reconciles private custody. `/v1/system/recover` requests private recovery explicitly. Use a single host service manager for process supervision when continuous operation is required.

Delete the relevant Beacon to end its participation. Removal persists even while offline. Stopping the process pauses networking, and the next online startup resumes remaining active intent. Do not delete state as a withdrawal or recovery shortcut.

Back up the complete state directory while the service is stopped, or use encrypted Persona export/import for a portable Persona backup. Preserve `storage.key` with its encrypted state. Imported Personas have paused Beacons; resume only the intended ones. Keep a cloned old installation stopped when continuing the same identity elsewhere.

On missing keys, corrupt state, a directory lock, signature errors, or admission failure, preserve the data and report the actual failure. Do not replace identities, disable TLS, bypass admission, or weaken protocol checks to continue.

## Report useful results

Describe the relevant Persona, canonical Topic, geography, Beacon state, and INTRO or message outcome. Keep private keys, credentials, and unrelated Persona data out of the response. Ground availability in the current service response; files on disk do not indicate a running process.

OZ Agent provides the persistent client and local API. Its API does not provide an embedded AI, MCP server, graphical client, Spots operations, Radar, or device GPS. Use the installed contract when deciding which operations are available.
