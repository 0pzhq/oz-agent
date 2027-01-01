import { createHash } from 'node:crypto';
import { AgentError } from './errors.mjs';
import { decode, encode } from './geo.mjs';
import { parsePlaceToken, joinedRoom, placeRoutes } from './place-link.mjs';

/** OZD1 discovery tokens (docs/OZD1.md). Pure functions; resolution reads only the supplied catalog. */
export const OZD_HOST = '0pz.me';
export const OZD_PREFIX = `https://${OZD_HOST}/d/`;
const TOPIC_ID = /^(?:oz|act|l2):[a-z0-9][a-z0-9:._/-]{0,190}$/;
const STATUS = {
  OZD_INVALID_FORMAT: 400, OZD_UNSUPPORTED_VERSION: 400, OZD_INVALID_TOPIC_HASH: 400, OZD_INVALID_GEOHASH: 400,
  OZD_UNSUPPORTED_GEO_SCOPE: 400, OZD_UNKNOWN_TOPIC: 404, OZD_INELIGIBLE_TOPIC: 404, OZD_CATALOG_MISMATCH: 404,
  OZD_AMBIGUOUS_TOPIC: 409, OZD_CATALOG_UNAVAILABLE: 503,
};
const fail = (code, message) => { throw new AgentError(code, message, STATUS[code]); };
const topicHash = id => createHash('sha256').update(id, 'utf8').digest('hex').slice(0, 16);

function checkGeohash(geohash) {
  if (!/^[0-9bcdefghjkmnpqrstuvwxyz]+$/.test(geohash)) fail('OZD_INVALID_GEOHASH', 'The cell is not GeoHash text.');
  if (geohash.length < 3 || geohash.length > 6) fail('OZD_UNSUPPORTED_GEO_SCOPE', 'The cell precision must be 3 to 6 characters.');
  if (geohash.startsWith('00000')) fail('OZD_UNSUPPORTED_GEO_SCOPE', 'The 00000 shard is reserved for participation without geography.');
}

export function parseDiscoveryToken(token) {
  if (typeof token !== 'string' || token.length < 1 || token.length > 64 || !/^[\x21-\x7e]+$/.test(token))
    fail('OZD_INVALID_FORMAT', 'A discovery token is 1 to 64 printable ASCII characters with no spaces.');
  const fields = token.split('.');
  if (/^ozd[0-9]+$/.test(fields[0]) && fields[0] !== 'ozd1') fail('OZD_UNSUPPORTED_VERSION', `This parser reads ozd1 only, not ${fields[0]}.`);
  if (fields[0] !== 'ozd1') fail('OZD_INVALID_FORMAT', 'Not an OZ discovery token.');
  if (fields.length !== 3) fail('OZD_INVALID_FORMAT', 'A discovery token has exactly three fields: ozd1.<topic-hash>.<geohash>.');
  if (!/^[0-9a-f]{16}$/.test(fields[1])) fail('OZD_INVALID_TOPIC_HASH', 'The Topic field must be 16 lowercase hexadecimal characters.');
  checkGeohash(fields[2]);
  const cell = decode(fields[2]);
  return { version: 1, token, topicHash: fields[1], geohash: cell.geohash, precision: cell.precision, center: cell.center, bounds: cell.bounds };
}

/** The token carried by a raw token or an https://0pz.me/d/ link; the token itself is not parsed here. */
function linkToken(input) {
  if (typeof input !== 'string') fail('OZD_INVALID_FORMAT', 'A discovery token or link must be a string.');
  if (!input.includes('://')) return input;
  if (input.length > 2048 || !/^[\x21-\x7e]+$/.test(input)) fail('OZD_INVALID_FORMAT', 'Not an OZ discovery link.');
  let url;
  try { url = new URL(input); } catch { fail('OZD_INVALID_FORMAT', 'Not an OZ discovery link.'); }
  if (url.protocol !== 'https:' || url.hostname !== OZD_HOST || url.port !== '' || url.username || url.password)
    fail('OZD_INVALID_FORMAT', `A discovery link is https://${OZD_HOST}/d/<token>.`);
  if (!url.pathname.startsWith('/d/')) fail('OZD_INVALID_FORMAT', 'A discovery link path starts with /d/.');
  let rest = url.pathname.slice(3);
  if (!rest || rest.includes('/') || rest.includes('%')) fail('OZD_INVALID_FORMAT', 'A discovery link carries exactly one token after /d/.');
  if (rest.endsWith('.json')) rest = rest.slice(0, -5);
  return rest;
}

/** OZD1 only: any other version is refused. */
export function parseDiscoveryLink(input) {
  return parseDiscoveryToken(linkToken(input));
}

