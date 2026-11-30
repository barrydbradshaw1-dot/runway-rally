// Keeps Brightspace (LTI) identifiers out of the database in readable form.
//
// Two things are kept instead of a raw user or course ID:
//   tag(x)   a keyed one-way hash (HMAC-SHA256). Used to recognise a returning student, match the
//            course roster and name a grade column. It cannot be turned back into the ID.
//   seal(x)  an encrypted copy (AES-256-GCM). Only used where Brightspace needs the real ID back:
//            sending a grade to the gradebook needs the user ID, and the roster and grade service
//            addresses contain the course ID. Only this server, holding the key, can open it.
//
// The key comes from LTI_DATA_KEY (32 random bytes, base64), or, when that is not set, is derived
// from the tool's LTI private key, which is already a fixed secret in production. If the key is ever
// lost, nothing breaks for students: each launch from Brightspace writes fresh values.
import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes } from 'node:crypto';

const PREFIX = 'v1.';

export function dataKeyFrom(env = process.env, privateKey = null) {
  if (env.LTI_DATA_KEY) {
    const k = Buffer.from(env.LTI_DATA_KEY, 'base64');
    if (k.length < 32) throw new Error('LTI_DATA_KEY should be 32 random bytes in base64 (openssl rand -base64 32)');
    return Buffer.from(hkdfSync('sha256', k, Buffer.alloc(0), 'runway-rally lti data', 32));
  }
  if (privateKey) {
    const der = privateKey.export({ format: 'der', type: 'pkcs8' });
    return Buffer.from(hkdfSync('sha256', der, Buffer.alloc(0), 'runway-rally lti data', 32));
  }
  return randomBytes(32);
}

export function makeProtector(key) {
  const encKey = Buffer.from(hkdfSync('sha256', key, Buffer.alloc(0), 'seal', 32));
  const macKey = Buffer.from(hkdfSync('sha256', key, Buffer.alloc(0), 'tag', 32));
  return {
    tag(value) {
      return createHmac('sha256', macKey).update(String(value)).digest('hex');
    },
    seal(value) {
      if (value === null || value === undefined || value === '') return null;
      const iv = randomBytes(12);
      const c = createCipheriv('aes-256-gcm', encKey, iv);
      const ct = Buffer.concat([c.update(String(value), 'utf8'), c.final()]);
      return PREFIX + Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64url');
    },
    // The plain value, or null when it can't be opened (wrong key, damaged, or not sealed).
    open(sealed) {
      if (typeof sealed !== 'string' || !sealed.startsWith(PREFIX)) return null;
      try {
        const buf = Buffer.from(sealed.slice(PREFIX.length), 'base64url');
        const d = createDecipheriv('aes-256-gcm', encKey, buf.subarray(0, 12));
        d.setAuthTag(buf.subarray(12, 28));
        return Buffer.concat([d.update(buf.subarray(28)), d.final()]).toString('utf8');
      } catch {
        return null;
      }
    },
    isSealed: (v) => typeof v === 'string' && v.startsWith(PREFIX),
  };
}

// The unkeyed hash earlier versions used to find a returning student. Only read during the upgrade.
export const legacyLtiKey = (iss, deploymentId, contextId, sub) => createHash('sha256').update(`${iss}|${deploymentId}|${contextId}|${sub}`).digest('hex');
