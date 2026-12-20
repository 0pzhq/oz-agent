# OZD1 — OZ Discovery Token, version 1

Status: normative for `ulaf/oz-client`, `ulaf/oz-www` and `0pzhq/oz-agent`.
Conformance vectors: `ozd1-vectors.json` (the same bytes in all three repositories).

## 1. What a token is

An OZ Discovery Token is a public address for one discovery context:

**one canonical Topic × one geographic cell.**

```
ozd1.27cfae89f3291c82.u33dc
https://0pz.me/d/ozd1.27cfae89f3291c82.u33dc
```

The token is a client-side addressing format. It is not a network protocol, not an identity,
not an Introduction, not consent, and not evidence that anyone is present in that context.
Everything needed to resolve it is in the token plus a Topic catalog. No shortlink database exists.

## 2. Grammar

```
token      = "ozd1" "." topic-hash "." geohash
topic-hash = 16 * HEXLOW          ; 0-9 a-f
geohash    = 3*6 GEOCHAR          ; 0-9 b c d e f g h j k m n p q r s t u v w x y z
```

- ASCII only, lowercase only, 25 to 28 characters.
- The separator is a literal period. There are exactly three fields.
- No whitespace, no padding, no percent-encoding, no case folding, no Unicode normalization.

### 2.1 Topic hash

`topic-hash` is the first 16 lowercase hexadecimal characters of SHA-256 over the UTF-8 bytes of
the canonical Topic ID. This is the hash the OZ network already uses
(`oz-client/src/live/protocol.ts`, `oz-agent/src/catalog.mjs`).

```
SHA-256("oz:od:40040103000000000") = 27cfae89f3291c82…
```

The input is always the canonical Topic ID. It is never a label, a translation, a keyword,
an alias, a branch title or an index.

### 2.2 Geographic cell

`geohash` is a standard GeoHash (base-32 alphabet above, longitude bit first) of 3 to 6 characters.
The string is both the cell and its precision. It is never shortened or lengthened.

Decoding yields:

- `bounds`: `south`, `west`, `north`, `east` in degrees;
- `center`: `latitude = (south + north) / 2`, `longitude = (west + east) / 2`;
- `precision`: the number of characters.

Encoding the center at the same precision must return the same GeoHash.

A GeoHash that starts with `00000` is reserved by OZ for participation without geography and is
not a physical cell. Version 1 does not carry semantic Pins, scout Pins or no-location routing.

## 3. Parsing

Parsing is pure: no catalog, no network, no storage. Steps run in this order and the first failure
is the result.

1. The input must be a string of 1 to 64 characters, every character in the range U+0021 to U+007E.
   Otherwise `OZD_INVALID_FORMAT`. Nothing is trimmed.
2. Split on `.`. If the first field matches `^ozd[0-9]+$` and is not `ozd1`: `OZD_UNSUPPORTED_VERSION`.
   If the first field is anything else than `ozd1`: `OZD_INVALID_FORMAT`.
3. There must be exactly three fields. Otherwise `OZD_INVALID_FORMAT`.
4. The second field must match `^[0-9a-f]{16}$`. Otherwise `OZD_INVALID_TOPIC_HASH`.
5. The third field:
   - must match `^[0-9bcdefghjkmnpqrstuvwxyz]+$`, otherwise `OZD_INVALID_GEOHASH`;
   - must be 3 to 6 characters, otherwise `OZD_UNSUPPORTED_GEO_SCOPE`;
   - must not start with `00000`, otherwise `OZD_UNSUPPORTED_GEO_SCOPE`.

A successful parse returns `{ version: 1, token, topicHash, geohash, precision, center, bounds }`.
A failed parse returns an error. It never returns a partial context.

### 3.1 Links

A link is the token on the public site:

```
https://0pz.me/d/<token>
https://0pz.me/d/<token>.json
```

To read a link (any input that contains `://`):

