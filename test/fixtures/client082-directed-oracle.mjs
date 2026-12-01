// Exact CLIENT-082 inherited directed wire codec; test oracle only.
const Ec = async fn => fn();
const Tn=()=>{};
const ut=new Set();
class et extends Error {
  constructor(e) {
    let t;
    e instanceof Error ? t = e.message : typeof e == "string" ? t = e : t = "", super(t), this.name = this.constructor.name;
  }
}

class yt extends et {}

class Xn extends et {}

class Hr extends et {}

class Fc extends et {}

class Wc extends et {}

class qc extends et {}

class Kc extends et {}

class zc extends et {}

class $c extends et {}

class Hc extends et {}

class jn extends et {}

const Gc = {},
  Vc = Jc(globalThis, Gc);

function Jc(l, e) {
  return new Proxy(l, {
    get(t, r, s) {
      return r in e ? e[r] : l[r];
    },
    set(t, r, s) {
      return r in e && delete e[r], l[r] = s, !0;
    },
    deleteProperty(t, r) {
      let s = !1;
      return r in e && (delete e[r], s = !0), r in l && (delete l[r], s = !0), s;
    },
    ownKeys(t) {
      const r = Reflect.ownKeys(l),
        s = Reflect.ownKeys(e),
        o = new Set(s);
      return [...r.filter(i => !o.has(i)), ...s];
    },
    defineProperty(t, r, s) {
      return r in e && delete e[r], Reflect.defineProperty(l, r, s), !0;
    },
    getOwnPropertyDescriptor(t, r) {
      return r in e ? Reflect.getOwnPropertyDescriptor(e, r) : Reflect.getOwnPropertyDescriptor(l, r);
    },
    has(t, r) {
      return r in e || r in l;
    }
  });
}

async function Yc() {
  if (Vc !== void 0 && globalThis.crypto !== void 0) return globalThis.crypto.subtle;
  try {
    const {
      webcrypto: l
    } = await Ec(async () => {
      const {
        webcrypto: e
      } = await import("./browser-external.js");
      return {
        webcrypto: e
      };
    }, [], import.meta.url);
    return l.subtle;
  } catch (l) {
    throw new jn(l);
  }
}

class Un {
  constructor() {
    Object.defineProperty(this, "_api", {
      enumerable: !0,
      configurable: !0,
      writable: !0,
      value: void 0
    });
  }
  async _setup() {
    this._api === void 0 && (this._api = await Yc());
  }
}

const At = {
    Base: 0,
    Psk: 1,
    Auth: 2,
    AuthPsk: 3
  },
  rr = {
    DhkemP256HkdfSha256: 16,
    DhkemP384HkdfSha384: 17,
    DhkemP521HkdfSha512: 18
  },
  Tl = {
    Aes128Gcm: 1,
    ExportOnly: 65535
  },
  Rn = 8192,
  Qc = 268435456,
  Ks = 32,
  Ne = new Uint8Array(0),
  Xc = new Uint8Array([75, 69, 77, 0, 0]),
  br = l => typeof l == "object" && l !== null && typeof l.privateKey == "object" && typeof l.publicKey == "object";

function nr(l, e) {
  if (e <= 0) throw new Error("i2Osp: too small size");
  if (l >= 256 ** e) throw new Error("i2Osp: too large integer");
  const t = new Uint8Array(e);
  for (let r = 0; r < e && l; r++) t[e - (r + 1)] = l % 256, l = Math.floor(l / 256);
  return t;
}

function tr(...l) {
  let e = 0;
  for (const s of l) e += s.length;
  const t = new Uint8Array(e);
  let r = 0;
  for (const s of l) t.set(s, r), r += s.length;
  return t;
}

function Zc(l) {
  const e = l.replace(/-/g, "+").replace(/_/g, "/"),
    t = atob(e),
    r = new Uint8Array(t.length);
  for (let s = 0; s < t.length; s++) r[s] = t.charCodeAt(s);
  return r;
}

function eh(l, e) {
  if (l.byteLength !== e.byteLength) throw new Error("xor: different length inputs");
  const t = new Uint8Array(l.byteLength);
  for (let r = 0; r < l.byteLength; r++) t[r] = l[r] ^ e[r];
  return t;
}

const zs = new Uint8Array([72, 80, 75, 69, 45, 118, 49]);

function th(l) {
  return new Uint8Array(He(l));
}

function He(l) {
  return l instanceof ArrayBuffer ? l : ArrayBuffer.isView(l) ? new Uint8Array(l.buffer, l.byteOffset, l.byteLength).slice().buffer : new Uint8Array(l).slice().buffer;
}

