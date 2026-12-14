// Teacher sign-up and teacher email: who gets a key automatically, the emails Runway Rally sends,
// and how they are sent. Nothing here is sent unless email is set up (see README "Teacher sign-up
// and email"). Every email goes through one provider configured in .env; with none, requests still
// wait in the owner's console.
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

const list = (v) =>
  String(v || '')
    .split(',')
    .map((s) => s.trim().toLowerCase().replace(/^@/, ''))
    .filter(Boolean);

const num = (v, def, min = 0) => {
  if (v === undefined || v === '') return def;
  const n = Number(v);
  return Number.isFinite(n) && n >= min ? n : def;
};

// Where people write for help. One value for the whole site: the pages, the emails and the support form.
// The pages are written with this default; the server swaps in SUPPORT_EMAIL when it's set to another.
export const DEFAULT_SUPPORT_EMAIL = 'support@runwayrallymath.com';

export function emailConfig(env = process.env) {
  const provider = (env.EMAIL_PROVIDER || (env.RESEND_API_KEY ? 'resend' : '')).trim().toLowerCase();
  const from = (env.EMAIL_FROM || '').trim();
  const production = env.NODE_ENV === 'production';
  // "log" prints emails (keys included) to the server log: only for trying things on a laptop.
  const usable = (provider === 'resend' && Boolean(env.RESEND_API_KEY) && Boolean(from)) || (provider === 'log' && !production);
  const domain = (env.DOMAIN || '').trim();
  const publicUrl = (env.PUBLIC_URL || (domain ? `https://${domain}` : 'http://localhost:3000')).replace(/\/+$/, '');
  const supportEmail = cleanEmail(env.SUPPORT_EMAIL || '') || DEFAULT_SUPPORT_EMAIL;
  return {
    provider: usable ? provider : 'off',
    supportEmail,
    apiKey: env.RESEND_API_KEY || '',
    from: from || 'Runway Rally <no-reply@localhost>',
    // replies to our emails go to support unless EMAIL_REPLY_TO says otherwise
    replyTo: (env.EMAIL_REPLY_TO || '').trim() || supportEmail,
    ownerEmail: (env.OWNER_EMAIL || '').trim() || null,
    businessAddress: (env.BUSINESS_ADDRESS || '').trim() || null,
    publicUrl,
    schoolDomains: list(env.SCHOOL_DOMAINS),
    blockedDomains: list(env.TEACHER_BLOCKED_DOMAINS),
    // extra personal email services to refuse, on top of the built-in list
    personalDomains: list(env.PERSONAL_EMAIL_DOMAINS),
    // 0 sends every request to the owner's queue, even from school addresses
    autoApprove: env.TEACHER_AUTO_APPROVE !== '0',
    // other domains (not personal email, not a known school) get a key on their own too; 0 sends them to the owner's queue
    autoApproveAll: env.TEACHER_AUTO_APPROVE_ALL !== '0',
    // 1 refuses unknown domains at the form too, so only k12.xx.us, .edu and SCHOOL_DOMAINS get keys
    schoolListOnly: env.TEACHER_SCHOOL_LIST_ONLY === '1',
    // 0 closes the public request form (for example if it is being abused)
    signupOpen: env.TEACHER_SIGNUP !== '0',
    linkHours: num(env.TEACHER_LINK_HOURS, 24, 1),
    requestKeepDays: num(env.TEACHER_REQUEST_KEEP_DAYS, 90),
    sendGapMs: num(env.EMAIL_SEND_GAP_MS, 600),
    // most support form messages a day for the whole server, so the form can't be used to flood the inbox
    supportDailyLimit: num(env.SUPPORT_DAILY_LIMIT, 100),
  };
}