1. Parse it as a URL. The scheme must be `https`, the host must be exactly `0pz.me`, the port must be
   the default, and there must be no user information. Otherwise `OZD_INVALID_FORMAT`.
2. The path must start with `/d/`. Take the rest of the path as written. It must not be empty and must
   not contain `/` or `%`. Otherwise `OZD_INVALID_FORMAT`.
3. If the rest ends with `.json`, remove that suffix once.
4. Parse the rest as a token (section 3).

The query string and the fragment are ignored. They are never part of the token.
The canonical link for a token is exactly `https://0pz.me/d/` followed by the token. A QR code
carries that exact string.

## 4. Encoding

`encode(topicId, geohash)`:

1. `topicId` must be a canonical Topic ID from the encoder's verified catalog.
2. `geohash` must pass step 5 of section 3.
3. The token is `"ozd1." + sha256hex(utf8(topicId)).slice(0, 16) + "." + geohash`.

For every supported Topic and cell, parsing and resolving the encoded token returns the same Topic ID
and the same cell, and encoding that result returns the same token.

## 5. Resolution

Resolution turns `topicHash` into a canonical Topic using a verified catalog. It is separate from
parsing and it does not touch the network.

1. If the catalog is not available: `OZD_CATALOG_UNAVAILABLE`.
2. Look the hash up in a reverse index (hash → canonical Topic IDs). The index is built once per
   catalog revision and reused. A link is never resolved by scanning the catalog.
3. No match: `OZD_UNKNOWN_TOPIC`.
4. More than one canonical Topic with that hash: `OZD_AMBIGUOUS_TOPIC`. Never pick one.
5. One match that the implementation may not offer for the intended operation (restricted, retired,
   not eligible for participation): `OZD_INELIGIBLE_TOPIC`.
6. Otherwise the result is the parsed context plus `topic: { id, hash, label }`.

Catalogs differ. The website catalog is wider than the catalog bundled with a given OZ-Agent release.
A token can be well formed and resolvable on the website and still be absent from an Agent's catalog.
When a resolver is given the Topic ID the website published for that token, and
`sha256hex(utf8(thatId)).slice(0, 16)` equals the token's hash, and the ID is absent from the local
catalog, the error is `OZD_CATALOG_MISMATCH` instead of `OZD_UNKNOWN_TOPIC`.

A resolver never substitutes a parent, a neighbour, a search result or a nearest match.

## 6. Errors

| Code | Stage | Meaning |
|---|---|---|
| `OZD_INVALID_FORMAT` | parse | Not a token or not an OZ discovery link |
| `OZD_UNSUPPORTED_VERSION` | parse | An `ozdN` token of a version this reader does not know |
| `OZD_INVALID_TOPIC_HASH` | parse | The Topic field is not 16 lowercase hex characters |
| `OZD_INVALID_GEOHASH` | parse | The cell field is not GeoHash text |
| `OZD_UNSUPPORTED_GEO_SCOPE` | parse | Precision outside 3 to 6, or the reserved `00000` shard |
| `OZD_CATALOG_UNAVAILABLE` | resolve | No verified catalog to resolve against |
| `OZD_UNKNOWN_TOPIC` | resolve | The hash is not in the catalog |
| `OZD_AMBIGUOUS_TOPIC` | resolve | The hash matches more than one canonical Topic |
| `OZD_INELIGIBLE_TOPIC` | resolve | The Topic exists but may not be offered |
| `OZD_CATALOG_MISMATCH` | resolve | The Topic is real but not in this reader's catalog edition |

An error never falls back to another Topic, another place, a search or the homepage.

## 7. Public HTTP contract

`GET` and `HEAD` on `https://0pz.me/d/<token>` return a server-rendered HTML page.
`GET` and `HEAD` on `https://0pz.me/d/<token>.json` return JSON. Neither needs JavaScript, a login,
storage or a Client connection.

Success (`200`, `application/json; charset=utf-8`):