class rh extends Un {
  constructor(e) {
    super(), Object.defineProperty(this, "id", {
      enumerable: !0,
      configurable: !0,
      writable: !0,
      value: 1
    }), Object.defineProperty(this, "hashSize", {
      enumerable: !0,
      configurable: !0,
      writable: !0,
      value: 0
    }), Object.defineProperty(this, "_suiteId", {
      enumerable: !0,
      configurable: !0,
      writable: !0,
      value: Ne
    }), Object.defineProperty(this, "algHash", {
      enumerable: !0,
      configurable: !0,
      writable: !0,
      value: {
        name: "HMAC",
        hash: "SHA-256",
        length: 256
      }
    }), Object.defineProperty(this, "_fallbackExtract", {
      enumerable: !0,
      configurable: !0,
      writable: !0,
      value: void 0
    }), this._fallbackExtract = e;
  }
  init(e) {
    this._suiteId = e;
  }
  buildLabeledIkm(e, t) {
    return this._checkInit(), tr(zs, this._suiteId, e, t);
  }
  buildLabeledInfo(e, t, r) {
    return this._checkInit(), tr(new Uint8Array([r >> 8, r]), zs, this._suiteId, e, t);
  }
  async extract(e, t) {
    await this._setup();
    const r = e.byteLength === 0 ? new ArrayBuffer(this.hashSize) : He(e),
      s = He(t);
    if (r.byteLength !== this.hashSize && this._fallbackExtract !== void 0) return this._fallbackExtract(new Uint8Array(r), new Uint8Array(s)).buffer;
    const o = await this._api.importKey("raw", r, {
      name: this.algHash.name,
      hash: this.algHash.hash
    }, !1, ["sign"]);
    return await this._api.sign("HMAC", o, s);
  }
  async expand(e, t, r) {
    if (await this._setup(), r > 255 * this.hashSize) throw new Error("Entropy limit reached");
    const s = He(e),
      o = await this._api.importKey("raw", s, this.algHash, !1, ["sign"]),
      i = new Uint8Array(r);
    let n = Ne;
    const a = th(t);
    for (let u = 1, h = 0; h < i.length; u++) {
      const p = new Uint8Array(n.length + a.length + 1);
      p.set(n), p.set(a, n.length), p[p.length - 1] = u, n = new Uint8Array(await this._api.sign("HMAC", o, p));
      const g = n.subarray(0, Math.min(n.length, i.length - h));
      i.set(g, h), h += g.length;
    }
    return i.buffer;
  }
  async extractAndExpand(e, t, r, s) {
    await this._setup();
    const o = He(t),
      i = await this._api.importKey("raw", o, "HKDF", !1, ["deriveBits"]);
    return await this._api.deriveBits({
      name: "HKDF",
      hash: this.algHash.hash,
      salt: He(e),
      info: He(r)
    }, i, s * 8);
  }
  async labeledExtract(e, t, r) {
    return await this.extract(e, this.buildLabeledIkm(t, r));
  }
  async labeledExpand(e, t, r, s) {
    return await this.expand(e, this.buildLabeledInfo(t, r, s), s);
  }
  _checkInit() {
    if (this._suiteId === Ne) throw new Error("Not initialized. Call init()");
  }
}

class Ol extends rh {
  constructor() {
    super(...arguments), Object.defineProperty(this, "id", {
      enumerable: !0,
      configurable: !0,
      writable: !0,
      value: 1
    }), Object.defineProperty(this, "hashSize", {
      enumerable: !0,
      configurable: !0,
      writable: !0,
      value: 32
    }), Object.defineProperty(this, "algHash", {
      enumerable: !0,
      configurable: !0,
      writable: !0,
      value: {
        name: "HMAC",
        hash: "SHA-256",
        length: 256
      }
    });
  }
}

const nh = new Uint8Array([101, 97, 101, 95, 112, 114, 107]),
  ih = new Uint8Array([115, 104, 97, 114, 101, 100, 95, 115, 101, 99, 114, 101, 116]);

