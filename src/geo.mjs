/**
 * OZ geographic routing. The caller supplies the area; no device location is used.
 * Routing mirrors OZ-CLIENT-076 assets/index.js $t: prefixes 3 through precision.
 */
const ALPHABET = '0123456789bcdefghjkmnpqrstuvwxyz';
const HASH = /^[0123456789bcdefghjkmnpqrstuvwxyz]{3,6}$/;

function invalid(message) {
  const error = new TypeError(message);
  error.code = 'INVALID_GEOGRAPHY';
  error.statusCode = 400;
  error.status = 400;
  return error;
}

export function encode(latitude, longitude, precision) {
  if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90)
    throw invalid('latitude must be a finite number between -90 and 90.');
  if (!Number.isFinite(longitude) || longitude < -180 || longitude > 180)
    throw invalid('longitude must be a finite number between -180 and 180.');
  if (!Number.isInteger(precision) || precision < 3 || precision > 6)
    throw invalid('precision must be an integer from 3 through 6.');
  let south = -90, north = 90, west = -180, east = 180;
  let longitudeBit = true, value = 0, bits = 0, output = '';
  while (output.length < precision) {
    value <<= 1;
    if (longitudeBit) {
      const middle = (west + east) / 2;
      if (longitude >= middle) { value |= 1; west = middle; } else east = middle;
    } else {
      const middle = (south + north) / 2;
      if (latitude >= middle) { value |= 1; south = middle; } else north = middle;
    }
    longitudeBit = !longitudeBit;
    if (++bits === 5) { output += ALPHABET[value]; bits = 0; value = 0; }
  }
  return output;
}

export function decode(geohash) {
  if (typeof geohash !== 'string' || !HASH.test(geohash))
    throw invalid('geohash must contain 3 through 6 lowercase GeoHash characters.');
  let south = -90, north = 90, west = -180, east = 180, longitudeBit = true;
  for (const character of geohash) {
    const value = ALPHABET.indexOf(character);
    for (let mask = 16; mask; mask >>= 1) {
      if (longitudeBit) {
        const middle = (west + east) / 2;
        if (value & mask) west = middle; else east = middle;
      } else {
        const middle = (south + north) / 2;
        if (value & mask) south = middle; else north = middle;
      }
      longitudeBit = !longitudeBit;
    }
  }
  const latitude = (south + north) / 2, longitude = (west + east) / 2;
  return {
    geohash, precision: geohash.length, latitude, longitude,
    center: { latitude, longitude }, bounds: { south, west, north, east },
  };
}

export function paths(geohash, topicHash) {
  decode(geohash);
  if (topicHash !== undefined && (typeof topicHash !== 'string' || !/^[a-f0-9]{16}$/.test(topicHash)))
    throw invalid('topicHash must be the canonical Topic SHA-256 prefix (16 lowercase hex characters).');
  if(geohash=== '00000')return [`/oz/geohash/00000${topicHash===undefined?'':`/${topicHash}`}`];
  return [3, 4, 5, 6].filter(length => length <= geohash.length)
    .map(length => `/oz/geohash/${geohash.slice(0, length)}${topicHash === undefined ? '' : `/${topicHash}`}`);
}

export const encodeGeohash = encode;
export const decodeGeohash = decode;

