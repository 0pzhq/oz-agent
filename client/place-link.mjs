import { createHash } from 'node:crypto';
import { AgentError } from './errors.mjs';
import { decode, paths } from './geo.mjs';

/** OZD2 place coordinates (docs/OZD2.md). Pure functions: no catalog, no network, no storage. */
export const OZD2_MAX = 160;
const GEOHASH_TEXT = /^[0-9bcdefghjkmnpqrstuvwxyz]+$/;
const STATUS = {
  OZD_INVALID_FORMAT: 400, OZD_UNSUPPORTED_VERSION: 400, OZD_INVALID_GEOHASH: 400, OZD_UNSUPPORTED_GEO_SCOPE: 400,
  OZD_INVALID_PLACE: 400, OZD_UNSUPPORTED_PLACE_TYPE: 400,
};
const MESSAGES = {
  OZD_INVALID_FORMAT: 'Not a well formed place coordinate: ozd2.<place>.<geohash>, at most 160 printable ASCII characters.',
  OZD_UNSUPPORTED_VERSION: 'This reader supports ozd1 and ozd2 only.',
  OZD_INVALID_GEOHASH: 'The cell is not GeoHash text.',
  OZD_UNSUPPORTED_GEO_SCOPE: 'The cell precision must be 3 to 6 characters, outside the reserved 00000 shard.',
  OZD_INVALID_PLACE: 'The place field is not well formed.',
  OZD_UNSUPPORTED_PLACE_TYPE: 'This reader does not know this place type.',
};
const fail = code => { throw new AgentError(code, MESSAGES[code], STATUS[code]); };

function checkCell(geohash) {
  if (typeof geohash !== 'string' || !GEOHASH_TEXT.test(geohash)) fail('OZD_INVALID_GEOHASH');
  if (geohash.length < 3 || geohash.length > 6 || geohash.startsWith('00000')) fail('OZD_UNSUPPORTED_GEO_SCOPE');
}

// Text fields: bytes a-z and 0-9 stand as they are; every other UTF-8 byte is "~" and two lowercase hex digits.
// In the name field a single space is written "-"; in a region field a space is "~20".
const utf8 = new TextEncoder(), strict = new TextDecoder('utf-8', { fatal: true });
const plain = byte => byte >= 0x61 && byte <= 0x7a || byte >= 0x30 && byte <= 0x39;
const textOk = text => typeof text === 'string' && text.length > 0 && text === text.normalize('NFC') &&
  !/[\u0000-\u001f\u007f-\u009f]/.test(text) && !/[A-Z]/.test(text) &&
  !text.startsWith(' ') && !text.endsWith(' ') && !text.includes('  ');
function encodeText(text, spaceAsHyphen) {
  if (!textOk(text)) fail('OZD_INVALID_PLACE');
  let out = '';
  for (const byte of utf8.encode(text)) {
    if (plain(byte)) out += String.fromCharCode(byte);
    else if (byte === 0x20 && spaceAsHyphen) out += '-';
    else out += '~' + byte.toString(16).padStart(2, '0');
  }
  return out;
}
function decodeText(field, hyphenAsSpace) {
  if (!field) fail('OZD_INVALID_PLACE');
  const bytes = [];
  for (let i = 0; i < field.length; i++) {
    const ch = field[i], code = field.charCodeAt(i);
    if (plain(code)) bytes.push(code);
    else if (ch === '-' && hyphenAsSpace) bytes.push(0x20);
    else if (ch === '~') {
      const hex = field.slice(i + 1, i + 3);
      if (!/^[0-9a-f]{2}$/.test(hex)) fail('OZD_INVALID_PLACE');
      const byte = parseInt(hex, 16);
      // One spelling per text: what has a plain form is never escaped.
      if (plain(byte) || byte === 0x20 && hyphenAsSpace) fail('OZD_INVALID_PLACE');
      bytes.push(byte); i += 2;
    } else fail('OZD_INVALID_PLACE');
  }
  let text;
  try { text = strict.decode(new Uint8Array(bytes)); } catch { fail('OZD_INVALID_PLACE'); }
  if (!textOk(text)) fail('OZD_INVALID_PLACE');
  return text;
}