class oh {
  constructor(e, t, r) {
    Object.defineProperty(this, "id", {
      enumerable: !0,
      configurable: !0,
      writable: !0,
      value: void 0
    }), Object.defineProperty(this, "secretSize", {
      enumerable: !0,
      configurable: !0,
      writable: !0,
      value: 0
    }), Object.defineProperty(this, "encSize", {
      enumerable: !0,
      configurable: !0,
      writable: !0,
      value: 0
    }), Object.defineProperty(this, "publicKeySize", {
      enumerable: !0,
      configurable: !0,
      writable: !0,
      value: 0
    }), Object.defineProperty(this, "privateKeySize", {
      enumerable: !0,
      configurable: !0,
      writable: !0,
      value: 0
    }), Object.defineProperty(this, "_prim", {
      enumerable: !0,
      configurable: !0,
      writable: !0,
      value: void 0
    }), Object.defineProperty(this, "_kdf", {
      enumerable: !0,
      configurable: !0,
      writable: !0,
      value: void 0
    }), this.id = e, this._prim = t, this._kdf = r;
    const s = new Uint8Array(Xc);
    s.set(nr(this.id, 2), 3), this._kdf.init(s);
  }
  async serializePublicKey(e) {
    return await this._prim.serializePublicKey(e);
  }
  async deserializePublicKey(e) {
    return await this._prim.deserializePublicKey(He(e));
  }
  async serializePrivateKey(e) {
    return await this._prim.serializePrivateKey(e);
  }
  async deserializePrivateKey(e) {
    return await this._prim.deserializePrivateKey(He(e));
  }
  async importKey(e, t, r = !0) {
    return await this._prim.importKey(e, t, r);
  }
  async generateKeyPair() {
    return await this._prim.generateKeyPair();
  }
  async deriveKeyPair(e) {
    const t = He(e);
    if (t.byteLength > Rn) throw new yt("Too long ikm");
    return await this._prim.deriveKeyPair(t);
  }
  async encap(e) {
    let t;
    e.ekm === void 0 ? t = await this.generateKeyPair() : br(e.ekm) ? t = e.ekm : t = await this.deriveKeyPair(e.ekm);
    const r = await this._prim.serializePublicKey(t.publicKey),
      s = await this._prim.serializePublicKey(e.recipientPublicKey);
    let o = Ne,
      i = Ne,
      n = Ne;
    try {
      i = new Uint8Array(await this._prim.dh(t.privateKey, e.recipientPublicKey)), o = i;
      let a = Ne;
      if (e.senderKey !== void 0) {
        const p = br(e.senderKey) ? e.senderKey.privateKey : e.senderKey;
        n = new Uint8Array(await this._prim.dh(p, e.recipientPublicKey)), o = tr(i, n), i.fill(0), n.fill(0);
        const g = br(e.senderKey) ? e.senderKey.publicKey : await this._prim.derivePublicKey(e.senderKey);
        a = new Uint8Array(await this._prim.serializePublicKey(g));
      }
      const u = tr(new Uint8Array(r), new Uint8Array(s), a),
        h = await this._generateSharedSecret(o, u);
      return {
        enc: r,
        sharedSecret: h
      };
    } catch (a) {
      throw new Fc(a);
    } finally {
      o.fill(0), i.fill(0), n.fill(0);
    }
  }
  async decap(e) {
    const t = He(e.enc),
      r = await this._prim.deserializePublicKey(t),
      s = br(e.recipientKey) ? e.recipientKey.privateKey : e.recipientKey,
      o = br(e.recipientKey) ? e.recipientKey.publicKey : await this._prim.derivePublicKey(e.recipientKey),
      i = await this._prim.serializePublicKey(o);
    let n = Ne,
      a = Ne,
      u = Ne;
    try {
      a = new Uint8Array(await this._prim.dh(s, r)), n = a;
      let h = Ne;
      e.senderPublicKey !== void 0 && (u = new Uint8Array(await this._prim.dh(s, e.senderPublicKey)), n = tr(a, u), a.fill(0), u.fill(0), h = new Uint8Array(await this._prim.serializePublicKey(e.senderPublicKey)));
      const p = tr(new Uint8Array(t), new Uint8Array(i), h);
      return await this._generateSharedSecret(n, p);
    } catch (h) {
      throw new Wc(h);
    } finally {
      n.fill(0), a.fill(0), u.fill(0);
    }
  }
  async _generateSharedSecret(e, t) {
    const r = this._kdf.buildLabeledIkm(nh, e);
    try {
      const s = this._kdf.buildLabeledInfo(ih, t, this.secretSize);
      return await this._kdf.extractAndExpand(Ne, r, s, this.secretSize);
    } finally {
      r.fill(0);
    }
  }
}

const Gr = ["deriveBits"],
  sh = new Uint8Array([100, 107, 112, 95, 112, 114, 107]),
  ah = new Uint8Array([99, 97, 110, 100, 105, 100, 97, 116, 101]),
  lh = {
    namedCurve: "P-256",
    size: 32,
    bitmask: 255,
    pkcs8AlgId: new Uint8Array([48, 65, 2, 1, 0, 48, 19, 6, 7, 42, 134, 72, 206, 61, 2, 1, 6, 8, 42, 134, 72, 206, 61, 3, 1, 7, 4, 39, 48, 37, 2, 1, 1, 4, 32]),
    n: 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n
  },
  uh = {
    namedCurve: "P-384",
    size: 48,
    bitmask: 255,
    pkcs8AlgId: new Uint8Array([48, 78, 2, 1, 0, 48, 16, 6, 7, 42, 134, 72, 206, 61, 2, 1, 6, 5, 43, 129, 4, 0, 34, 4, 55, 48, 53, 2, 1, 1, 4, 48]),
    n: 0xffffffffffffffffffffffffffffffffffffffffffffffffc7634d81f4372ddf581a0db248b0a77aecec196accc52973n
  },
  ch = {
    namedCurve: "P-521",
    size: 66,
    bitmask: 1,
    pkcs8AlgId: new Uint8Array([48, 96, 2, 1, 0, 48, 16, 6, 7, 42, 134, 72, 206, 61, 2, 1, 6, 5, 43, 129, 4, 0, 35, 4, 73, 48, 71, 2, 1, 1, 4, 66]),
    n: 0x01fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffa51868783bf2f966b7fcc0148f709a5d03bb5c9b8899c47aebb6fb71e91386409n
  };

function hh(l, e) {
  const t = new Uint8Array(e);
  let r = l;
  for (let s = e - 1; s >= 0; s--) t[s] = Number(r & 0xffn), r >>= 8n;
  if (r !== 0n) throw new Error("Invalid coordinate length");
  return t;
}

function fh(l, e) {
  for (let t = 0; t < l.length; t++) if (l[t] !== e[t]) return l[t] < e[t];
  return !1;
}

function ph(l) {
  let e = 0;
  for (let t = 0; t < l.length; t++) e |= l[t];
  return e === 0;
}