// Free and personal email services. The sign-up form refuses these: keys go to school addresses only.
// Add more with PERSONAL_EMAIL_DOMAINS in .env.
export const PERSONAL_DOMAINS = [
  'gmail.com', 'googlemail.com', 'yahoo.com', 'ymail.com', 'rocketmail.com', 'yahoo.co.uk', 'outlook.com', 'hotmail.com',
  'hotmail.co.uk', 'live.com', 'msn.com', 'passport.com', 'icloud.com', 'me.com', 'mac.com', 'aol.com', 'aim.com',
  'proton.me', 'protonmail.com', 'pm.me', 'tutanota.com', 'tuta.io', 'fastmail.com', 'hey.com', 'duck.com', 'gmx.com',
  'gmx.us', 'gmx.net', 'mail.com', 'email.com', 'zoho.com', 'zohomail.com', 'yandex.com', 'mail.ru', 'qq.com', '163.com',
  'att.net', 'comcast.net', 'xfinity.com', 'verizon.net', 'bellsouth.net', 'sbcglobal.net', 'charter.net', 'spectrum.net',
  'cox.net', 'earthlink.net', 'frontier.com', 'windstream.net', 'optonline.net', 'juno.com', 'netzero.net', 'mailinator.com',
];
const PERSONAL = new Set(PERSONAL_DOMAINS);

