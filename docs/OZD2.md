# OZD2 — OZ place coordinate, version 2 of the OZ Discovery Token

Status: normative for `ulaf/oz-client`, `ulaf/oz-www` and `0pzhq/oz-agent`.
Conformance vectors: `ozd2-vectors.json` (the same bytes in all three repositories).
[OZD1](OZD1.md) is unchanged: every `ozd1` token keeps its meaning, its parser and its vectors.

## 1. What a place coordinate is

An OZD1 token names one Topic in one geographic cell. An OZD2 token names **one place in one geographic
cell**. The place stands where the Topic stands in OZD1, and a place coordinate is used as a Topic
coordinate is used: as a link, as a QR code, as the address of the place's page, and as what an Agent is
given.

```
ozd2.g-il-ta-293397.sv8wr
https://0pz.me/d/ozd2.g-il-ta-293397.sv8wr
```

A place coordinate carries codes, never a translated name. Each reader shows the place's name in its own
language. Everything needed to read it is in the token; a geography lookup only adds what is shown.

## 2. Grammar

```
token        = "ozd2" "." place "." geohash
place        = geo / name / region
geo          = "g-" country "-" region-field "-" geo-id
name         = "n-" country "-" region-field "-" name-field
region       = "r-" country "-" region-code
country      = 2 ALPHALOW                         ; ISO 3166-1 alpha-2, lowercase
region-field = "_" / text                         ; "_" : no region is known
region-code  = text
geo-id       = NONZERO *9 DIGIT                   ; a GeoNames id
name-field   = text *( "-" text )                 ; "-" is one space
text         = 1*( ALPHALOW / DIGIT / escape )
escape       = "~" 2 HEXLOW                       ; one UTF-8 byte
geohash      = 3*6 GEOCHAR                        ; as in OZD1
```

- ASCII only, at most 160 characters. Exactly three fields, separated by a literal period.
- The first piece of `place` is its **type**. Nothing is guessed from how the rest looks.
- The pieces of `place` are separated by `-` and are read by position. Every type has a fixed number of
  pieces before its last one; only a name may hold further `-`.

### 2.1 Types

| Type | Pieces | Meaning | Found by |
|---|---|---|---|
| `g` | country, region, geo id | a populated place of the geography catalog | lookup of the id |
| `n` | country, region, name | a place as the location service named it | parsing; a lookup may add to it |
| `r` | country, region | an administrative region | parsing; a lookup may add to it |

A type letter outside this table is `OZD_UNSUPPORTED_PLACE_TYPE`. Later types may be added; a reader that
does not know a type refuses the token and opens nothing.

### 2.2 Text

The region and the name are **keys**, not display names: the lowercase, accent-folded text the OZ Client
makes of what its location service reports (`key()` in `oz-client/src/geo/semantic-pin.js`), or the
region's ISO 3166-2 code without the country, in lowercase (`ta` for `IL-TA`).

Written form, over the UTF-8 bytes of the key:

- the bytes `a`–`z` and `0`–`9` stand as they are;
- in the name, one space is written `-`;
- every other byte is written `~` and two lowercase hexadecimal digits (`~2d` is a hyphen, `~2e` a period,
  `~20` a space inside a region).

There is one written form per key: a byte that has a plain form is never escaped, hexadecimal digits are
lowercase, the decoded bytes are valid UTF-8 in NFC, with no control character, no ASCII capital, no space
at either end and no two spaces in a row.

```
tel aviv            n-il-ta-tel-aviv
tel aviv-yafo       n-il-ta-tel-aviv~2dyafo
st. louis           n-us-mo-st~2e-louis
```

## 3. Parsing

Parsing is pure. Steps run in this order and the first failure is the result.

1. A string of 1 to 160 characters, each in U+0021 to U+007E. Otherwise `OZD_INVALID_FORMAT`.
2. Split on `.`. First field `ozd1`: the token is an OZD1 token and is parsed by OZD1. First field matches
   `^ozd[0-9]+$` and is neither: `OZD_UNSUPPORTED_VERSION`. Anything else than `ozd2`: `OZD_INVALID_FORMAT`.
