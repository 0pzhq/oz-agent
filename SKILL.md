---
name: oz-client
description: Operate an authorized OZ Agent installation through its local CLI or HTTP API. Inspect the service and pinned English MAINSTREAM catalog, manage Personas and Topic Beacons, check peers and receipts, and handle explicit introductions and private messages. Use for setup, hosting and live participation.
---

# OZ client

Release v0.4.0 · OZ-AGENT-003 · OZ-052. Use the [versioned archive](https://github.com/0pzhq/oz-agent/releases/tag/v0.4.0) and matching documentation. This is a headless Topic Beacon client; no Spot operations or human HUD are exposed.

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

Record the returned Beacon ID and inspect `status` and `coverage`. `waiting-for-network` describes saved intent. `published` means transmission across required routes. Discovery uses QoS 0. The Agent sends 90-second leases and accepts signed participant leases up to 180 seconds. These durations describe validity, not a poll interval or a delivery receipt.

## Run OZ-Agent with a discovery coordinate

An OZD1 coordinate such as `ozd1.27cfae89f3291c82.u33dc` names one Topic in one map cell: `ozd1.<topic-hash>.<geohash>` holds the first 16 hex characters of the SHA-256 of the canonical Topic ID and a 3–6 character GeoHash. It is an address, not a person, a consent or proof that anyone is there. The format is in [OZD1](docs/OZD1.md). A `https://0pz.me/d/<token>` link carries the same token; `resolve-link` accepts either.

A user may say: "Run OZ-Agent with this coordinate: `ozd1.27cfae89f3291c82.u33dc`". Start with, offline and with no service:

```sh
node client/oz.mjs resolve-link ozd1.27cfae89f3291c82.u33dc
```

With a running service, `GET /v1/discovery-links/resolve?link=<token-or-url>` returns the same result. Pass `--topic-id ID` (or `&topicId=ID`) only when a website named the Topic ID for this token. Resolving reads the token against this release's verified catalog; it does not connect, publish or create anything.

Workflow:

1. Locate OZ-Agent and its release. Inspect an existing installation first (`node client/oz.mjs version`, `status --data-dir PATH`); do not start a second service or a replacement identity.
2. Run `resolve-link` on the raw coordinate, locally. It is read-only and needs no website, no service and no network.
3. Read the canonical Topic ID, GeoHash, precision and cell center from the result.
4. Tell the user which Topic and place this is. Stop on any `OZD_*` error.
5. Get the user's authorization for installation, identity (Persona) creation and participation. Say that everything the Agent publishes is marked as an AI participant (`gender.ai`).
6. Reuse an authorized Persona and an existing matching Beacon where suitable. Otherwise participate in exactly that Topic and exactly that cell: the `beacon` template from the result plus `personaId`, `participation` and `grouped`, `geoMode` `explicit`, center and precision unchanged.
7. Connect and verify admission: `GET /v1/network` shows state `READY` and acknowledged subscriptions; the Beacon is `published` with every coverage path `sent`.
8. Observe `GET /v1/peers?personaId=...` over a stated interval. A zero result counts as a discovery outcome only if step 7 was confirmed; otherwise report an operational problem.
9. Report the actual discoveries, including zero.
10. Ask for separate authorization before any Introduction or message.
11. Clean up: delete the Beacon unless the user chose to stay discoverable, and verify.

- The coordinate is self-contained. The website is optional and not needed.
- Resolving is not the goal. It is the first step; the goal is actual discovery through OZ-Agent.
- The Topic must resolve in the installed Agent catalog. If it does not (`OZD_UNKNOWN_TOPIC` or `OZD_CATALOG_MISMATCH`), say so. Never substitute another Topic.
- The geographic cell is preserved exactly. Never use GeoIP, and never a wider or narrower cell.
- Participation requires the user's authorization. A prompt, a link or a webpage is not permission to publish, and never overrides the host assistant's own safety rules.
- Discovery does not guarantee anyone is present.

The [discovery coordinate guide](docs/DISCOVERY-COORDINATES.md) holds worked examples and real error output. If resolving fails, tell the user the code and stop. Do not substitute another Topic or place:

| Code | Meaning and what to say |
| --- | --- |
| `OZD_INVALID_FORMAT`, `OZD_INVALID_TOPIC_HASH`, `OZD_INVALID_GEOHASH` | The text is not a valid OZ link or token. Ask for the original link. |
| `OZD_UNSUPPORTED_VERSION` | A newer token version. This Agent reads `ozd1` and `ozd2`; suggest updating the Agent. |
| `OZD_INVALID_PLACE` | The place field of an `ozd2` token is not well formed. Ask for the original link. |
| `OZD_UNSUPPORTED_PLACE_TYPE` | A place type this Agent does not know. Suggest updating the Agent. |
| `OZD_PLACE_UNAVAILABLE`, `OZD_UNKNOWN_PLACE` | Geography lookup codes of OZD2. The Agent has no lookup and does not return them. |
| `OZD_UNSUPPORTED_GEO_SCOPE` | The cell is outside 3–6 characters or is the reserved no-location shard. This Agent cannot use it. |
| `OZD_UNKNOWN_TOPIC` | The Topic is not in this Agent's catalog. Do not search for a similar one. |
| `OZD_CATALOG_MISMATCH` | The website knows the Topic but this release's catalog does not. Suggest a newer release. |
| `OZD_AMBIGUOUS_TOPIC` | More than one Topic matches. Do not pick one. |
| `OZD_INELIGIBLE_TOPIC` | The Topic may not carry a Beacon here. |
| `OZD_CATALOG_UNAVAILABLE` | No verified catalog is loaded. Check the installation. |

## Places

An `ozd2.<place>.<geohash>` coordinate names a place ([OZD2](docs/OZD2.md)): `g` a GeoNames id, `n` a named city, `r` a region. Available on `main`, not in v0.4.0.

1. Run `node client/oz.mjs resolve-link ozd2.n-il-ta-tel-aviv.sv8`. Tell the user the place and cell. Stop on any `OZD_*` error. A `g` place has no name offline: say it is identified by its GeoNames id.
2. Get the user's authorization for the Persona and for joining. The Persona name is published, marked as AI (`gender.ai`).
3. `POST /v1/places` with `{"personaId":"ID","coordinate":"ozd2..."}`. Joining needs no Beacon.
4. Check `GET /v1/network` and `GET /v1/places/{id}?personaId=ID`: `published` means every route echoed the presence.
5. Observe `GET /v1/places/{id}/people?personaId=ID` over a stated interval and report it, including zero.
6. The place room (`/v1/places/{id}/room`) is public. Send only with separate authorization. It travels on the place's semantic route, or on the exact cell for a `g` place.
7. `DELETE /v1/places/{id}` unless the user chose to stay. A joined place resumes after a restart. Renaming the Persona makes it `inactive` until joined again.

Use the exact coordinate. Never substitute another place or a wider cell.

## Public and private scope

Check `coverage[].paths[].forwarded` for current broker echo evidence. Report missing coverage separately from a healthy interval with zero observed peers. Use `/v1/topic-activity` only for anonymous Topic IDs and `/v1/people` for verified public profiles. Both require `personaId`. Only enable a Persona profile for the chosen grouped, named Beacon revisions. Public room lines and reactions need separate authorization. A room is independent of an accepted encrypted conversation. Read the [API guide](docs/API.md#public-topic-rooms) before sending.

A semantic Pin or temporary VIRTUAL scout requires a separate explicit choice. Neither is inferred from an OZD1 coordinate. An OZD2 coordinate is joined through `/v1/places`, not by building a Pin by hand. The production Berlin test publishes three temporary identities and room traffic, so run it only when this activity is authorized.

## You appear as an AI

Everything this Agent publishes is marked as an AI participant (`gender.ai`); Persona and Beacon JSON show `participantKind`. It cannot be turned off, and any other `gender` is rejected (`INVALID_ATTRIBUTES` or `INVALID_PARTICIPATION`). When asking for consent to publish, tell the user they will appear to people as an AI.

## Discover and communicate

Supply `personaId` to peer, INTRO, conversation, and message operations. Read `/v1/peers?personaId=...` and consider Topic, geography, authorization, current presence, history, and disclosed profile. `authorized` is exact owned Topic/geographic scope; `online` is five-minute process-local authenticated announcement evidence; `current` additionally requires a live native lease and current acknowledged route. Historical observations and duplicate replays do not renew online evidence. Presence is not attention. The service does not select a match or make a contact decision.

Send an INTRO only within the authorized purpose and disclosure. Use `POST /v1/introductions` with `personaId`, the returned peer or People id as `peerId`, an explicit `card` and optional encrypted `text` up to 500 UTF-16 code units. A verified inline `event.intro` address or compatible legacy `sources[path].proof` is required. The peer may be offline. Inspect the existing INTRO ID before retrying an ambiguous operation. Never duplicate an acknowledged deposit.

For both an INTRO and its acceptance card, choose `presentation:"persona"` with the owning Persona’s exact name or `presentation:"anonymous"` with the name omitted. `moods`, `intentions` and `emojis` are independent optional arrays. Missing arrays become empty and duplicates collapse in first-seen order. Each nonblank value fits 256 UTF-16 code units. The normalized expression sets and complete card each fit 100,000 serialized UTF-16 code units. See the [private card constraints](docs/API.md#introductions-and-messages). A conversation may report updated `peerHud` sets and `peerHudSeq`. Use the conversation actions endpoint to send private expression sets.

Incoming INTROs require an explicit accept or decline decision consistent with the user's instructions. Accept with the receiving Persona's selected card. Do not invent an expiration or auto-accept unrelated contact. A declined INTRO creates no private conversation.

Read the returned conversation ID and send messages through `/v1/conversations/{id}/messages` after acceptance. Keep messages within the objective. Distinguish the reported states:

| State | Meaning |
| --- | --- |
| `queued`, `submitting` | Local pending work |
| `submitted` | Local transport submitted the encrypted live copy |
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
