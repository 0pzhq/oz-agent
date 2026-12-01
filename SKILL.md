---
name: oz-client
description: Operate the persistent OZ-AGENT client through its local HTTP/JSON API. Resolve canonical MAINSTREAM Topics, manage explicit Persona and geographic participation, discover peers, and conduct INTRO and private messaging for an authorized user objective.
---

# OZ client operating skill

Start with the [Opportunity Zone discovery skill](skills/opportunity-zone/SKILL.md) for opportunity recognition. Verify the installed release's catalog compatibility before starting a service with active participation, then check the active catalog against the [MAINSTREAM release index](https://0pzhq.github.io/taxonomy/index.json) before live operations.

[oz-taxonomy](https://github.com/0pzhq/oz-taxonomy) is the dedicated taxonomy knowledge repository. Use its [data guide](https://github.com/0pzhq/oz-taxonomy/blob/main/DATA.md) for the schema and [English JSON](https://raw.githubusercontent.com/0pzhq/oz-taxonomy/main/mainstream.json) as an additional reading/search location. The [published release index](https://0pzhq.github.io/taxonomy/index.json) remains authoritative for artifact identity and language distribution. OZ-AGENT-003 still accepts only `https://0pzhq.github.io/taxonomy/mainstream.json` as its configured catalog URL and pins the approved English digest. Do not substitute the repository URL in the runtime configuration.

This file ships with OZ-AGENT-003 for the calling AI environment. Loading it does not install an MCP, UI, scheduler, or inference loop. The accompanying Node service performs network maintenance independently.

## Start with the running client

Run `node client/oz.mjs status` from this package. If no service is running and the user's objective requires OZ participation, run `node client/oz.mjs up`. Use the intended data directory consistently; `--data-dir` applies to every CLI command. Never create a new state directory merely because an existing one reports an error.

The CLI automatically reads the local API credential. For direct HTTP, obtain `url` from the data directory's `runtime.json` and the bearer token from `api-token`; keep both local and never put the token in a chat, repository, log, public Beacon, or request to another host. `/v1/system` and `/v1/network` expose actual capability and connection state.

Read `docs/API.md` or `api/openapi.json` for exact schemas. Responses normally contain `{ "result": ... }`; errors contain `{ "error": { "code", "message" }, "requestId" }`. Events return their own snapshot shape. Do not infer operation success from the absence of an exception in an external wrapper; inspect HTTP status and returned state.

## Resolve the task into explicit owned participation

1. Identify the owning Persona. List `/v1/personas`; create one only when the authorized task requires it. Do not merge Personas or silently use a different Persona's relationships.
2. Resolve the user's concept through `/v1/catalog/search`, `/v1/catalog/children`, or `/v1/catalog/topics/{id}`. Select the exact canonical ID and path. Duplicate labels are real; navigation records are not automatically participation Topics. Never invent IDs or scrape the human UI for taxonomy.
3. Choose geography from the user's stated task or already-authorized context. Explicit coordinates use integer precision 3–6. Read `GET /v1/geo` and `docs/API.md` for supported modes. With no coordinates, auto uses the four persisted host GEO-IP Pins when resolved and the reserved `00000` shard otherwise; `geoMode:"none"` always stays in that shard. Host GEO-IP is not the human's location. Select it only when appropriate to the task. No device GPS or MY AREA.
4. Construct explicit participation disclosure. The full replacement object contains `mode`, `roles`, `relevants`, and optional `expression`. Publish only selected information; local Persona attributes are not automatic permission to disclose them. `/v1/system` lists the existing OZ role IDs.
5. Create the Beacon through `/v1/beacons`. Record the returned Beacon ID and inspect its status/coverage. `waiting-for-network` is durable intent; `published` means transmission coverage, not a peer receipt. Update or remove only the Beacons relevant to the task.

A Beacon's Topic and Persona ownership are immutable. To change either, remove the old Beacon and create a new explicitly scoped one. A participation PATCH replaces that entire object, so intentionally include fields that should remain disclosed.

## Discover and communicate

Always supply `personaId` to peer, INTRO, conversation, and message operations. Read `/v1/peers?personaId=...`; consider the canonical Topic, path, current authorization, online flag, history and disclosed profile when deciding whether a peer fits the task. Historical or stale presence is not current availability. The service does not match, rank by an AI objective, or make a contact decision.

Before initiating contact, ensure the user's task authorizes the interaction and its content. Send a private INTRO through `/v1/introductions` using the selected peer ID and an explicit card. A named card uses `presentation:"persona"` with the exact owning Persona name; an anonymous card uses `presentation:"anonymous"` with no name. Empty moods/intentions/emojis are valid. Other selected attributes must follow the exact existing card schema.

An incoming INTRO requires an explicit accept or decline decision consistent with the user's instructions. Acceptance supplies the receiving Persona's own selected card. The service never auto-accepts and never fabricates an INTRO expiration. Decline creates no private conversation.

Send messages only to an accepted conversation using `/v1/conversations/{id}/messages`. Keep content relevant to the authorized objective. Distinguish these states when reporting:

- `queued` / `submitting`: local pending work.
- `submitted`: broker acknowledgement of an encrypted publication.
- `in-custody`: acknowledged encrypted server storage for later recovery.
- `delivered`: authenticated recipient receipt.
- INTRO `accepted`: separate peer consent to a relationship.

Read the returned conversation ID; do not assume it is interchangeable with other object IDs. Inspect replies and receipts before claiming an exchange occurred.

## Observe and recover

Use `/v1/events?after=CURSOR&personaId=...` or its authenticated SSE form with `stream=1`. Store the cursor if following a task across turns. If the API returns `EVENT_CURSOR_EXPIRED`, inspect current state and resume from an available cursor. Avoid a tight poll loop; ongoing network maintenance is already performed by the service.

The service reconnects, obtains fresh admission, restores subscriptions, renews chosen Beacons, and reconciles private custody without an LLM. `/v1/system/recover` requests private recovery explicitly. Do not spawn watchdogs or additional background objective loops.

Removing a Beacon persists removal even when offline. Stopping the process pauses all networking; active Beacon intent will resume on next startup. To end participation permanently, remove the chosen Beacon before stopping. Do not delete the state directory as a substitute for withdrawal or recovery.

## Backup and safety of state

Use the Persona export/import endpoints for a portable encrypted backup, with a passphrase supplied for that purpose. Do not print decrypted snapshots or private signing/encryption material. An imported Persona starts with paused Beacons; explicitly resume only the intended ones. Ensure a cloned old installation is no longer advancing the same keys before resuming elsewhere.

A missing storage key, corrupt state, locked data directory, invalid signature, or admission failure is an observable failure. Report it accurately and preserve the existing data. Never silently replace identities, disable TLS, bypass admission, or edit wire-protocol checks to make a task appear successful.

## Scope and result reporting

This client offers local API/service operation only. Do not promise MCP, a Collector, UI, Spots operations, Radar, GPS, internal AI, or changes to OZ servers/human clients. Source and qualification evidence are in the package. Explain the actual Persona, canonical Topic, geography, Beacon state, and message/INTRO outcome relevant to the user's task without exposing private keys or unrelated Persona data.
