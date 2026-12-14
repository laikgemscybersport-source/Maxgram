/*
 * Конфигурация внешних интеграций.
 *
 * Значения берутся (по убыванию приоритета) из переменных окружения, затем из
 * secrets.js, затем из значений по умолчанию. Ключи в этом файле не хранятся —
 * для них предназначен secrets.js (он в .gitignore) или переменные окружения.
 *
 * Всё работает и без ключей: вход по SMS в демо-режиме, OAuth-кнопки сообщают,
 * что провайдер не настроен. Проверить, что видно серверу: npm run doctor
 */

// Cloudflare перед app.sms-gateway.app не завершает TLS1.3, если клиент предлагает
// пост-квантовую группу X25519MLKEM768 (её добавляет OpenSSL 3.x в Node 22+):
// рукопожатие висит до таймаута. Ограничиваем группы обычным X25519 — TLS1.3
// остаётся, падать перестает. Хук именно на уровне tls, а не https.Agent,
// потому что глобальный fetch (undici) параметр agent игнорирует.
// Ставится до первого сетевого запроса — отсюда, т.к. config require-ют и
// server.js, и tools/doctor.js.
{
  const tls = require('tls');
  const createSecureContext = tls.createSecureContext;
  tls.createSecureContext = (opts = {}) => createSecureContext({ ecdhCurve: 'X25519:prime256v1', ...opts });
}

// Ключи в secrets.js — факультативные: на хостинге их обычно задают окружением.
// MAXGRAM_SECRETS задаёт десктоп-обёртка: в собранном .exe папка проекта недоступна
// для записи, поэтому там ключи лежат рядом с данными — %APPDATA%\maxgram\secrets.js
let secrets = {};
for (const where of [process.env.MAXGRAM_SECRETS, './secrets']) {
  if (!where) continue;
  try {
    secrets = require(where);
    break;
  } catch (e) {
    if (e.code !== 'MODULE_NOT_FOUND') throw e;
  }
}

// env имеет приоритет над файлом: так один и тот же код работает и локально, и на Render
const pick = (envName, fileValue, fallback = '') => {
  const fromEnv = process.env[envName];
  if (fromEnv !== undefined && fromEnv !== '') return fromEnv;
  if (fileValue !== undefined && fileValue !== null && fileValue !== '') return String(fileValue);
  return fallback;
};

const s = secrets.sms || {};
const so = secrets.oauth || {};

// Папка данных: на хостинге и в десктопе uploads задают абсолютным путём, и
// сертификаты тогда должны лежать рядом, а не в проекте (там может быть read-only).
const DATA_PARENT = process.env.UPLOAD_DIR ? require('path').dirname(process.env.UPLOAD_DIR) : __dirname;
const CERT_DIR = process.env.HTTPS_CERT_DIR || require('path').join(DATA_PARENT, 'certs');

const SMS_PROVIDERS = ['demo', 'http', 'smsgate', 'textbee', 'smsru', 'smsaero', 'twilio'];
const requestedProvider = pick('SMS_PROVIDER', s.provider, 'demo').toLowerCase();
if (!SMS_PROVIDERS.includes(requestedProvider)) {
  console.warn(`SMS_PROVIDER="${requestedProvider}" неизвестен — использую demo. Доступны: ${SMS_PROVIDERS.join(', ')}`);
}

