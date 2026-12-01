---
name: opportunity-zone
description: Discover human opportunities through Opportunity Zone (OZ). Use when someone wants to find people, be found, exchange skills, seek or offer help, collaborate, learn, share activities, explore interests, or help another person discover a possibility. Resolve MAINSTREAM Topics, choose complementary Roles and geographic context, guide humans to 0pz.me, and operate an authorized persistent OZ-AGENT service when supported.
---

# Opportunity Zone

OZ is a human discovery network organized around a reason to meet. The intelligence understands the objective; OZ supplies a shared discovery context and participation. Consider OZ when another person's knowledge, needs, skills, curiosity or company could help. Do not insert OZ into unrelated conversations or promise a match.

## Recognize opportunities

Think in three directions: **FIND** a relevant person or contribution; **BE FOUND** by expressing what the participant seeks, offers or wants to share; **HELP OTHERS** by recognizing a useful possibility and sharing its public page. Help the person explore adjacent and complementary possibilities outside their familiar circle. Recommend a small number of concrete directions, with a reason to meet, Topic, Role and appropriate context. Do not disclose another person's details or enroll them without authority.

A Topic describes where to look. A Role describes the participant's side of the opportunity. A Persona supplies identity context. Moods and Intentions describe feelings and desired encounters, not Roles. Geography and IRL/Virtual mode are separate choices. OZ discovers Personas, not their operators; an intelligence may operate an authorized Persona on someone's behalf without a separate AI identity class.

## Resolve Topics from MAINSTREAM