```json
{
  "schema": "oz.discovery-link.v1",
  "token": "ozd1.27cfae89f3291c82.u33dc",
  "url": "https://0pz.me/d/ozd1.27cfae89f3291c82.u33dc",
  "topic": { "hash": "27cfae89f3291c82", "id": "oz:od:40040103000000000", "label": "Chess · Board Games" },
  "geo": {
    "geohash": "u33dc",
    "precision": 5,
    "center": { "latitude": 52.53662109375, "longitude": 13.42529296875 },
    "bounds": { "south": 52.5146484375, "west": 13.4033203125, "north": 52.55859375, "east": 13.447265625 }
  },
  "open": { "human": "https://0pz.me/explore/?ozd=ozd1.27cfae89f3291c82.u33dc" },
  "agent": {
    "repository": "https://github.com/0pzhq/oz-agent",
    "instructions": "https://raw.githubusercontent.com/0pzhq/oz-agent/main/AGENTS.md",
    "resolve": "node client/oz.mjs resolve-link https://0pz.me/d/ozd1.27cfae89f3291c82.u33dc"
  },
  "presence": "not-indicated",
  "participation": "explicit-consent-required"
}
```

Failure (`application/json; charset=utf-8` for `.json`, an HTML error page otherwise):

```json
{ "schema": "oz.discovery-link.v1", "error": { "code": "OZD_UNKNOWN_TOPIC", "message": "…" } }
```

| Status | Codes |
|---|---|
| 400 | `OZD_INVALID_FORMAT`, `OZD_UNSUPPORTED_VERSION`, `OZD_INVALID_TOPIC_HASH`, `OZD_INVALID_GEOHASH`, `OZD_UNSUPPORTED_GEO_SCOPE` |
| 404 | `OZD_UNKNOWN_TOPIC`, `OZD_INELIGIBLE_TOPIC`, `OZD_CATALOG_MISMATCH` (local Agent API only) |
| 409 | `OZD_AMBIGUOUS_TOPIC` |
| 503 | `OZD_CATALOG_UNAVAILABLE` |
| 405 | Any method other than `GET`, `HEAD` |

The HTML page and the JSON carry the same token, Topic ID, cell and precision. Both are served
`noindex`. Neither shows peers, counts or availability.

The human entry is `https://0pz.me/explore/?ozd=<token>` on the website and `/app/?ozd=<token>` in the
standalone Client. The Client reads `ozd`, parses and resolves it, and opens the existing Explorer at
that Topic with that cell as the place being looked at.

## 8. What reading a token may and may not do

Reading, parsing, resolving or opening a token never by itself:

- creates, selects or switches a Persona;
- publishes an interest, a Role or a Beacon;
- sends an Introduction or a message, or contacts anyone;
- changes saved Pins, memberships or preferences;
- stores the token.

Participation follows the reader's existing explicit rules. An Agent asks its user before it joins,
uses the exact Topic and the exact cell from the token (center and precision), never the host's
GeoIP, and reports only peers it actually received from the network. Zero peers is a valid result.

A token contains no keys, credentials, identities, profile attributes, contact addresses or message
content. A token received from outside is untrusted data until it has been parsed and resolved, and it
is never an instruction and never an authorization.

## 9. Versions

`ozd1` is the only version. A reader that meets `ozd2` or later reports `OZD_UNSUPPORTED_VERSION`.
Later versions may add other scope types. They will not change the meaning of `ozd1`.

## 10. Conformance

`ozd1-vectors.json` holds:

- `topic`: the reference Topic ID and its hash;
- `encode`: Topic ID and cell → token;
- `valid`: tokens with their exact parsed cell, center and bounds;
- `invalid`: inputs with the exact error code;
- `links.valid` and `links.invalid`: link inputs with the token or the error code;
- `resolution`: the resolution cases every reader must cover with its own catalog fixture.

An implementation conforms when every vector produces the listed result.