const EMAIL_RE = /^[A-Za-z0-9._%+'-]{1,64}@([A-Za-z0-9-]{1,63}\.)+[A-Za-z]{2,24}$/;
export function cleanEmail(raw) {
  if (typeof raw !== 'string') return null;
  const e = raw.trim();
  if (e.length > 254 || !EMAIL_RE.test(e) || e.includes('..')) return null;
  const at = e.lastIndexOf('@');
  return e.slice(0, at) + '@' + e.slice(at + 1).toLowerCase();
}
export const emailKey = (email) => String(email || '').trim().toLowerCase();

const within = (domain, d) => domain === d || domain.endsWith('.' + d);

// Is this a school address? school: gets a key on its own (once confirmed); personal: refused at the form;
// other (a domain we don't know, which may be a district's own): waits for the owner.
export function classifyEmail(email, { schoolDomains = [], blockedDomains = [], personalDomains = [] } = {}) {
  const domain = emailKey(email).split('@')[1] || '';
  if (!domain) return { kind: 'other', domain, why: 'no domain' };
  if (blockedDomains.some((d) => within(domain, d))) return { kind: 'blocked', domain, why: 'blocked domain' };
  if (schoolDomains.some((d) => within(domain, d))) return { kind: 'school', domain, why: 'on your school list' };
  // US public school districts (gwinnett.k12.ga.us) and colleges (.edu)
  if (/(^|\.)k12\.[a-z]{2}\.us$/.test(domain)) return { kind: 'school', domain, why: 'k12 school district' };
  if (/\.edu$/.test(domain)) return { kind: 'school', domain, why: '.edu' };
  if (PERSONAL.has(domain) || personalDomains.some((d) => within(domain, d))) return { kind: 'personal', domain, why: 'personal email' };
  return { kind: 'other', domain, why: 'not a known school domain' };
}

// ----- signed unsubscribe links (no database lookup needed, and they can't be guessed) -----
export function linkSecret(env = process.env) {
  if (env.EMAIL_LINK_SECRET) return String(env.EMAIL_LINK_SECRET);
  const admin = env.ADMIN_TOKEN || (env.NODE_ENV === 'production' ? '' : 'dev-admin');
  return admin ? createHash('sha256').update('rr-unsubscribe:' + admin).digest('hex') : '';
}
const sig = (secret, id) => createHmac('sha256', secret).update('unsub:' + id).digest('base64url').slice(0, 32);
export function unsubToken(secret, teacherId) {
  return `${teacherId}.${sig(secret, teacherId)}`;
}
export function readUnsubToken(secret, token) {
  const m = /^([0-9a-f-]{36})\.([A-Za-z0-9_-]{32})$/.exec(String(token || ''));
  if (!m || !secret) return null;
  const want = Buffer.from(sig(secret, m[1]));
  const got = Buffer.from(m[2]);
  return want.length === got.length && timingSafeEqual(want, got) ? m[1] : null;
}

// ----- sending -----
export class MailError extends Error {}

// Returns send(message) or null when email is off. message: { to, subject, text, headers?, replyTo? }
// replyTo on a message replaces the usual reply-to (the support form uses the sender's address).
export function makeMailer(config, { fetchImpl = globalThis.fetch, log = console.log } = {}) {
  if (config.provider === 'resend') {
    return async ({ to, subject, text, headers, replyTo }) => {
      const reply = replyTo || config.replyTo;
      const res = await fetchImpl('https://api.resend.com/emails', {
        method: 'POST',
        headers: { authorization: `Bearer ${config.apiKey}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          from: config.from,
          to: [to],
          subject,
          text,
          html: toHtml(text),
          ...(reply ? { reply_to: reply } : {}),
          ...(headers ? { headers } : {}),
        }),
      });
      if (!res.ok) {
        let detail = '';
        try {
          detail = (await res.json())?.message || '';
        } catch {
          /* ignore */
        }
        throw new MailError(`the email service said ${res.status}${detail ? `: ${detail}` : ''}`);
      }
      return true;
    };
  }
  if (config.provider === 'log') {
    return async ({ to, subject, text }) => {
      log(`--- email (EMAIL_PROVIDER=log, not sent) to ${to}: ${subject}\n${text}\n---`);
      return true;
    };
  }
  return null;
}

const escHtml = (t) => String(t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
// Plain text to simple HTML: paragraphs, line breaks and clickable https links.
export function toHtml(text) {
  const para = String(text)
    .split(/\n{2,}/)
    .map((p) => `<p>${escHtml(p).replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1">$1</a>').replace(/\n/g, '<br>')}</p>`)
    .join('\n');
  return `<div style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;font-size:16px;line-height:1.5;color:#22223b;max-width:560px">${para}</div>`;
}

// ----- the emails -----
const SIGN = 'Runway Rally';
const footer = (c) => (c.businessAddress ? `\n\nNexus Data Engineering, makers of Runway Rally\n${c.businessAddress}` : '\n\nNexus Data Engineering, makers of Runway Rally');

export const emails = {
  confirm(c, { name, link, hours }) {
    return {
      subject: 'Confirm your email for Runway Rally',
      text: `Hi ${name},\n\nThanks for asking for a Runway Rally teacher key. Open this link to confirm your email, then press Confirm:\n\n${link}\n\nThe link works for ${hours} hours. If you didn't ask for this, ignore this email and nothing happens.\n\n${SIGN}${footer(c)}`,
    };
  },
  welcome(c, { name, key, maxClasses, maxStudents }) {
    const admin = `${c.publicUrl}/admin/`;
    const caps = maxClasses || maxStudents ? `\n\nYour key holds ${maxClasses ? `up to ${maxClasses} classes` : 'any number of classes'} and ${maxStudents ? `${maxStudents} students` : 'any number of students'} in all.` : '';
    return {
      subject: 'Your Runway Rally teacher key',
      text:
        `Hi ${name},\n\nWelcome to Runway Rally. Here is your teacher key:\n\n${key}\n\n` +
        `Keep it private, like a password. It is shown only in this email.\n\n` +
        `Getting started:\n1. Go to ${admin} and paste your key.\n2. Under "Create a class", give your class a name, like Period 3 Math, and confirm your school has approved Runway Rally.\n3. Share the class code it shows. Students go to ${c.publicUrl}, tap I'm a student, type the code and make up a nickname. The class link in your console opens the game with the code filled in. No student emails or real names are needed.` +
        caps +
        `\n\nLost your key? Ask for a new one at ${c.publicUrl}/teachers/#lost\nQuestions? Reply to this email or see ${c.publicUrl}/support/\nPrivacy policy: ${c.publicUrl}/privacy/\n\n${SIGN}${footer(c)}`,
    };
  },
  review(c, { name }) {
    return {
      subject: 'We got your Runway Rally request',
      text: `Hi ${name},\n\nThanks for confirming your email. We don't know your school's email domain yet, so a person checks it before sending a key. You'll get another email when it's done.\n\n${SIGN}${footer(c)}`,
    };
  },
  denied(c, { name, note }) {
    return {
      subject: 'Your Runway Rally request',
      text: `Hi ${name},\n\nThanks for your interest in Runway Rally. We weren't able to approve this request for a free teacher key.${note ? `\n\n${note}` : ''}\n\nIf you're a teacher, the quickest way in is to ask again from your school email address at ${c.publicUrl}/teachers/, or reply to this email.\n\n${SIGN}${footer(c)}`,
    };
  },
  rekeyLink(c, { name, link, hours }) {
    return {
      subject: 'Get a new Runway Rally teacher key',
      text: `Hi ${name},\n\nSomeone asked for a new teacher key for this email. Open this link and press the button to get one. Your old key stops working when you do.\n\n${link}\n\nThe link works for ${hours} hours. If you didn't ask, ignore this email and your key stays the same.\n\n${SIGN}${footer(c)}`,
    };
  },
  newKey(c, { name, key }) {
    return {
      subject: 'Your new Runway Rally teacher key',
      text: `Hi ${name},\n\nHere is your new teacher key. Your old one no longer works.\n\n${key}\n\nSign in at ${c.publicUrl}/admin/. Your classes and students are all still there.\n\n${SIGN}${footer(c)}`,
    };
  },
  newTeacherNotice(c, { name, school, email }) {
    return {
      subject: `New teacher: ${name}`,
      text: `A teacher got a key automatically. Their email isn't a known school district address, so have a look.\n\nName: ${name}\nSchool: ${school}\nEmail: ${email}\n\nIf it doesn't look like a teacher, press Remove beside them in the console and their key stops working: ${c.publicUrl}/admin/\nTo stop automatic keys for addresses like this, set TEACHER_AUTO_APPROVE_ALL=0.`,
    };
  },
  ownerNotice(c, { name, school, email, why }) {
    return {
      subject: `Teacher request waiting: ${name}`,
      text: `A teacher request needs your OK.\n\nName: ${name}\nSchool: ${school}\nEmail: ${email} (${why})\n\nApprove or turn it down in the console: ${c.publicUrl}/admin/`,
    };
  },
  // A message from the support form, to SUPPORT_EMAIL. Replying answers the sender (reply-to is set to them).
  support(c, { name, email, role, message }) {
    const who = SUPPORT_ROLES[role] || 'Other';
    return {
      subject: `Runway Rally support: ${who}, ${name}`.slice(0, 150),
      text: `A message from the support form at ${c.publicUrl}/support/\n\nFrom: ${name} <${email}>\nThey are: ${who}\n\n${message}\n\nReply to this email to answer them. The form keeps no copy of this message.`,
    };
  },
  // An update the owner writes. {name} becomes the teacher's name.
  update(c, { subject, body, name, unsubscribeUrl }) {
    const text = String(body).replace(/\{name\}/g, name || 'there');
    return {
      subject,
      text: `${text}\n\n--\nYou get Runway Rally updates because you have a teacher account. Stop these updates: ${unsubscribeUrl}\nEmails about your account, like a new key, still come.${footer(c)}`,
      headers: {
        'List-Unsubscribe': `<${c.publicUrl}/api/teacher-email/unsubscribe?t=${encodeURIComponent(unsubscribeUrl.split('#unsub=')[1] || '')}>`,
        'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
      },
    };
  },
};

export const GRADES = ['5', '6', '7', '8', 'Other'];

// Who is writing to support, as the form offers it.
export const SUPPORT_ROLES = { teacher: 'Teacher', parent: 'Parent or family', school: 'School or district staff', other: 'Other' };

export const unknownSchoolMessage = (c) =>
  `we don't recognize that school email domain yet. Please email ${c.supportEmail} from your school address and we'll add your district`;

export const PERSONAL_EMAIL_MESSAGE =
  "please use your school email address. Free teacher keys go to school addresses only, not Gmail or other personal email";
