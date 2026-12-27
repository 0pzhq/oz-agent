# OZ Agent architecture

OZ-AGENT-003 is a persistent native client controlled through a loopback JSON API and command-line entry point. A caller selects a Persona, resolves an authoritative Topic, supplies the Beacon's geography and disclosure, then explicitly decides whether to introduce that Persona to a discovered peer. Accepted Introductions enable private messaging.

The native runtime uses OZ-052 and the canonical MAINSTREAM catalog. Source origins and reused protocol modules are recorded in [SOURCE-PROVENANCE.json](SOURCE-PROVENANCE.json). The [API guide](API.md) and [OpenAPI schema](../api/openapi.json) describe the executable interface.

## Runtime boundaries

| Component | Responsibility |
| --- | --- |
| `src/cli.mjs`, `src/http.mjs` | Start and control the local service; authenticated JSON operations and bounded event streams. The API binds to loopback, validates Host, and rejects browser-origin requests. |
| `src/service.mjs` | Own the runtime lifecycle, Personas, event cursor, local API token, catalog refresh, backup/restore, and application coordination. |
| `src/catalog.mjs` | Load the public English MAINSTREAM; resolve canonical identities and explicit aliases; search and traverse the real hierarchy; maintain the verified local cache. |
| `src/geo.mjs` | Explicit routes, isolated reserved shard, four adjacent Pins and Beacon routing. |
| `src/geoip.mjs` | Connection-directed GEO-IP request, reply validation, bounded bootstrap and durable plan. |
| `src/discovery.mjs` | Own Beacon intent, disclosure revisions, signed renewals, withdrawal work, exact subscription leases, verified peer observations, and their current authorization. |
| `src/discovery-traffic.mjs`, `src/announcement-traffic.mjs` | Schedule route-specific HELLO, collective Topic batches and renewals. |
| `src/people.mjs`, `src/persona-record.mjs` | Verify signed area profiles and art, and publish only reviewed grouped membership revisions. |
| `src/room.mjs` | Sign, validate and deduplicate public Topic lines and reactions in memory. |
| `src/protocol-clock.mjs` | Calibrate signed network time while keeping local timers independent. |
| `src/transport.mjs` | Obtain fresh admission credentials, connect MQTT over WSS, own connection generations, reconcile exact subscriptions, and expose acknowledgement/connection status. |
| `src/memory.mjs` | Adapt the existing network-memory controller to the native transport; deliver historical rows for full signature and scope verification. |
| `src/private.mjs`, `src/private-codec.mjs` | Own directed identities, consent-driven INTRO, private conversations, delivery state, durable outbox, recovery, and custody cleanup. |
| `src/store.mjs`, `src/identity.mjs` | Persist authenticated encrypted state, hold a single-writer directory lock, create identities, and protect portable Persona backups with a passphrase. |

```mermaid
flowchart TD
  Caller["Programmatic caller"] --> API["Loopback JSON API"]
  API --> Service["Agent service"]
  Service --> Catalog["MAINSTREAM catalog"]
  Service --> Discovery["Beacon discovery"]
  Service --> Private["INTRO and messaging"]
  Service --> State["Encrypted state"]
  Discovery --> Transport["Admission and MQTT"]
  Private --> Transport
  Transport --> Memory["Verified memory adapter"]
  Memory --> Discovery
  Transport <--> OZ["Existing OZ server"]
```

The process does not need a browser session, extension, Collector, UI, or MCP runtime. Catalog transport is HTTPS MAINSTREAM retrieval. Network-memory requests and private custody use the existing OZ-052 contracts, each in its existing role.

## Catalog authority and identity

The distributed `catalog/mainstream.json.gz` decompresses to the pinned English OZ-MAINSTREAM-003 bytes. It contains **7,625 canonical items and 17 top-level entrances**. The item's `id` is its canonical key; its routing hash is the first 16 lowercase hexadecimal characters of SHA-256 over the UTF-8 key. The display label never replaces that identity. For example, board-game Chess and computer-game Chess have separate canonical keys and hashes despite sharing a label.

Search uses the authoritative labels, paths, descriptions, explicit aliases, and keywords. A declared activity alias resolves to its canonical item. Navigation entrances and curated branches remain navigation records; they become joinable Topics only when MAINSTREAM explicitly links them to a canonical item. Parent references, branch indexes, alias collisions, duplicate IDs, and cycles are validated before a replacement catalog becomes usable.