class dh extends Un {
  constructor(e, t) {
    super(), Object.defineProperty(this, "_hkdf", {
      enumerable: !0,
      configurable: !0,
      writable: !0,
      value: void 0
    }), Object.defineProperty(this, "_curve", {
      enumerable: !0,
      configurable: !0,
      writable: !0,
      value: void 0
    }), Object.defineProperty(this, "_alg", {
      enumerable: !0,
      configurable: !0,
      writable: !0,
      value: void 0
    }), Object.defineProperty(this, "_nPk", {
      enumerable: !0,
      configurable: !0,
      writable: !0,
      value: void 0
    }), Object.defineProperty(this, "_nSk", {
      enumerable: !0,
      configurable: !0,
      writable: !0,
      value: void 0
    }), this._hkdf = t, this._curve = e, this._alg = {
      name: "ECDH",
      namedCurve: e.namedCurve
    }, this._nPk = 1 + e.size * 2, this._nSk = e.size;
  }
  async serializePublicKey(e) {
    await this._setup();
    try {
      return await this._api.exportKey("raw", e);
    } catch (t) {
      throw new Xn(t);
    }
  }
  async deserializePublicKey(e) {
    await this._setup();
    try {
      return await this._importRawKey(He(e), !0);
    } catch (t) {
      throw new Hr(t);
    }
  }
  async serializePrivateKey(e) {
    await this._setup();
    try {
      const t = await this._api.exportKey("jwk", e);
      if (!("d" in t)) throw new Error("Not private key");
      return Zc(t.d).buffer;
    } catch (t) {
      throw new Xn(t);
    }
  }
  async deserializePrivateKey(e) {
    await this._setup();
    try {
      return await this._importRawKey(He(e), !1);
    } catch (t) {
      throw new Hr(t);
    }
  }
  async importKey(e, t, r) {
    await this._setup();
    try {
      if (e === "raw") return await this._importRawKey(t, r);
      if (t instanceof ArrayBuffer) throw new Error("Invalid jwk key format");
      return await this._importJWK(t, r);
    } catch (s) {
      throw new Hr(s);
    }
  }
  async generateKeyPair() {
    await this._setup();
    try {
      return await this._api.generateKey(this._alg, !0, Gr);
    } catch (e) {
      throw new jn(e);
    }
  }
  async deriveKeyPair(e) {
    await this._setup();
    try {
      const t = He(e),
        r = await this._hkdf.labeledExtract(Ne, sh, new Uint8Array(t)),
        s = hh(this._curve.n, this._nSk);
      let o;
      for (let i = 0; o === void 0; i++) {
        if (i > 255) throw new Error("Faild to derive a key pair");
        const n = new Uint8Array(await this._hkdf.labeledExpand(r, ah, nr(i, 1), this._nSk));
        n[0] = n[0] & this._curve.bitmask, !ph(n) && fh(n, s) && (o = await this._deserializePkcs8Key(n)), n.fill(0);
      }
      return {
        privateKey: o,
        publicKey: await this.derivePublicKey(o)
      };
    } catch (t) {
      throw new Hc(t);
    }
  }
  async derivePublicKey(e) {
    await this._setup();
    const t = this._api;
    try {
      let r;
      try {
        r = await t.exportKey("jwk", e);
      } catch {
        r = await t.exportKey("jwk", await t.importKey("pkcs8", await t.exportKey("pkcs8", e), this._alg, !0, Gr));
      }
      return delete r.d, delete r.key_ops, await t.importKey("jwk", r, this._alg, !0, []);
    } catch (r) {
      throw new Hr(r);
    }
  }
  async dh(e, t) {
    try {
      return await this._setup(), await this._api.deriveBits({
        name: "ECDH",
        public: t
      }, e, this._nSk * 8);
    } catch (r) {
      throw new Xn(r);
    }
  }
  async _importRawKey(e, t) {
    if (t && e.byteLength !== this._nPk) throw new Error("Invalid public key for the ciphersuite");
    if (!t && e.byteLength !== this._nSk) throw new Error("Invalid private key for the ciphersuite");
    return t ? await this._api.importKey("raw", e, this._alg, !0, []) : await this._deserializePkcs8Key(new Uint8Array(e));
  }
  async _importJWK(e, t) {
    if (typeof e.crv > "u" || e.crv !== this._alg.namedCurve) throw new Error(`Invalid crv: ${e.crv}`);
    if (t) {
      if (typeof e.d < "u") throw new Error("Invalid key: `d` should not be set");
      return await this._api.importKey("jwk", e, this._alg, !0, []);
    }
    if (typeof e.d > "u") throw new Error("Invalid key: `d` not found");
    return await this._api.importKey("jwk", e, this._alg, !0, Gr);
  }
  async _deserializePkcs8Key(e) {
    const t = this._curve.pkcs8AlgId,
      r = new Uint8Array(t.length + e.length);
    r.set(t, 0), r.set(e, t.length);
    try {
      return await this._api.importKey("pkcs8", r, this._alg, !0, Gr);
    } finally {
      r.fill(0);
    }
  }
}

function yh(l) {
  switch (l) {
    case rr.DhkemP256HkdfSha256:
      return lh;
    case rr.DhkemP384HkdfSha384:
      return uh;
    case rr.DhkemP521HkdfSha512:
      return ch;
    default:
      throw new jn(`Unsupported KEM ID for Ec: ${l}`);
  }
}

let gh = class extends dh {
  constructor(e, t) {
    super(yh(e), t);
  }
};

const bh = ["encrypt", "decrypt"];

