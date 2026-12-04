/*
 * Проверка домена: NS, A-запись, доступность сайта, тип сертификата.
 *
 * Зачем: домен maxgram.ru зарегистрирован, но без корректной DNS-зоны сайт
 * недоступен, и по ошибке браузера непонятно, на каком шаге обрыв. Скрипт
 * отвечает на три вопроса по порядку:
 *   1) куда делегирован домен (NS) и отвечают ли эти NS;
 *   2) есть ли A/AAAA-запись и куда она ведёт;
 *   3) отвечает ли сайт и чей сертификат (самоподписанный или боевой).
 *
 * Запуск:  node tools/domain-check.js [домен]
 * Без аргумента берёт домен из PUBLIC_URL / secrets.public_url, иначе maxgram.ru.
 */
const https = require('https');
const http = require('http');
const crypto = require('crypto');
const { URL } = require('url');

const DOMAIN_ARG = process.argv[2];

function publicUrlHint() {
  try {
    const config = require('../config.js');
    if (config.publicUrlExplicit) return config.publicUrl;
  } catch { /* config может не прочитаться — не критично */ }
  return '';
}

function hostFromUrl(u) {
  try { return new URL(u).hostname; } catch { return ''; }
}

const DOMAIN = (DOMAIN_ARG || hostFromUrl(publicUrlHint()) || 'maxgram.ru').replace(/^www\./, '');

/* ---------- DNS через DoH (без nslookup: он зависит от настроек роутера) ---------- */

function dns(name, type) {
  return new Promise((resolve) => {
    const req = https.get(
      `https://dns.google/resolve?name=${encodeURIComponent(name)}&type=${type}`,
      { timeout: 12000, headers: { accept: 'application/dns-json' } },
      (res) => {
        let body = '';
        res.on('data', (c) => (body += c));
        res.on('end', () => {
          try {
            const j = JSON.parse(body);
            resolve({
              status: j.Status,
              answers: (j.Answer || []).map((a) => a.data),
              comment: j.Comment || '',
            });
          } catch (e) {
            resolve({ status: -1, answers: [], comment: 'bad json: ' + e.message });
          }
        });
      }
    );
    req.on('timeout', () => { req.destroy(); resolve({ status: -1, answers: [], comment: 'timeout' }); });
    req.on('error', (e) => resolve({ status: -1, answers: [], comment: e.message }));
  });
}

/* ---------- HTTP(S)-проба ---------- */

function probe(url, timeoutMs = 15000) {
  return new Promise((resolve) => {
    const mod = url.startsWith('https') ? https : http;
    const req = mod.get(url, { timeout: timeoutMs, rejectUnauthorized: false }, (res) => {
      let body = '';
      res.on('data', (c) => { if (body.length < 400) body += c; });
      res.on('end', () => {
        const peer = typeof res.socket.getPeerCertificate === 'function' ? res.socket.getPeerCertificate() : null;
        resolve({ ok: true, status: res.statusCode, location: res.headers.location || '', body: body.slice(0, 200), cert: peer && peer.raw ? peer : null });
      });
    });
    req.on('timeout', () => { req.destroy(); resolve({ ok: false, error: 'timeout' }); });
    req.on('error', (e) => resolve({ ok: false, error: e.code || e.message }));
  });
}

function describeCert(cert) {
  if (!cert) return null;
  try {
    const x = new crypto.X509Certificate(cert.raw);
    const selfSigned = x.issuer === x.subject;
    return {
      subject: x.subject.replace(/\n/g, ' '),
      issuer: x.issuer.replace(/\n/g, ' '),
      validTo: x.validTo,
      validFrom: x.validAt,
      selfSigned,
      host: x.subjectAltName || '',
    };
  } catch (e) {
    return { parse_error: e.message };
  }
}

const line = (mark, text) => console.log('  ' + mark + '  ' + text);

(async () => {
  console.log('\n=== Проверка домена: ' + DOMAIN + ' ===\n');

  // 1. Делегирование
  const ns = await dns(DOMAIN, 'NS');
  console.log('1. Делегирование (NS)');
  if (ns.answers.length) line('[OK]', 'NS: ' + ns.answers.join(', '));
  else if (ns.status === 3) line('[--]', 'домена нет в зоне (NXDOMAIN) — не оплачен или удалён');
  else line('[!!]', 'NS не отдаются' + (ns.comment ? ' — ' + ns.comment : ''));

  // 2. A/AAAA
  const a = await dns(DOMAIN, 'A');
  const aaaa = await dns(DOMAIN, 'AAAA');
  console.log('\n2. Адрес записи');
  if (a.answers.length) line('[OK]', 'A: ' + a.answers.join(', '));
  else line('[!!]', 'A-записи нет' + (a.comment ? ' — ' + a.comment : ''));
  if (aaaa.answers.length) line('[..]', 'AAAA: ' + aaaa.answers.join(', '));

  const apex = a.answers[0] || aaaa.answers[0] || '';

  // 3. Доступность
  console.log('\n3. Доступность сайта');
  const httpProbe = await probe('http://' + DOMAIN + '/api/health');
  if (!httpProbe.ok) line('[!!]', 'http:// — ' + httpProbe.error);
  else line('[OK]', 'http:// → ' + httpProbe.status + (httpProbe.location ? ' → ' + httpProbe.location : ''));

  const httpsProbe = await probe('https://' + DOMAIN + '/api/health');
  if (!httpsProbe.ok) {
    line('[!!]', 'https:// — ' + httpsProbe.error);
  } else {
    line('[OK]', 'https:// → ' + httpsProbe.status);
    const c = describeCert(httpsProbe.cert);
    if (c && !c.parse_error) {
      line(c.selfSigned ? '[!!]' : '[OK]', 'сертификат: ' + (c.selfSigned ? 'САМОПОДПИСАННЫЙ (браузер ругается)' : 'выдан ' + c.issuer));
      line('[..]', 'действует до: ' + c.validTo);
      if (c.host) line('[..]', 'адреса в сертификате: ' + c.host);
    }
  }

  // 4. Вывод
  console.log('\n4. Что это значит');
  if (!ns.answers.length && ns.status !== 3) {
    console.log('  Зона домена не настроена у владельца NS. Сайт по домену открыться не может.');
    console.log('  Нужно: создать DNS-зону и добавить A-запись (или перенести NS в Cloudflare).');
  } else if (!apex) {
    console.log('  NS отвечают, но A-записи нет — добавьте A-запись на адрес сервера.');
  } else if (!httpsProbe.ok) {
    console.log('  Домен указывает на ' + apex + ', но HTTPS не отвечает — поднимите сервер');
    console.log('  на 443 с боевым сертификатом (node tools/letsencrypt.js) или туннель');
    console.log('  (node tools/tunnel.js --name maxgram.ru).');
  } else if (describeCert(httpsProbe.cert)?.selfSigned) {
    console.log('  Сайт отвечает, но сертификат самоподписанный — браузер показывает');
    console.log('  «Подключение не защищено». Получите сертификат Let\'s Encrypt:');
    console.log('  node tools/letsencrypt.js');
  } else {
    console.log('  Всё настроено: https://' + DOMAIN + ' работает с боевым сертификатом.');
  }
  console.log('');
})();