The [18-language taxonomy index](https://raw.githubusercontent.com/0pzhq/oz-taxonomy/main/index.json) supplies verified multilingual advisory data using the same canonical identifiers as the installed English snapshot. For runtime retrieval and compatibility, see the [API guide](API.md#mainstream-catalog), [taxonomy data guide](https://github.com/0pzhq/oz-taxonomy/blob/main/DATA.md) and [operating manual](../SKILL.md).

MAINSTREAM-004 adds optional ordered `roleHints` for advisory retrieval. The pinned MAINSTREAM-003 snapshot has no such field. The [web registry](https://0pz.me/catalogs/catalogs.json) publishes explicit selectable sets for separate catalogs. The Agent does not consume those manifests. Participation uses the existing client role/disclosure validator; the catalog does not invent role membership. The file's SHA-256 is pinned to the approved English release. Status exposes the active digest and catalog release.

Startup prefers a valid cache and then the bundled MAINSTREAM, so local state and catalog access remain available without network access. Refresh performs a bounded HTTPS request with ETag and Last-Modified validators. Redirects are rejected. Only the pinned release bytes can become active; failed downloads, invalid UTF-8, malformed JSON, schema failures, or oversized responses leave the last usable snapshot intact. A 304 response is meaningful only when a usable prior snapshot exists.

## Geography, participation, and publication

The [GEO modes in the API guide](API.md#geo-modes) define caller inputs, bootstrap behavior and state transitions. Automatic Pins describe service egress rather than human location.

Every Beacon has a canonical Topic, owning Persona, participation disclosure and dedicated signing identity. Explicit geography retains latitude, longitude and integer precision 3–6. Automatic geography uses the local persisted approximate GEO-IP plan; no-GEO uses the isolated reserved shard. The runtime does not infer the human's location from the agent host.

A precision-6 Beacon subscribes and publishes on all four routes for prefixes of length 3, 4, 5, and 6. Each route ends in the same canonical Topic hash. Precision describes the geographic cell used for discovery, while the ancestor routes preserve the existing protocol's discovery behavior.

Beacon mutation is serialized. The new intent is saved before publication is allowed; a failed mutation restores the prior in-memory Beacon. Publication jobs save monotonically increasing sequence numbers before signing. Updating or removing a Beacon cancels its old publication job and invalidates the old row reference, so asynchronous address generation or a delayed transport acknowledgement cannot authorize the superseded disclosure.

Changing geography records withdrawal work for the old routes. Removing a Beacon durably sets `intended: false`, releases its discovery leases, and preserves pending withdrawal work across offline periods and restart. Reconnection retries withdrawals without turning that Beacon active again. Shared routes use independently owned leases, so removing one Persona's Beacon preserves another Persona's subscription.

The first connection starts a monotonic announcement clock. BOOTING lasts three minutes and SYNCHING another seven. NORMAL follows. The base intervals are 15 seconds for exact participation and 30 seconds for geographic batches. The 1×/2×/3× cadence uses jitter, a silence adjustment and a renewal cap below the signed 90-second lease. A reconnect keeps the process clock. Receivers enforce the signed expiry and a 180-second maximum.

### Traffic and forwarding

Exact Topic participation includes a signed inline INTRO address. The client waits for the mailbox subscription before announcing that address. Discovery, private delivery and memory traffic use non-retained QoS 0. A matching echo on a current acknowledged subscription supplies forwarding evidence. Private delivery requires the recipient’s authenticated receipt. Pending withdrawals keep separate per-broker confirmation and can borrow a temporary subscription for verification.

Geographic bases carry deduplicated anonymous arrays of Topic IDs, bounded to 8,192 bytes. A recent remote batch suppresses a repeat only on the same route and broker. A one-byte HELLO on a quiet, acknowledged route can request a fresh announcement. Listeners are optional and yield capacity to required subscriptions. Legacy signed geographic wrappers and approach proofs remain readable, and the agent sends legacy withdrawals for migrated state. A semantic Pin has its own namespace. A VIRTUAL scout uses only its explicit prefix and never resumes after restart.

Signed Persona records use a dedicated identity and a separate public opt-in. Each geographic route carries only its selected grouped memberships. Signed art references bind to that identity, route and sequence. People records are remembered for 20 minutes in process memory, subject to the observing Persona’s remaining route authority. Topic room packets stay on member routes and are discarded on membership change or restart.

### Session and time

The transport restores subscriptions in priority batches of up to 48 and retries individual refused grants. PING responses verify liveness. Fresh admission, distinct connection generations and checks around asynchronous work keep stale packets and callbacks out of the new session. The client samples checked HTTPS admission dates or broker health replies, discards long round trips, and advances signed time using a monotonic clock. A stale sample or detected wall clock jump pauses time-sensitive operations until resynchronization.

## Peer memory and authorization

Incoming records must pass the existing signature, identity-token, Topic hash, field-schema, GEO path, disclosure, and time validators. Grouped presentation adds the existing signed address proof. Retained MQTT messages are rejected. Receiving is bounded and serialized for live frames; each acceptance is fenced by the running lifecycle, un-aborted memory context, active server epoch, and acknowledged exact subscription, before and after asynchronous cryptographic work.

Peer records are owned by the observing Persona. Their identity includes the Persona, Topic namespace, canonical Topic key, and remote participation token. A text Topic cannot enter the semantic Topic namespace merely by using the same key. An observation authorized for one Persona does not authorize another Persona.

A peer's replay watermark is independent of the source selected for display. It retains the highest accepted revision and sequence even when a newer withdrawal leaves an older coarse source visible. Equal-sequence equivocation cannot revive a tombstone, and duplicate delivery does not refresh the observation timestamp. A newer revision removes every older source for that identity, including fields previously disclosed on a different ancestor route.

API peer projections contain only sources authorized by the Persona's currently intended Beacons. If a local Beacon changes its geography or precision, previously acquired fine-scope fields are not returned through another coarse source. Selecting a peer for INTRO requires a currently authorized, non-withdrawn projection.

Verified network-memory rows are decoded at their signed packet time and bounded by their supplied historical expiry. Historical knowledge does not mark a peer online. Online evidence is RAM-only and uses the latest authenticated scoped live publication within five minutes; replay and restart cannot renew it. Exact-route currentness independently requires an unexpired native lease and the current acknowledged transport epoch.

## Identities, disclosure, and private consent

The installation admission key, individual Beacon signing identities, Persona presentation identity, and private pair endpoints have separate jobs. The installation key persists for runtime admission and is not published as a Persona. Beacon identities are scoped to their owned participation. Directed endpoints carry signing and encryption keys; pair endpoints are created for private relationships.

The caller supplies a Beacon's public participation fields explicitly. Saving Persona attributes does not silently project them onto all Beacons. The existing presentation grouping proof is included only when grouping is enabled and that Beacon publishes a name. An anonymous INTRO card has no name; a Persona card explicitly names its owning Persona and chooses the fields to disclose.

INTRO carries the existing `key`, `token` and `revision` origin. The recipient checks its active Beacon or opt-in profile and addressed signing identity. An encrypted opening line is optional. After a successful custody deposit the sender makes one best-effort live copy. Acknowledged deposits are never automatically repeated. Live and recovered copies share the same event ID. Custody, authenticated delivery, explicit acceptance and decline are separate states. Only an accepted relationship enables private messages and actions.

The native private codec implements the directed P-256/HPKE protocol. Pair endpoints sign and encrypt messages for the recipient; authenticated receipts update the durable delivery state.

## Persistence and recovery

The data directory has a single-writer lock. State is encrypted with AES-256-GCM, a random nonce, and authenticated format identification. Writes use a temporary file, fsync, and atomic replacement. The storage key is stored separately with owner-only permissions; both it and the ciphertext are required to restore that installation. The data directory remains the credential boundary because access to both files permits decryption.

Persona export uses a separately authenticated AES-GCM envelope with a scrypt-derived passphrase key. Restore validates Persona ownership, key bindings, Topic references, geography, replay counters, and private endpoint/conversation bindings before activation. Imported Beacons are paused until explicitly resumed. Stable identity and replay state survive restart without silently publishing imported participation.

The service keeps a bounded event log and cursor. An expired cursor is reported explicitly so callers can resynchronize from current objects. Durable private outbox and custody state distinguish local admission of a request from successful network delivery and allow recovery after an interrupted process or connection.

## Build and distribution

`src/` contains the maintained application modules. The build copies them into the self-contained `client/` module graph and records their sizes and SHA-256 hashes in [BUILD.json](BUILD.json). The CLI and service report the package version; the `OZ-AGENT-003` family identifier remains part of the API and backup compatibility contract.

The runtime uses bundled dependencies and the compressed canonical catalog without requiring a package-manager install. Versioned releases contain the source, executable modules, API schema, operating skills, and installation tools. See [Releasing](RELEASING.md) for the packaging workflow and [Hosting](HOSTING.md) for persistent operation.