class mh extends Un {
  constructor(e) {
    super(), Object.defineProperty(this, "_rawKey", {
      enumerable: !0,
      configurable: !0,
      writable: !0,
      value: void 0
    }), Object.defineProperty(this, "_key", {
      enumerable: !0,
      configurable: !0,
      writable: !0,
      value: void 0
    }), this._rawKey = e;
  }
  async seal(e, t, r) {
    await this._setupKey();
    const s = {
      name: "AES-GCM",
      iv: e,
      additionalData: r
    };
    return await this._api.encrypt(s, this._key, t);
  }
  async open(e, t, r) {
    await this._setupKey();
    const s = {
      name: "AES-GCM",
      iv: e,
      additionalData: r
    };
    return await this._api.decrypt(s, this._key, t);
  }
  async _setupKey() {
    if (this._key !== void 0) return;
    await this._setup();
    const e = await this._importKey(this._rawKey);
    new Uint8Array(this._rawKey).fill(0), this._key = e;
  }
  async _importKey(e) {
    return await this._api.importKey("raw", e, {
      name: "AES-GCM"
    }, !0, bh);
  }
}

class wh {
  constructor() {
    Object.defineProperty(this, "id", {
      enumerable: !0,
      configurable: !0,
      writable: !0,
      value: Tl.Aes128Gcm
    }), Object.defineProperty(this, "keySize", {
      enumerable: !0,
      configurable: !0,
      writable: !0,
      value: 16
    }), Object.defineProperty(this, "nonceSize", {
      enumerable: !0,
      configurable: !0,
      writable: !0,
      value: 12
    }), Object.defineProperty(this, "tagSize", {
      enumerable: !0,
      configurable: !0,
      writable: !0,
      value: 16
    });
  }
  createEncryptionContext(e) {
    return new mh(e);
  }
}

function $s() {
  return new Promise((l, e) => {
    e(new jn("Not supported"));
  });
}

const vh = new Uint8Array([115, 101, 99]);

class bs {
  constructor(e, t, r) {
    Object.defineProperty(this, "_api", {
      enumerable: !0,
      configurable: !0,
      writable: !0,
      value: void 0
    }), Object.defineProperty(this, "exporterSecret", {
      enumerable: !0,
      configurable: !0,
      writable: !0,
      value: void 0
    }), Object.defineProperty(this, "_kdf", {
      enumerable: !0,
      configurable: !0,
      writable: !0,
      value: void 0
    }), this._api = e, this._kdf = t, this.exporterSecret = r;
  }
  async seal(e, t) {
    return await $s();
  }
  async open(e, t) {
    return await $s();
  }
  async export(e, t) {
    if (e.byteLength > Rn) throw new yt("Too long exporter context");
    try {
      return await this._kdf.labeledExpand(this.exporterSecret, vh, new Uint8Array(e), t);
    } catch (r) {
      throw new qc(r);
    }
  }
}

class _h extends bs {}

class Eh extends bs {
  constructor(e, t, r, s) {
    super(e, t, r), Object.defineProperty(this, "enc", {
      enumerable: !0,
      configurable: !0,
      writable: !0,
      value: void 0
    }), this.enc = s;
  }
}

class Rl extends bs {
  constructor(e, t, r) {
    if (super(e, t, r.exporterSecret), Object.defineProperty(this, "_aead", {
      enumerable: !0,
      configurable: !0,
      writable: !0,
      value: void 0
    }), Object.defineProperty(this, "_nK", {
      enumerable: !0,
      configurable: !0,
      writable: !0,
      value: void 0
    }), Object.defineProperty(this, "_nN", {
      enumerable: !0,
      configurable: !0,
      writable: !0,
      value: void 0
    }), Object.defineProperty(this, "_nT", {
      enumerable: !0,
      configurable: !0,
      writable: !0,
      value: void 0
    }), Object.defineProperty(this, "_ctx", {
      enumerable: !0,
      configurable: !0,
      writable: !0,
      value: void 0
    }), r.key === void 0 || r.baseNonce === void 0 || r.seq === void 0) throw new Error("Required parameters are missing");
    this._aead = r.aead, this._nK = this._aead.keySize, this._nN = this._aead.nonceSize, this._nT = this._aead.tagSize;
    const s = this._aead.createEncryptionContext(r.key);
    this._ctx = {
      key: s,
      baseNonce: r.baseNonce,
      seq: r.seq
    };
  }
  computeNonce(e) {
    const t = nr(e.seq, e.baseNonce.byteLength);
    return eh(e.baseNonce, t).buffer;
  }
  incrementSeq(e) {
    if (e.seq > Number.MAX_SAFE_INTEGER) throw new $c("Message limit reached");
    e.seq += 1;
  }
}

var Sh = function (l, e, t, r) {
    if (t === "a" && !r) throw new TypeError("Private accessor was defined without a getter");
    if (typeof e == "function" ? l !== e || !r : !e.has(l)) throw new TypeError("Cannot read private member from an object whose class did not declare it");
    return t === "m" ? r : t === "a" ? r.call(l) : r ? r.value : e.get(l);
  },
  Ah = function (l, e, t, r, s) {
    if (r === "m") throw new TypeError("Private method is not writable");
    if (r === "a" && !s) throw new TypeError("Private accessor was defined without a setter");
    if (typeof e == "function" ? l !== e || !s : !e.has(l)) throw new TypeError("Cannot write private member to an object whose class did not declare it");
    return r === "a" ? s.call(l, t) : s ? s.value = t : e.set(l, t), t;
  },
  en;