/** Either kind: an ozd1 token or link gives its Topic context, an ozd2 one its place context. */
export function parseCoordinate(input) {
  const token = linkToken(input), version = token.split('.')[0];
  return /^ozd[0-9]+$/.test(version) && version !== 'ozd1' ? parsePlaceToken(token) : parseDiscoveryToken(token);
}

export function encodeDiscoveryToken(topicId, geohash, catalog) {
  if (typeof topicId !== 'string' || !TOPIC_ID.test(topicId)) fail('OZD_INVALID_FORMAT', 'A canonical Topic ID is required.');
  if (typeof geohash !== 'string') fail('OZD_INVALID_GEOHASH', 'The cell must be a GeoHash string.');
  checkGeohash(geohash);
  if (catalog && !catalog.get(topicId)) fail('OZD_UNKNOWN_TOPIC', 'The Topic is not in the verified catalog.');
  return `ozd1.${topicHash(topicId)}.${geohash}`;
}

/**
 * The rule the Agent already applies before a Topic may carry a Beacon (Discovery.eligible /
 * Discovery.create): the canonical row must exist in the active catalog under its own ID and hash.
 * Adult Topics are rejected when a catalog loads and never reach the index; a row still flagged adult is refused here too.
 */
export function topicEligibleForBeacon(row) {
  return !!row && row.adult !== true && row.key === row.id && row.hash === topicHash(row.id);
}

export function resolveDiscoveryLink(input, catalog, { topicId } = {}) {
  const context = parseDiscoveryLink(input);
  if (!catalog || typeof catalog.topicIdsByHash !== 'function' || catalog.status?.().ready === false)
    fail('OZD_CATALOG_UNAVAILABLE', 'No verified catalog is available to resolve this link.');
  const ids = catalog.topicIdsByHash(context.topicHash);
  if (!ids.length) {
    if (typeof topicId === 'string' && topicHash(topicId) === context.topicHash)
      fail('OZD_CATALOG_MISMATCH', `The Topic ${topicId} is real but is not in this Agent's catalog edition.`);
    fail('OZD_UNKNOWN_TOPIC', 'This Topic hash is not in the Agent\'s verified catalog.');
  }
  if (ids.length > 1) fail('OZD_AMBIGUOUS_TOPIC', 'More than one canonical Topic has this hash.');
  const row = catalog.get(ids[0]);
  if (!row) fail('OZD_UNKNOWN_TOPIC', 'This Topic hash is not in the Agent\'s verified catalog.');
  if (!topicEligibleForBeacon(row)) fail('OZD_INELIGIBLE_TOPIC', 'This Topic may not carry a Beacon in this Agent.');
  return { ...context, topic: { id: row.id, hash: row.hash, label: row.label, path: row.path } };
}

const GEO_NOTE = 'The place is identified by its GeoNames id. The Agent has no geography lookup, so its name is not known offline; the area routes of the cell can be joined, and its room is that of the exact cell.';

function describePlace(context, release) {
  const { version, token, place, geohash, precision, center, bounds } = context;
  return {
    version,
    token,
    url: OZD_PREFIX + token,
    place,
    geo: { geohash, precision, center, bounds },
    room: joinedRoom(context),
    routes: placeRoutes(context),
    ...(place.type === 'geo' ? { note: GEO_NOTE } : {}),
    compatibility: { format: 'ozd2', specification: 'docs/OZD2.md', agentRelease: release, geoScope: 'geohash-3-to-6' },
    eligibleForLiveParticipation: true,
    presence: 'not-indicated',
    join: { coordinate: token },
  };
}

/** Full read-only result shared by the CLI and GET /v1/discovery-links/resolve. */
export function describeDiscoveryLink(input, catalog, options = {}, release = null) {
  const parsed = parseCoordinate(input);
  if (parsed.version === 2) return describePlace(parsed, release);
  const resolved = resolveDiscoveryLink(input, catalog, options);
  const { latitude, longitude } = resolved.center;
  if (encode(latitude, longitude, resolved.precision) !== resolved.geohash) fail('OZD_INVALID_GEOHASH', 'The cell center does not re-encode to the same GeoHash.');
  const status = catalog.status();
  return {
    version: resolved.version,
    token: resolved.token,
    url: OZD_PREFIX + resolved.token,
    topic: resolved.topic,
    geo: { geohash: resolved.geohash, precision: resolved.precision, center: resolved.center, bounds: resolved.bounds },
    catalog: { release: status.release, sha256: status.sha256, count: status.topicCount },
    compatibility: { format: 'ozd1', specification: 'docs/OZD1.md', agentRelease: release, topicInCatalog: true, geoScope: 'geohash-3-to-6' },
    eligibleForLiveParticipation: true,
    presence: 'not-indicated',
    beacon: { topicId: resolved.topic.id, geoMode: 'explicit', latitude, longitude, precision: resolved.precision },
  };
}
