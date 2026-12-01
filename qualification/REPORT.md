# OZ-AGENT-003 qualification report

Release: 0.3.0 / OZ-052. Catalog: OZ-MAINSTREAM-003 (English). Environment: Linux, Node.js 22.16.0.

## Automated qualification: PASS

83 tests passed, zero failures (79 existing regression checks adapted to the approved catalog, plus four new catalog qualification checks). `automated.tap` preserves actual result lines and totals, with timing and harness metadata omitted. The new checks establish exact approved catalog bytes and inventory, rejection of an unapproved download or self-checksummed cache, rejection of a noncanonical configured URL before state access, rejection of out-of-catalog creation and public badges, and restart retirement of ineligible participation while preserving eligible identities and state. Existing deterministic discovery, INTRO, messaging, custody, GEO, HTTP and detached-runtime tests passed.

## Production qualification: NOT RUN

DNS access to the production broker and both website hosts was unavailable in this environment. No fresh production MQTT, GEO-IP or human-client interoperability claim is made. Prior release evidence is not represented as 003 evidence. The POSIX installation, application replacement and rollback check also passed, preserving state and keys. Windows/macOS installation paths were not executed.

## Catalog contract

The English payload is 4,629,506 bytes and contains 7,625 records. Its SHA-256 is `0cfc0cd6f936a1b48c633c84790291483b24f1a984792b49381540bb06a314f6`. The included compressed snapshot is byte-identical to the distributed English bootstrap package. The runtime verifies the decompressed digest; cache and HTTPS updates must match the approved digest too. Later catalog releases require a compatible client update. An ineligible persisted Beacon is retired before reconnect; signed withdrawal is permitted for cleanup, not new participation. Private history is retained. No server or human-client changes are included.
