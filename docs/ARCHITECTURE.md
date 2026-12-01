# OZ-AGENT-003 architecture

OZ-AGENT-003 is a persistent native client controlled through a loopback JSON API and command-line entry point. A caller selects a Persona, resolves an authoritative Topic, supplies the Beacon's geography and disclosure, then explicitly decides whether to introduce that Persona to a discovered peer. Accepted Introductions enable private messaging.

The implementation follows the current OZ-AGENT product specification and the user's MAINSTREAM JSON simplification. The exact source lineage, inspected product pages, input hashes, and copied protocol byte ranges are recorded in [SOURCE-PROVENANCE.json](SOURCE-PROVENANCE.json). The root README and OpenAPI schema describe the executable interface.

## Runtime boundaries

| Component | Responsibility |
| --- | --- |
| `src/cli.mjs`, `src/http.mjs` | Start and control the local service; authenticated JSON operations and bounded event streams. The API binds to loopback, validates Host, and rejects browser-origin requests. |
| `src/service.mjs` | Own the runtime lifecycle, Personas, event cursor, local API token, catalog refresh, backup/restore, and application coordination. |
| `src/catalog.mjs` | Load the public English MAINSTREAM; resolve canonical identities and explicit aliases; search and traverse the real hierarchy; maintain the verified local cache. |
| `src/geo.mjs` | Explicit routes, isolated reserved shard, four adjacent Pins and Beacon routing. |
| `src/geoip.mjs` | Connection-directed GEO-IP request, reply validation, bounded bootstrap and durable plan. |
| `src/discovery.mjs` | Own Beacon intent, disclosure revisions, signed renewals, withdrawal work, exact subscription leases, verified peer observations, and their current authorization. |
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

The distributed `catalog/mainstream.json.gz` decompresses to the exact published English MAINSTREAM bytes. It contains **7,625 canonical items and 17 top-level entrances**. The item's `id` is its canonical key; its routing hash is the first 16 lowercase hexadecimal characters of SHA-256 over the UTF-8 key. The display label never replaces that identity. For example, board-game Chess and computer-game Chess have separate canonical keys and hashes despite sharing a label.

Search uses the authoritative labels, paths, descriptions, explicit aliases, and keywords. A declared activity alias resolves to its canonical item. Navigation entrances and curated branches remain navigation records; they become joinable Topics only when MAINSTREAM explicitly links them to a canonical item. Parent references, branch indexes, alias collisions, duplicate IDs, and cycles are validated before a replacement catalog becomes usable.

