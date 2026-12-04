#!/usr/bin/env node
/*
 * tools/letsencrypt.js — боевой HTTPS-сертификат для maxgram.ru (вариант A)
 *
 * Полноценный ACMEv2-клиент (HTTP-01) на чистом Node.js: зависимостей нет,
 * certbot и win-acme не требуются. Ключи и сертификаты лежат в certs/, их
 * забирает server.js (см. loadPublicTls) — сервер сам поднимется на 443.
 *
 *   node tools/letsencrypt.js issue [домен,ещё.домен]   — выпустить сертификат
 *   node tools/letsencrypt.js renew [--all]             — продлить нужные
 *   node tools/letsencrypt.js status                    — что сейчас лежит в certs/
 *   node tools/letsencrypt.js register                  — только завести аккаунт
 *
 * Флаги:
 *   --staging     тестовый контур Let's Encrypt (не тратит лимиты, браузеру не годится)
 *   --webroot     не поднимать свой сервер на 80, а только писать файлы в ACME_DIR
 *                 (использовать, когда MAXgram уже слушает 80-й порт: PORT=80 node server.js)
 *   --port=N      порт standalone-сервера (по умолчанию 80)
 *   --email=...   e-mail аккаунта (по умолчанию из secrets.js или admin@<домен>)
 *
 * Автопродление (Windows, от администратора):
 *   schtasks /create /f /tn "MAXgram cert renew" /sc weekly /d SUN /st 03:00 ^
 *     /tr "cmd /c cd /d \"<путь к messenger>\" && node tools\letsencrypt.js renew --all >> certs\renew.log 2>&1"
 *
 * Домен должен указывать на этот компьютер (A-запись) и порт 80 должен быть
 * доступен снаружи. Проверка: node tools/domain-check.js
 */
'use strict';

const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..');
const CERT_DIR = path.join(ROOT, 'certs');
const LIVE_DIR = path.join(CERT_DIR, 'live');
const ACME_DIR = process.env.ACME_DIR || path.join(CERT_DIR, 'acme-challenge');
const ACCOUNT_KEY_FILE = path.join(CERT_DIR, 'acme-account-key.pem');
const REGISTRY_FILE = path.join(LIVE_DIR, 'registry.json');

const DIR_URLS = {
  production: 'https://acme-v02.api.letsencrypt.org/directory',
  staging: 'https://acme-staging-v02.api.letsencrypt.org/directory',
};

const argv = process.argv.slice(2);
const cmd = (argv[0] || 'status').replace(/^--/, '');
const flags = argv.filter((a) => a.startsWith('--'));
const positional = argv.filter((a) => !a.startsWith('--'));
const STAGING = flags.includes('--staging') || process.env.ACME_STAGING === '1';
const USE_WEBROOT = flags.includes('--webroot');
const PORT_FLAG = (flags.find((f) => f.startsWith('--port=')) || '').split('=')[1];
const HTTP_PORT = Number(PORT_FLAG || process.env.ACME_PORT || 80);
const EMAIL_FLAG = (flags.find((f) => f.startsWith('--email=')) || '').split('=')[1];

function log(...args) { console.log('[cert]', ...args); }
function fail(msg) { console.error('[cert] ОШИБКА: ' + msg); process.exit(1); }

/* ==================== домен и почта ==================== */