/** Parse an ozd2 token. Returns {version: 2, token, place, geohash, precision, center, bounds}. */
export function parsePlaceToken(token) {
  if (typeof token !== 'string' || token.length < 1 || token.length > OZD2_MAX || !/^[\x21-\x7e]+$/.test(token)) fail('OZD_INVALID_FORMAT');
  const fields = token.split('.');
  if (/^ozd[0-9]+$/.test(fields[0]) && fields[0] !== 'ozd2') fail('OZD_UNSUPPORTED_VERSION');
  if (fields[0] !== 'ozd2' || fields.length !== 3) fail('OZD_INVALID_FORMAT');
  const pieces = fields[1].split('-'), type = pieces[0];
  if (!/^[a-z]$/.test(type)) fail('OZD_INVALID_PLACE');
  if (!'gnr'.includes(type)) fail('OZD_UNSUPPORTED_PLACE_TYPE');
  if (pieces.length < 3 || !/^[a-z]{2}$/.test(pieces[1])) fail('OZD_INVALID_PLACE');
  const country = pieces[1].toUpperCase();
  const region = pieces[2] === '_' ? null : decodeText(pieces[2], false);
  let place;
  if (type === 'r') {
    if (pieces.length !== 3 || region === null) fail('OZD_INVALID_PLACE');
    place = { type: 'region', country, region };
  } else if (type === 'g') {
    if (pieces.length !== 4 || !/^[1-9][0-9]{0,9}$/.test(pieces[3])) fail('OZD_INVALID_PLACE');
    place = { type: 'geo', country, region, geoId: Number(pieces[3]) };
  } else {
    if (pieces.length < 4) fail('OZD_INVALID_PLACE');
    place = { type: 'name', country, region, name: decodeText(pieces.slice(3).join('-'), true) };
  }
  checkCell(fields[2]);
  const cell = decode(fields[2]);
  return { version: 2, token, place, geohash: cell.geohash, precision: cell.precision, center: cell.center, bounds: cell.bounds };
}

/** Encode a place and a cell. place: {type: "geo"|"name"|"region", country, region (string|null), geoId | name}. */
export function encodePlaceToken(place, geohash) {
  const country = String(place?.country ?? '');
  if (!/^[A-Z]{2}$/.test(country)) fail('OZD_INVALID_PLACE');
  const head = country.toLowerCase() + '-' + (place.region == null ? '_' : encodeText(place.region, false));
  let subject;
  if (place.type === 'region') {
    if (place.region == null) fail('OZD_INVALID_PLACE');
    subject = 'r-' + head;
  } else if (place.type === 'geo') {
    if (!Number.isSafeInteger(place.geoId) || !/^[1-9][0-9]{0,9}$/.test(String(place.geoId))) fail('OZD_INVALID_PLACE');
    subject = 'g-' + head + '-' + place.geoId;
  } else if (place.type === 'name') subject = 'n-' + head + '-' + encodeText(place.name, true);
  else fail('OZD_UNSUPPORTED_PLACE_TYPE');
  checkCell(geohash);
  const token = 'ozd2.' + subject + '.' + geohash;
  if (token.length > OZD2_MAX) fail('OZD_INVALID_PLACE');
  return token;
}

/**
 * The room of a sent place ("name" and "region"): the automatic Pin identity of the OZ Client
 * (src/geo/semantic-pin.js). A "geo" place has none here: it comes from the geography catalog row.
 */
export function placeRoom({ place, geohash }) {
  if (place.type === 'geo') return null;
  const parts = place.type === 'region' ? ['region', place.country, place.region] : ['city', place.country, place.region ?? '', place.name];
  const identity = createHash('sha256').update(JSON.stringify(['oz.semantic-pin.1', ...parts]), 'utf8').digest('hex').slice(0, 32);
  const cell = geohash.slice(0, 3);
  return { kind: place.type === 'region' ? 'region' : 'city', identity, cell, route: '/oz/semantic/' + cell + '/' + identity };
}

/**
 * The room the Agent takes part in. A "geo" place has no identity here, so its room is the one of the
 * coordinate's exact cell: a Pin opened from the same link sends and hears its room lines there too.
 */
export function joinedRoom(context) {
  return placeRoom(context) ?? { kind: 'cell', cell: context.geohash, route: '/oz/geohash/' + context.geohash };
}

/** Every route of a place: its semantic route, if known, and the area routes of the coordinate's cell. */
export function placeRoutes(context) {
  const room = placeRoom(context);
  return [...(room ? [room.route] : []), ...paths(context.geohash)];
}