[oz-taxonomy](https://github.com/0pzhq/oz-taxonomy) is the dedicated taxonomy knowledge repository. Use its [data guide](https://github.com/0pzhq/oz-taxonomy/blob/main/DATA.md) for the schema and [English JSON](https://raw.githubusercontent.com/0pzhq/oz-taxonomy/main/mainstream.json) as an additional reading/search location. The [published release index](https://0pzhq.github.io/taxonomy/index.json) remains authoritative for artifact identity and language distribution. OZ-AGENT-003 still accepts only `https://0pzhq.github.io/taxonomy/mainstream.json` as its configured catalog URL and pins the approved English digest. Do not substitute the repository URL in the runtime configuration.

MAINSTREAM contains no Topic role definitions. Participation uses the existing client role/disclosure validator; the catalog does not invent role membership. The file's SHA-256 is pinned to the approved English release. Status exposes the active digest and catalog release.

Startup prefers a valid cache and then the bundled MAINSTREAM, so local state and catalog access remain available without network access. Refresh performs a bounded HTTPS request with ETag and Last-Modified validators. Redirects are rejected. Only the pinned release bytes can become active; failed downloads, invalid UTF-8, malformed JSON, schema failures, or oversized responses leave the last usable snapshot intact. A 304 response is meaningful only when a usable prior snapshot exists.

## Geography, participation, and publication

## GEO modes

- **Explicit:** Supply numeric latitude and longitude and integer precision 3–6, just as in 001. The caller selects the area.
- **Automatic (default when creating without coordinates):** `geoMode: "auto"` or omit geography. With no resolved Pins, use only `/oz/geohash/00000/{topicHash16}`. The service requests GeoIP through authenticated MQTT using the existing `oz-geoip-1` contract, generates four adjacent precision-3 Pins, and transitions automatic Beacons to all four exact routes. The transition keeps the Beacon ID, Persona and signing key, advances revision, and withdraws superseded routes.
- **No GEO:** `geoMode: "none"` with no coordinates explicitly stays in `00000`, even if automatic Pins exist. No geographic ancestor expansion or global wildcard.

`GET /v1/geo` (also `/v1/system` → `geo`) returns bootstrap state and persisted Pins. New auto Beacons use the saved plan immediately. Explicit and no-GEO Beacons are not relocated by bootstrap. `geoip: false` in config suppresses new lookups; previously resolved Pins are retained. `--offline` makes no network request until explicitly connected. Unavailable GeoIP is nonblocking; the unresolved auto Beacon remains in the reserved shard. Bootstrap tries bounded 2/4/8-second operations per connection; it does not poll the AI or schedule objectives.

GeoIP identifies the service's **network egress**, not the human or their physical location. It uses the server-observed connection address and does not call an external IP echo service. Country-only replies use a labelled representative point from bundled IANA tzdb 2025b (plus the two OZ fallback entries), not precise user coordinates. Four Pins follow the human CLIENT-078 nearest-corner grid algorithm. The persisted plan is stable across restarts; it is not continuously moved with IP changes.

Use `PATCH /v1/beacons/{id}` with `{ "geoMode": "none" }` or `{ "geoMode": "auto" }` to switch non-explicit modes. To switch to explicit geography, include all three numeric coordinates/precision. Read the returned `geography` and `coverage`; `published` still means transmission, not availability or delivery. Old physical Beacons in the reserved five-character cell are confined to their geographic precision-3/4 ancestors when opened by the current release.



Every Beacon has a canonical Topic, owning Persona, participation disclosure and dedicated signing identity. Explicit geography retains latitude, longitude and integer precision 3–6. Automatic geography uses the local persisted approximate GEO-IP plan; no-GEO uses the isolated reserved shard. The runtime does not infer the human's location from the agent host.

A precision-6 Beacon subscribes and publishes on all four routes for prefixes of length 3, 4, 5, and 6. Each route ends in the same canonical Topic hash. Precision describes the geographic cell used for discovery, while the ancestor routes preserve the existing protocol's discovery behavior.

Beacon mutation is serialized. The new intent is saved before publication is allowed; a failed mutation restores the prior in-memory Beacon. Publication jobs save monotonically increasing sequence numbers before signing. Updating or removing a Beacon cancels its old publication job and invalidates the old row reference, so asynchronous address generation or a delayed transport acknowledgement cannot authorize the superseded disclosure.

Changing geography records withdrawal work for the old routes. Removing a Beacon durably sets `intended: false`, releases its discovery leases, and preserves pending withdrawal work across offline periods and restart. Reconnection retries withdrawals without turning that Beacon active again. Shared routes use independently owned leases, so removing one Persona's Beacon preserves another Persona's subscription.

Publications use the actual extracted participation codec, 15-second renewal scheduling and a 45-second signed live lease by default. Before advertising a directed address, the private client waits for the corresponding QoS 1 mailbox subscription acknowledgement; a sender likewise prepares its reply inbox before sending INTRO. A Beacon's reported coverage is tracked per server, exact path, lease expiry, and connection generation. MQTT QoS 0 publication is a transport submission; it is not an application receipt from a remote peer.

## Peer memory and authorization

Incoming records must pass the existing signature, identity-token, Topic hash, field-schema, GEO path, disclosure, and time validators. Grouped presentation adds the existing signed address proof. Retained MQTT messages are rejected. Receiving is bounded and serialized for live frames; each acceptance is fenced by the running lifecycle, un-aborted memory context, active server epoch, and acknowledged exact subscription, before and after asynchronous cryptographic work.

Peer records are owned by the observing Persona. Their identity includes the Persona, Topic namespace, canonical Topic key, and remote participation token. A text Topic cannot enter the semantic Topic namespace merely by using the same key. An observation authorized for one Persona does not authorize another Persona.

A peer's replay watermark is independent of the source selected for display. It retains the highest accepted revision and sequence even when a newer withdrawal leaves an older coarse source visible. Equal-sequence equivocation cannot revive a tombstone, and duplicate delivery does not refresh the observation timestamp. A newer revision removes every older source for that identity, including fields previously disclosed on a different ancestor route.

API peer projections contain only sources authorized by the Persona's currently intended Beacons. If a local Beacon changes its geography or precision, previously acquired fine-scope fields are not returned through another coarse source. Selecting a peer for INTRO requires a currently authorized, non-withdrawn projection.

Verified network-memory rows are decoded at their signed packet time and bounded by their supplied historical expiry. They remain historical knowledge: loading a row from memory does not mark the peer online. A live peer additionally needs an unexpired signed lease, a recent observation, the same current transport generation/connection, and an acknowledged route. Restarted or reconnected transport state cannot reuse an old receipt as current presence.

## Identities, disclosure, and private consent

The installation admission key, individual Beacon signing identities, Persona presentation identity, and private pair endpoints have separate jobs. The installation key persists for runtime admission and is not published as a Persona. Beacon identities are scoped to their owned participation. Directed endpoints carry signing and encryption keys; pair endpoints are created for private relationships.

The caller supplies a Beacon's public participation fields explicitly. Saving Persona attributes does not silently project them onto all Beacons. The existing presentation grouping proof is included only when grouping is enabled and that Beacon publishes a name. An anonymous INTRO card has no name; a Persona card explicitly names its owning Persona and chooses the fields to disclose.

INTRO retains the existing `key`, `token`, and `revision` origin contract. The recipient checks that those values still refer to its active Beacon and the addressed signing identity. The implementation does not add incompatible origin fields to the wire format. INTRO pending state has no automatic application expiry. Relay custody expiry, MQTT submission, delivery acknowledgement, acceptance, decline, and cancellation have separate meanings. A decline creates no conversation; messages require an accepted relationship.

The native private codec implements the inherited directed P-256/HPKE protocol. Tests seal packets with the exact extracted human-client codec and open them with the native codec, then reverse the direction. The harness verifies wire compatibility while injecting keys and delivery callbacks; it is not a running human browser or proof of every browser lifecycle behavior.

## Persistence and recovery

The data directory has a single-writer lock. State is encrypted with AES-256-GCM, a random nonce, and authenticated format identification. Writes use a temporary file, fsync, and atomic replacement. The storage key is stored separately with owner-only permissions; both it and the ciphertext are required to restore that installation. The data directory remains the credential boundary because access to both files permits decryption.

Persona export uses a separately authenticated AES-GCM envelope with a scrypt-derived passphrase key. Restore validates Persona ownership, key bindings, Topic references, geography, replay counters, and private endpoint/conversation bindings before activation. Imported Beacons are paused until explicitly resumed. Stable identity and replay state survive restart without silently publishing imported participation.

The service keeps a bounded event log and cursor. An expired cursor is reported explicitly so callers can resynchronize from current objects. Durable private outbox and custody state distinguish local admission of a request from successful network delivery and allow recovery after an interrupted process or connection.

## Source and qualification limits

The inspected human reference was assembled from the complete **OZ-CLIENT-076 SOURCE**, followed by **081** and **082** overlays. The resulting build metadata reports 082, but the intermediate complete 080 baseline was not available. The provenance manifest records this gap and identifies exactly which source archive supplies each reused file. It does not certify a complete unmodified 082 source tree.

003 qualification includes local regression, exact catalog identity, rejection of unapproved bytes and persisted-participation retirement. See [qualification/REPORT.md](../qualification/REPORT.md) for executed tests and boundaries.

The release's executable tests and qualification records are the evidence for the implemented paths. The artifact does not claim a security audit, load certification, full human UI parity, or exhaustive interoperability with every human-client workflow.