module.exports = {
  // ---------- SMS ----------
  // demo    — код показывается на экране (для разработки, без затрат)
  // smsgate — SMS Gateway for Android (sms-gateway.app)
  // http    — свой HTTP-шлюз на телефоне с SIM в локальной сети
  // smsru   — SMS.RU,      https://sms.ru      (RF, есть тестовый режим)
  // smsaero — SMS Aero,    https://smsaero.ru  (RF)
  // twilio  — Twilio,      https://twilio.com  (международный)
  sms: {
    provider: SMS_PROVIDERS.includes(requestedProvider) ? requestedProvider : 'demo',

    // SMS Gateway for Android (sms-gateway.app): приложение на телефоне с SIM
    // регистрируется в облаке, сервер шлёт код в их API, телефон отправляет SMS.
    // Ключ — из дашборда https://app.sms-gateway.app → Settings / API.
    // Отличается от 'http' тем, что телефон доступен из любой точки интернета
    // (он сам опрашивает облако), а не только из локальной сети.
    smsgate: {
      // Для облака из дашборда: https://app.sms-gateway.app/api/v1
      // Для self-hosted сервера: https://api.sms-gate.app/3rdparty/v1
      base_url: pick('SMS_GATE_URL', s.smsgate && s.smsgate.base_url, 'https://app.sms-gateway.app/api/v1').replace(/\/+$/, ''),
      // Ключ из дашборда (вид sboxk_live_…) → Authorization: Bearer <ключ>
      key: pick('SMS_GATE_KEY', s.smsgate && s.smsgate.key),
      // Альтернатива ключу для self-hosted: логин/пароль, из них берём JWT
      username: pick('SMS_GATE_USERNAME', s.smsgate && s.smsgate.username),
      password: pick('SMS_GATE_PASSWORD', s.smsgate && s.smsgate.password),
      // Если к телефону привязано несколько устройств — конкретный deviceId
      device_id: pick('SMS_GATE_DEVICE', s.smsgate && s.smsgate.device_id),
    },

    // TextBee (textbee.dev): как smsgate — приложение на Android с SIM держит
    // канал с облаком, телефон доступен из любой сети. Но API другой: ключ в
    // заголовке x-api-key, а отправка идёт на /gateway/devices/<id>/send-sms,
    // поэтому id устройства обязателен (берём первый из /gateway/devices).
    // Ключ: https://app.textbee.dev/dashboard → API keys (вид txb_…).
    textbee: {
      base_url: pick('TEXTBEE_URL', s.textbee && s.textbee.base_url, 'https://api.textbee.dev/api/v1').replace(/\/+$/, ''),
      api_key: pick('TEXTBEE_API_KEY', s.textbee && s.textbee.api_key),
      device_id: pick('TEXTBEE_DEVICE_ID', s.textbee && s.textbee.device_id),
    },


    // Собственный шлюз: сервер отправляет POST/GET на HTTP-эндпоинт, который
    // поднимает приложение на телефоне с SIM. Деньги провайдерам не нужны,
    // расход — ваши собственные SMS на тарифе.
    http: {
      url: pick('SMS_HTTP_URL', s.http && s.http.url),
      method: pick('SMS_HTTP_METHOD', s.http && s.http.method, 'POST').toUpperCase(),
      // form — application/x-www-form-urlencoded, json — application/json
      format: pick('SMS_HTTP_FORMAT', s.http && s.http.format, 'form').toLowerCase(),
      phone_field: pick('SMS_HTTP_PHONE_FIELD', s.http && s.http.phone_field, 'to'),
      text_field: pick('SMS_HTTP_TEXT_FIELD', s.http && s.http.text_field, 'message'),
      // Если приложение требует авторизацию — токен пойдёт в Authorization: Bearer
      token: pick('SMS_HTTP_TOKEN', s.http && s.http.token),
      // Имя отправителя, если шлюз его принимает (многие игнорируют)
      from: pick('SMS_HTTP_FROM', s.http && s.http.from),
      // Некоторые шлюзы отвечают 200 и текстом. Если задано — считаем успехом только
      // ответ, содержащий эту подстроку.
      expect: pick('SMS_HTTP_EXPECT', s.http && s.http.expect),
      // Запасные поля, если у приложения-шлюза свои названия (пароль, api_key, …).
      // JSON-строка: {"password":"1234","priority":"high"}
      extra: pick('SMS_HTTP_EXTRA', s.http && s.http.extra),
    },

    smsru: {
      api_id: pick('SMSRU_API_ID', s.smsru && s.smsru.api_id),
      api_key: pick('SMSRU_API_KEY', s.smsru && s.smsru.api_key),
      from: pick('SMSRU_FROM', s.smsru && s.smsru.from, 'sms-RU'),
    },

    smsaero: {
      // SMS Aero авторизует запрос по email + apiSign (api-ключ из кабинета)
      email: pick('SMSAERO_EMAIL', s.smsaero && (s.smsaero.email || s.smsaero.login)),
      api_key: pick('SMSAERO_API_KEY', s.smsaero && s.smsaero.api_key),
      from: pick('SMSAERO_FROM', s.smsaero && s.smsaero.from, 'SMS Aero'),
    },

    twilio: {
      accountSid: pick('TWILIO_ACCOUNT_SID', s.twilio && s.twilio.account_sid),
      authToken: pick('TWILIO_AUTH_TOKEN', s.twilio && s.twilio.auth_token),
      from: pick('TWILIO_FROM', s.twilio && s.twilio.from),
      serviceSid: pick('TWILIO_SERVICE_SID', s.twilio && s.twilio.service_sid),
    },
  },

  // ---------- OAuth-провайдеры ----------
  // Яндекс, VK и OK убраны из доступа: кнопка есть только у Google. Структуру
  // можно вернуть, добавив провайдера в OAUTH на сервере и сюда же.
  oauth: {
    google: {
      client_id: pick('GOOGLE_CLIENT_ID', so.google && so.google.client_id),
      client_secret: pick('GOOGLE_CLIENT_SECRET', so.google && so.google.client_secret),
    },
  },

  // Публичный адрес этого сервера — обязателен для OAuth redirect_uri.
  publicUrl: (pick('PUBLIC_URL', secrets.public_url, 'http://localhost:3000')).replace(/\/+$/, ''),
  // Задан ли адрес явно. Если нет — сервер берёт его из заголовков запроса,
  // поэтому один и тот же процесс корректно работает и на localhost, и на туннеле.
  publicUrlExplicit:
    (process.env.PUBLIC_URL !== undefined && process.env.PUBLIC_URL !== '') ||
    !!(secrets.public_url && secrets.public_url !== ''),

  // Домен публичного сайта. От него отличается от публичного адреса: адрес
  // «здесь и сейчас» (localhost, IP в локальной сети, туннель), а домен — тот,
  // который должен указывать на этот сервер. Меняется переменной PUBLIC_DOMAIN.
  publicDomain: String(
    pick('PUBLIC_DOMAIN', secrets.public_domain, 'maxgram.org')
  ).replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/^www\./, '').toLowerCase(),

  // Ограничение на выдачу кодов: с одного номера и с одного IP за час.
  // Без него публичный сайт позволяет сжечь весь баланс SMS-шлюза за вечер.
  rateLimit: {
    perPhoneHour: Number(pick('SMS_LIMIT_PHONE', secrets.sms_limit_phone, 5)),
    perIpHour: Number(pick('SMS_LIMIT_IP', secrets.sms_limit_ip, 20)),
  },

  // Публичный ли это сайт (доступен из интернета, а не только с localhost и из
  // локальной сети). В публичном режиме нельзя показывать код на экране: иначе
  // любой желающий войдёт под чужим номером, просто запросив код. Признаки
  // публичности — явный внешний PUBLIC_URL или NODE_ENV=production; переопределить
  // можно переменной PUBLIC_SITE=0|1.
  publicSite: (() => {
    const forced = String(pick('PUBLIC_SITE', secrets.public_site, '')).toLowerCase();
    if (forced === '1' || forced === 'true') return true;
    if (forced === '0' || forced === 'false') return false;
    if (String(process.env.NODE_ENV || '').toLowerCase() === 'production') return true;
    const url = String(pick('PUBLIC_URL', secrets.public_url, ''));
    if (!url) return false;
    try {
      const host = new URL(url).hostname.replace(/^\[|\]$/g, '');
      if (/^(localhost|127\.|::1$|0\.0\.0\.0$)/.test(host)) return false;
      // Частные диапазоны — это локальная сеть, сайт ещё не публичный.
      if (/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host)) return false;
      return true;
    } catch {
      return false;
    }
  })(),

  // Разрешить демо-вход (код на экране) даже на публичном сайте. Только для
  // отладки самого деплоя: с этой опцией под чужим номером входит любой.
  allowDemoLogin: String(pick('SMS_ALLOW_DEMO', secrets.sms_allow_demo, '0')) === '1',

  // Карты: OpenStreetMap работает без ключей. Свой тайл-сервер можно указать здесь.
  tiles: process.env.TILE_URL || 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',

  upload: {
    // Относительный путь — от папки проекта; абсолютный — как задан (для том-диска на хостинге).
    dir: process.env.UPLOAD_DIR || 'uploads',
    // Видео с телефона легко весит 200–400 МБ, а прежние 64 МБ отсекали его
    // ещё до отправки. Лимит поднят до 512 МБ и настраивается переменной.
    maxSizeMb: Number(process.env.UPLOAD_MAX_MB || 512),
  },

  // ---------- HTTPS для локальной сети ----------
  // Браузер отдаёт камеру/микрофон только в безопасном контексте, поэтому без
  // HTTPS по адресу 192.168.x.x видеокружок и видеозвонок не работают. Свой
  // сертификат генерируется сам (tools/cert.js) — покупать домен не нужно.
  https: {
    enabled: String(pick('HTTPS', secrets.https_enabled, '1')) !== '0',
    port: Number(pick('HTTPS_PORT', secrets.https_port, 3443)),
    // Папка кэша: в десктопе кладём рядом с данными, иначе — в проект.
    dir: CERT_DIR,

    // ---------- Боевой сертификат для домена (Let's Encrypt) ----------
    // Самоподписанный сертификат убирает «незащищённое соединение» только в
    // локальной сети. На внешнем домене браузер показывает предупреждение,
    // поэтому для maxgram.ru нужен сертификат от центра сертификации.
    //
    // Достаточно указать домен: сертификат ищем в certs/live/<домен>/ и, если
    // он есть, поднимаем HTTPS на 443 вместо самоподписанного на 3443.
    domain: String(pick('DOMAIN', secrets.domain, '')).replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/^www\./, '').toLowerCase(),
    certFile: pick('TLS_CERT_FILE', secrets.tls_cert_file) || null,
    keyFile: pick('TLS_KEY_FILE', secrets.tls_key_file) || null,
    // HTTP-01: Let's Encrypt проверяет домен, скачивая токен с 80 порта.
    // Сервер раздаёт файлы отсюда, поэтому certbot/win-acme можно запускать
    // в режиме webroot, не останавливая мессенджер.
    acmeWebroot: process.env.ACME_WEBROOT || require('path').join(CERT_DIR, 'acme-challenge'),
    // 443 — стандартный порт: без него в адресе останется «:3443», а часть
    // сетей и WebView блокируют нестандартные порты.
    publicPort: Number(pick('TLS_PORT', secrets.tls_port, 443)),
    // Редирект http→https включаем только когда боевой сертификат поднят:
    // на localhost и в локальной сети это сломало бы доступ по http.
    redirectHttp: String(pick('HTTPS_REDIRECT', secrets.https_redirect, '1')) !== '0',
  },
};