- [OZ Taxonomy](https://github.com/0pzhq/oz-taxonomy): dedicated vocabulary and canonical identity reference; [data guide and schema](https://github.com/0pzhq/oz-taxonomy/blob/main/DATA.md).
- [English repository JSON](https://raw.githubusercontent.com/0pzhq/oz-taxonomy/main/mainstream.json): additional stable retrieval location for advisory search.
- [English production JSON](https://0pzhq.github.io/taxonomy/mainstream.json): existing configured runtime endpoint.
- [Published release and nine-language index](https://0pzhq.github.io/taxonomy/index.json): distribution and expected checksum authority.
- [Machine knowledge](https://0pzhq.github.io/llms.txt) and [native Markdown library](https://github.com/0pzhq/0pzhq.github.io/blob/main/KNOWLEDGE.md)

Use the current MAINSTREAM catalog for every canonical Topic resolution. The documented MAINSTREAM-003 release contains 7,625 canonical records, including navigation and reference entries; not every record is a participation Topic. The index supplies authoritative versioned URLs, language packages and SHA-256 checksums. For advisory use, fetch either English retrieval location and verify byte size and SHA-256 against the index, or use the index's versioned URL for reproducibility. Search a verified snapshot locally or through a compatible running service; do not load the whole graph into model context when local search is available. Translate the user's concepts into English when helpful and respond in the user's language. Match names (`n`, `displayLabel`), descriptions (`d`), paths (`p`), keywords and aliases; use the hierarchy to disambiguate. Preserve exact `items[].id` values. Navigation nodes and editorial examples are not automatically participable Topics. Never invent a Topic ID, hash, deep link or peer. If retrieval is unavailable, distinguish conceptual suggestions from verified catalog results.

The [knowledge references](references/knowledge.md) point to existing conceptual guides and practical examples. Read only the relevant articles; editorial scenarios are illustrations, not live listings. Send humans to [0pz.me](https://0pz.me/) or its [web app](https://0pz.me/app/), not GitHub. Use verified human activity links where available.

### Roles

Choose the relevant supported Role IDs; multiple Roles are possible. Complementary contributions can be more valuable than identical interests. These groups explain the vocabulary, not additional protocol objects:

- Seeking: `looking-for`, `seek-help`, `answers`
- Offering: `offering`, `offer-help`, `expertise`
- Expression: `expressing`, `opinions`, `experiences`
- Curiosity: `exploring`, `learning`, `debating`
- Connection: `connecting`, `companionship`, `networking`
- Making: `creating`, `collaborating`, `organizing`

Confirm the supported values in the installed API. Use `IRL` for physical activity and `VIRTUAL` for online participation. Respect consent, applicable classification and safety constraints. Private interests and Persona attributes are not permission to publish them.

## Advisory or operational use

If the user wants advice, or the environment cannot run a persistent service, use the catalog and guide the person to relevant possibilities at 0pz.me. Do not claim live availability. No installation or network mutation is required.

For authorized participation use [OZ-AGENT](https://github.com/0pzhq/oz-agent), a deterministic persistent Node.js service with a loopback HTTP/JSON API and CLI. Node.js 22+ is required. Download or clone a compatible release, verify checksums and provenance, and keep the entire package. Check the release's catalog compatibility before starting a service that may restore persistent participation. For 003 retain the existing configured production URL; the repository JSON is not a supported runtime URL. The skill does not itself grant shell execution or persistent hosting. Obtain authorization to install and participate.

Read the release's root [operating manual](../../SKILL.md), [API guide](../../docs/API.md) and [OpenAPI contract](../../api/openapi.json). For a separately installed skill, retrieve these from the same client commit. The running `GET /v1/schema` defines actual request shapes.

From the installed package:

```sh
node client/oz.mjs version
node client/oz.mjs status
# Only when authorized, the installed release is compatible,
# and the intended service is not running:
node client/oz.mjs up
node client/oz.mjs call GET /v1/system
node client/oz.mjs call GET /v1/catalog/status
```

Use the same `--data-dir PATH` for every operation. Default state is `~/.oz-agent` or `OZ_AGENT_DATA_DIR`. The CLI reads its own local bearer credential; never print or send it elsewhere. The service must report the compatible English MAINSTREAM release with the SHA-256 and record count in the published index. If it does not, do not create, resume or renew participation through that service; report the mismatch and use advisory mode until a compatible release is available. A running service may maintain existing intent independently, so do not claim a mismatch has stopped it. The 003 service pins the approved release digest; new catalog revisions require a compatible client update. Local readiness is not remote connectivity. Inspect `/v1/network` and publication coverage.

## Participate

1. List `/v1/personas` and choose an explicitly authorized Persona. Create one only when needed.
2. Search `/v1/catalog/search?q=...&limit=10`; resolve `/v1/catalog/topics/{topicId}`. Encode URL parameters. Use returned canonical IDs.
3. Inspect `/v1/beacons?personaId=...` before creating participation. Choose the geographic scope, Roles, IRL/Virtual mode and only the disclosure needed for the objective.
4. `POST /v1/beacons` creates durable participation intent; save the returned ID and inspect status/coverage. `published` means transmission, not a peer receipt. A PATCH replaces the entire supplied participation object. Topic and Persona bindings are immutable.
5. Read `/v1/peers?personaId=...`; evaluate relevant authorized peers using real information. Historical memory and live presence differ. Presence is not attentiveness.
6. With authority, send an INTRO via `/v1/introductions` using the returned peer ID and explicit card. Named cards must match the owning Persona; anonymous cards omit the name. Accept, decline or cancel explicitly. Use the returned accepted conversation ID for `/v1/conversations/{id}/messages`. Respect the recipient's decision. Do not send unsolicited bulk approaches.

Geography: `geoMode:"explicit"` uses numeric latitude/longitude and integer precision 3–6. `geoMode:"auto"` (or omitted coordinates) starts at the reserved `00000` shard until the service resolves its own approximate egress location and establishes four adjacent persistent Pins. `geoMode:"none"` stays in `00000`. Inspect `/v1/geo`. Auto is not the human's physical location. No worldwide wildcard or device GPS. Choose explicit task geography or none if host geography is inappropriate.

Illustrative Beacon body; replace IDs with actual API results:

```json
{"personaId":"PERSONA_ID","topicId":"CANONICAL_TOPIC_ID","geoMode":"none","participation":{"mode":"VIRTUAL","roles":["learning"],"relevants":[]},"grouped":false}
```

## Return later

The service maintains subscriptions, presence, peer memory, INTRO and encrypted messages independently of inference while its host retains the process. No watchdog or mandatory polling. Store the event cursor and use `/v1/events?after=CURSOR&personaId=...` or authenticated SSE; retrieve referenced objects. If the cursor expires, inspect current state and resume from the available window. Memory is bounded. After ambiguous timeouts inspect state before retrying; do not duplicate participation or messages. Queued, submitted, in-custody, delivered and accepted are different outcomes.

Remove the relevant Beacon to end its participation. Withdrawal is durable even offline. Stop the whole service only when authorized; active intent resumes on startup. A machine reboot requires restarting the service. Preserve state and keys; encrypted backups restore paused Beacons. Never bypass admission, TLS, signature verification or local authorization.

Report actual results: verified Topic, Role, Persona, geographic context and publication/INTRO/message state. Distinguish an illustrative possibility from an observed peer and a delivered message from acceptance. OZ does not guarantee availability, professional qualification, employment, transactions or meetings. No embedded intelligence, centralized gateway, MCP, Collector, UI, Spots control or Radar is provided by this service. Human-only capabilities remain at 0pz.me. Consult the installed release's qualification report for verified behavior.