class Cl {
  constructor() {
    en.set(this, Promise.resolve());
  }
  async lock() {
    let e;
    const t = new Promise(s => {
        e = s;
      }),
      r = Sh(this, en, "f");
    return Ah(this, en, t, "f"), await r, e;
  }
}

en = new WeakMap();

var Hs = function (l, e, t, r) {
    if (t === "a" && !r) throw new TypeError("Private accessor was defined without a getter");
    if (typeof e == "function" ? l !== e || !r : !e.has(l)) throw new TypeError("Cannot read private member from an object whose class did not declare it");
    return t === "m" ? r : t === "a" ? r.call(l) : r ? r.value : e.get(l);
  },
  xh = function (l, e, t, r, s) {
    if (r === "m") throw new TypeError("Private method is not writable");
    if (r === "a" && !s) throw new TypeError("Private accessor was defined without a setter");
    if (typeof e == "function" ? l !== e || !s : !e.has(l)) throw new TypeError("Cannot write private member to an object whose class did not declare it");
    return r === "a" ? s.call(l, t) : s ? s.value = t : e.set(l, t), t;
  },
  _r;

class kh extends Rl {
  constructor() {
    super(...arguments), _r.set(this, void 0);
  }
  async open(e, t = Ne.buffer) {
    xh(this, _r, Hs(this, _r, "f") ?? new Cl(), "f");
    const r = await Hs(this, _r, "f").lock();
    let s;
    try {
      s = await this._ctx.key.open(this.computeNonce(this._ctx), e, t);
    } catch (o) {
      throw new zc(o);
    } finally {
      r();
    }
    return this.incrementSeq(this._ctx), s;
  }
}

_r = new WeakMap();

var Gs = function (l, e, t, r) {
    if (t === "a" && !r) throw new TypeError("Private accessor was defined without a getter");
    if (typeof e == "function" ? l !== e || !r : !e.has(l)) throw new TypeError("Cannot read private member from an object whose class did not declare it");
    return t === "m" ? r : t === "a" ? r.call(l) : r ? r.value : e.get(l);
  },
  Ih = function (l, e, t, r, s) {
    if (r === "m") throw new TypeError("Private method is not writable");
    if (r === "a" && !s) throw new TypeError("Private accessor was defined without a setter");
    if (typeof e == "function" ? l !== e || !s : !e.has(l)) throw new TypeError("Cannot write private member to an object whose class did not declare it");
    return r === "a" ? s.call(l, t) : s ? s.value = t : e.set(l, t), t;
  },
  Er;

class Ph extends Rl {
  constructor(e, t, r, s) {
    super(e, t, r), Object.defineProperty(this, "enc", {
      enumerable: !0,
      configurable: !0,
      writable: !0,
      value: void 0
    }), Er.set(this, void 0), this.enc = s;
  }
  async seal(e, t = Ne.buffer) {
    Ih(this, Er, Gs(this, Er, "f") ?? new Cl(), "f");
    const r = await Gs(this, Er, "f").lock();
    let s;
    try {
      s = await this._ctx.key.seal(this.computeNonce(this._ctx), e, t);
    } catch (o) {
      throw new Kc(o);
    } finally {
      r();
    }
    return this.incrementSeq(this._ctx), s;
  }
}

Er = new WeakMap();

const Th = new Uint8Array([98, 97, 115, 101, 95, 110, 111, 110, 99, 101]),
  Oh = new Uint8Array([101, 120, 112]),
  Rh = new Uint8Array([105, 110, 102, 111, 95, 104, 97, 115, 104]),
  Ch = new Uint8Array([107, 101, 121]),
  Mh = new Uint8Array([112, 115, 107, 95, 105, 100, 95, 104, 97, 115, 104]),
  Bh = new Uint8Array([115, 101, 99, 114, 101, 116]),
  Nh = new Uint8Array([72, 80, 75, 69, 0, 0, 0, 0, 0, 0]);