function cleanDomain(v) {
  return String(v || '').trim()
    .replace(/^https?:\/\//i, '')
    .replace(/^www\./i, '')
    .replace(/\/.*$/, '')
    .toLowerCase();
}

// Домен берём из того же места, что и сервер: env → secrets.js → config.js
function configuredDomain() {
  if (process.env.DOMAIN) return cleanDomain(process.env.DOMAIN);
  try {
    const s = require(path.join(ROOT, 'secrets.js'));
    if (s && s.domain) return cleanDomain(s.domain);
  } catch { /* secrets.js может не быть */ }
  try {
    const cfg = require(path.join(ROOT, 'config.js'));
    if (cfg && cfg.https && cfg.https.domain) return cfg.https.domain;
  } catch { /* конфиг может не прочитать — не критично */ }
  return '';
}

function configuredEmail(domain) {
  if (EMAIL_FLAG) return EMAIL_FLAG;
  try {
    const s = require(path.join(ROOT, 'secrets.js'));
    if (s && s.admin_email) return s.admin_email;
  } catch { /* нет так нет */ }
  return 'admin@' + domain;
}

/* ==================== минимальный DER для сборки CSR ==================== */

function tlv(tag, body) {
  const b = Buffer.concat([].concat(body));
  if (b.length < 128) return Buffer.concat([Buffer.from([tag, b.length]), b]);
  const hex = b.length.toString(16);
  const lenBytes = Buffer.from(hex.length % 2 ? '0' + hex : hex, 'hex');
  return Buffer.concat([Buffer.from([tag, 0x80 | lenBytes.length]), lenBytes, b]);
}
const derSeq = (...p) => tlv(0x30, p);
const derSet = (...p) => tlv(0x31, p);
const derInt = (n) => tlv(0x02, Buffer.from([n]));
const derNull = () => tlv(0x05, Buffer.alloc(0));
const derUtf8 = (s) => tlv(0x0c, Buffer.from(s, 'utf8'));
const derOctet = (b) => tlv(0x04, b);
const derBitStr = (b) => tlv(0x03, Buffer.concat([Buffer.from([0]), b]));
const derCtx2 = (s) => tlv(0x82, Buffer.from(s, 'ascii')); // dNSName
const derTag0 = (b) => tlv(0xa0, b); // [0] EXPLICIT для attributes в CRI

function derOid(dotted) {
  const parts = dotted.split('.').map(Number);
  const bytes = [parts[0] * 40 + parts[1]];
  for (let i = 2; i < parts.length; i++) {
    let v = parts[i];
    const chunk = [];
    do { chunk.unshift(v & 0x7f); v >>>= 7; } while (v);
    for (let j = 0; j < chunk.length - 1; j++) chunk[j] |= 0x80;
    bytes.push(...chunk);
  }
  return tlv(0x06, Buffer.from(bytes));
}

// PKCS#10 с SAN: серверу одного CN обычно мало — браузеру нужен и www, если он в DNS.
function makeCsr(domains, keyPem) {
  const spki = crypto.createPublicKey(keyPem).export({ type: 'spki', format: 'der' });
  // Name = SEQUENCE OF RDN, RDN = SET OF AttributeTypeAndValue
  const subject = derSeq(derSet(derSeq(derOid('2.5.4.3'), derUtf8(domains[0]))));
  const names = derSeq(...domains.map(derCtx2));
  const sanExt = derSeq(derOid('2.5.29.17'), derOctet(names));
  // extensionRequest (1.2.840.113549.1.9.14) — так LE и certbot кладут SAN в запрос
  const extReqAttr = derSeq(derOid('1.2.840.113549.1.9.14'), derSet(derSeq(sanExt)));
  const cri = derSeq(derInt(0), subject, spki, derTag0(extReqAttr));
  const sigAlg = derSeq(derOid('1.2.840.113549.1.1.11'), derNull()); // sha256WithRSAEncryption
  const sig = crypto.sign('sha256', cri, keyPem);
  return tlv(0x30, [cri, sigAlg, derBitStr(sig)]).toString('base64');
}

/* ==================== JWS (ECDSA P-256, ES256) ==================== */

const b64u = (buf) => Buffer.from(buf).toString('base64url');

function loadAccountKey() {
  if (!fs.existsSync(ACCOUNT_KEY_FILE)) return null;
  return fs.readFileSync(ACCOUNT_KEY_FILE, 'utf8');
}

function ensureAccountKey() {
  const existing = loadAccountKey();
  if (existing) return existing;
  const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });
  fs.mkdirSync(CERT_DIR, { recursive: true });
  fs.writeFileSync(ACCOUNT_KEY_FILE, pem, { mode: 0o600 });
  return pem;
}

function accountJwk(keyPem) {
  const j = crypto.createPublicKey(keyPem).export({ format: 'jwk' });
  // Thumbprint считается от канонического JWK: ключи по алфавиту, только обязательные поля.
  const canonical = { crv: j.crv, kty: j.kty, x: j.x, y: j.y };
  return { jwk: canonical, thumbprint: b64u(crypto.createHash('sha256').update(JSON.stringify(canonical)).digest()) };
}

