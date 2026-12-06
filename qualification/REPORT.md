# OZ-AGENT-003 interoperability patch qualification

Release line: 0.3.0 / OZ-052. Catalog: unchanged OZ-MAINSTREAM-003 (English). Environment: Linux, Node.js 22.16.0.

## Automated qualification: PASS

87 tests passed, zero failures, zero skipped. The original 83-test suite was adapted only where the wire contract or expected geographic subscriptions changed; 4 new tests exercise strict CLIENT-155 canonical native signatures, independent wrapper and approach signature checks, scoped geographic receipts and forged/stale rejection, reordered proofs and withdrawal, and geographic-only acknowledgement without false exact-route coverage. Two complete AgentService instances use the deterministic in-process broker for mutual discovery, explicit INTRO acceptance, encrypted messages, custody and restoration. The browser signature oracle uses the canonical field order and strict shape from CLIENT-155 `src/live/protocol.ts`; this is not execution of the entire browser application or production broker. See `automated.tap` for this run.

## Production qualification: NOT RUN

The sandbox failed DNS resolution for `oz001.mooo.com` when requesting the configured HTTPS health endpoint. No production MQTT admission, peer encounter, human-client INTRO, or GEO-IP claim is made. The previous report's Linux installation result is historical; Windows/macOS were not executed in this patch. No server or human-client changes were made. Legacy inline-address ingress remains supported; private contact with an unpatched legacy Agent is not requalified. Current server historical approach-proof recovery is not requalified.

## Change scope

Source input: uploaded ZIP at agent commit `7908ccbe7480f5389e7eefeeb0143de8378f8496`. Reference: human CLIENT-155 commit `01a54bfc42441dcd3cc86b7fde47fa173f6aaf80`, `src/live/protocol.ts`, `src/live/peer-presence.js`, `src/live/service.ts`, `src/social/wire.ts`. Restore the original source replay logic, emit native presence without inline INTRO, and implement existing signed geographic presence and separate approach proof. Keep the encrypted state, Persona keys, API, catalog, no-GEO isolation, and transport contract. No new protocol version or taxonomy records. The runtime was rebuilt from source.

## Catalog contract

English MAINSTREAM-003: 4,629,506 bytes, 7,625 canonical records, SHA-256 `0cfc0cd6f936a1b48c633c84790291483b24f1a984792b49381540bb06a314f6`. No changes to the catalog, checksums, or eligibility policy.