class jh extends Un {
  constructor(e) {
    if (super(), Object.defineProperty(this, "_kem", {
      enumerable: !0,
      configurable: !0,
      writable: !0,
      value: void 0
    }), Object.defineProperty(this, "_kdf", {
      enumerable: !0,
      configurable: !0,
      writable: !0,
      value: void 0
    }), Object.defineProperty(this, "_aead", {
      enumerable: !0,
      configurable: !0,
      writable: !0,
      value: void 0
    }), Object.defineProperty(this, "_suiteId", {
      enumerable: !0,
      configurable: !0,
      writable: !0,
      value: void 0
    }), typeof e.kem == "number") throw new yt("KemId cannot be used");
    if (this._kem = e.kem, typeof e.kdf == "number") throw new yt("KdfId cannot be used");
    if (this._kdf = e.kdf, typeof e.aead == "number") throw new yt("AeadId cannot be used");
    this._aead = e.aead, this._suiteId = new Uint8Array(Nh), this._suiteId.set(nr(this._kem.id, 2), 4), this._suiteId.set(nr(this._kdf.id, 2), 6), this._suiteId.set(nr(this._aead.id, 2), 8), this._kdf.init(this._suiteId);
  }
  get kem() {
    return this._kem;
  }
  get kdf() {
    return this._kdf;
  }
  get aead() {
    return this._aead;
  }
  async createSenderContext(e) {
    this._validateInputLength(e), await this._setup();
    const t = await this._kem.encap(e);
    let r;
    return e.psk !== void 0 ? r = e.senderKey !== void 0 ? At.AuthPsk : At.Psk : r = e.senderKey !== void 0 ? At.Auth : At.Base, await this._keyScheduleS(r, t.sharedSecret, t.enc, e);
  }
  async createRecipientContext(e) {
    this._validateInputLength(e), await this._setup();
    const t = await this._kem.decap(e);
    let r;
    return e.psk !== void 0 ? r = e.senderPublicKey !== void 0 ? At.AuthPsk : At.Psk : r = e.senderPublicKey !== void 0 ? At.Auth : At.Base, await this._keyScheduleR(r, t, e);
  }
  async seal(e, t, r = Ne.buffer) {
    const s = await this.createSenderContext(e);
    return {
      ct: await s.seal(t, r),
      enc: s.enc
    };
  }
  async open(e, t, r = Ne.buffer) {
    return await (await this.createRecipientContext(e)).open(t, r);
  }
  async _keySchedule(e, t, r) {
    const s = r.psk === void 0 ? Ne : new Uint8Array(r.psk.id),
      o = await this._kdf.labeledExtract(Ne.buffer, Mh, s),
      i = r.info === void 0 ? Ne : new Uint8Array(r.info),
      n = await this._kdf.labeledExtract(Ne.buffer, Rh, i),
      a = new Uint8Array(1 + o.byteLength + n.byteLength);
    a.set(new Uint8Array([e]), 0), a.set(new Uint8Array(o), 1), a.set(new Uint8Array(n), 1 + o.byteLength);
    const u = r.psk === void 0 ? Ne : new Uint8Array(r.psk.key),
      h = this._kdf.buildLabeledIkm(Bh, u).buffer,
      p = this._kdf.buildLabeledInfo(Oh, a, this._kdf.hashSize).buffer,
      g = await this._kdf.extractAndExpand(t, h, p, this._kdf.hashSize);
    if (this._aead.id === Tl.ExportOnly) return {
      aead: this._aead,
      exporterSecret: g
    };
    const m = this._kdf.buildLabeledInfo(Ch, a, this._aead.keySize).buffer,
      d = await this._kdf.extractAndExpand(t, h, m, this._aead.keySize),
      w = this._kdf.buildLabeledInfo(Th, a, this._aead.nonceSize).buffer,
      _ = await this._kdf.extractAndExpand(t, h, w, this._aead.nonceSize);
    return {
      aead: this._aead,
      exporterSecret: g,
      key: d,
      baseNonce: new Uint8Array(_),
      seq: 0
    };
  }
  async _keyScheduleS(e, t, r, s) {
    const o = await this._keySchedule(e, t, s);
    return o.key === void 0 ? new Eh(this._api, this._kdf, o.exporterSecret, r) : new Ph(this._api, this._kdf, o, r);
  }
  async _keyScheduleR(e, t, r) {
    const s = await this._keySchedule(e, t, r);
    return s.key === void 0 ? new _h(this._api, this._kdf, s.exporterSecret) : new kh(this._api, this._kdf, s);
  }
  _validateInputLength(e) {
    if (e.info !== void 0 && e.info.byteLength > Qc) throw new yt("Too long info");
    if (e.psk !== void 0) {
      if (e.psk.key.byteLength < Ks) throw new yt(`PSK must have at least ${Ks} bytes`);
      if (e.psk.key.byteLength > Rn) throw new yt("Too long psk.key");
      if (e.psk.id.byteLength > Rn) throw new yt("Too long psk.id");
    }
  }
}

class Uh extends oh {
  constructor() {
    const e = new Ol(),
      t = new gh(rr.DhkemP256HkdfSha256, e);
    super(rr.DhkemP256HkdfSha256, t, e), Object.defineProperty(this, "id", {
      enumerable: !0,
      configurable: !0,
      writable: !0,
      value: rr.DhkemP256HkdfSha256
    }), Object.defineProperty(this, "secretSize", {
      enumerable: !0,
      configurable: !0,
      writable: !0,
      value: 32
    }), Object.defineProperty(this, "encSize", {
      enumerable: !0,
      configurable: !0,
      writable: !0,
      value: 65
    }), Object.defineProperty(this, "publicKeySize", {
      enumerable: !0,
      configurable: !0,
      writable: !0,
      value: 65
    }), Object.defineProperty(this, "privateKeySize", {
      enumerable: !0,
      configurable: !0,
      writable: !0,
      value: 32
    });
  }
}

class Lh extends jh {}

class Dh extends Uh {}

class Fh extends Ol {}

const cs = new TextEncoder(),
  wr = new TextDecoder("utf-8", {
    fatal: !0
  }),
  Lt = /^04[a-f0-9]{128}$/,
  hc = /^[a-f0-9]{128}$/,
  fc = "/oz/private/v1/mail/",
  Gt = "oz-directed-1",
  cl = "oz-approach-1",
  hl = 2 * 1024 * 1024 - 4096,
  pc = {
    name: "ECDSA",
    hash: "SHA-256"
  },
  Bn = l => ({
    name: l,
    namedCurve: "P-256"
  }),
  ir = l => Array.from(new Uint8Array(l), e => e.toString(16).padStart(2, "0")).join(""),
  Br = l => Uint8Array.from(l.match(/../g) ?? [], e => parseInt(e, 16)),
  In = async l => ir(await crypto.subtle.digest("SHA-256", Br(l))),
  Qe = l => cs.encode(JSON.stringify(l)),
  vr = async l => fc + (await In(l));