// crypto.sign для EC возвращает DER, а JOSE требует raw r||s
function derSigToRaw(der) {
  let i = 2;
  const readInt = () => {
    if (der[i] !== 0x02) fail('неожиданный формат подписи');
    const len = der[i + 1];
    const v = der.slice(i + 2, i + 2 + len);
    i += 2 + len;
    // DER хранит целые со знаковым байтом — в JWS он не нужен
    let off = 0;
    while (off < v.length - 1 && v[off] === 0) off++;
    return v.subarray(off);
  };
  const r = readInt();
  const s = readInt();
  if (r.length > 32 || s.length > 32) fail('подписи не помещаются в 32 байта');
  return Buffer.concat([Buffer.allocUnsafe(32 - r.length).fill(0), r, Buffer.allocUnsafe(32 - s.length).fill(0), s]);
}

function signJws({ keyPem, jwk, kid, url, payload, nonce }) {
  const protectedHeader = { alg: 'ES256', nonce, url };
  if (kid) protectedHeader.kid = kid; else protectedHeader.jwk = jwk;
  const p = b64u(JSON.stringify(protectedHeader));
  const pl = payload === undefined ? '' : b64u(JSON.stringify(payload));
  const sig = derSigToRaw(crypto.sign('sha256', Buffer.from(p + '.' + pl), keyPem));
  return JSON.stringify({ protected: p, payload: pl, signature: b64u(sig) });
}

/* ==================== транспорт ACME ==================== */

function rawRequest(url, { method = 'GET', headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const req = (u.protocol === 'https:' ? require('https') : http).request(
      { hostname: u.hostname, port: u.port || (u.protocol === 'https:' ? 443 : 80), path: u.pathname + u.search, method, headers },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
      }
    );
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

const acme = { dir: null, nonce: null, kid: null };

async function getNonce() {
  const r = await rawRequest(acme.dir.newNonce, { method: 'HEAD' });
  const n = r.headers['replay-nonce'];
  if (!n) fail('Let\'s Encrypt не вернул replay-nonce');
  acme.nonce = n;
}

async function acmePost(url, payload) {
  if (!acme.nonce) await getNonce();
  const keyPem = ensureAccountKey();
  const { jwk } = accountJwk(keyPem);
  const jws = signJws({ keyPem, jwk, kid: acme.kid || undefined, url, payload, nonce: acme.nonce });
  const r = await rawRequest(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/jose+json', 'Content-Length': Buffer.byteLength(jws) },
    body: jws,
  });
  if (r.headers['replay-nonce']) acme.nonce = r.headers['replay-nonce'];
  // 409 urn:ietf:params:acme:error:badNonce — единственный случай, где повтор осмыслен
  if (r.status === 409 && /badNonce/.test(r.body)) {
    await getNonce();
    return acmePost(url, payload);
  }
  if (r.status >= 400) {
    let detail = r.body;
    try { detail = JSON.parse(r.body).detail || detail; } catch { /* не JSON */ }
    fail(`ACME ${r.status} на ${url}: ${detail}`);
  }
  let json = null;
  try { json = JSON.parse(r.body); } catch { /* certificate-ответ — это PEM */ }
  return { status: r.status, headers: r.headers, json, text: r.body };
}

async function initAcme() {
  const r = await rawRequest(DIR_URLS[STAGING ? 'staging' : 'production']);
  if (r.status !== 200) fail('не удалось получить ACME directory');
  acme.dir = JSON.parse(r.body);
  await getNonce();
}

async function registerAccount(email) {
  const keyPem = ensureAccountKey();
  const { jwk } = accountJwk(keyPem);
  const r = await acmePost(acme.dir.newAccount, { termsOfServiceAgreed: true, contact: ['mailto:' + email] });
  acme.kid = r.headers.location;
  log('Аккаунт:', r.json && r.json.status, acme.kid);
  return r.json;
}

/* ==================== HTTP-01: раздача токенов ==================== */

function writeChallengeFile(token, keyAuth) {
  fs.mkdirSync(ACME_DIR, { recursive: true });
  const file = path.join(ACME_DIR, token);
  fs.writeFileSync(file, keyAuth);
  return file;
}

let standalone = null;
async function startStandalone() {
  if (USE_WEBROOT) return null;
  standalone = http.createServer((req, res) => {
    const m = /^\/\.well-known\/acme-challenge\/([A-Za-z0-9_-]+)$/.exec(req.url || '');
    if (!m) { res.writeHead(404).end(); return; }
    try {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end(fs.readFileSync(path.join(ACME_DIR, m[1])));
    } catch { res.writeHead(404).end(); }
  });
  await new Promise((resolve, reject) => {
    standalone.once('error', reject);
    standalone.listen(HTTP_PORT, resolve);
  });
  log(`Временно раздаю /.well-known/acme-challenge на порту ${HTTP_PORT}`);
  return standalone;
}

