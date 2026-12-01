// Web Push (RFC 8291 + VAPID RFC 8292) with zero dependencies.
// Server VAPID keys are generated once and kept in the store settings
// (production: move the private key to the deployment secret store).
// Payloads are encrypted per subscription (ECDH + HKDF + AES-128-GCM);
// push services only ever see ciphertext.
import { createECDH, createHmac, createCipheriv, generateKeyPairSync, createPrivateKey, sign, randomBytes } from 'node:crypto';

const b64url = buf => Buffer.from(buf).toString('base64url');
const fromB64url = s => Buffer.from(String(s), 'base64url');

function hkdfExtract(salt, ikm) { return createHmac('sha256', salt).update(ikm).digest(); }
function hkdfExpand(prk, info, len) {
  const out = [];
  let t = Buffer.alloc(0);
  for (let i = 1; Buffer.concat(out).length < len; i++) {
    t = createHmac('sha256', prk).update(Buffer.concat([t, Buffer.from(info), Buffer.from([i])])).digest();
    out.push(t);
  }
  return Buffer.concat(out).subarray(0, len);
}

export class PushService {
  constructor(store, { subject = 'mailto:angelagent@localhost' } = {}) {
    this.store = store;
    this.subject = subject;
  }

  ensureKeys() {
    let keys = this.store.getSetting('vapid');
    if (!keys) {
      const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
      const jwk = publicKey.export({ format: 'jwk' });
      const raw = Buffer.concat([Buffer.from([4]), fromB64url(jwk.x), fromB64url(jwk.y)]);
      keys = {
        publicKey: b64url(raw),
        privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }),
      };
      this.store.setSetting('vapid', keys);
    }
    return keys;
  }

  applicationServerKey() { return this.ensureKeys().publicKey; }

  vapidAuth(endpoint) {
    const keys = this.ensureKeys();
    const aud = new URL(endpoint).origin;
    const header = b64url(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
    const claims = b64url(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: this.subject }));
    const data = `${header}.${claims}`;
    const signature = sign('SHA256', Buffer.from(data), { key: createPrivateKey(keys.privateKeyPem), dsaEncoding: 'ieee-p1363' });
    return `vapid t=${data}.${b64url(signature)}, k=${keys.publicKey}`;
  }

  encrypt(subscription, payload) {
    const userPublic = fromB64url(subscription.keys.p256dh);
    const auth = fromB64url(subscription.keys.auth);
    const server = createECDH('prime256v1');
    const serverPublic = server.generateKeys();
    const secret = server.computeSecret(userPublic);
    const salt = randomBytes(16);
    // RFC 8291 section 3.3 key derivation
    const prkKey = hkdfExtract(auth, secret);
    const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0'), userPublic, serverPublic]);
    const ikm = hkdfExpand(prkKey, keyInfo, 32);
    const prk = hkdfExtract(salt, ikm);
    const cek = hkdfExpand(prk, Buffer.from('Content-Encoding: aes128gcm\0'), 16);
    const nonce = hkdfExpand(prk, Buffer.from('Content-Encoding: nonce\0'), 12);
    const cipher = createCipheriv('aes-128-gcm', cek, nonce);
    const plain = Buffer.concat([Buffer.from(payload), Buffer.from([2])]); // final-record delimiter
    const cipherText = Buffer.concat([cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
    const rs = Buffer.alloc(4); rs.writeUInt32BE(4096);
    return Buffer.concat([salt, rs, Buffer.from([serverPublic.length]), serverPublic, cipherText]);
  }

  async send(subscription, payloadObj) {
    const body = this.encrypt(subscription, JSON.stringify(payloadObj));
    const res = await fetch(subscription.endpoint, {
      method: 'POST',
      headers: {
        authorization: this.vapidAuth(subscription.endpoint),
        'content-encoding': 'aes128gcm',
        'content-type': 'application/octet-stream',
        ttl: '120',
      },
      body,
      signal: AbortSignal.timeout(10000),
    });
    return res.status;
  }

  async notifyAll(payloadObj) {
    let sent = 0, failed = 0;
    for (const sub of this.store.listPushSubs()) {
      try {
        const status = await this.send(sub, payloadObj);
        if (status === 404 || status === 410) { this.store.removePushSub(sub.endpoint); failed++; }
        else if (status >= 200 && status < 300) sent++;
        else failed++;
      } catch { failed++; }
    }
    return { sent, failed, subscriptions: this.store.listPushSubs().length };
  }
}