function fl(l) {
  const e = new Uint8Array(l);
  let t = "";
  for (let r = 0; r < e.length; r += 16384) t += String.fromCharCode(...e.subarray(r, r + 16384));
  return btoa(t);
}

const pl = l => Uint8Array.from(atob(l), e => e.charCodeAt(0)),
  dl = async l => ir(await crypto.subtle.exportKey("raw", l)),
  Vt = async (l, e) => ir(await crypto.subtle.sign(pc, l, e));

async function Xr(l, e, t) {
  if (!Lt.test(l) || !hc.test(e)) return !1;
  const r = await crypto.subtle.importKey("raw", Br(l), Bn("ECDSA"), !1, ["verify"]);
  return crypto.subtle.verify(pc, r, Br(e), t);
}

const yl = new Lh({
    kem: new Dh(),
    kdf: new Fh(),
    aead: new wh()
  }),
  gl = l => crypto.subtle.importKey("raw", Br(l), Bn("ECDH"), !0, []);

function bd(l, e) {
  return l.sign === e.sign && l.box === e.box && l.server === e.server;
}

function hs(l) {
  return !!l && Lt.test(l.sign) && Lt.test(l.box) && typeof l.server == "string" && /^[a-z0-9-]{1,64}$/i.test(l.server);
}

function bl(l) {
  return l && typeof l.id == "string" && l.id.length > 0 && l.id.length <= 192 && typeof l.requestId == "string" && l.requestId.length > 0 && l.requestId.length <= 192 && typeof l.kind == "string" && /^[a-z][a-z0-9_-]{0,31}$/.test(l.kind) && Number.isSafeInteger(l.at) && l.at > 0 && Number.isSafeInteger(l.seq) && l.seq >= 0 && hs(l.from) && hs(l.to) && l.from.server === l.to.server;
}

function ml(l) {
  return Qe([l.v, l.token, l.event, l.key, l.revision, l.at, l.until, l.path, l.sign, l.box, l.group]);
}


export class HumanDirectedOracle {
  async seal(e, t) {
    if (await this.ready, !bl(t)) throw Error("Invalid private event binding.");
    const r = this.mail.get(await vr(t.from.sign));
    if (!r || r.owner !== e || r.route.box !== t.from.box) throw Error("Private sender is unavailable.");
    const s = await vr(t.to.sign),
      o = Qe([Gt, t.id, t.kind, t.requestId, [t.from.sign, t.from.box], [t.to.sign, t.to.box], t.at, t.seq, t.data]);
    if (o.length > 105e4) throw Error("Private payload is too large.");
    const i = await Vt(r.signer, o),
      n = Qe([fl(o), i]),
      a = Qe([Gt, s]),
      u = await yl.createSenderContext({
        recipientPublicKey: await gl(t.to.box),
        info: a
      }),
      h = ir(u.enc),
      p = await u.seal(n, Qe([Gt, s, h])),
      g = JSON.stringify([Gt, h, fl(p)]);
    if (g.length > hl) throw Error("Private payload exceeds broker capacity.");
    return Tn(e), {
      k: r,
      to: s,
      payload: g
    };
  }
  async open(e, t = !1, record) {
    await this.ready;
    const r = this.mail.get(e.topic);
    if (!r || !this.consumer) return;
    const s = JSON.parse(wr.decode(e.payload));
    if (!Array.isArray(s) || s.length !== 3) return;
    const [o, i, n] = s;
    if (o !== Gt || !Lt.test(i) || typeof n != "string") return;
    const a = {
        privateKey: r.decryptor,
        publicKey: await gl(r.route.box)
      },
      h = await (await yl.createRecipientContext({
        recipientKey: a,
        enc: Br(i),
        info: Qe([o, e.topic])
      })).open(pl(n), Qe([o, e.topic, i])),
      p = JSON.parse(wr.decode(h));
    if (!Array.isArray(p) || p.length !== 2 || typeof p[0] != "string") return;
    const g = pl(p[0]),
      m = JSON.parse(wr.decode(g));
    if (!Array.isArray(m) || m.length !== 9 || m[0] !== Gt) return;
    const [, d, w, _, A, v, S, k, E] = m;
    if (!Array.isArray(A) || A.length !== 2 || !Array.isArray(v) || v.length !== 2) return;
    const I = {
      id: d,
      kind: w,
      requestId: _,
      at: S,
      seq: k,
      data: E,
      from: {
        sign: A[0],
        box: A[1],
        server: e.server
      },
      to: {
        sign: v[0],
        box: v[1],
        server: e.server
      }
    };
    if (record && (!bl(I) || record.source !== I.from.sign || record.id !== await this.custodyId052(I))) return;
    if (!(!bl(I) || !bd(I.to, {
      ...r.route,
      server: e.server
    }) || !(await Xr(I.from.sign, p[1], g))) && !ut.has(r.owner)) return await this.consumer(r.owner, I, t);
  }
}