function stopStandalone() {
  if (standalone) { standalone.close(); standalone = null; }
}

/* ==================== выпуск сертификата ==================== */

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function authorize(order, domains) {
  const keyPem = ensureAccountKey();
  const { jwk, thumbprint } = accountJwk(keyPem);
  const written = [];
  try {
    for (const authUrl of order.authorizations) {
      const a = await acmePost(authUrl, undefined); // POST-as-GET
      const auth = a.json;
      if (auth.status === 'valid') { log('Уже подтверждено:', auth.identifier.value); continue; }
      const ch = (auth.challenges || []).find((c) => c.type === 'http-01');
      if (!ch) fail(`Нет http-01 для ${auth.identifier.value}`);

      const keyAuth = ch.token + '.' + thumbprint;
      const file = writeChallengeFile(ch.token, keyAuth);
      written.push(file);
      log('Проверяю', auth.identifier.value, '(файл ' + path.relative(ROOT, file) + ')…');

      await acmePost(ch.url, {});
      // Ждём: Let's Encrypt опрашивает наш сервер асинхронно
      let status = 'pending';
      for (let i = 0; i < 40 && status !== 'valid' && status !== 'invalid'; i++) {
        await sleep(3000);
        status = (await acmePost(authUrl, undefined)).json.status;
      }
      if (status !== 'valid') {
        const detail = ((auth.error && auth.error.detail) || '').slice(0, 300);
        fail(`домен ${auth.identifier.value} не подтверждён (статус: ${status}). ${detail}\n` +
          '  Частые причины: домен не указывает на этот компьютер, порт 80 закрыт роутером/фаерволом,\n' +
          '  или DNS ещё не разошёлся. Проверьте: node tools/domain-check.js');
      }
      log('Подтверждён:', auth.identifier.value);
    }

    for (const f of written) { try { fs.unlinkSync(f); } catch { /* уже убрали */ } }

    const keyFile = path.join(LIVE_DIR, domains[0], 'privkey.pem');
    const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    const keyPem = privateKey.export({ type: 'pkcs1', format: 'pem' });

    const csr = makeCsr(domains, keyPem);
    const fin = await acmePost(order.finalize, { csr });
    if (!fin.json || !fin.json.certificate) fail('Let\'s Encrypt не вернул ссылку на сертификат');

    const cert = await acmePost(fin.json.certificate, undefined);
    fs.mkdirSync(path.dirname(keyFile), { recursive: true });
    fs.writeFileSync(keyFile, keyPem, { mode: 0o600 });
    fs.writeFileSync(path.join(path.dirname(keyFile), 'fullchain.pem'), cert.text.trim() + '\n');
    fs.writeFileSync(path.join(path.dirname(keyFile), 'cert.pem'), cert.text.trim().split('-----END CERTIFICATE-----')[0] + '-----END CERTIFICATE-----\n');
    log('Сертификат записан:', path.relative(ROOT, keyFile));
    return keyFile;
  } finally {
    for (const f of written) { try { fs.unlinkSync(f); } catch { /* уже убрали */ } }
  }
}

async function issue(domainsArg) {
  const domains = String(domainsArg || configuredDomain() || '').split(/[,\s]+/).map(cleanDomain).filter(Boolean);
  if (!domains.length) fail('Не задан домен. Укажите его аргументом, в DOMAIN или в secrets.js (domain)');
  const email = configuredEmail(domains[0]);

  log('Контур:', STAGING ? 'staging (тестовый, браузеру не подойдёт)' : 'production');
  log('Домены:', domains.join(', '));

  await initAcme();
  await registerAccount(email);

  // Порт 80 должен отвечать нам, а не висящему рядом серверу MAXgram на другом порту
  try { await startStandalone(); }
  catch (e) {
    if (e.code === 'EADDRINUSE') {
      if (USE_WEBROOT) fail('порт ' + HTTP_PORT + ' занят');
      log('Порт ' + HTTP_PORT + ' уже занят — предполагаю, что MAXgram крутится с PORT=' + HTTP_PORT +
        ' и сам раздаёт ' + path.relative(ROOT, ACME_DIR) + '. Если это не так — остановите его или используйте --webroot.');
    } else fail('не поднялся на порту ' + HTTP_PORT + ': ' + e.message);
  }

  try {
    const order = await acmePost(acme.dir.newOrder, { identifiers: domains.map((d) => ({ type: 'dns', value: d })) });
    await authorize(order.json, domains);
    saveRegistry(domains);
    log('');
    log('Готово. Перезапустите сервер: node server.js  — он сам поднимется на 443 с этим сертификатом.');
    log('Не забудьте DOMAIN=' + domains[0] + ' (или domain в secrets.js).');
  } finally {
    stopStandalone();
  }
}