// OZ-AGENT-003: the reserved no-location shard is NOT a geographic ancestor.
export const NO_GEO = '00000';
export function reservedPath(topicHash) {
  if (typeof topicHash !== 'string' || !/^[a-f0-9]{16}$/.test(topicHash)) throw invalid('Invalid Topic hash.');
  return `/oz/geohash/${NO_GEO}/${topicHash}`;
}
export function explicitGeography(latitude,longitude,precision) {
  const geohash=encode(latitude,longitude,precision);
  if(geohash.startsWith(NO_GEO))throw invalid('00000 is reserved for participation without geography.');
  return {geoMode:'explicit',latitude,longitude,precision,geohash};
}
// The exact CLIENT-078 nearest-shared-corner grid, using Node's existing encode/decode.
export function districtGrid(latitude,longitude,countryCode) {
  encode(latitude,longitude,3);
  const wrap=lon=>((lon+180)%360+360)%360-180;
  const lon=wrap(longitude),lat=latitude;
  const box=decode(encode(Math.max(-90+1e-9,Math.min(90-1e-9,lat)),lon,3)).bounds;
  const height=box.north-box.south,width=box.east-box.west;
  const horizontal=Math.max(-90+height,Math.min(90-height,lat<(box.south+box.north)/2?box.south:box.north));
  const vertical=lon<(box.west+box.east)/2?box.west:box.east;
  return [['NW',horizontal+height/2,vertical-width/2],['NE',horizontal+height/2,vertical+width/2],['SW',horizontal-height/2,vertical-width/2],['SE',horizontal-height/2,vertical+width/2]].map(([quadrant,north,east],i)=>{
    const cell=decode(encode(north,wrap(east),3));
    return {id:`geoip-${i+1}`,name:`${countryCode||'GEO'}-${i+1}`,quadrant,precision:3,geohash:cell.geohash,latitude:cell.latitude,longitude:cell.longitude};
  });
}
export function validPins(pins) {
  return Array.isArray(pins)&&pins.length===4&&new Set(pins.map(p=>p?.geohash)).size===4&&pins.every(p=>p&&p.precision===3&&typeof p.geohash==='string'&&p.geohash.length===3&&HASH.test(p.geohash)&&Number.isFinite(p.latitude)&&Math.abs(p.latitude)<=90&&Number.isFinite(p.longitude)&&Math.abs(p.longitude)<=180&&encode(p.latitude,p.longitude,3)===p.geohash);
}
export function autoGeography(pins=[]) {
  const geohashes=validPins(pins)?pins.map(p=>p.geohash):[NO_GEO];
  return {geoMode:'auto',latitude:null,longitude:null,precision:geohashes[0]===NO_GEO?5:3,geohash:geohashes[0],geohashes};
}
export function geographyFor(input,pins=[],old) {
  const keys=['latitude','longitude','precision'];
  const hasCoordinates=keys.some(k=>Object.hasOwn(input,k));
  const mode=input.geoMode===undefined?(hasCoordinates?'explicit':old?.geoMode??(old?'explicit':'auto')):input.geoMode;
  if(!['explicit','auto','none'].includes(mode))throw invalid('geoMode must be explicit, auto or none.');
  if(mode!=='explicit'){
    if(hasCoordinates)throw invalid('Coordinates and precision are only allowed for explicit geography.');
    return mode==='auto'?autoGeography(pins):{geoMode:'none',latitude:null,longitude:null,precision:5,geohash:NO_GEO,geohashes:[NO_GEO]};
  }
  const get=k=>Object.hasOwn(input,k)?input[k]:old?.[k];
  return explicitGeography(get('latitude'),get('longitude'),get('precision'));
}
export function beaconPaths(row) {
  const mode=row.geoMode??'explicit';
  if(mode==='none'||mode==='auto'&&row.geohash===NO_GEO)return [reservedPath(row.topic.hash)];
  if(mode==='auto')return [...new Set(row.geohashes.flatMap(hash=>paths(hash,row.topic.hash)))];
  // Legacy 001 physical coordinates in the now-reserved cell cannot leak into the special shard.
  return paths(row.geohash.startsWith(NO_GEO)?row.geohash.slice(0,4):row.geohash,row.topic.hash);
}
export function geographyView(row) {
  if(!row.geoMode||row.geoMode==='explicit')return decode(row.geohash);
  if(row.geohash===NO_GEO)return {mode:row.geoMode,reserved:true,geohash:NO_GEO,precision:5,geohashes:[NO_GEO],center:null,bounds:null};
  return {mode:'auto',reserved:false,geohash:row.geohash,precision:3,geohashes:[...row.geohashes],cells:row.geohashes.map(decode),center:null,bounds:null};
}