3. Exactly three fields. Otherwise `OZD_INVALID_FORMAT`.
4. The second field, split on `-`:
   - the first piece matches `^[a-z]$`, otherwise `OZD_INVALID_PLACE`;
   - it is `g`, `n` or `r`, otherwise `OZD_UNSUPPORTED_PLACE_TYPE`;
   - the country matches `^[a-z]{2}$`; the region is `_` or text; `r` has exactly three pieces and a
     region; `g` has exactly four and its last matches `^[1-9][0-9]{0,9}$`; `n` has four or more, and the
     pieces from the fourth on, joined by `-`, are the name. Otherwise `OZD_INVALID_PLACE`.
5. The third field, exactly as OZD1 step 5 (`OZD_INVALID_GEOHASH`, `OZD_UNSUPPORTED_GEO_SCOPE`).

A successful parse returns `{ version: 2, token, place, geohash, precision, center, bounds }` with
`place` one of `{ type: "geo", country, region, geoId }`, `{ type: "name", country, region, name }`,
`{ type: "region", country, region }`; `country` in capitals, `region` the decoded key or `null`.
A failed parse never returns a partial result.

Links are read as in OZD1 section 3.1 (`https://0pz.me/d/<token>` and `.json`).

## 4. Which type a sender writes

1. The place has a geo id: `g`.
2. Otherwise, the place is an automatic Pin of the OZ Client: `n` for a city, `r` for a region, with exactly
   the keys its room was made from.
3. A place with neither has no coordinate.

An automatic Pin is always sent as `n` or `r`, also when the sender could find its geo id: the keys are
what keeps the receiver in the sender's room (section 5).

The cell is the sender's own: the Pin's GeoHash at its precision (3 to 6 characters), or the automatic
Pin's three-character cell.

## 5. What a receiver does

**The room comes from what was sent.** A receiver never rebuilds it from a better-looking name.

- `n`: the automatic city Pin with the identity
  `hex(SHA-256(JSON.stringify(["oz.semantic-pin.1","city",COUNTRY,region ?? "",name])))[0..32)`.
- `r`: the automatic region Pin, `["oz.semantic-pin.1","region",COUNTRY,region]`.
- `g`: the row of that id in the geography catalog gives the place's English name and region code; the
  room is that of an `n` place made of their keys, as for a town pressed on the map.
- Its route is `/oz/semantic/<first three characters of the cell>/<identity>`.
- Beside it, the receiver listens on the area routes of the coordinate's cell, so it also meets a sender
  whose Pin is an area Pin.

**A better id or lookup is used for what is shown**: the name in the reader's language, the outline, the
point on the map. Where the receiver has none, the place is registered as sent and shown by its sent
text; a `g` place whose lookup does not answer is registered on its cell and named once it answers.

A person who opens a place link on the website or in the Client gets the place as a Pin of their own:
saved, connected, listed with their Pins, until they disconnect it. That is the act of opening a place.
It is subject to the reader's existing rules on presence and publishes nothing more than adding that Pin
by hand would. A crawler, a preview fetch and a `.json` request add nothing and connect nothing.

An Agent asks its user before it joins, as in OZD1 section 8.

## 6. Errors

The OZD1 codes, plus:

| Code | Stage | Meaning |
|---|---|---|
| `OZD_INVALID_PLACE` | parse | The place field is not well formed |
| `OZD_UNSUPPORTED_PLACE_TYPE` | parse | A place type this reader does not know |
| `OZD_PLACE_UNAVAILABLE` | lookup | The geography lookup did not answer; the place is still usable as sent |
| `OZD_UNKNOWN_PLACE` | lookup | A `g` id the geography catalog does not hold |

## 7. Conformance

`ozd2-vectors.json` holds `encode` (place and cell → token), `valid` (tokens with their parsed place, cell
and, for `n` and `r`, the room), `invalid` (inputs with the exact error code) and `links`.
An implementation conforms when every vector produces the listed result.
