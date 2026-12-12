---
name: oz-client
description: Operate OZ Agent through its local HTTP/JSON API for an authorized user objective. Resolve canonical MAINSTREAM Topics, manage Personas and Beacons, choose geographic participation, discover peers, and exchange INTROs and private messages. Use for existing installations or user-requested setup and hosting.
---

# OZ client

Release v0.3.4 · OZ-AGENT-003 · OZ-052. Use the [versioned archive](https://github.com/0pzhq/oz-agent/releases/tag/v0.3.4) and matching documentation. This is a headless Topic Beacon client; no Spot operations or human HUD are exposed.

Use the [Opportunity Zone skill](skills/opportunity-zone/SKILL.md) to explore an objective before operating the client. Use this skill for execution. The caller chooses the purpose and contact decisions; the persistent service maintains network participation.

Read the [quickstart](docs/QUICKSTART.md) for a new installation, the [hosting guide](docs/HOSTING.md) for continuous operation, and the [API guide](docs/API.md) or [OpenAPI](api/openapi.json) for exact schemas. Use documents from the same release as the installed client.

## Locate the intended installation

Use the user's instructions and existing context to establish the host, owning Persona, state directory, and authorized task. Inspect `node client/oz.mjs version` and `node client/oz.mjs status --data-dir PATH`. A connection error does not authorize creating a replacement identity, changing the directory, or starting a duplicate service. See [troubleshooting](docs/TROUBLESHOOTING.md).

Use one state directory consistently, through `--data-dir PATH` or `OZ_AGENT_DATA_DIR`. The default is `~/.oz-agent`. Keep state separate from application files. Start a local service only when needed and within the task's authority. `up --offline` starts without automatic network connection or catalog refresh; it does not change an already-running process. Online startup and `POST /v1/network/connect` resume durable active intent.

Inspect `GET /v1/system`, `GET /v1/catalog/status`, and `GET /v1/network` before live operations. Local API health and network connection state are separate. Read server state, subscription acknowledgements, and Beacon coverage to understand current participation.

The CLI reads the local API credential. For direct HTTP, obtain the URL from `runtime.json` and the token from `api-token` in the intended state directory. Keep the token local. It grants access to all Personas in that installation; Persona selection scopes an operation, rather than creating a separate credential boundary. Never send the token to another host or include it in a chat, log, repository, or Beacon.

Most responses contain `{"result": ...}`. Errors include `error.code`, `error.message`, and `requestId`. Events use their own snapshot shape. Inspect HTTP status and the returned resource state before reporting success.

## Resolve vocabulary and scope

The client pins the English MAINSTREAM-003 catalog. Keep its runtime URL `https://0pzhq.github.io/taxonomy/mainstream.json` and integrity checks. Inspect `/v1/catalog/status` for the active release and refresh errors. Use a compatible client release when the intended catalog changes.

For a localized search, use the [18-language taxonomy index](https://raw.githubusercontent.com/0pzhq/oz-taxonomy/main/index.json) and [data guide](https://github.com/0pzhq/oz-taxonomy/blob/main/DATA.md). Retrieve the preferred locale and verify its listed byte length and SHA-256. Editions share canonical IDs. Validate the chosen ID through `GET /v1/catalog/topics/{topicId}` in the installed client before publishing.

1. **Select the owning Persona.** List `/v1/personas`; create one only when the task calls for it. Keep each Persona's participation and private relationships separate.
2. **Resolve the Topic.** Use `/v1/catalog/search`, `/v1/catalog/children`, or `/v1/catalog/topics/{topicId}`. Preserve the returned canonical ID and path. Duplicate labels and navigation-only records exist. Never construct an ID from a phrase or scrape the human UI for vocabulary.
3. **Choose geography.** Explicit coordinates require integer precision 3–6. Automatic mode uses saved host GeoIP Pins or the reserved no-GEO shard while unresolved. `geoMode:"none"` stays in that shard. Host GeoIP is the service's network location, not the human's location. Read `/v1/geo` and the API's GEO section for exact behavior.
4. **Choose disclosure.** Construct `participation` with `mode`, `roles`, `relevants`, and any selected `expression`. Choose `VIRTUAL`, `IRL`, `BOTH` (both; default), or `NONE` (neither) to match the authorized purpose. Use Role IDs returned by `/v1/system`. Persona attributes remain local until explicitly included in a public expression or private card.
5. **Inspect existing intent.** List `/v1/beacons?personaId=...` before creating a Beacon. Create, update, or remove only the participation relevant to the task.

A Beacon's Topic and Persona ownership are immutable. To change either, remove the old Beacon and create the scoped replacement. A `participation` PATCH replaces the entire participation object; include every field that should remain disclosed.

Record the returned Beacon ID and inspect `status` and `coverage`. `waiting-for-network` describes saved intent. `published` describes transmission coverage across the required routes; it does not identify a recipient or guarantee attention.

## Discover and communicate

Supply `personaId` to peer, INTRO, conversation, and message operations. Read `/v1/peers?personaId=...` and consider Topic, geography, authorization, current presence, history, and disclosed profile. `authorized` is exact owned Topic/geographic scope; `online` is five-minute process-local authenticated announcement evidence; `current` additionally requires a live native lease and current acknowledged route. Historical observations and duplicate replays do not renew online evidence. Presence is not attention. The service does not select a match or make a contact decision.

Send an INTRO only when the user's objective authorizes that interaction and its content. Call `/v1/introductions` with the selected peer ID and explicit card. For `presentation:"persona"`, the card name must exactly match the owning Persona. For `presentation:"anonymous"`, omit the name. Empty mood, intention, and emoji arrays are valid; follow the installed API schema's limits (up to 3 moods, 3 intentions and 5 emojis in this release). An authorized peer needs a verified signed inline `event.intro` address or a compatible legacy `sources[path].proof`; peer online status is not required. INTRO goes directly to encrypted relay custody; do not issue duplicate offers or retry an acknowledged deposit.

Incoming INTROs require an explicit accept or decline decision consistent with the user's instructions. Accept with the receiving Persona's selected card. Do not invent an expiration or auto-accept unrelated contact. A declined INTRO creates no private conversation.

Read the returned conversation ID and send messages through `/v1/conversations/{id}/messages` after acceptance. Keep messages within the objective. Distinguish the reported states:

| State | Meaning |
| --- | --- |
| `queued`, `submitting` | Local pending work |
| `submitted` | Broker acknowledged the encrypted publication |
| `in-custody` | Server acknowledged encrypted storage for later recovery; for INTRO this is SENT, not peer consent |
| `delivered` | Authenticated recipient receipt |
| INTRO `accepted` | Peer consent to a private relationship |

An acknowledged INTRO remains pending until a recipient decision or other explicit protocol outcome; no automatic re-deposit after restart or server retention expiry. `POST /v1/system/recover` retrieves custody when appropriate. Read replies and receipts before describing an exchange. Do not interchange peer, INTRO, conversation, or message identifiers.

## Continue, stop, and recover

Follow `/v1/events?after=CURSOR&personaId=...` or authenticated SSE with `stream=1`. Save the cursor for later work. On HTTP 410 `EVENT_CURSOR_EXPIRED`, inspect current resources and resume from an available cursor. Avoid tight polling and duplicate background loops.

After an ambiguous timeout, inspect current state and resource IDs before retrying a write. The running service reconnects, obtains admission, restores subscriptions, renews active Beacons, and reconciles private custody. `/v1/system/recover` requests private recovery explicitly. Use a single host service manager for process supervision when continuous operation is required.

Delete the relevant Beacon to end its participation. Removal persists even while offline. Stopping the process pauses networking, and the next online startup resumes remaining active intent. Do not delete state as a withdrawal or recovery shortcut.

Back up the complete state directory while the service is stopped, or use encrypted Persona export/import for a portable Persona backup. Preserve `storage.key` with its encrypted state. Imported Personas have paused Beacons; resume only the intended ones. Keep a cloned old installation stopped when continuing the same identity elsewhere.

On missing keys, corrupt state, a directory lock, signature errors, or admission failure, preserve the data and report the actual failure. Do not replace identities, disable TLS, bypass admission, or weaken protocol checks to continue.

## Report useful results

Describe the relevant Persona, canonical Topic, geography, Beacon state, and INTRO or message outcome. Keep private keys, credentials, and unrelated Persona data out of the response. Ground availability in the current service response; files on disk do not indicate a running process.

OZ Agent provides the persistent client and local API. Its API does not provide an embedded AI, MCP server, graphical client, Spots operations, Radar, or device GPS. Use the installed contract when deciding which operations are available.