/* ==================== реестр и продление ==================== */

function loadRegistry() {
  try { return JSON.parse(fs.readFileSync(REGISTRY_FILE, 'utf8')); } catch { return {}; }
}

function saveRegistry(domains) {
  fs.mkdirSync(LIVE_DIR, { recursive: true });
  const reg = loadRegistry();
  reg[domains[0]] = { domains, issued_at: new Date().toISOString() };
  fs.writeFileSync(REGISTRY_FILE, JSON.stringify(reg, null, 2));
}

function readCert(domain) {
  const file = path.join(LIVE_DIR, domain, 'fullchain.pem');
  if (!fs.existsSync(file)) return null;
  try {
    const x = new crypto.X509Certificate(fs.readFileSync(file, 'utf8'));
    return { file, x, days: Math.floor((new Date(x.validTo) - Date.now()) / 86400000) };
  } catch (e) {
    return { file, error: e.message };
  }
}

function knownDomains() {
  const reg = Object.keys(loadRegistry());
  const fromDisk = fs.existsSync(LIVE_DIR)
    ? fs.readdirSync(LIVE_DIR, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name)
    : [];
  const cfg = configuredDomain();
  return [...new Set([...reg, ...fromDisk, cfg].filter(Boolean))];
}

async function cmdStatus() {
  const list = knownDomains();
  if (!list.length) { log('Сертификатов пока нет. Первый запуск: node tools/letsencrypt.js issue maxgram.ru'); return; }
  for (const d of list) {
    const c = readCert(d);
    if (!c) { log(d + ': папка есть, fullchain.pem нет'); continue; }
    if (c.error) { log(d + ': сертификат не читается — ' + c.error); continue; }
    log(`${d}: ${c.days > 0 ? 'осталось ' + c.days + ' дн.' : 'ПРОСРОЧЕН'}, выдан «${c.x.issuer.split('=')[1] || c.x.issuer}», до ${c.x.validTo}`);
  }
  log('');
  log('Аккаунт: ' + (fs.existsSync(ACCOUNT_KEY_FILE) ? path.relative(ROOT, ACCOUNT_KEY_FILE) : 'не создан'));
}

async function cmdRenew(only) {
  const targets = only ? [cleanDomain(only)] : knownDomains();
  if (!targets.length || (targets.length === 1 && targets[0] === '')) fail('Не знаю, что продлевать. Задайте домен или выпустите сертификат.');
  let renewed = 0;
  for (const d of targets) {
    const c = readCert(d);
    if (c && c.days > 21) { log(`${d}: до ${c.x.validTo} (${c.days} дн.) — трогать не нужно`); continue; }
    const entry = loadRegistry()[d];
    log(`${d}: осталось ${c ? c.days : 0} дн. — продлеваю`);
    await issue(entry ? entry.domains.join(',') : d);
    renewed++;
  }
  if (!renewed) log('Продление не требовалось.');
}

/* ==================== запуск ==================== */

(async () => {
  try {
    if (cmd === 'issue') await issue(positional[0]);
    else if (cmd === 'renew') await cmdRenew(positional[0]);
    else if (cmd === 'status') await cmdStatus();
    else if (cmd === 'register') {
      const d = configuredDomain() || positional[0] || 'localhost';
      await initAcme();
      await registerAccount(configuredEmail(d));
      log('Аккаунт готов. Теперь: node tools/letsencrypt.js issue ' + d);
    } else {
      console.log('Использование: node tools/letsencrypt.js <issue|renew|status|register> [домен] [--staging] [--webroot] [--port=80] [--email=…]');
      process.exit(1);
    }
  } catch (e) {
    if (process.env.CERT_DEBUG) console.error(e.stack);
    fail(e.message);
  }
})();
