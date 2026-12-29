const express = require('express');
const http = require('http');
const https = require('https');
const path = require('path');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const { WebSocketServer } = require('ws');
const cors = require('cors');
const multer = require('multer');
const { v4: uuidv4 } = require('uuid');
// require('../config') уже чинит TLS для шлюза (см. комментарий в config.js)
const config = require('./config');
const { ensureCert, lanAddresses } = require('./tools/cert');

const app = express();
const server = http.createServer(app);

// HTTPS поднимаем ВТОРЫМ портом, а не вместо HTTP: по http://localhost удобно
// отлаживать и гонять тесты, а камера/микрофон браузер отдаёт только в
// безопасном контексте — по адресу вида https://192.168.x.x:3443.
// HTTPS=0 выключает, HTTPS_PORT задаёт порт.
const HTTPS_ENABLED = String(process.env.HTTPS || '1') !== '0';
const HTTPS_PORT = Number(process.env.HTTPS_PORT || 3443);
let httpsServer = null;
let httpsCertInfo = null;

/* Боевой сертификат домена (Let's Encrypt). Если он есть — HTTPS поднимается на
   443 и в адресе не остаётся «:3443», а браузер не показывает «не защищено».
   Самоподписанный сертификат при этом остаётся для локальной сети. */
let publicTlsLoaded = false;

// Let's Encrypt HTTP-01: проверяющий сервер скачивает токен по http без
// авторизации. Раздаём до основной статики и SPA-роута, чтобы путь не перехватился.
const ACME_DIR = config.https.acmeWebroot;
try { fs.mkdirSync(ACME_DIR, { recursive: true }); } catch { /* папка может быть готова */ }
app.get('/.well-known/acme-challenge/:token', (req, res) => {
  const token = String(req.params.token || '').replace(/[^A-Za-z0-9_-]/g, '');
  const file = path.join(ACME_DIR, token);
  if (!token || !fs.existsSync(file)) return res.status(404).send('not found');
  res.type('text/plain').send(fs.readFileSync(file, 'utf8'));
});

// Как только поднят боевой сертификат, http-версия больше не нужна: редиректим
// всё, кроме ACME-проверок (иначе Let's Encrypt не сможет продлить сертификат).
// Стоит до статики и API — иначе главный экран отдаётся по http без редиректа.
app.use((req, res, next) => {
  if (!publicTlsLoaded || !config.https.redirectHttp) return next();
  if (req.path.startsWith('/.well-known/acme-challenge/')) return next();
  const proto = String(req.get('x-forwarded-proto') || '').split(',')[0].trim();
  const secure = req.secure || proto === 'https';
  if (secure) return next();
  const raw = String(req.get('host') || '');
  const host = raw.replace(/:\d+$/, '');
  // Сертификат выдан только для домена: редирект с IP или localhost привёл бы
  // к предупреждению браузера, поэтому такие обращения оставляем как есть.
  const isIp = /^\d+\.\d+\.\d+\.\d+$/.test(host) || host.includes(':');
  if (isIp || host === 'localhost') return next();
  const port = config.https.publicPort;
  return res.redirect(301, 'https://' + host + (port === 443 ? '' : ':' + port) + req.originalUrl);
});

// Сервер почти всегда стоит за прокси (Nginx, Render, Cloudflare-туннель, десктоп).
// Без trust proxy req.ip отдаёт адрес прокси, а req.secure всегда false —
// из-за этого OAuth-редирект и rate-limit по IP работают неверно.
app.set('trust proxy', 1);
app.use(cors());
app.use(express.json({ limit: '2mb' }));

// Абсолютный UPLOAD_DIR используется как есть, относительный — от папки проекта
const UPLOAD_DIR = path.isAbsolute(config.upload.dir) ? config.upload.dir : path.join(__dirname, config.upload.dir);
if (!fs.existsSync(UPLOAD_DIR)) fs.mkdirSync(UPLOAD_DIR, { recursive: true });

app.use('/uploads', express.static(UPLOAD_DIR, { maxAge: '30d' }));
app.use(express.static(path.join(__dirname, 'client', 'dist')));

/* ==================== ХРАНИЛИЩЕ ==================== */

const users = {};
const groups = {};            // g: — группы (бывают публичные и частные)
const channels = {};          // c: — каналы (публичные и частные)
/* Серверы: сообщество из нескольких каналов (аналог Discord-сервера).
   Каналы внутри сервера — обычные записи channels с полем server_id. */
const servers = {};
const chats = {};             // chat_key -> [message]
const pins = {};              // chat_key -> { message_id, by_id, at }
const chatSettings = {};      // chat_key -> { userId: { wallpaper, no_copy, muted, last_read_at } }
const stories = {};           // userId -> [story]
const invites = {};           // code -> { code, chat_key, creator_id, uses, created_at }
const chatEvents = {};        // chat_key -> [{ id, type, actor_id, text, at }]
/* Пропущенные звонки: userId -> [{ id, from_id, video, at, read }].
   Нужны, чтобы звонок офлайн-пользователю не терялся: как только он
  подключится, мы отдадим список и покажем в чате. */
const missedCalls = {};
const groupCalls = {};        // call_id -> { id, chat_key, host_id, video, members, started_at }
const sockets = new Map();    // userId -> Set<ws>
const sessions = new Map();   // token -> userId
const otpCodes = new Map();   // phone -> { code, expires, attempts }
const oauthStates = new Map();
const friends = {};           // userId -> [friendId] (двусторонне: у обоих есть запись)
const friendRequests = {};    // 'from:to' -> { from, to, at } — входящая заявка
/* Блокировки: userId -> { blocked: Set<userId> }. Заблокированный человек не может
   писать в личный чат с вами и звонить вам; вы его при этом не видите в списке —
   он просто не появляется у вас в справочнике как собеседник. */
const blocks = {};            // userId -> Set<userId>
/* Удалённые аккаунты: phone -> { phone, name, username, deleted_at }.
   Сам номер здесь не блокируется — под ним можно зарегистрироваться снова
   (в том числе как другой человек). Запись нужна, чтобы при входе по этому
   номеру честно сказать: «аккаунт удалён, создайте новый профиль», и
   подставить прежнее имя. */
const deletedPhones = {};

const STORY_TTL = 24 * 3600 * 1000;

/* Демо-наполнение (аккаунты u1–u5, группы, каналы, переписка, истории) нужно
   только для локальной разработки и интеграционных тестов. На публичном сайте
   оно превращается в дыру: номера демо-аккаунтов лежат в исходниках, и войти под
   ними смог бы любой. Поэтому по умолчанию база пустая, а демо включается явно:
   SEED_DEMO=1 node server.js */
const SEED_DEMO = String(process.env.SEED_DEMO || '0') === '1';

/* Список демо-аккаунтов вынесен наружу из блока SEED_DEMO: он нужен ещё и для
   того, чтобы вычистить этих «ботов» из рабочей базы (см. purgeDemoUsers ниже). */
const DEMO_ACCOUNTS = [
  { id: 'u1', name: 'Алексей', phone: '+79991234567', username: 'alexey', bio: 'Разработчик. Люблю код и кофе ☕' },
  { id: 'u2', name: 'Мария', phone: '+79992345678', username: 'masha', bio: 'Дизайнер. Рисую интерфейсы 🎨' },
  { id: 'u3', name: 'Дмитрий', phone: '+79993456789', username: 'dima', bio: 'Менеджер проектов' },
  { id: 'u4', name: 'Елена', phone: '+79994567890', username: 'elena', bio: 'Аналитик данных 📊' },
  { id: 'u5', name: 'Иван', phone: '+79995678901', username: 'ivan', bio: 'QA инженер. Ломать — не строить 🔧' },
];

if (SEED_DEMO) {

for (const a of DEMO_ACCOUNTS) {
  users[a.id] = {
    ...a,
    avatar: null,
    created_at: new Date().toISOString(),
    provider: 'phone',
    oauth: {},
    email: null,
    privacy: 'visible',   // visible | invisible
    dnd: false,
    last_seen: new Date(Date.now() - Math.random() * 3600 * 1000).toISOString(),
  };
}

groups.g1 = { id: 'g1', name: 'Команда MAXgram', handle: 'maxgram_team', description: 'Рабочая чаты команды', avatar: null, members: ['u1', 'u2', 'u3', 'u4', 'u5'], admins: ['u1'], owner: 'u1', is_public: true, created_at: daysAgoIso(30) };
groups.g2 = { id: 'g2', name: '🚀 Проекты', handle: null, description: '', avatar: null, members: ['u1', 'u2', 'u4'], admins: ['u1'], owner: 'u1', is_public: false, created_at: daysAgoIso(20) };

channels.c1 = { id: 'c1', name: 'Новости MAXgram', handle: 'maxgram_news', description: 'Анонсы, релизы и советы по мессенджеру', avatar: null, owner: 'u1', admins: ['u1', 'u2'], members: ['u1', 'u2', 'u3', 'u4', 'u5'], is_public: true, created_at: daysAgoIso(40) };
channels.c2 = { id: 'c2', name: 'Закрытый клуб', handle: null, description: 'Только для своих', avatar: null, owner: 'u2', admins: ['u2'], members: ['u1', 'u2', 'u4'], is_public: false, created_at: daysAgoIso(10) };

function daysAgoIso(d) {
  return new Date(Date.now() - d * 86400 * 1000).toISOString();
}

const hoursAgo = (h) => new Date(Date.now() - h * 3600 * 1000).toISOString();
const daysAgo = (d, hh) => new Date(Date.now() - d * 86400 * 1000 + hh * 3600 * 1000).toISOString();

function seed(key, list) {
  chats[key] = list.map(([sender_id, content, created_at, status]) => ({
    id: uuidv4(),
    chat_key: key,
    sender_id,
    content,
    kind: 'text',
    created_at,
    status: status || 'read',
    reply_to: null,
    forwarded_from: null,
    edited_at: null,
    views: null,
  }));
}

seed('p:u1,u2', [
  ['u2', 'Привет! Видел новый макет мессенджера?', daysAgo(1, -9)],
  ['u1', 'Да, выглядит отлично 🔥 Особенно тёмная тема', daysAgo(1, -8.8)],
  ['u2', 'Тогда вёрстаю список чатов, там ещё бейджи не готовы', daysAgo(1, -8.5)],
  ['u1', 'Ок, я подключу WebSocket, чтобы всё летало в реальном времени', daysAgo(1, -8.3)],
  ['u2', 'Договорились! Созвон в 18:00?', hoursAgo(3)],
  ['u1', 'Буду 👍', hoursAgo(2.8)],
]);
seed('p:u1,u3', [
  ['u3', 'Скинь, пожалуйста, доступ к репозиторию', daysAgo(2, -3)],
  ['u1', 'Готово, проверь почту', daysAgo(2, -2.7)],
  ['u3', 'Спасибо! 🙏', daysAgo(2, -2.5)],
]);
seed('p:u1,u4', [
  ['u4', 'Отчёт по метрикам готов, отправила на почту 📊', hoursAgo(6)],
  ['u4', 'И ещё: конверсия в онбординге выросла на 12%', hoursAgo(5.9)],
]);
seed('p:u1,u5', [['u5', 'Баг #1234 закрыт, можно катить 🚀', daysAgo(3, -1)]]);
seed('p:u2,u4', [
  ['u4', 'Марь, посмотри цвета для светлой темы', hoursAgo(9)],
  ['u2', 'Посмотрю после обеда', hoursAgo(8.5)],
]);
seed('g:g1', [
  ['u2', 'Всем привет! Напоминаю про релиз в пятницу 🎉', daysAgo(1, -5)],
  ['u3', 'У меня всё по срокам, готов', daysAgo(1, -4.6)],
  ['u4', 'Аналитика подключена, треким события', daysAgo(1, -4.4)],
  ['u5', 'Тест-план прогнал, критичных багов нет ✅', hoursAgo(7)],
  ['u1', 'Отлично, тогда катимся 💪', hoursAgo(6.5)],
]);
seed('g:g2', [
  ['u1', 'Новый спринт начинается, задачи в трекере', hoursAgo(20)],
  ['u2', 'Взяла вёрстку профиля', hoursAgo(19)],
]);
seed('c:c1', [
  ['u1', '🎉 Вышло обновление: звонки, видеокружки и геолокация', daysAgo(4, -6)],
  ['u1', '💡 Совет: закрепите важное сообщение — нажмите на него и выберите «Закрепить»', daysAgo(2, -4)],
  ['u2', '🎨 Новая палитра обоев для чата уже доступна в настройках', hoursAgo(11)],
]);
seed('c:c2', [
  ['u2', 'Закрытый канал: здесь только участники', hoursAgo(30)],
]);

// Закреплённое сообщение в канале — чтобы было видно механизм
pins['c:c1'] = { message_id: chats['c:c1'][2].id, by_id: 'u1', at: hoursAgo(11) };

// Демо-истории (живут 24 часа). Их несколько авторов: лента должна выглядеть
// так же, как в десктопном Telegram, где сразу видно несколько колец.
stories.u2 = [
  { id: uuidv4(), author_id: 'u2', kind: 'text', media: null, caption: 'Утро ☀️ Вёрстка списка чатов почти готова', created_at: hoursAgo(2), expires: Date.now() + 22 * 3600 * 1000, views: [] },
  { id: uuidv4(), author_id: 'u2', kind: 'text', media: null, caption: 'А ещё починила превью вложений 📎', created_at: hoursAgo(1), expires: Date.now() + 23 * 3600 * 1000, views: [] },
];
stories.u3 = [
  { id: uuidv4(), author_id: 'u3', kind: 'text', media: null, caption: 'Закрыл баг #1234 🎉', created_at: hoursAgo(3), expires: Date.now() + 21 * 3600 * 1000, views: [] },
];
stories.u4 = [
  { id: uuidv4(), author_id: 'u4', kind: 'text', media: null, caption: 'Кто хочет на созвон в 19:00? 🎧', created_at: hoursAgo(5), expires: Date.now() + 19 * 3600 * 1000, views: ['u1'] },
];
stories.u5 = [
  { id: uuidv4(), author_id: 'u5', kind: 'text', media: null, caption: 'Релиз в пятницу — держим кулаки 🚀', created_at: hoursAgo(6), expires: Date.now() + 18 * 3600 * 1000, views: [] },
];
stories.u1 = [
  { id: uuidv4(), author_id: 'u1', kind: 'text', media: null, caption: 'Собираем MAXgram: звонки, истории, каналы', created_at: hoursAgo(4), expires: Date.now() + 20 * 3600 * 1000, views: [] },
];

} // SEED_DEMO

/* ==================== СОХРАНЕНИЕ НА ДИСК ====================
   По умолчанию (веб-деплой) всё живёт в памяти — как раньше.
   Если задан DATA_FILE (десктоп-приложение передаёт его сам), состояние
   периодически пишется в JSON и восстанавливается на старте, иначе после
   закрытия программы переписка исчезала бы.
   Пишем по таймеру без отслеживания изменений: данные маленькие, а атомарная
   запись через tmp+rename безопасна на любом диске. */

const DATA_FILE = process.env.DATA_FILE ? path.resolve(process.env.DATA_FILE) : null;
const PERSIST_MS = Number(process.env.PERSIST_MS || 4000);

/* ---------- Режим сервера: частный или публичный ----------
   Частный: сервер слушает только локальную сеть и localhost, демо-вход с кодом на
   экране разрешён, регистрация без SMS-шлюза. Публичный: доступ из интернета,
   код на экране запрещён (иначе любой войдёт под чужим номером).
   По умолчанию берём значение из окружения (config.publicSite), переключённый
   в интерфейсе режим храним в DATA_FILE и восстанавливаем при старте. */
let serverModeSetting = config.publicSite ? 'public' : 'private';
// Признак публичности сайта: явный режим из интерфейса, иначе — эвристика из
// окружения (PUBLIC_URL, NODE_ENV), как было раньше.
const siteIsPublic = () =>
  serverModeSetting === 'public' || (serverModeSetting !== 'private' && !!config.publicSite);

const replaceAll = (target, src) => {
  for (const k of Object.keys(target)) delete target[k];
  Object.assign(target, src || {});
};

function persist() {
  if (!DATA_FILE) return;
  const snapshot = {
    version: 1,
    saved_at: new Date().toISOString(),
    users, groups, channels, servers, chats, pins, chatSettings, stories, invites, chatEvents,
    missedCalls,
    friends, friendRequests, deletedPhones,
    blocks: Object.fromEntries(Object.entries(blocks).map(([uid, set]) => [uid, Array.from(set)])),
    // Режим сервера («частный»/«публичный») переключается в интерфейсе, поэтому
    // он часть состояния, а не только переменная окружения.
    serverMode: serverModeSetting,
    sessions: Array.from(sessions.entries()),
  };
  const tmp = DATA_FILE + '.tmp';
  try {
    fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify(snapshot));
    fs.renameSync(tmp, DATA_FILE); // rename атомарен — файл не бывает полузаписанным
  } catch (e) {
    console.error('Не удалось сохранить данные: ' + e.message);
  }
}

if (DATA_FILE && fs.existsSync(DATA_FILE)) {
  try {
    const saved = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    replaceAll(users, saved.users);
    replaceAll(groups, saved.groups);
    replaceAll(channels, saved.channels);
    replaceAll(servers, saved.servers);
    replaceAll(chats, saved.chats);
    replaceAll(pins, saved.pins);
    replaceAll(chatSettings, saved.chatSettings);
    replaceAll(stories, saved.stories);
    replaceAll(invites, saved.invites);
    replaceAll(chatEvents, saved.chatEvents);
    replaceAll(missedCalls, saved.missedCalls);
    replaceAll(friends, saved.friends);
    replaceAll(friendRequests, saved.friendRequests);
    replaceAll(deletedPhones, saved.deletedPhones);
    for (const [uid, list] of Object.entries(saved.blocks || {})) blocks[uid] = new Set(list);
    if (saved.serverMode === 'public' || saved.serverMode === 'private') serverModeSetting = saved.serverMode;
    sessions.clear();
    for (const [token, uid] of saved.sessions || []) sessions.set(token, uid);
    // просроченные истории убираем сразу, иначе они остались бы «навсегда»
    const now = Date.now();
    for (const [uid, list] of Object.entries(stories)) {
      stories[uid] = (list || []).filter((s) => s.expires > now);
      if (!stories[uid].length) delete stories[uid];
    }
    console.log('Данные восстановлены из ' + DATA_FILE);
  } catch (e) {
    console.error('Файл данных повреждён (' + e.message + '), стартуем с демо-данными');
  }
}

if (DATA_FILE) {
  setInterval(persist, PERSIST_MS).unref();
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, persist);
  process.on('exit', persist);
}

/* ==================== ОЧИСТКА ДЕМО-АККАУНТОВ ====================
   Приложение раньше могло запускаться с SEED_DEMO=1 (так делают тесты), и
   аккаунты u1–u5 оседали в DATA_FILE. В рабочей базе они выглядели как живые
   люди: попадали в ленту и в список чатов. Если демо явно не запрошено,
   вычищаем их вместе с перепиской, историями и заявками в друзья. */
function purgeDemoUsers() {
  const demoIds = new Set(DEMO_ACCOUNTS.map((a) => a.id));
  const demoPhones = new Set(DEMO_ACCOUNTS.map((a) => a.phone));
  const gone = new Set();
  for (const [id, u] of Object.entries(users)) {
    if (demoIds.has(id) || demoPhones.has(u.phone)) gone.add(id);
  }
  if (!gone.size) return 0;

  for (const id of gone) {
    delete users[id];
    delete stories[id];
    delete friends[id];
  }
  for (const uid of Object.keys(friends)) friends[uid] = (friends[uid] || []).filter((x) => !gone.has(x));
  for (const key of Object.keys(friendRequests)) {
    const r = friendRequests[key];
    if (gone.has(r.from) || gone.has(r.to)) delete friendRequests[key];
  }
  // Личные чаты: убираем, если в ключе есть демо-участник или он писал сообщения.
  for (const key of Object.keys(chats)) {
    let hit = (chats[key] || []).some((m) => gone.has(m.sender_id));
    if (!hit && key.startsWith('p:')) hit = key.slice(2).split(',').some((id) => gone.has(id));
    if (hit) {
      delete chats[key];
      delete pins[key];
      delete chatSettings[key];
      delete chatEvents[key];
    }
  }
  for (const g of Object.values(groups)) {
    g.members = (g.members || []).filter((id) => !gone.has(id));
    g.admins = (g.admins || []).filter((id) => !gone.has(id));
  }
  for (const [gid, g] of Object.entries(groups)) if (!g.members.length) delete groups[gid];
  for (const c of Object.values(channels)) {
    c.members = (c.members || []).filter((id) => !gone.has(id));
    c.admins = (c.admins || []).filter((id) => !gone.has(id));
  }
  for (const [cid, c] of Object.entries(channels)) if (!c.members.length) delete channels[cid];
  return gone.size;
}

if (DATA_FILE && !SEED_DEMO) {
  const removed = purgeDemoUsers();
  if (removed) {
    console.log('Из рабочей базы удалены демо-аккаунты: ' + removed);
    persist(); // сразу, иначе «боты» вернутся, если закрыть программу до таймера
  }
}

/* ==================== ХЕЛПЕРЫ ==================== */

const pairKey = (a, b) => 'p:' + [a, b].sort().join(',');
const selfKey = (meId) => 's:' + meId;
const groupKey = (gid) => 'g:' + gid;
const channelKey = (cid) => 'c:' + cid;

function normalizePhone(raw) {
  if (typeof raw !== 'string') return null;
  let digits = raw.replace(/\D/g, '');
  if (!digits) return null;
  if (digits.length === 11 && digits[0] === '8') digits = '7' + digits.slice(1);
  if (digits.length === 10) digits = '7' + digits;
  if (digits.length < 10 || digits.length > 15) return null;
  return '+' + digits;
}

function formatPhone(p) {
  if (!p) return '';
  if (p.startsWith('+7') && p.length === 12) {
    return `+7 (${p.slice(2, 5)}) ${p.slice(5, 8)}-${p.slice(8, 10)}-${p.slice(10, 12)}`;
  }
  return p;
}

function normalizeHandle(raw) {
  const h = String(raw || '').trim().toLowerCase().replace(/^@/, '').replace(/[^a-z0-9_]/g, '');
  return h.length >= 4 ? h.slice(0, 32) : '';
}

function findUserByPhone(phone) {
  return Object.values(users).find((u) => u.phone === phone) || null;
}

function isOnline(userId) {
  const set = sockets.get(userId);
  return !!set && set.size > 0;
}

function send(userId, payload) {
  const set = sockets.get(userId);
  if (!set) return;
  const raw = JSON.stringify(payload);
  for (const ws of set) {
    if (ws.readyState === 1) {
      try { ws.send(raw); } catch { /* соединение закрыто */ }
    }
  }
}

function broadcastTo(ids, payload, except) {
  for (const id of ids) {
    if (id === except) continue;
    send(id, payload);
  }
}

function broadcast(payload, except) {
  for (const uid of sockets.keys()) {
    if (uid === except) continue;
    send(uid, payload);
  }
}

// Снимок пользователей маскируется по получателю: свой номер человек видит
// всегда, чужой (если тот скрыт) — нет. Один общий payload тут не подходит.
function broadcastUsers(except) {
  for (const uid of sockets.keys()) {
    if (uid === except) continue;
    send(uid, { type: 'users', users: usersSnapshot(uid) });
  }
}

/* ---------- Присутствие: в сети / только что / недавно / невидимка ---------- */

function presenceOf(u) {
  if (!u) return { online: false, text: '', exact: null };
  if (u.privacy === 'invisible') {
    return { online: false, text: 'статус скрыт', exact: null, hidden: true };
  }
  if (isOnline(u.id)) return { online: true, text: 'в сети', exact: new Date().toISOString() };

  const ts = u.last_seen ? Date.parse(u.last_seen) : 0;
  if (!ts) return { online: false, text: 'был(а) недавно', exact: null };
  const diff = Date.now() - ts;
  const d = new Date(ts);
  const time = d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });

  if (diff < 60 * 1000) return { online: false, text: 'был(а) в сети только что', exact: u.last_seen };
  if (diff < 20 * 60 * 1000) return { online: false, text: 'был(а) в сети недавно', exact: u.last_seen };
  if (diff < 60 * 60 * 1000) {
    return { online: false, text: `был(а) в сети ${Math.round(diff / 60000)} мин назад`, exact: u.last_seen };
  }
  const today = new Date().toDateString();
  const yest = new Date(Date.now() - 86400000).toDateString();
  if (d.toDateString() === today) return { online: false, text: `был(а) в сети сегодня в ${time}`, exact: u.last_seen };
  if (d.toDateString() === yest) return { online: false, text: `был(а) в сети вчера в ${time}`, exact: u.last_seen };
  if (diff < 7 * 86400000) {
    return { online: false, text: `был(а) в сети ${d.toLocaleDateString('ru-RU', { weekday: 'long' })} в ${time}`, exact: u.last_seen };
  }
  return { online: false, text: `был(а) в сети ${d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' })}`, exact: u.last_seen };
}

function normalizePrefix(v) {
  // Одна короткая метка перед именем: "★ Влад", "👑 Влад", "[VIP] Влад".
  // Убираем управляющие символы и переносы — метка должна быть в одну строку.
  const clean = String(v).replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 16);
  return clean;
}

// Имя вместе с префиксом. Отдаём готовым полем, чтобы клиентам не пришлось
// склеивать строки в каждом месте, где показывается имя.
function displayName(u) {
  if (!u) return '';
  return u.prefix ? `${u.prefix} ${u.name}` : u.name;
}

// hide_phone — личный тумблер владельца аккаунта. Владелец всегда видит свой
// номер (privateUser), остальным он приходит пустым: иначе скрытие обходилось бы
// простым разбором /api/users в консоли.
function publicUser(u, meId) {
  const presence = presenceOf(u);
  const own = !!meId && u.id === meId;
  const hidePhone = !!u.hide_phone && !own;
  return {
    id: u.id,
    name: u.name,
    prefix: u.prefix || '',
    display_name: displayName(u),
    phone: hidePhone ? '' : formatPhone(u.phone),
    phone_hidden: hidePhone,
    username: u.username,
    bio: u.bio,
    avatar: u.avatar,
    provider: u.provider,
    online: presence.online,
    presence: presence.text,
    last_seen: presence.exact,
    dnd: !!u.dnd,
    privacy: u.privacy,
    // Кнопка «Добавить в друзья» зависит от этого флага: без него интерфейс не
    // знает, показывать ли «+ в друзья» или уже «в друзьях».
    is_friend: !!meId && u.id !== meId && (friends[meId] || []).includes(u.id),
    // Заявки ищутся по двум конкретным ключам — O(1), без обхода всего реестра.
    request_in: !!meId && u.id !== meId && !!friendRequests[u.id + ':' + meId],
    request_out: !!meId && u.id !== meId && !!friendRequests[meId + ':' + u.id],
    // Состояние блокировки для зрителя: я заблокировал его, или он заблокировал меня.
    blocked_by_me: !!meId && blocksOf(meId).has(u.id),
    blocked_me: blocksMe(u.id, meId),
  };
}

function privateUser(u) {
  // Свой номер владелец видит всегда, даже если включил скрытие.
  return {
    ...publicUser(u, u.id),
    phone: formatPhone(u.phone),
    phone_hidden: !!u.hide_phone,
    hide_phone: !!u.hide_phone,
    phone_raw: u.phone,
    email: u.email || null,
  };
}

// Справочник для зрителя: те, кого я заблокировал, и те, кто заблокировал меня,
// не должны висеть в ленте как потенциальные собеседники.
function usersSnapshot(meId) {
  return Object.values(users)
    .filter((u) => u.id === meId || (!blocksMe(u.id, meId) && !isBlockedByMe(meId, u.id)))
    .map((u) => publicUser(u, meId));
}

/* ---------- Блокировка контактов ---------- */

const blocksOf = (userId) => (blocks[userId] || (blocks[userId] = new Set()));

// Заблокирован ли другой для меня (учитываем обе стороны: я мог заблокировать его,
// он мог заблокировать меня — в обоих случаях диалог мне писать нельзя).
function isBlockedBy(aId, bId) {
  if (!aId || !bId || aId === bId) return false;
  return blocksOf(aId).has(bId) || blocksOf(bId).has(aId);
}

function blocksMe(aId, meId) {
  return !!meId && blocksOf(aId).has(meId);
}

function isBlockedByMe(meId, otherId) {
  return !!meId && !!otherId && blocksOf(meId).has(otherId);
}

/* ---------- Настройки чата для пользователя ---------- */

function settingsOf(key, userId) {
  if (!chatSettings[key]) chatSettings[key] = {};
  if (!chatSettings[key][userId]) chatSettings[key][userId] = { wallpaper: null, no_copy: false, muted: false, last_read_at: null };
  return chatSettings[key][userId];
}

/* ---------- Реакции ----------
   Храним как { emoji: [userId] } прямо в сообщении. Клиенту отдаём
   агрегированный вид: сколько голосов и поставил ли я — иначе список
   пользователей раздувает ответы на длинных лентах. */
const REACTION_EMOJI = [
  '👍', '❤️', '🔥', '😂', '😮', '😢', '🙏', '👏',
  '🤔', '🤯', '😍', '😎', '🥰', '😭', '😡', '🥳',
  '🤝', '👀', '💯', '🎉', '👎', '😱', '🥺', '🤡',
];

function reactionsView(m, meId) {
  const raw = m.reactions || {};
  const out = [];
  for (const emoji of Object.keys(raw)) {
    const ids = raw[emoji] || [];
    if (!ids.length) continue;
    out.push({ emoji, count: ids.length, mine: !!meId && ids.includes(meId) });
  }
  // Порядок стабильный: по количеству, потом по списку доступных — чтобы
  // панель не прыгала при каждом голосе.
  out.sort((a, b) => b.count - a.count || REACTION_EMOJI.indexOf(a.emoji) - REACTION_EMOJI.indexOf(b.emoji));
  return out;
}

function publicMessage(m, meId, key) {
  if (!m) return m;
  const out = { ...m };
  delete out.viewed_by; // внутренний список зрителей, клиенту показываем только счётчик
  out.reactions = reactionsView(m, meId);
  // Опрос тоже отдаём в «зрительском» виде: имена голосовавших для анонимного
  // опроса не нужны, а для обычного — только список без служебных полей.
  if (m.poll) out.poll = pollView(m, meId);
  if (key && key.startsWith('c:')) {
    const s = settingsOf(key, meId || 'anon');
    const readAt = s.last_read_at;
    out.read = !readAt || Date.parse(m.created_at) <= Date.parse(readAt);
  }
  return out;
}

function pollView(m, meId) {
  const p = m.poll;
  if (!p) return null;
  const options = (p.options || []).map((o) => {
    const votes = o.votes || [];
    return {
      id: o.id,
      text: o.text,
      count: votes.length,
      mine: !!meId && votes.includes(meId),
      // Для неанонимных опросов можно показать, кто голосовал.
      voters: p.anonymous ? undefined : votes.map((id) => users[id]?.name || 'Участник'),
    };
  });
  const total = options.reduce((sum, o) => sum + o.count, 0);
  return {
    question: p.question,
    anonymous: !!p.anonymous,
    multiple: !!p.multiple,
    options,
    total,
  };
}

/* ---------- Права доступа ---------- */

function membersOf(key) {
  if (key.startsWith('g:')) return (groups[key.slice(2)] || {}).members || [];
  if (key.startsWith('c:')) return (channels[key.slice(2)] || {}).members || [];
  if (key.startsWith('s:')) return [key.slice(2)];
  if (key.startsWith('p:')) return key.slice(2).split(',');
  return [];
}

function recipientsOf(key, excludeId) {
  return membersOf(key).filter((id) => id !== excludeId);
}

function isAdmin(userId, key) {
  if (key.startsWith('g:')) {
    const g = groups[key.slice(2)];
    return !!g && (g.owner === userId || (g.admins || []).includes(userId));
  }
  if (key.startsWith('c:')) {
    const c = channels[key.slice(2)];
    return !!c && (c.owner === userId || (c.admins || []).includes(userId));
  }
  return false;
}

// Право работать с чатом: только его участники (или владелец избранного).
// Публичный канал можно читать без подписки.
function canAccess(userId, key, { write = false } = {}) {
  if (typeof key !== 'string') return false;
  if (key.startsWith('s:')) return key.slice(2) === userId;
  if (key.startsWith('g:')) {
    const g = groups[key.slice(2)];
    return !!g && g.members.includes(userId);
  }
  if (key.startsWith('c:')) {
    const c = channels[key.slice(2)];
    if (!c) return false;
    const member = c.members.includes(userId);
    if (write) return member;
    return member || c.is_public;
  }
  if (key.startsWith('p:')) {
    const ids = key.slice(2).split(',');
    return ids.length === 2 && ids.includes(userId) && ids.every((i) => users[i]);
  }
  return false;
}

// Публиковать в канал могут только владелец и админы
function canPost(userId, key) {
  if (key.startsWith('c:')) return isAdmin(userId, key);
  return canAccess(userId, key, { write: true });
}

/* ---------- Превью и сводка чата ---------- */

const PREVIEW = {
  photo: '📷 Фото',
  video: '🎬 Видео',
  file: '📎 Файл',
  audio: '🎵 Аудио',
  voice: '🎤 Голосовое',
  circle: '⭕ Видеокружок',
  location: '📍 Геолокация',
  contact: '👤 Контакт',
  event: '📅 Мероприятие',
  call: '📞 Звонок',
  poll: '📊 Опрос',
  article: '📝 Статья',
};

function previewText(m) {
  if (!m) return '';
  if (m.kind === 'text' || !m.kind) return m.content;
  if (m.kind === 'file') return PREVIEW.file + (m.media?.name ? ' ' + m.media.name : '');
  if (m.kind === 'event') return PREVIEW.event + ' ' + (m.event?.title || '');
  if (m.kind === 'contact') return PREVIEW.contact + ' ' + (m.contact?.name || '');
  if (m.kind === 'call') return m.content || PREVIEW.call;
  if (m.kind === 'poll') return (PREVIEW.poll + ' ' + (m.poll?.question || '')).trim();
  if (m.kind === 'article') return (PREVIEW.article + ' ' + (m.article?.title || '')).trim();
  return PREVIEW[m.kind] || m.content || '';
}

function memberPreview(ids, admins) {
  return ids.slice(0, 12).map((id) => {
    const u = users[id];
    return u ? { id: u.id, name: u.name, avatar: u.avatar, online: isOnline(u.id), admin: !!admins && admins.includes(id) } : null;
  }).filter(Boolean);
}

function unreadCount(key, meId, list) {
  if (key.startsWith('c:')) {
    const s = settingsOf(key, meId);
    const readAt = s.last_read_at ? Date.parse(s.last_read_at) : 0;
    return list.filter((m) => m.sender_id !== meId && Date.parse(m.created_at) > readAt).length;
  }
  return list.filter((m) => m.sender_id !== meId && m.status !== 'read').length;
}

function groupPrefix(senderId, meId) {
  if (senderId === meId) return 'Вы: ';
  const s = users[senderId];
  return s ? s.name.split(' ')[0] + ': ' : '';
}

function chatSummary(key, meId) {
  const list = chats[key] || [];
  const unread = unreadCount(key, meId, list);
  const last = list[list.length - 1] || null;
  const prefix = last ? (last.sender_id === meId ? 'Вы: ' : key.startsWith('c:') ? '' : groupPrefix(last.sender_id, meId)) : '';
  const settings = settingsOf(key, meId);
  const pin = pins[key] ? publicMessage(findMessage(key, pins[key].message_id), meId, key) : null;

  if (key.startsWith('s:')) {
    return {
      key,
      me_id: meId,
      is_self: true,
      is_group: false,
      is_channel: false,
      user: { id: 'self:' + meId, name: 'Избранное', is_self: true, is_group: false, avatar: null, phone: '', bio: 'Сохранённые сообщения', online: false, presence: '' },
      last_message: publicMessage(last, meId, key),
      preview_prefix: last ? (last.kind === 'text' ? 'Вы: ' : '') : '',
      unread: 0,
      pin,
      settings,
    };
  }

  if (key.startsWith('g:')) {
    const g = groups[key.slice(2)];
    if (!g || !g.members.includes(meId)) return null;
    return {
      key,
      me_id: meId,
      is_group: true,
      is_channel: false,
      is_public: !!g.is_public,
      handle: g.handle,
      can_post: true,
      is_admin: isAdmin(meId, key),
      is_owner: g.owner === meId,
      user: {
        id: g.id,
        name: g.name,
        is_group: true,
        phone: `${g.members.length} участников`,
        username: g.handle,
        bio: g.description || 'Групповой чат',
        members: g.members,
        members_preview: memberPreview(g.members, g.admins),
        admins: g.admins || [],
        owner: g.owner,
        avatar: g.avatar || null,
        online: false,
        presence: '',
        is_public: !!g.is_public,
      },
      last_message: publicMessage(last, meId, key),
      preview_prefix: last ? groupPrefix(last.sender_id, meId) : '',
      unread,
      pin,
      settings,
    };
  }

  if (key.startsWith('c:')) {
    const c = channels[key.slice(2)];
    if (!c) return null;
    const member = c.members.includes(meId);
    return {
      key,
      me_id: meId,
      is_group: false,
      is_channel: true,
      is_public: !!c.is_public,
      handle: c.handle,
      subscribed: member,
      can_post: isAdmin(meId, key),
      is_admin: isAdmin(meId, key),
      is_owner: c.owner === meId,
      user: {
        id: c.id,
        name: c.name,
        is_channel: true,
        phone: `${c.members.length} подписчиков`,
        username: c.handle,
        bio: c.description,
        members: c.members,
        members_preview: memberPreview(c.members, c.admins),
        admins: c.admins || [],
        owner: c.owner,
        avatar: c.avatar,
        online: false,
        presence: '',
        is_public: !!c.is_public,
      },
      last_message: publicMessage(last, meId, key),
      preview_prefix: '',
      unread: member ? unread : 0,
      pin,
      settings,
    };
  }

  const otherId = key.slice(2).split(',').find((id) => id !== meId);
  const other = users[otherId];
  if (!other) return null;
  return {
    key,
    me_id: meId,
    is_group: false,
    is_channel: false,
    can_post: true,
    user: publicUser(other, meId),
    last_message: publicMessage(last, meId, key),
    preview_prefix: prefix,
    unread,
    pin,
    settings,
  };
}

function findMessage(key, id) {
  return (chats[key] || []).find((m) => m.id === id) || null;
}

function chatKeysFor(meId) {
  const keys = new Set([selfKey(meId)]);
  for (const key of Object.keys(chats)) {
    if (key.startsWith('g:') || key.startsWith('c:') || key.startsWith('p:')) {
      if (membersOf(key).includes(meId)) keys.add(key);
    }
  }
  // Личные диалоги берём только из реально существующих переписок. Раньше сюда
  // добавлялся каждый пользователь базы — из-за этого новенький человек видел у
  // себя в списке чатов все демо-аккаунты, хотя ни с кем не говорил.
  // Диалог появляется сам: отправка сообщения создаёт chats['p:…'].
  for (const cid of Object.keys(channels)) {
    const c = channels[cid];
    if (c.is_public) keys.add(channelKey(cid));
  }
  return keys;
}

/* ---------- Авторизация ---------- */

function auth(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : req.query.token;
  const userId = token && sessions.get(token);
  if (!userId || !users[userId]) {
    res.status(401).json({ error: 'Требуется вход по номеру телефона' });
    return null;
  }
  req.userId = userId;
  req.user = users[userId];
  req.token = token;
  return next();
}

/* ==================== ЗАГРУЗКА ФАЙЛОВ ==================== */

const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    const dir = path.join(UPLOAD_DIR, req.userId || 'anon');
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    cb(null, dir);
  },
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname).slice(0, 12).replace(/[^\w.]/g, '');
    cb(null, Date.now() + '-' + crypto.randomBytes(6).toString('hex') + ext);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: config.upload.maxSizeMb * 1024 * 1024 },
});

app.post('/api/upload', auth, upload.array('files', 10), (req, res) => {
  const files = (req.files || []).map((f) => ({
    url: `/uploads/${req.userId}/${f.filename}`,
    name: Buffer.from(f.originalname, 'latin1').toString('utf8'),
    mime: f.mimetype,
    size: f.size,
  }));
  if (!files.length) return res.status(400).json({ error: 'Файлы не получены' });
  res.json({ files });
});

/* ==================== АУТЕНТИФИКАЦИЯ ПО ТЕЛЕФОНУ ==================== */

const CODE_TTL = 5 * 60 * 1000;

function generateCode() {
  // 5 цифр, как в Telegram
  return String(crypto.randomInt(10000, 99999));
}

/* ---- Реальная доставка SMS ----
   Каждый шлюз отвечает одинаковым объектом { ok, error?, balance? },
   чтобы вызывающий код не зависел от конкретного провайдера. */

const SMS_TEXT = (code) => `Код подтверждения MAXgram: ${code}. Не передавайте его никому.`;

// POST form-urlencoded с разбором ошибок провайдера
async function postUrlForm(url, fields, headers = {}) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...headers },
    body: new URLSearchParams(fields).toString(),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* не JSON — вернём текст */ }
  return { status: res.status, json, text };
}

// SMS.RU: статус «OK» приходит даже при HTTP 200 с ошибкой внутри — смотрим status_code
async function sendViaSmsRu(phone, code) {
  const { api_id, api_key, from } = config.sms.smsru;
  const fields = {
    api_id,
    to: phone.replace('+', ''),
    msg: SMS_TEXT(code),
    json: '1',
  };
  if (api_key) fields.api_key = api_key;   // кабинет выдаёт и id, и ключ — передаём оба
  if (from) fields.from = from;

  const { status, json, text } = await postUrlForm('https://sms.ru/sms/send', fields);
  if (!json) return { ok: false, error: `sms.ru ответил HTTP ${status}: ${text.slice(0, 120)}` };
  if (json.status !== 'OK') {
    return { ok: false, error: `sms.ru: ${json.status_text || 'код ' + json.status_code} (код ${json.status_code})`, balance: json.balance };
  }
  const perPhone = Object.values(json.sms || {})[0] || {};
  if (perPhone.status !== 'OK') {
    return { ok: false, error: `sms.ru: ${perPhone.status_text || 'код ' + perPhone.status_code}`, balance: json.balance };
  }
  return { ok: true, balance: json.balance };
}

// SMS Aero: авторизация по email + apiSign, успешный ответ — success: true
async function sendViaSmsAero(phone, code) {
  const { email, api_key, from } = config.sms.smsaero;
  const { status, json, text } = await postUrlForm('https://gate.smsaero.ru/v2/sms/send', {
    email,
    apiSign: api_key,
    number: phone.replace('+', ''),
    text: SMS_TEXT(code),
    from,
  });
  if (!json) return { ok: false, error: `smsaero ответил HTTP ${status}: ${text.slice(0, 120)}` };
  if (!json.success) return { ok: false, error: `SMS Aero: ${json.message || 'код ' + json.statusCode}` };
  return { ok: true };
}

/* ---- Собственный SMS-шлюз на телефоне с SIM (SMS_PROVIDER=http) ----
   Приложение-шлюз на Android поднимает HTTP-сервер в локальной сети; мы присылаем
   на него номер и текст, а он отправляет SMS своей SIM. Названия полей, метод и
   формат настраиваются в config (SMS_HTTP_*), потому что у разных приложений они
   разные. Адрес задаёт администратор в secrets.js — пользователь вводит только номер. */
async function sendViaHttp(phone, code) {
  const g = config.sms.http;
  const fields = { [g.phone_field]: phone, [g.text_field]: SMS_TEXT(code) };
  if (g.from) fields.from = g.from;
  if (g.extra) {
    try { Object.assign(fields, JSON.parse(g.extra)); }
    catch { return { ok: false, error: 'SMS_HTTP_EXTRA — не корректный JSON' }; }
  }

  const headers = {};
  if (g.token) headers.Authorization = 'Bearer ' + g.token;

  let url = g.url;
  let body;
  if (g.method === 'GET') {
    url += (url.includes('?') ? '&' : '?') + new URLSearchParams(fields).toString();
  } else if (g.format === 'json') {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(fields);
  } else {
    headers['Content-Type'] = 'application/x-www-form-urlencoded';
    body = new URLSearchParams(fields).toString();
  }

  const res = await fetch(url, { method: g.method, headers, body });
  const text = await res.text();
  if (!res.ok) return { ok: false, error: `шлюз ответил HTTP ${res.status}: ${text.slice(0, 120)}` };
  // Некоторые шлюзы всегда отвечают 200 и пишут результат текстом
  if (g.expect && !text.includes(g.expect)) {
    return { ok: false, error: `в ответе шлюза нет «${g.expect}»: ${text.slice(0, 120)}` };
  }
  return { ok: true };
}

/* ---- SMS Gateway for Android (sms-gateway.app) ----
   Приложение на телефоне с SIM держит постоянный канал с облаком шлюза, поэтому
   телефон не обязан быть доступен из интернета: сервер пишет в API, облако ставит
   задачу в очередь, телефон забирает её при следующем опросе (~10 с) и отправляет SMS.
   Авторизация: Bearer-ключ из дашборда (Settings / API) либо JWT из логина/пароля
   для self-hosted сервера. */
let smsgateToken = { value: '', expiresAt: 0 };

async function smsgateAuthHeader() {
  const g = config.sms.smsgate;
  if (g.key) return 'Bearer ' + g.key;

  // Self-hosted: меняем логин/пароль на короткоживущий JWT и переиспользуем до истечения
  if (smsgateToken.value && smsgateToken.expiresAt - Date.now() > 60 * 1000) {
    return 'Bearer ' + smsgateToken.value;
  }
  const basic = Buffer.from(`${g.username}:${g.password}`).toString('base64');
  const res = await fetch(`${g.base_url}/auth/token`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Basic ' + basic,
    },
    body: JSON.stringify({ ttl: 3600, scopes: ['messages:send'] }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) {
    throw new Error('не удалось получить токен: ' + (data.error || data.message || 'HTTP ' + res.status));
  }
  smsgateToken = {
    value: data.access_token,
    expiresAt: data.expires_at ? Date.parse(data.expires_at) : Date.now() + 3600 * 1000,
  };
  return 'Bearer ' + smsgateToken.value;
}

/* Формат тела зависит от типа эндпоинта: облако из дашборда (…/api/v1) принимает
   плоский {"to","text"}, self-hosted сервер (…/3rdparty/v1) — вложенный
   {"phoneNumbers":[…],"textMessage":{…}}. Отправим не тот — 400 missing_parameter. */
function smsgatePayload(g, phone, text) {
  const selfHosted = /\/3rdparty\//.test(g.base_url);
  if (selfHosted) {
    const payload = { phoneNumbers: [phone], textMessage: { text } };
    if (g.device_id) payload.deviceId = g.device_id;
    return payload;
  }
  const payload = { to: phone, text };
  if (g.device_id) payload.deviceId = g.device_id;
  return payload;
}

async function sendViaSmsgate(phone, code) {
  const g = config.sms.smsgate;
  const payload = smsgatePayload(g, phone, SMS_TEXT(code));

  const res = await fetch(`${g.base_url}/messages`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: await smsgateAuthHeader() },
    body: JSON.stringify(payload),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* не JSON */ }

  // Успех — 2xx и идентификатор сообщения; у 4xx читаем описание ошибки.
  // Облако отдаёт error объектом {"error":{"message":…}}, self-hosted — строкой.
  if (!res.ok) {
    const err = json && json.error;
    const why = err && (typeof err === 'string' ? err : err.message || err.code)
      || json && (json.message || json.detail);
    return { ok: false, error: `sms-gateway: ${why || 'HTTP ' + res.status}` };
  }
  if (!json) return { ok: false, error: `sms-gateway ответил не JSON: ${text.slice(0, 120)}` };
  // Идентификатор лежит по-разному: self-hosted — {id}, облако — {accepted, messages:[{id}]}
  if (json.id) return { ok: true };
  const first = Array.isArray(json.messages) && json.messages[0];
  if (first && (first.id || first.status)) return { ok: true };
  if (json.accepted >= 1) return { ok: true };
  return { ok: false, error: 'sms-gateway: 2xx без идентификатора сообщения' };
}

/* TextBee принимает отправку только на адрес конкретного устройства
   (/gateway/devices/<id>/send-sms), а id выдаёт облако. Держим его в кэше:
   список устройств запрашивается один раз, а не перед каждым кодом. */
let textbeeDevice = { id: '', fetchedAt: 0 };

async function textbeeDeviceId(g) {
  if (g.device_id) return g.device_id;
  // 10 минут — столько же, на сколько переживаем перезапуск телефона; дальше берём заново
  if (textbeeDevice.id && Date.now() - textbeeDevice.fetchedAt < 10 * 60 * 1000) return textbeeDevice.id;

  const res = await fetch(`${g.base_url}/gateway/devices`, {
    headers: { 'x-api-key': g.api_key, Accept: 'application/json' },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error('textbee: не удалось получить список устройств (HTTP ' + res.status + ')');
  }
  const list = Array.isArray(data.data) ? data.data : [];
  if (!list.length) {
    throw new Error('textbee: к аккаунту не привязано устройство — установите приложение на телефон с SIM и отсканируйте QR из панели');
  }
  // Поля isOnline у облака нет; есть enabled и isDefault — по ним и выбираем,
  // а устройство по умолчанию предпочтительно: именно оно получает очередь первым.
  const dev = list.find((d) => d.enabled !== false && d.isDefault)
    || list.find((d) => d.enabled !== false)
    || list[0];
  const id = dev._id || dev.id;
  if (!id) throw new Error('textbee: устройство без идентификатора');
  textbeeDevice = { id: String(id), fetchedAt: Date.now() };
  return textbeeDevice.id;
}

async function sendViaTextbee(phone, code) {
  const g = config.sms.textbee;
  const deviceId = await textbeeDeviceId(g);

  const res = await fetch(`${g.base_url}/gateway/devices/${encodeURIComponent(deviceId)}/send-sms`, {
    method: 'POST',
    headers: { 'x-api-key': g.api_key, 'Content-Type': 'application/json' },
    body: JSON.stringify({ recipients: [phone], message: SMS_TEXT(code) }),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* TextBee иногда отвечает простым текстом */ }

  if (!res.ok) {
    const why = json && (json.message || json.error) || text.slice(0, 120);
    // 404 обычно значит, что id устройства устарел (телефон отвязали) — сбрасываем кэш
    if (res.status === 404) textbeeDevice = { id: '', fetchedAt: 0 };
    return { ok: false, error: `textbee: ${why || 'HTTP ' + res.status}` };
  }
  // Успех TextBee отвечает и JSON, и голой фразой «Successfully sent…», поэтому
  // 2xx уже считается доставкой в очередь телефона.
  return { ok: true };
}

async function sendViaTwilio(phone, code) {
  const { accountSid, authToken, from, serviceSid } = config.sms.twilio;
  const basic = Buffer.from(`${accountSid}:${authToken}`).toString('base64');
  const body = { To: phone, Body: SMS_TEXT(code) };
  if (serviceSid) body.MessagingServiceSid = serviceSid; else body.From = from;

  const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${accountSid}/Messages.json`, {
    method: 'POST',
    headers: { Authorization: 'Basic ' + basic, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(body).toString(),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return { ok: false, error: `Twilio: ${data.message || 'HTTP ' + res.status}` };
  return { ok: true };
}

// Есть ли у выбранного провайдера ключи и полна ли конфигурация
function smsGateway() {
  const { provider, http, smsgate, textbee, smsru, smsaero, twilio } = config.sms;
  if (provider === 'http') {
    return { name: 'свой HTTP-шлюз', ready: !!http.url, missing: http.url ? [] : ['SMS_HTTP_URL'] };
  }
  if (provider === 'smsgate') {
    const missing = [];
    if (!smsgate.key && !(smsgate.username && smsgate.password)) missing.push('SMS_GATE_KEY');
    return { name: 'SMS Gateway (Android)', ready: missing.length === 0, missing };
  }
  if (provider === 'textbee') {
    return { name: 'TextBee (Android)', ready: !!textbee.api_key, missing: textbee.api_key ? [] : ['TEXTBEE_API_KEY'] };
  }
  if (provider === 'smsru') {
    return { name: 'sms.ru', ready: !!smsru.api_id, missing: smsru.api_id ? [] : ['SMSRU_API_ID'] };
  }
  if (provider === 'smsaero') {
    const missing = [];
    if (!smsaero.email) missing.push('SMSAERO_EMAIL');
    if (!smsaero.api_key) missing.push('SMSAERO_API_KEY');
    return { name: 'SMS Aero', ready: missing.length === 0, missing };
  }
  if (provider === 'twilio') {
    const missing = [];
    if (!twilio.accountSid) missing.push('TWILIO_ACCOUNT_SID');
    if (!twilio.authToken) missing.push('TWILIO_AUTH_TOKEN');
    if (!twilio.from && !twilio.serviceSid) missing.push('TWILIO_FROM');
    return { name: 'Twilio', ready: missing.length === 0, missing };
  }
  return { name: 'demo', ready: true, missing: [] };
}

async function deliverSms(phone, code) {
  const { provider } = config.sms;
  const gw = smsGateway();
  if (provider === 'demo' || !gw.ready) return { ok: true, demo: true };

  try {
    if (provider === 'http') return await sendViaHttp(phone, code);
    if (provider === 'smsgate') return await sendViaSmsgate(phone, code);
    if (provider === 'textbee') return await sendViaTextbee(phone, code);
    if (provider === 'smsru') return await sendViaSmsRu(phone, code);
    if (provider === 'smsaero') return await sendViaSmsAero(phone, code);
    if (provider === 'twilio') return await sendViaTwilio(phone, code);
  } catch (e) {
    return { ok: false, error: e.message };
  }
  return { ok: false, error: 'Неизвестный SMS-провайдер: ' + provider };
}

/* ---- Ограничение выдачи кодов ----
   Реальная SMS стоит денег, а запрос кода открыт всем. Без лимитов бот за вечер
   обнуляет баланс шлюза, поэтому считаем обращения к окну в один час.
   В демо-режиме SMS никуда не уходит и денег не стоит — лимиты отключены,
   иначе они мешали бы и разработке, и интеграционным тестам. */

const HOUR = 3600 * 1000;
const hitsByPhone = new Map();
const hitsByIp = new Map();

function allowSend(bucket, key, limit) {
  if (config.sms.provider === 'demo' || !key || limit <= 0) return true;
  const now = Date.now();
  const list = (bucket.get(key) || []).filter((t) => now - t < HOUR);
  if (list.length >= limit) {
    bucket.set(key, list);
    return false;
  }
  list.push(now);
  bucket.set(key, list);
  return true;
}

app.post('/api/auth/send-code', async (req, res) => {
  const phone = normalizePhone(req.body.phone);
  if (!phone) return res.status(400).json({ error: 'Введите номер в формате +7 999 123-45-67' });

  const gw = smsGateway();
  if (config.sms.provider !== 'demo' && !gw.ready) {
    return res.status(503).json({
      error: `SMS через ${gw.name} не настроены: не хватает ${gw.missing.join(', ')}. Задайте их в messenger/secrets.js или переменными окружения (подробности: npm run doctor)`,
    });
  }

  // Демо-вход на публичном сайте — это вход под чужим номером: код видит любой,
  // кто запросил его для этого номера. Поэтому там он закрыт, а не «просто
  // неудобен»: без реального SMS-шлюза сайт честно отказывает.
  if (config.sms.provider === 'demo' && siteIsPublic() && !config.allowDemoLogin) {
    return res.status(503).json({
      error: 'Вход по SMS на этом сайте не настроен. Администратору: включите реальный SMS-шлюз '
        + '(SMS_PROVIDER=smsgate|smsru|smsaero|twilio) либо Google-вход (GOOGLE_CLIENT_ID/SECRET).',
      sms_setup_required: true,
    });
  }

  const ip = req.ip || req.socket.remoteAddress || '';
  if (!allowSend(hitsByPhone, phone, config.rateLimit.perPhoneHour)) {
    return res.status(429).json({ error: 'Вы уже запрашивали коды несколько раз. Попробуйте через час.' });
  }
  if (!allowSend(hitsByIp, ip, config.rateLimit.perIpHour)) {
    return res.status(429).json({ error: 'Слишком много запросов кодов с этого адреса. Повторите позже.' });
  }

  const code = generateCode();
  otpCodes.set(phone, { code, expires: Date.now() + CODE_TTL, attempts: 0 });

  const result = await deliverSms(phone, code);
  if (!result.ok && !result.demo) {
    otpCodes.delete(phone);
    console.error(`SMS на ${phone} не отправлены: ${result.error}`);
    return res.status(502).json({ error: 'Не удалось отправить SMS. ' + (result.error || '') });
  }

  // Баланс шлюза виден в логах: удобно заметить, что деньги кончились
  if (result.balance !== undefined) console.log(`SMS отправлена на ${phone}, баланс шлюза: ${result.balance}`);

  // В демо-режиме код возвращается клиенту и показывается на экране.
  // При реальном шлюзе он никогда не уходит в ответ.
  res.json({
    ok: true,
    phone,
    sent: result.ok,
    demo: !!result.demo,
    demo_code: result.demo ? code : undefined,
    ttl_sec: CODE_TTL / 1000,
  });
});

app.post('/api/auth/verify', (req, res) => {
  const phone = normalizePhone(req.body.phone);
  const code = String(req.body.code || '').trim();
  if (!phone || !code) return res.status(400).json({ error: 'Нужны номер и код' });

  const entry = otpCodes.get(phone);
  if (!entry) return res.status(400).json({ error: 'Сначала запросите код' });
  if (entry.expires < Date.now()) {
    otpCodes.delete(phone);
    return res.status(400).json({ error: 'Код истёк, запросите новый' });
  }
  if (entry.attempts >= 5) {
    otpCodes.delete(phone);
    return res.status(429).json({ error: 'Слишком много попыток, запросите новый код' });
  }
  if (entry.code !== code) {
    entry.attempts++;
    return res.status(400).json({ error: `Неверный код (осталось попыток: ${5 - entry.attempts})` });
  }

  otpCodes.delete(phone);
  const existing = findUserByPhone(phone);
  if (existing) return res.json(issueSession(existing));

  // Новый номер — просим создать профиль. Если этот номер раньше был удалён,
  // сообщаем об этом: вход под старым аккаунтом невозможен, но номер свободен.
  const wasDeleted = deletedPhones[phone];
  if (wasDeleted) {
    return res.json({
      needs_profile: true,
      phone,
      deleted_account: true,
      deleted_at: wasDeleted.deleted_at || null,
      suggested_name: wasDeleted.name || undefined,
      suggested_username: wasDeleted.username || undefined,
    });
  }
  res.json({ needs_profile: true, phone });
});

app.post('/api/auth/register', (req, res) => {
  const phone = normalizePhone(req.body.phone);
  if (!phone) return res.status(400).json({ error: 'Некорректный номер' });
  if (findUserByPhone(phone)) return res.status(409).json({ error: 'Номер уже зарегистрирован' });

  const name = String(req.body.name || '').trim().slice(0, 40);
  if (!name) return res.status(400).json({ error: 'Укажите имя профиля' });

  const id = 'u' + crypto.randomBytes(4).toString('hex');
  let username = normalizeHandle(req.body.username) || 'user' + id.slice(1, 7);
  while (Object.values(users).some((u) => u.username === username)) username += 'x';

  users[id] = {
    id,
    name,
    phone,
    username,
    bio: String(req.body.bio || '').slice(0, 140),
    avatar: req.body.avatar || null,
    created_at: new Date().toISOString(),
    provider: 'phone',
    oauth: {},
    email: null,
    privacy: 'visible',
    hide_phone: false,
    dnd: false,
    last_seen: new Date().toISOString(),
  };

  // Личное «Избранное» для каждого нового аккаунта
  chats[selfKey(id)] = [];

  broadcastUsers();
  res.json(issueSession(users[id]));
});

function issueSession(user) {
  const token = crypto.randomBytes(24).toString('hex');
  sessions.set(token, user.id);
  // Сохраняем сразу: если процесс умрёт через секунду, вход не придётся проходить заново.
  persist();
  return { token, user: privateUser(user) };
}

app.get('/api/me', auth, (req, res) => {
  res.json({ user: privateUser(req.user) });
});

app.post('/api/auth/logout', auth, (req, res) => {
  req.user.last_seen = new Date().toISOString();
  sessions.delete(req.token);
  res.json({ ok: true });
});

/* Полное удаление аккаунта. Пользователь исчезает из справочника, его сессии
   закрываются, личные диалоги и истории удаляются, а из групп/каналов он
   выходит (опустевшие сообщества тоже убираются). Загруженные им файлы чистим. */
app.delete('/api/me', auth, (req, res) => {
  const meId = req.userId;
  for (const [t, uid] of Array.from(sessions.entries())) if (uid === meId) sessions.delete(t);
  delete friends[meId];
  for (const uid of Object.keys(friends)) friends[uid] = (friends[uid] || []).filter((x) => x !== meId);
  for (const k of Object.keys(friendRequests)) {
    const r = friendRequests[k];
    if (r.from === meId || r.to === meId) delete friendRequests[k];
  }
  delete stories[meId];
  // Личное «Избранное» тоже уходит вместе с аккаунтом.
  delete chats[selfKey(meId)];
  delete pins[selfKey(meId)];
  delete chatSettings[selfKey(meId)];
  delete chatEvents[selfKey(meId)];
  for (const key of Object.keys(chats)) {
    if (key.startsWith('p:') && key.slice(2).split(',').includes(meId)) {
      delete chats[key];
      delete pins[key];
      delete chatSettings[key];
      delete chatEvents[key];
    }
  }
  for (const g of Object.values(groups)) {
    g.members = (g.members || []).filter((id) => id !== meId);
    g.admins = (g.admins || []).filter((id) => id !== meId);
  }
  for (const [gid, g] of Object.entries(groups)) if (!g.members.length) delete groups[gid];
  for (const c of Object.values(channels)) {
    c.members = (c.members || []).filter((id) => id !== meId);
    c.admins = (c.admins || []).filter((id) => id !== meId);
  }
  for (const [cid, c] of Object.entries(channels)) if (!c.members.length) delete channels[cid];
  const gone = users[meId];
  // Номер запоминаем: он не блокируется, под ним можно зарегистрироваться снова,
  // но при входе клиент скажет, что аккаунт был удалён, и подставит прежнее имя.
  if (gone && gone.phone) {
    deletedPhones[gone.phone] = {
      phone: gone.phone,
      name: gone.name || null,
      username: gone.username || null,
      deleted_at: new Date().toISOString(),
    };
  }
  delete users[meId];
  try { fs.rmSync(path.join(UPLOAD_DIR, meId), { recursive: true, force: true }); } catch { /* нет папки — не беда */ }
  broadcastUsers();
  persist();
  res.json({ ok: true });
});

app.put('/api/me', auth, (req, res) => {
  const { name, bio, username, privacy, dnd, prefix, hide_phone } = req.body;
  if (typeof name === 'string' && name.trim()) req.user.name = name.trim().slice(0, 40);
  if (typeof bio === 'string') req.user.bio = bio.slice(0, 140);
  if (typeof username === 'string') {
    const clean = normalizeHandle(username);
    if (clean && !Object.values(users).some((u) => u.id !== req.userId && u.username === clean)) {
      req.user.username = clean;
    }
  }
  if (['visible', 'invisible'].includes(privacy)) req.user.privacy = privacy;
  if (typeof dnd === 'boolean') req.user.dnd = dnd;
  if (typeof hide_phone === 'boolean') req.user.hide_phone = hide_phone;
  if (typeof prefix === 'string') req.user.prefix = normalizePrefix(prefix) || '';
  broadcastUsers();
  res.json({ user: privateUser(req.user) });
});

app.post('/api/me/avatar', auth, upload.single('photo'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Фото не получено' });
  req.user.avatar = `/uploads/${req.userId}/${req.file.filename}`;
  broadcastUsers();
  res.json({ user: privateUser(req.user) });
});

/* ==================== OAuth (Google) ====================
   Яндекс, VK и OK намеренно убраны из списка провайдеров: кнопка появляется
   только у тех, чьи ключи реально выдаются. Код обмена left intact — чтобы
   вернуть провайдера, достаточно добавить его объект в OAUTH и ключи в secrets.js. */

const OAUTH = {
  google: {
    label: 'Google',
    // keys — как называются ключи у этого провайдера в secrets.js: подсказка
    // пользователю должна совпадать с реальными полями.
    keys: 'client_id и client_secret',
    authorize: 'https://accounts.google.com/o/oauth2/v2/auth',
    token: 'https://oauth2.googleapis.com/token',
    scope: 'openid email profile',
    userinfo: 'https://openidconnect.googleapis.com/v1/userinfo',
    configured: () => !!(config.oauth.google.client_id && config.oauth.google.client_secret),
  },
};

async function postForm(url, fields, headers = {}) {
  const body = new URLSearchParams(fields).toString();
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...headers },
    body,
  });
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { json = { raw: text }; }
  if (!res.ok) throw new Error((json && (json.error_description || json.error || json.raw)) || `HTTP ${res.status}`);
  return json;
}

async function getJson(url, headers = {}) {
  const res = await fetch(url, { headers });
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { json = { raw: text }; }
  if (!res.ok) throw new Error((json && (json.error?.msg || json.error_description || json.error || json.raw)) || `HTTP ${res.status}`);
  return json;
}

// Обменивает код авторизации на профиль провайдера.
// client_secret остаётся на сервере и никогда не уходит в браузер.
async function exchangeOAuthCode(provider, code, redirectUri, verifier) {
  const p = config.oauth[provider];
  const meta = OAUTH[provider];
  if (provider !== 'google') throw new Error(`Неизвестный OAuth-провайдер: ${provider}`);

  const tok = await postForm(meta.token, {
    code, client_id: p.client_id, client_secret: p.client_secret,
    redirect_uri: redirectUri, grant_type: 'authorization_code', code_verifier: verifier,
  });
  const info = await getJson(meta.userinfo, { Authorization: 'Bearer ' + tok.access_token });
  return {
    pid: String(info.sub),
    name: info.name || info.given_name || 'Пользователь Google',
    email: info.email || null,
    avatar: info.picture || null,
  };
}

function createOAuthUser(provider, prof) {
  const id = 'u' + crypto.randomBytes(4).toString('hex');
  let username = normalizeHandle((prof.email || '').split('@')[0]) || provider + id.slice(1, 6);
  while (Object.values(users).some((u) => u.username === username)) username += 'x';

  users[id] = {
    id,
    name: prof.name.slice(0, 40),
    phone: null,
    username,
    bio: '',
    avatar: prof.avatar || null,
    created_at: new Date().toISOString(),
    provider,
    oauth: { [provider]: prof.pid },
    email: prof.email || null,
    privacy: 'visible',
    hide_phone: false,
    dnd: false,
    last_seen: new Date().toISOString(),
  };
  chats[selfKey(id)] = [];
  return users[id];
}

function findOAuthUser(provider, prof) {
  const byPid = Object.values(users).find((u) => u.oauth && u.oauth[provider] === prof.pid);
  if (byPid) return byPid;
  if (prof.email) {
    const byMail = Object.values(users).find((u) => u.email === prof.email);
    if (byMail) {
      byMail.oauth = { ...(byMail.oauth || {}), [provider]: prof.pid };
      if (!byMail.avatar && prof.avatar) byMail.avatar = prof.avatar;
      return byMail;
    }
  }
  return createOAuthUser(provider, prof);
}

app.get('/api/health', (_req, res) => {
  const gw = smsGateway();
  res.json({
    ok: true,
    name: 'MAXgram',
    uptime_sec: Math.round(process.uptime()),
    users: Object.keys(users).length,
    online: sockets.size,
    chats: Object.keys(chats).length,
    channels: Object.keys(channels).length,
    groups: Object.keys(groups).length,
    sms_provider: config.sms.provider,
    sms_ready: gw.ready,
    https: !!httpsServer,
  });
});

/* Адреса, по которым этот сервер доступен другим устройствам сети.
   Нужен экрану «Доступ по сети»: именно по https-адресу с этого списка
   открываются камера и микрофон на телефоне или другом ПК. */
/* Проверка домена через DNS. Нужна, чтобы экран «Доступ по сети» не показывал
   адрес как рабочий, если домена просто нет: ENOTFOUND означает, что имя не
   зарегистрировано либо у него нет записей, и открыть его нельзя. */
const dnsPromises = require('dns').promises;
async function probeDomain(domain) {
  if (!domain) return null;
  try {
    const addrs = await dnsPromises.lookup(domain, { all: true });
    return { domain, resolves: true, addresses: (addrs || []).map((a) => a.address) };
  } catch (e) {
    const known = ['ENOTFOUND', 'ENODATA', 'EAI_AGAIN', 'ERR_DNS'];
    return { domain, resolves: false, code: e.code || null, known: known.includes(e.code) };
  }
}

app.get('/api/netinfo', auth, async (req, res) => {
  const port = server.address() ? server.address().port : Number(process.env.PORT || 3000);
  const httpsPort = httpsServer && httpsServer.address() ? httpsServer.address().port : null;
  const lan = lanAddresses();
  res.json({
    http_port: port,
    https_port: httpsPort,
    https_ready: !!httpsServer,
    local_url: `http://localhost:${port}`,
    lan_http: lan.map((ip) => `http://${ip}:${port}`),
    lan_https: httpsPort ? lan.map((ip) => `https://${ip}:${httpsPort}`) : [],
    public_url: config.publicUrlExplicit ? config.publicUrl : null,
    secure_context: req.secure || String(req.get('x-forwarded-proto') || '').includes('https'),
    // Экран «Сеть» показывает тип сертификата: с боевым адрес выглядит normal
    // (https://домен без порта) и браузер не ругается, с самоподписанным нужно
    // один раз принять предупреждение.
    tls: httpsCertInfo ? {
      kind: httpsCertInfo.public ? 'public' : 'self-signed',
      domain: config.https.domain || null,
      hosts: httpsCertInfo.hosts || [],
      not_after: httpsCertInfo.notAfter ? httpsCertInfo.notAfter.toISOString() : null,
      public_port: httpsCertInfo.public ? config.https.publicPort : null,
    } : null,
    domain: config.https.domain || null,
    /* Публичный сайт мессенджера. Его строят две вещи: домен с боевым сертификатом
       (тогда адрес — https://домен без порта и браузер не ругается) и туннель,
       который доводит этот сервер до интернета. Публичный адрес берём из
       PUBLIC_URL, а если он не задан — из заголовков запроса через прокси. */
    public_site: await (async () => {
      const base = config.publicUrlExplicit ? config.publicUrl : publicOrigin(req);
      const hostOf = (u) => { try { return new URL(u).hostname } catch { return null } };
      const host = base ? hostOf(base) : null;
      // Домен сайта: либо DOMAIN (тот, для которого выпущен сертификат),
      // либо публичный домен из PUBLIC_DOMAIN (по умолчанию maxgram.org).
      const siteDomain = config.publicDomain || config.https.domain || null;
      const siteUrl = siteDomain ? 'https://' + siteDomain : null;
      // Боевой сертификат есть и адрес совпадает с доменом — браузер не ругается.
      const ready = config.https.domain && httpsCertInfo && httpsCertInfo.public;
      const verified = !!ready && host === config.https.domain;
      // Проверяем домен по DNS: «не существует» и «не смотрит на сервер» —
      // разные ситуации, и показывать их надо по-разному.
      const dns = siteDomain ? await probeDomain(siteDomain) : null;
      const domainLive = !!host && host === siteDomain;
      const domainRegistered = dns ? dns.resolves : null;
      if (!host && !siteDomain) return null;
      return {
        url: host ? base : siteUrl,
        host: host || siteDomain,
        https: host ? base.startsWith('https://') : true,
        verified,
        domain: config.https.domain || null,
        /* Целевой домен сайта. registered=false означает, что домена нет в DNS:
           открыть его нельзя, пока он не зарегистрирован. */
        site: siteDomain ? {
          domain: siteDomain,
          url: siteUrl,
          live: domainLive,
          https: !!host && base.startsWith('https://'),
          registered: domainRegistered,
          addresses: (dns && dns.addresses) || [],
        } : null,
        tunnel: !config.publicUrlExplicit,
        note: verified
          ? 'Боевой сертификат установлен — браузер не показывает предупреждение.'
          : domainRegistered === false
            ? `Домена ${siteDomain} нет в DNS: он либо не зарегистрирован, либо у него нет записей. Зарегистрируйте его у регистратора (или возьмите готовый адрес ниже) — тогда ${siteUrl || 'сайт'} откроется из интернета.`
            : domainLive
              ? `Домен ${siteDomain} смотрит на этот сервер. Остался боевой сертификат: выпустите его (README, раздел «HTTPS для своего домена»), и браузер перестанет показывать предупреждение.`
              : `Домен ${siteDomain} есть, но пока не смотрит на этот сервер. Направьте его A-записью сюда и выпустите сертификат (README, раздел «HTTPS для своего домена»); тогда адрес будет ${siteUrl || 'без предупреждения'}.`,
      };
    })(),
    // Ссылка «развернуть публичный сайт из репозитория»: Render собирает проект
    // по render.yaml и сам выдаёт https-адрес с валидным сертификатом. Так
    // мессенджер доступен из интернета без своего сервера и без предупреждений.
    deploy: {
      repo: process.env.REPO_URL || 'https://github.com/laikgemscybersport-source/Maxgram',
      url: 'https://render.com/deploy?repo=' +
        encodeURIComponent(process.env.REPO_URL || 'https://github.com/laikgemscybersport-source/Maxgram'),
    },
  });
});

app.get('/api/auth/providers', (_req, res) => {
  const out = {};
  for (const [id, cfg] of Object.entries(OAUTH)) {
    out[id] = { label: cfg.label, configured: cfg.configured() };
  }
  const gw = smsGateway();
  res.json({
    providers: out,
    sms_provider: config.sms.provider,
    sms_ready: gw.ready,
    // Реальный шлюз выбран, но ключей нет — фронт честно скажет об этом вместо
    // расплывчатого «SMS не отправлены»
    sms_name: gw.name,
    sms_missing: gw.missing,
    // Демо-вход закрыт (публичный сайт без реального шлюза): фронт покажет
    // «вход по SMS не настроен» и предложит Google, вместо формы с кодом.
    sms_disabled: config.sms.provider === 'demo' && siteIsPublic() && !config.allowDemoLogin,
    public_site: siteIsPublic(),
    // Режим сервера: private — только локальная сеть, public — доступен из интернета.
    server_mode: serverModeSetting,
  });
});

/* Переключение режима сервера. Меняется в интерфейсе («Профиль → Доступ по сети»)
   и переживает перезапуск: значение лежит в DATA_FILE. */
app.get('/api/missed-calls', auth, (req, res) => {
  res.json({ missed: missedCallsOf(req.userId) });
});

app.post('/api/missed-calls/:id/read', auth, (req, res) => {
  const list = missedCalls[req.userId] || [];
  const item = list.find((c) => c.id === req.params.id);
  if (!item) return res.status(404).json({ error: 'Запись не найдена' });
  item.read = true;
  persist();
  res.json({ ok: true });
});

app.post('/api/missed-calls/read-all', auth, (req, res) => {
  for (const c of missedCalls[req.userId] || []) c.read = true;
  persist();
  res.json({ ok: true });
});

app.get('/api/server-mode', auth, (req, res) => {
  res.json({
    mode: serverModeSetting,
    public_site: siteIsPublic(),
    can_change: true,
    // Частный режим не блокирует локальные адреса — он просто не даёт войти
    // снаружи, поэтому описываем разницу коротко.
    hint: serverModeSetting === 'public'
      ? 'Сервер публичный: доступ из интернета, вход по коду на экране закрыт.'
      : 'Сервер частный: доступен только из локальной сети и с этого компьютера.',
  });
});

app.put('/api/server-mode', auth, (req, res) => {
  const mode = String(req.body?.mode || '').toLowerCase();
  if (mode !== 'public' && mode !== 'private') {
    return res.status(400).json({ error: 'Режим должен быть private или public' });
  }
  serverModeSetting = mode;
  persist();
  console.log('  Режим сервера: ' + mode);
  res.json({ ok: true, mode: serverModeSetting, public_site: siteIsPublic() });
});

// Адрес этого сервера глазами браузера. PUBLIC_URL задаёт его жёстко (продакшен),
// иначе берём из заголовков прокси — тогда один процесс корректно работает и на
// localhost, и на trycloudflare-туннеле, и на Render без перезапуска.
function publicOrigin(req) {
  if (!config.publicUrlExplicit) {
    const host = req.get('x-forwarded-host') || req.get('host');
    if (host) {
      const proto = req.get('x-forwarded-proto') || (req.secure ? 'https' : 'http');
      return proto + '://' + host.split(',')[0].trim();
    }
  }
  return config.publicUrl;
}

app.get('/api/auth/:provider/start', (req, res) => {
  const id = req.params.provider;
  const provider = OAUTH[id];
  if (!provider) return res.status(404).json({ error: 'Неизвестный провайдер' });
  if (!provider.configured()) {
    return res.status(501).json({
      error: `${provider.label} не настроен: впишите ${provider.keys} в messenger/secrets.js (образец — secrets.example.js) или задайте переменными окружения. Проверка: npm run doctor`,
    });
  }

  const state = crypto.randomBytes(12).toString('hex');
  const redirect = `${publicOrigin(req)}/auth/${id}/callback`;

  // PKCE обязателен для Google-клиентов типа «Desktop app» (installed): без
  // code_verifier обмен кода отвечает invalid_grant. Верификатор живёт ровно
  // одну попытку входа — его кладём в oauthStates рядом с redirect.
  const verifier = crypto.randomBytes(32).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  oauthStates.set(state, { provider: id, expires: Date.now() + CODE_TTL, redirect, verifier });

  const p = config.oauth[id];
  const url =
    `${provider.authorize}?client_id=${p.client_id}` +
    `&redirect_uri=${encodeURIComponent(redirect)}` +
    `&response_type=code&scope=${encodeURIComponent(provider.scope)}` +
    `&state=${state}&prompt=select_account` +
    `&code_challenge=${challenge}&code_challenge_method=S256`;
  res.json({ url, redirect_uri: redirect });
});

// Ответ провайдера: меняем code на профиль, выдаём свой токен и закрываем popup
app.get('/auth/:provider/callback', async (req, res) => {
  const id = req.params.provider;
  const provider = OAUTH[id];
  if (!provider) return res.status(404).send('Неизвестный провайдер');

  const fail = (msg) => res
    .status(400)
    .type('html')
    .send(`<meta charset="utf-8"><p style="font:16px system-ui;color:#c0392b">Ошибка входа через ${provider.label}: ${escapeHtml(msg)}</p>`);

  const { code, state, error } = req.query;
  if (error) return fail(String(error));
  const saved = state && oauthStates.get(state);
  if (!code || !saved || saved.provider !== id) return fail('не прошёл проверку state');
  oauthStates.delete(state);

  try {
    const prof = await exchangeOAuthCode(id, String(code), saved.redirect, saved.verifier);
    const user = findOAuthUser(id, prof);
    const session = issueSession(user);
    broadcastUsers();

    res.type('html').send(
      '<meta charset="utf-8"><script>' +
      `localStorage.setItem('mg-token', ${JSON.stringify(session.token)});` +
      `localStorage.setItem('mg:oauth:done', ${JSON.stringify(id)});` +
      'window.close();' +
      '</script><p style="font:15px system-ui;text-align:center;margin-top:40px">Готово! Окно закроется само.</p>'
    );
  } catch (e) {
    return fail(e.message || 'не удалось обменять код');
  }
});

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/* ==================== ЧАТЫ И СООБЩЕНИЯ ==================== */

app.get('/api/users', auth, (req, res) => {
  res.json(usersSnapshot(req.userId));
});

app.get('/api/users/:id/chats', auth, (req, res) => {
  const meId = req.userId;
  const list = [...chatKeysFor(meId)].map((k) => chatSummary(k, meId)).filter(Boolean);
  list.sort((a, b) => {
    const ta = a.last_message?.created_at || '';
    const tb = b.last_message?.created_at || '';
    return tb.localeCompare(ta);
  });
  res.json(list);
});

app.get('/api/chats/:key/messages', auth, (req, res) => {
  const key = decodeURIComponent(req.params.key);
  if (!canAccess(req.userId, key)) return res.status(403).json({ error: 'Нет доступа к чату' });
  const list = chats[key];
  if (!list) return res.json([]);

  if (key.startsWith('c:')) {
    // В канале сообщения нельзя «прочитать» за другого — считаем просмотры как в Telegram:
    // каждый участник, впервые открывший публикацию, увеличивает счётчик
    const s = settingsOf(key, req.userId);
    const last = list[list.length - 1];
    for (const m of list) {
      if (m.views == null) m.views = 0;
      if (!Array.isArray(m.viewed_by)) m.viewed_by = m.sender_id === req.userId ? [req.userId] : [];
      if (m.sender_id !== req.userId && !m.viewed_by.includes(req.userId)) {
        m.viewed_by.push(req.userId);
        m.views = m.viewed_by.length;
      }
    }
    if (last && (!s.last_read_at || Date.parse(last.created_at) > Date.parse(s.last_read_at))) {
      s.last_read_at = last.created_at;
    }
  } else {
    list.forEach((m) => {
      if (m.sender_id !== req.userId && m.status !== 'read') m.status = 'read';
    });
  }

  res.json(list.map((m) => publicMessage(m, req.userId, key)));
});

app.post('/api/messages', auth, (req, res) => {
  const { chat_key, content, kind = 'text', media, location, contact, event, poll, article, reply_to, forwarded_from } = req.body;
  if (!chat_key) return res.status(400).json({ error: 'Не указан чат' });
  if (!canAccess(req.userId, chat_key, { write: true })) return res.status(403).json({ error: 'Нет доступа к чату' });
  if (!canPost(req.userId, chat_key)) return res.status(403).json({ error: 'Публиковать в этом чате могут только администраторы' });

  const type = ['text','photo','video','file','audio','voice','location','contact','event','circle','call','poll','article'].includes(kind) ? kind : 'text';
  const text = typeof content === 'string' ? content.trim().slice(0, 4000) : '';

  // В личный диалог заблокировать не пустим: ни писать, ни звонить.
  if (chat_key.startsWith('p:')) {
    const other = chat_key.slice(2).split(',').find((i) => i !== req.userId);
    if (other && isBlockedBy(req.userId, other)) {
      return res.status(403).json({ error: 'Вы не можете писать этому пользователю' });
    }
  }

  if (type === 'text' && !text) return res.status(400).json({ error: 'Пустое сообщение' });
  // Звонок обслуживается только текстом-описанием, вложения у него нет
  if (type !== 'text' && type !== 'call' && !media && !location && !contact && !event && !poll && !article) {
    return res.status(400).json({ error: 'Нет содержимого сообщения' });
  }
  if (type === 'call' && !text) return res.status(400).json({ error: 'Нужно описание звонка' });

  // Опрос и статья — только в сообществах: в личке и «избранном» они бессмысленны.
  if ((type === 'poll' || type === 'article') && !chat_key.startsWith('g:') && !chat_key.startsWith('c:')) {
    return res.status(400).json({ error: 'Опросы и статьи доступны только в группах и каналах' });
  }

  // Нормализуем опрос: вопрос обязателен, варианты — от двух до десяти.
  let pollData = null;
  if (type === 'poll') {
    const q = String(poll?.question || '').trim().slice(0, 300);
    // Вариант может прийти строкой (из формы) или объектом (при повторной
    // отправке уже нормализованного сообщения) — принимаем оба вида.
    const opts = Array.isArray(poll?.options)
      ? poll.options
          .map((o) => String(o && typeof o === 'object' ? (o.text ?? '') : (o || '')).trim().slice(0, 120))
          .filter(Boolean)
          .slice(0, 10)
      : [];
    if (!q) return res.status(400).json({ error: 'Укажите вопрос опроса' });
    if (opts.length < 2) return res.status(400).json({ error: 'Нужно минимум два варианта' });
    pollData = {
      question: q,
      options: opts.map((text, i) => ({ id: 'o' + i, text, votes: [] })),
      // Анонимный опрос: имена проголосовавших не показываем никому.
      anonymous: poll?.anonymous !== false,
      multiple: !!poll?.multiple,
    };
  }

  // Статья: заголовок + текст, плюс необязательная обложка.
  let articleData = null;
  if (type === 'article') {
    const title = String(article?.title || '').trim().slice(0, 200);
    const body = String(article?.content || '').trim().slice(0, 10000);
    if (!title) return res.status(400).json({ error: 'Укажите заголовок статьи' });
    if (!body) return res.status(400).json({ error: 'Текст статьи пуст' });
    articleData = { title, content: body, cover: article?.cover || null };
  }

  if (!chats[chat_key]) chats[chat_key] = [];

  let reply = null;
  if (reply_to) {
    const target = findMessage(chat_key, reply_to);
    if (target) {
      const author = users[target.sender_id];
      reply = {
        id: target.id,
        sender_id: target.sender_id,
        sender_name: author ? displayName(author) : 'Неизвестный',
        content: previewText(target).slice(0, 200),
        kind: target.kind,
      };
    }
  }

  const msg = {
    id: uuidv4(),
    chat_key,
    sender_id: req.userId,
    kind: type,
    content: text,
    media: media || null,
    location: location || null,
    contact: contact || null,
    event: event || null,
    poll: pollData,
    article: articleData,
    reply_to: reply ? reply.id : null,
    reply_ref: reply,
    forwarded_from: forwarded_from && (forwarded_from.name || forwarded_from.username)
      ? { name: String(forwarded_from.name || '').slice(0, 60), username: String(forwarded_from.username || '').slice(0, 40) }
      : null,
    edited_at: null,
    views: chat_key.startsWith('c:') ? 0 : null,
    viewed_by: chat_key.startsWith('c:') ? [] : null,
    created_at: new Date().toISOString(),
    status: 'sent',
  };
  chats[chat_key].push(msg);

  const recipients = recipientsOf(chat_key, req.userId);
  let delivered = false;
  for (const id of recipients) {
    if (isOnline(id)) {
      delivered = true;
      send(id, { type: 'message', message: msg });
    }
  }
  if (delivered && !chat_key.startsWith('c:')) {
    msg.status = 'delivered';
    send(req.userId, { type: 'receipt', message_id: msg.id, chat_key, status: 'delivered' });
  }

  res.json(publicMessage(msg, req.userId, chat_key));
});

app.put('/api/messages/:id', auth, (req, res) => {
  const key = decodeURIComponent(String(req.body.chat_key || ''));
  const msg = findMessage(key, req.params.id);
  if (!msg) return res.status(404).json({ error: 'Сообщение не найдено' });
  if (msg.sender_id !== req.userId) return res.status(403).json({ error: 'Редактировать можно только свои сообщения' });
  if (!canAccess(req.userId, key, { write: true })) return res.status(403).json({ error: 'Нет доступа к чату' });

  const text = typeof req.body.content === 'string' ? req.body.content.trim().slice(0, 4000) : '';
  if (!text) return res.status(400).json({ error: 'Пустое сообщение' });
  msg.content = text;
  msg.edited_at = new Date().toISOString();

  broadcastTo(recipientsOf(key, req.userId), { type: 'edit', chat_key: key, message: publicMessage(msg, null, key) });
  res.json({ message: publicMessage(msg, req.userId, key) });
});

app.post('/api/messages/:id/pin', auth, (req, res) => {
  const key = decodeURIComponent(String(req.body.chat_key || ''));
  const msg = findMessage(key, req.params.id);
  if (!msg) return res.status(404).json({ error: 'Сообщение не найдено' });
  if (!canAccess(req.userId, key, { write: true })) return res.status(403).json({ error: 'Нет доступа к чату' });
  if ((key.startsWith('g:') || key.startsWith('c:')) && !isAdmin(req.userId, key)) {
    return res.status(403).json({ error: 'Закреплять могут только администраторы' });
  }

  if (req.body.remove) {
    delete pins[key];
  } else {
    pins[key] = { message_id: msg.id, by_id: req.userId, at: new Date().toISOString() };
  }
  const payload = { type: 'pin', chat_key: key, pin: req.body.remove ? null : { ...pins[key] }, message: req.body.remove ? null : publicMessage(msg, null, key) };
  broadcastTo(membersOf(key), payload);
  res.json({ ok: true, pin: req.body.remove ? null : pins[key] });
});

app.post('/api/messages/:id/reactions', auth, (req, res) => {
  const key = decodeURIComponent(String(req.body.chat_key || ''));
  const msg = findMessage(key, req.params.id);
  if (!msg) return res.status(404).json({ error: 'Сообщение не найдено' });
  if (!canAccess(req.userId, key, { write: true })) return res.status(403).json({ error: 'Нет доступа к чату' });

  // Реакции нужны только в группах и каналах: в личке это просто сердечки
  // под своим же сообщением, там они не несут смысла.
  if (!key.startsWith('g:') && !key.startsWith('c:')) {
    return res.status(400).json({ error: 'Реакции доступны только в группах и каналах' });
  }
  // И только на фото и видео: текстовые сообщения в лентах и без этого читаются.
  if (msg.kind !== 'photo' && msg.kind !== 'video') {
    return res.status(400).json({ error: 'Реакции можно ставить только на фото и видео' });
  }

  const emoji = String(req.body.emoji || '');
  if (!REACTION_EMOJI.includes(emoji)) {
    return res.status(400).json({ error: 'Недопустимая реакция' });
  }

  if (!msg.reactions) msg.reactions = {};
  if (!Array.isArray(msg.reactions[emoji])) msg.reactions[emoji] = [];

  const list = msg.reactions[emoji];
  const idx = list.indexOf(req.userId);
  if (idx >= 0) list.splice(idx, 1);
  else list.push(req.userId);
  if (!list.length) delete msg.reactions[emoji];

  const view = reactionsView(msg, req.userId);
  // Всем участникам — с их собственным «mine», поэтому считаем для каждого.
  for (const id of membersOf(key)) {
    send(id, {
      type: 'reaction',
      chat_key: key,
      message_id: msg.id,
      reactions: reactionsView(msg, id),
    });
  }
  persist();
  res.json({ ok: true, message_id: msg.id, reactions: view });
});

app.post('/api/messages/:id/vote', auth, (req, res) => {
  const key = decodeURIComponent(String(req.body.chat_key || ''));
  const msg = findMessage(key, req.params.id);
  if (!msg) return res.status(404).json({ error: 'Сообщение не найдено' });
  if (!canAccess(req.userId, key, { write: true })) return res.status(403).json({ error: 'Нет доступа к чату' });
  if (msg.kind !== 'poll' || !msg.poll) return res.status(400).json({ error: 'Это не опрос' });

  const optId = String(req.body.option_id || '');
  const opt = (msg.poll.options || []).find((o) => o.id === optId);
  if (!opt) return res.status(400).json({ error: 'Вариант не найден' });

  // Голос — один на человека, если опрос не «множественный». Повторный клик
  // по тому же варианту снимает голос, по другому — переносит его.
  const voted = opt.votes.includes(req.userId);
  if (msg.poll.multiple) {
    if (voted) opt.votes = opt.votes.filter((id) => id !== req.userId);
    else opt.votes.push(req.userId);
  } else {
    for (const o of msg.poll.options) {
      o.votes = o.votes.filter((id) => id !== req.userId);
    }
    if (!voted) opt.votes.push(req.userId);
  }

  const view = pollView(msg, req.userId);
  for (const id of membersOf(key)) {
    send(id, { type: 'poll', chat_key: key, message_id: msg.id, poll: pollView(msg, id) });
  }
  persist();
  res.json({ ok: true, message_id: msg.id, poll: view });
});

app.post('/api/messages/forward', auth, (req, res) => {
  const { message_ids: ids, chat_keys: targets } = req.body;
  if (!Array.isArray(ids) || !ids.length) return res.status(400).json({ error: 'Нет сообщений' });
  if (!Array.isArray(targets) || !targets.length) return res.status(400).json({ error: 'Выберите чат для пересылки' });

  const created = [];
  for (const target of targets) {
    if (!canPost(req.userId, target)) continue;
    if (!chats[target]) {
      if (!canAccess(req.userId, target, { write: true })) continue;
      chats[target] = [];
    }
    for (const id of ids) {
      for (const srcKey of Object.keys(chats)) {
        if (!canAccess(req.userId, srcKey)) continue;
        const src = findMessage(srcKey, id);
        if (!src) continue;
        const author = users[src.sender_id];
        const copy = {
          ...src,
          id: uuidv4(),
          chat_key: target,
          sender_id: req.userId,
          created_at: new Date().toISOString(),
          status: 'sent',
          views: target.startsWith('c:') ? 0 : null,
          reply_to: null,
          reply_ref: null,
          edited_at: null,
          forwarded_from: {
            id: src.sender_id,
            name: author ? author.name : 'Неизвестный',
            username: author ? author.username : null,
            chat_key: srcKey,
          },
        };
        chats[target].push(copy);
        created.push(copy);
        broadcastTo(recipientsOf(target, req.userId), { type: 'message', message: copy });
        break;
      }
    }
  }
  if (!created.length) return res.status(400).json({ error: 'Нечего пересылать или нет доступа' });
  res.json({ messages: created });
});

app.post('/api/chats/:key/read', auth, (req, res) => {
  const key = decodeURIComponent(req.params.key);
  if (!canAccess(req.userId, key)) return res.status(403).json({ error: 'Нет доступа к чату' });
  const list = chats[key] || [];

  if (key.startsWith('c:')) {
    const last = list[list.length - 1];
    if (last) settingsOf(key, req.userId).last_read_at = last.created_at;
    return res.json({ ok: true });
  }

  let changed = false;
  list.forEach((m) => {
    if (m.sender_id !== req.userId && m.status !== 'read') { m.status = 'read'; changed = true; }
  });
  if (changed) {
    broadcastTo(recipientsOf(key, req.userId), { type: 'read_all', chat_key: key, reader_id: req.userId });
  }
  res.json({ ok: true });
});

/* ---------- Настройки чата: обои, запрет копирования, отключение звука ---------- */

app.get('/api/chats/:key/settings', auth, (req, res) => {
  const key = decodeURIComponent(req.params.key);
  if (!canAccess(req.userId, key)) return res.status(403).json({ error: 'Нет доступа к чату' });
  res.json({ settings: settingsOf(key, req.userId) });
});

app.put('/api/chats/:key/settings', auth, (req, res) => {
  const key = decodeURIComponent(req.params.key);
  if (!canAccess(req.userId, key)) return res.status(403).json({ error: 'Нет доступа к чату' });
  const s = settingsOf(key, req.userId);
  const { wallpaper, no_copy, muted } = req.body;
  if (wallpaper === null || (wallpaper && (wallpaper.type === 'color' || wallpaper.type === 'image'))) {
    s.wallpaper = wallpaper || null;
  }
  if (typeof no_copy === 'boolean') s.no_copy = no_copy;
  if (typeof muted === 'boolean') s.muted = muted;
  res.json({ settings: s });
});

app.post('/api/chats/:key/wallpaper', auth, upload.single('photo'), (req, res) => {
  const key = decodeURIComponent(req.params.key);
  if (!canAccess(req.userId, key)) return res.status(403).json({ error: 'Нет доступа к чату' });
  if (!req.file) return res.status(400).json({ error: 'Файл не получен' });
  settingsOf(key, req.userId).wallpaper = { type: 'image', url: `/uploads/${req.userId}/${req.file.filename}` };
  res.json({ settings: settingsOf(key, req.userId) });
});

/* ---------- Экспорт, очистка и удаление истории ---------- */

function exportName(key, ext) {
  const safe = key.replace(/[^a-z0-9]+/gi, '-').slice(0, 40);
  return `maxgram-${safe}-${new Date().toISOString().slice(0, 10)}.${ext}`;
}

function toHtml(key, list) {
  const sum = chatSummary(key, list[0]?.sender_id || '') || { user: { name: key } };
  const rows = list.map((m) => {
    const who = users[m.sender_id] ? users[m.sender_id].name : m.sender_id;
    const body = m.kind && m.kind !== 'text'
      ? `<em>${escapeHtml(previewText(m))}</em>` + (m.media?.url ? ` <a href="${m.media.url}">${escapeHtml(m.media.name || 'вложение')}</a>` : '')
      : escapeHtml(m.content);
    return `<div class="m"><b>${escapeHtml(who)}</b> <span>${new Date(m.created_at).toLocaleString('ru-RU')}</span><p>${body}</p></div>`;
  }).join('\n');
  return `<!doctype html><meta charset="utf-8"><title>${escapeHtml(sum.user.name)}</title>
<style>body{font:15px/1.5 system-ui;max-width:760px;margin:24px auto;padding:0 16px;color:#111}
h1{font-size:20px}.m{border-left:3px solid #3390ec;padding:6px 12px;margin:8px 0;background:#f7f8fa;border-radius:6px}
.m span{color:#707579;font-size:12px;margin-left:6px}.m p{margin:4px 0 0;white-space:pre-wrap}</style>
<h1>${escapeHtml(sum.user.name)}</h1><p>Сообщений: ${list.length}</p>${rows}`;
}

app.get('/api/chats/:key/export', auth, (req, res) => {
  const key = decodeURIComponent(req.params.key);
  if (!canAccess(req.userId, key)) return res.status(403).json({ error: 'Нет доступа к чату' });
  if (settingsOf(key, req.userId).no_copy) {
    return res.status(403).json({ error: 'В этом чате запрещён копирование и экспорт' });
  }
  const list = chats[key] || [];
  const format = ['json', 'html', 'txt'].includes(req.query.format) ? req.query.format : 'json';

  if (format === 'html') {
    return res.setHeader('Content-Disposition', `attachment; filename="${exportName(key, 'html')}"`)
      .type('html').send(toHtml(key, list));
  }
  if (format === 'txt') {
    const text = list.map((m) => `[${new Date(m.created_at).toLocaleString('ru-RU')}] ${users[m.sender_id]?.name || m.sender_id}: ${previewText(m)}`).join('\n');
    return res.setHeader('Content-Disposition', `attachment; filename="${exportName(key, 'txt')}"`)
      .type('text/plain').send(text);
  }
  const json = {
    chat_key: key,
    exported_at: new Date().toISOString(),
    messages: list.map((m) => ({ ...m, sender_name: users[m.sender_id]?.name || null })),
  };
  res.setHeader('Content-Disposition', `attachment; filename="${exportName(key, 'json')}"`)
    .json(json);
});

app.post('/api/chats/:key/clear', auth, (req, res) => {
  const key = decodeURIComponent(req.params.key);
  if (!canAccess(req.userId, key, { write: true })) return res.status(403).json({ error: 'Нет доступа к чату' });
  chats[key] = [];
  delete pins[key];
  broadcastTo(membersOf(key), { type: 'clear', chat_key: key });
  res.json({ ok: true });
});

app.delete('/api/chats/:key', auth, (req, res) => {
  const key = decodeURIComponent(req.params.key);
  if (!canAccess(req.userId, key)) return res.status(403).json({ error: 'Нет доступа к чату' });

  chats[key] = [];
  delete pins[key];
  if (chatSettings[key]) delete chatSettings[key][req.userId];

  // Для групп и каналов выход равно удалению чата у себя
  if (key.startsWith('g:')) {
    const g = groups[key.slice(2)];
    if (g) g.members = g.members.filter((id) => id !== req.userId);
  } else if (key.startsWith('c:')) {
    const c = channels[key.slice(2)];
    if (c) {
      c.members = c.members.filter((id) => id !== req.userId);
      c.admins = (c.admins || []).filter((id) => id !== req.userId);
    }
  }
  broadcastTo(membersOf(key), { type: 'clear', chat_key: key });
  res.json({ ok: true });
});

/* ==================== ГРУППЫ ==================== */

app.post('/api/groups', auth, (req, res) => {
  const title = String(req.body.name || '').trim().slice(0, 40);
  const members = Array.from(new Set([req.userId, ...(req.body.members || [])]));
  const isPublic = !!req.body.is_public;
  const handle = isPublic ? normalizeHandle(req.body.handle) : '';
  if (!title) return res.status(400).json({ error: 'Нужно название группы' });
  if (members.length < 2) return res.status(400).json({ error: 'Добавьте хотя бы одного участника' });
  if (!members.every((m) => users[m])) return res.status(400).json({ error: 'Неизвестный участник' });
  if (isPublic && !handle) return res.status(400).json({ error: 'Публичной группе нужен адрес от 4 символов (a-z, 0-9, _)' });
  if (handle && handleTaken(handle)) return res.status(409).json({ error: 'Такой адрес уже занят' });

  const id = 'g' + crypto.randomBytes(4).toString('hex');
  groups[id] = {
    id,
    name: title,
    handle: handle || null,
    description: String(req.body.description || '').slice(0, 200),
    avatar: null,
    members,
    admins: [req.userId],
    owner: req.userId,
    is_public: isPublic,
    created_at: new Date().toISOString(),
  };
  chats[groupKey(id)] = [];
  logEvent(groupKey(id), 'created', req.userId, `${eventActor(req.userId)} создал(а) группу`);

  broadcastUsers();
  res.json({ ...groups[id] });
});

app.put('/api/groups/:id', auth, (req, res) => {
  const g = groups[req.params.id];
  if (!g) return res.status(404).json({ error: 'Группа не найдена' });
  const key = groupKey(g.id);
  if (!isAdmin(req.userId, key)) return res.status(403).json({ error: 'Только владелец или админ' });

  if (typeof req.body.name === 'string' && req.body.name.trim()) {
    g.name = req.body.name.trim().slice(0, 40);
    logEvent(key, 'renamed', req.userId, `${eventActor(req.userId)} переименовал(а) группу в «${g.name}»`);
  }
  if (typeof req.body.description === 'string') g.description = req.body.description.slice(0, 200);
  if (typeof req.body.is_public === 'boolean') {
    g.is_public = req.body.is_public;
    g.handle = req.body.is_public ? normalizeHandle(req.body.handle) || g.handle : null;
  }
  // Адрес можно поставить или сменить и когда группа уже публичная.
  // Без проверки уникальности здесь легко было получить два одинаковых @handle.
  const wantHandle = 'handle' in req.body ? normalizeHandle(req.body.handle) : null;
  if (wantHandle) {
    const taken = Object.entries(groups).some(([id, x]) => id !== g.id && x.handle === wantHandle)
      || Object.values(channels).some((x) => x.handle === wantHandle);
    if (taken) return res.status(409).json({ error: 'Такой адрес уже занят' });
    g.handle = wantHandle;
    g.is_public = true;
  }
  if (Array.isArray(req.body.members)) {
    const next = Array.from(new Set([g.owner, ...req.body.members.filter((m) => users[m])]));
    const added = next.filter((m) => !g.members.includes(m));
    const removed = g.members.filter((m) => !next.includes(m));
    g.members = next;
    // Исключённый не должен оставаться в админах
    g.admins = (g.admins || []).filter((m) => g.members.includes(m));
    for (const m of added) logEvent(key, 'added', req.userId, `${eventActor(req.userId)} пригласил(а) ${eventActor(m)}`);
    for (const m of removed) logEvent(key, 'removed', req.userId, `${eventActor(req.userId)} исключил(а) ${eventActor(m)}`);
    // Выгнанный участник уже не входит в membersOf, поэтому событие
    // 'chat_updated' до него не дойдёт и чат висел бы у него в списке до
    // перезагрузки. Отправляем ему отдельно.
    if (removed.includes(req.userId)) removed.splice(removed.indexOf(req.userId), 1);
    broadcastTo(removed, { type: 'chat_updated', chat_key: key });
  }
  if (Array.isArray(req.body.admins)) {
    g.admins = Array.from(new Set([g.owner, ...req.body.admins.filter((m) => g.members.includes(m))]));
    logEvent(key, 'admins', req.userId, `${eventActor(req.userId)} обновил(а) список администраторов`);
  }
  if (typeof req.body.avatar === 'string' || req.body.avatar === null) {
    g.avatar = req.body.avatar;
    logEvent(key, 'avatar', req.userId, `${eventActor(req.userId)} обновил(а) фото группы`);
  }
  broadcastTo(membersOf(key), { type: 'chat_updated', chat_key: key });
  res.json({ ...g });
});

/* ==================== КАНАЛЫ ==================== */

function handleTaken(handle) {
  if (!handle) return false;
  return Object.values(channels).some((c) => c.handle === handle)
    || Object.values(groups).some((g) => g.handle === handle)
    || Object.values(servers).some((s) => s.handle === handle);
}

app.post('/api/channels', auth, (req, res) => {
  const title = String(req.body.name || '').trim().slice(0, 40);
  const isPublic = req.body.is_public !== false;
  const handle = isPublic ? normalizeHandle(req.body.handle) : '';
  if (!title) return res.status(400).json({ error: 'Нужно название канала' });
  if (isPublic && !handle) return res.status(400).json({ error: 'Публичному каналу нужен адрес от 4 символов (a-z, 0-9, _)' });
  if (handle && handleTaken(handle)) return res.status(409).json({ error: 'Такой адрес уже занят' });

  const id = 'ch' + crypto.randomBytes(4).toString('hex');
  channels[id] = {
    id,
    name: title,
    handle: handle || null,
    description: String(req.body.description || '').slice(0, 200),
    avatar: null,
    owner: req.userId,
    admins: [req.userId],
    members: [req.userId],
    is_public: isPublic,
    created_at: new Date().toISOString(),
  };
  chats[channelKey(id)] = [];
  logEvent(channelKey(id), 'created', req.userId, `${eventActor(req.userId)} создал(а) канал`);

  broadcastUsers();
  res.json({ ...channels[id] });
});

app.put('/api/channels/:id', auth, (req, res) => {
  const c = channels[req.params.id];
  if (!c) return res.status(404).json({ error: 'Канал не найден' });
  const key = channelKey(c.id);
  if (!isAdmin(req.userId, key)) return res.status(403).json({ error: 'Только владелец или админ' });

  if (typeof req.body.name === 'string' && req.body.name.trim()) {
    c.name = req.body.name.trim().slice(0, 40);
    logEvent(key, 'renamed', req.userId, `${eventActor(req.userId)} переименовал(а) канал в «${c.name}»`);
  }
  if (typeof req.body.description === 'string') c.description = req.body.description.slice(0, 200);
  if (typeof req.body.is_public === 'boolean') {
    c.is_public = req.body.is_public;
    c.handle = req.body.is_public ? normalizeHandle(req.body.handle) || c.handle : null;
    if (c.is_public && handleTaken(c.handle) && Object.values(channels).filter((x) => x.handle === c.handle).length > 1) {
      return res.status(409).json({ error: 'Такой адрес уже занят' });
    }
  }
  const wantHandle = 'handle' in req.body ? normalizeHandle(req.body.handle) : null;
  if (wantHandle) {
    const taken = Object.entries(channels).some(([id, x]) => id !== c.id && x.handle === wantHandle)
      || Object.values(groups).some((x) => x.handle === wantHandle);
    if (taken) return res.status(409).json({ error: 'Такой адрес уже занят' });
    c.handle = wantHandle;
    c.is_public = true;
  }
  if (Array.isArray(req.body.members)) {
    // Владелец остаётся в канале всегда, остальные — ровно как прислал админ.
    // Админы, которых исключили, автоматически теряют права (ниже).
    const next = Array.from(new Set([c.owner, ...req.body.members.filter((m) => users[m])]));
    const added = next.filter((m) => !c.members.includes(m));
    const removed = c.members.filter((m) => !next.includes(m));
    c.members = next;
    c.admins = c.admins.filter((m) => c.members.includes(m));
    for (const m of added) logEvent(key, 'added', req.userId, `${eventActor(req.userId)} добавил(а) ${eventActor(m)} в подписчики`);
    for (const m of removed) logEvent(key, 'removed', req.userId, `${eventActor(req.userId)} отписал(а) ${eventActor(m)}`);
    // Список чатов вышедшего обновится только по этому событию: membersOf его
    // больше не содержит, поэтому общий broadcastTo до него не доходит.
    if (removed.includes(req.userId)) removed.splice(removed.indexOf(req.userId), 1);
    broadcastTo(removed, { type: 'chat_updated', chat_key: key });
  }
  if (Array.isArray(req.body.admins)) {
    c.admins = Array.from(new Set([c.owner, ...req.body.admins.filter((m) => c.members.includes(m))]));
    logEvent(key, 'admins', req.userId, `${eventActor(req.userId)} обновил(а) список администраторов`);
  }
  if (typeof req.body.avatar === 'string' || req.body.avatar === null) {
    c.avatar = req.body.avatar;
    logEvent(key, 'avatar', req.userId, `${eventActor(req.userId)} обновил(а) фото канала`);
  }
  broadcastTo(membersOf(key), { type: 'chat_updated', chat_key: key });
  res.json({ ...c });
});

app.post('/api/channels/:id/join', auth, (req, res) => {
  const c = channels[req.params.id];
  if (!c) return res.status(404).json({ error: 'Канал не найден' });
  if (!c.is_public && req.body.invite !== c.owner) return res.status(403).json({ error: 'Канал закрытый — нужен приглашающий' });
  if (!c.members.includes(req.userId)) {
    c.members.push(req.userId);
    logEvent(channelKey(c.id), 'joined', req.userId, `${eventActor(req.userId)} подписался(ась) на канал`);
    broadcastTo(membersOf(channelKey(c.id)), { type: 'chat_updated', chat_key: channelKey(c.id) });
  }
  res.json({ ...c, members_count: c.members.length });
});

app.post('/api/channels/:id/leave', auth, (req, res) => {
  const c = channels[req.params.id];
  if (!c) return res.status(404).json({ error: 'Канал не найден' });
  if (c.members.includes(req.userId)) {
    logEvent(channelKey(c.id), 'left', req.userId, `${eventActor(req.userId)} отписался(ась) от канала`);
  }
  c.members = c.members.filter((id) => id !== req.userId);
  c.admins = (c.admins || []).filter((id) => id !== req.userId);
  res.json({ ok: true });
});

app.post('/api/groups/:id/join', auth, (req, res) => {
  const g = groups[req.params.id];
  if (!g) return res.status(404).json({ error: 'Группа не найдена' });
  if (!g.is_public && !g.members.includes(req.userId)) {
    return res.status(403).json({ error: 'Группа закрытая — нужен приглашающий' });
  }
  if (!g.members.includes(req.userId)) {
    g.members.push(req.userId);
    logEvent(groupKey(g.id), 'joined', req.userId, `${eventActor(req.userId)} вступил(а) в группу`);
    broadcastTo(membersOf(groupKey(g.id)), { type: 'chat_updated', chat_key: groupKey(g.id) });
  }
  res.json({ ...g, members_count: g.members.length });
});

// Выйти из группы может любой участник, кроме владельца: без этого частную
// группу нельзя было покинуть вообще (ссылка-приглашение только добавляет).
app.post('/api/groups/:id/leave', auth, (req, res) => {
  const g = groups[req.params.id];
  if (!g) return res.status(404).json({ error: 'Группа не найдена' });
  if (g.owner === req.userId) return res.status(400).json({ error: 'Владелец не может выйти — передайте группу или удалите её' });
  if (g.members.includes(req.userId)) {
    logEvent(groupKey(g.id), 'left', req.userId, `${eventActor(req.userId)} покинул(а) группу`);
  }
  g.members = g.members.filter((id) => id !== req.userId);
  g.admins = (g.admins || []).filter((id) => id !== req.userId);
  broadcastTo(membersOf(groupKey(g.id)), { type: 'chat_updated', chat_key: groupKey(g.id) });
  res.json({ ok: true });
});

app.post('/api/channels/:id/avatar', auth, upload.single('photo'), (req, res) => {
  const c = channels[req.params.id];
  if (!c) return res.status(404).json({ error: 'Канал не найден' });
  if (!isAdmin(req.userId, channelKey(c.id))) return res.status(403).json({ error: 'Только администраторы' });
  if (!req.file) return res.status(400).json({ error: 'Фото не получено' });
  c.avatar = `/uploads/${req.userId}/${req.file.filename}`;
  logEvent(channelKey(c.id), 'avatar', req.userId, `${eventActor(req.userId)} обновил(а) фото канала`);
  broadcastTo(membersOf(channelKey(c.id)), { type: 'chat_updated', chat_key: channelKey(c.id) });
  res.json({ ...c });
});

app.post('/api/groups/:id/avatar', auth, upload.single('photo'), (req, res) => {
  const g = groups[req.params.id];
  if (!g) return res.status(404).json({ error: 'Группа не найдена' });
  const key = groupKey(g.id);
  if (!isAdmin(req.userId, key)) return res.status(403).json({ error: 'Только администраторы' });
  if (!req.file) return res.status(400).json({ error: 'Фото не получено' });
  g.avatar = `/uploads/${req.userId}/${req.file.filename}`;
  logEvent(key, 'avatar', req.userId, `${eventActor(req.userId)} обновил(а) фото группы`);
  broadcastTo(membersOf(key), { type: 'chat_updated', chat_key: key });
  res.json({ ...g });
});

/* ---------- Личный диалог ----------
   Список чатов строится по фактическим перепискам, поэтому диалог с человеком,
   которому ещё не написали, сервер не отдаёт. Кнопка «Написать» создаёт пустой
   чат явно — он сразу появляется в списке, как в Telegram. */
app.post('/api/direct', auth, (req, res) => {
  const peerId = String(req.body.user_id || req.body.peer_id || '');
  const peer = users[peerId];
  if (!peer) return res.status(404).json({ error: 'Пользователь не найден' });
  if (peerId === req.userId) return res.status(400).json({ error: 'Себе написать нельзя — есть Избранное' });
  const key = pairKey(req.userId, peerId);
  if (!chats[key]) chats[key] = [];
  res.json({ chat_key: key, chat: chatSummary(key, req.userId) });
});

/* ==================== СЕРВЕРЫ ====================
   Сервер — сообщество из нескольких каналов. Внутри него каналы обычные
   (c:<id>), но с полем server_id; участник сервера автоматически подписан
   на все его каналы, поэтому они видны в списке чатов наравне с остальными. */

function serverChannels(serverId) {
  return Object.values(channels).filter((c) => c.server_id === serverId);
}

/* Типы каналов сервера (как в Discord): текст, голос, форум, медиаконтент,
   объявление, проект. Валидируем список на сервере, чтобы клиент не мог
   записать произвольное значение. */
const SERVER_CHANNEL_TYPES = ['text', 'voice', 'forum', 'media', 'announcement', 'project'];
const normalizeChannelType = (t) => (SERVER_CHANNEL_TYPES.includes(t) ? t : 'text');

function serverView(s, meId) {
  return {
    id: s.id,
    name: s.name,
    description: s.description || '',
    avatar: s.avatar || null,
    owner: s.owner,
    is_public: !!s.is_public,
    handle: s.handle || null,
    members: s.members.length,
    is_member: s.members.includes(meId),
    is_admin: s.owner === meId || (s.admins || []).includes(meId),
    created_at: s.created_at,
    channels: serverChannels(s.id).map((c) => ({
      id: c.id,
      key: channelKey(c.id),
      name: c.name,
      description: c.description || '',
      type: normalizeChannelType(c.type),
      members: c.members.length,
    })),
  };
}

app.post('/api/servers', auth, (req, res) => {
  const title = String(req.body.name || '').trim().slice(0, 40);
  if (!title) return res.status(400).json({ error: 'Нужно название сервера' });
  const isPublic = !!req.body.is_public;
  const handle = isPublic ? normalizeHandle(req.body.handle) : '';
  if (isPublic && !handle) return res.status(400).json({ error: 'Публичному серверу нужен адрес от 4 символов (a-z, 0-9, _)' });
  if (handle && handleTaken(handle)) return res.status(409).json({ error: 'Такой адрес уже занят' });

  const id = 'sv' + crypto.randomBytes(4).toString('hex');
  servers[id] = {
    id,
    name: title,
    description: String(req.body.description || '').slice(0, 200),
    avatar: null,
    owner: req.userId,
    admins: [req.userId],
    members: [req.userId],
    is_public: isPublic,
    handle: handle || null,
    created_at: new Date().toISOString(),
  };
  // Общий канал создаётся сразу — иначе новый сервер был бы пустым.
  // Тип (текст/голос/…) выбирается при создании сервера.
  const cid = 'ch' + crypto.randomBytes(4).toString('hex');
  channels[cid] = {
    id: cid,
    name: 'Общий',
    handle: null,
    description: 'Общий канал сервера «' + title + '»',
    avatar: null,
    owner: req.userId,
    admins: [req.userId],
    members: [req.userId],
    is_public: false,
    server_id: id,
    type: normalizeChannelType(req.body.channel_type),
    created_at: new Date().toISOString(),
  };
  chats[channelKey(cid)] = [];
  logEvent(channelKey(cid), 'created', req.userId, `${eventActor(req.userId)} создал(а) сервер «${title}»`);
  broadcastUsers();
  res.json(serverView(servers[id], req.userId));
});

app.get('/api/servers', auth, (req, res) => {
  const mine = Object.values(servers).filter((s) => s.members.includes(req.userId));
  res.json(mine.map((s) => serverView(s, req.userId)));
});

app.get('/api/servers/:id', auth, (req, res) => {
  const s = servers[req.params.id];
  if (!s) return res.status(404).json({ error: 'Сервер не найден' });
  if (!s.is_public && !s.members.includes(req.userId)) return res.status(403).json({ error: 'Нет доступа к серверу' });
  res.json(serverView(s, req.userId));
});

app.put('/api/servers/:id', auth, (req, res) => {
  const s = servers[req.params.id];
  if (!s) return res.status(404).json({ error: 'Сервер не найден' });
  if (s.owner !== req.userId && !(s.admins || []).includes(req.userId)) {
    return res.status(403).json({ error: 'Только владелец или админ' });
  }
  if (typeof req.body.name === 'string' && req.body.name.trim()) s.name = req.body.name.trim().slice(0, 40);
  if (typeof req.body.description === 'string') s.description = req.body.description.slice(0, 200);
  if (typeof req.body.avatar === 'string' || req.body.avatar === null) s.avatar = req.body.avatar;
  res.json(serverView(s, req.userId));
});

app.post('/api/servers/:id/channels', auth, (req, res) => {
  const s = servers[req.params.id];
  if (!s) return res.status(404).json({ error: 'Сервер не найден' });
  if (s.owner !== req.userId && !(s.admins || []).includes(req.userId)) {
    return res.status(403).json({ error: 'Создавать каналы могут только владелец и админы сервера' });
  }
  const title = String(req.body.name || '').trim().slice(0, 40);
  if (!title) return res.status(400).json({ error: 'Нужно название канала' });
  const cid = 'ch' + crypto.randomBytes(4).toString('hex');
  channels[cid] = {
    id: cid,
    name: title,
    handle: null,
    description: String(req.body.description || '').slice(0, 200),
    avatar: null,
    owner: s.owner,
    admins: [s.owner],
    // Канал сервера доступен всем его участникам.
    members: [...s.members],
    is_public: false,
    server_id: s.id,
    type: normalizeChannelType(req.body.type),
    created_at: new Date().toISOString(),
  };
  chats[channelKey(cid)] = [];
  logEvent(channelKey(cid), 'created', req.userId, `${eventActor(req.userId)} создал(а) канал «${title}»`);
  broadcastTo(s.members, { type: 'chat_updated', chat_key: channelKey(cid) });
  res.json(serverView(s, req.userId));
});

app.post('/api/servers/:id/join', auth, (req, res) => {
  const s = servers[req.params.id];
  if (!s) return res.status(404).json({ error: 'Сервер не найден' });
  if (!s.is_public && !s.members.includes(req.userId)) {
    return res.status(403).json({ error: 'Сервер закрыт: вступить можно только по приглашению' });
  }
  if (!s.members.includes(req.userId)) s.members.push(req.userId);
  // Участник сервера видит все его каналы, поэтому подписываем его на них.
  for (const c of serverChannels(s.id)) {
    if (!c.members.includes(req.userId)) c.members.push(req.userId);
  }
  broadcastUsers();
  res.json(serverView(s, req.userId));
});

app.post('/api/servers/:id/leave', auth, (req, res) => {
  const s = servers[req.params.id];
  if (!s) return res.status(404).json({ error: 'Сервер не найден' });
  if (s.owner === req.userId) return res.status(400).json({ error: 'Владелец не может выйти из сервера — удалите сервер' });
  s.members = s.members.filter((id) => id !== req.userId);
  for (const c of serverChannels(s.id)) {
    c.members = c.members.filter((id) => id !== req.userId);
  }
  broadcastUsers();
  res.json({ ok: true });
});

app.delete('/api/servers/:id', auth, (req, res) => {
  const s = servers[req.params.id];
  if (!s) return res.status(404).json({ error: 'Сервер не найден' });
  if (s.owner !== req.userId) return res.status(403).json({ error: 'Удалить сервер может только владелец' });
  for (const c of serverChannels(s.id)) {
    const key = channelKey(c.id);
    delete channels[c.id];
    delete chats[key];
    delete chatSettings[key];
    delete pins[key];
    delete chatEvents[key];
  }
  delete servers[s.id];
  broadcastUsers();
  res.json({ ok: true });
});

/* ==================== ПЕРЕНОС ИЗ ДРУГИХ МЕССЕНДЖЕРОВ ====================
   Чужие каналы и группы (Telegram, WhatsApp, VK, OK, MAX) нельзя прочитать
   извне: у них закрытые API. Поэтому перенос делается двумя шагами:
   1) импорт истории из официального экспорта (Telegram Desktop отдаёт JSON,
      WhatsApp — текстовый чат) — канал или группа создаётся у нас вместе
      с перепиской;
   2) ссылка-приглашение (см. /api/invites), которую раскидывают в старых
      чатах, чтобы участники перешли и писали уже здесь.

   Сообщения импорта приходят от имени того, кто импортирует: автор исходного
   чата хранится в import_author и подставляется в текст, иначе история
   выглядела бы как монолог одного человека. */

const IMPORT_FORMATS = ['telegram', 'whatsapp', 'text'];
const IMPORT_MAX_MESSAGES = 5000;
const IMPORT_MAX_BYTES = 3 * 1024 * 1024;

/* Дата в экспорте приходит по-разному: ISO-строка, unix-время или
   «12.05.2024, 14:30:05». Приводим всё к ISO. */
function importDate(v) {
  if (v == null) return new Date().toISOString();
  if (typeof v === 'number') return new Date(v * (v > 1e11 ? 1 : 1000)).toISOString();
  const s = String(v).trim();
  if (!s) return new Date().toISOString();
  const dm = /^(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})(?:[,\s]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/.exec(s);
  if (dm) {
    const year = dm[3].length === 2 ? '20' + dm[3] : dm[3];
    const d = new Date(+year, +dm[2] - 1, +dm[1], +(dm[4] || 0), +(dm[5] || 0), +(dm[6] || 0));
    if (!isNaN(d)) return d.toISOString();
  }
  const parsed = Date.parse(s);
  return isNaN(parsed) ? new Date().toISOString() : new Date(parsed).toISOString();
}

/* Текст в экспорте Telegram может быть строкой или массивом частей
   (строки, bot-команды, ссылки) — собираем в одну строку. */
function importText(v) {
  if (v == null) return '';
  if (typeof v === 'string') return v.trim();
  if (Array.isArray(v)) return v.map((p) => (typeof p === 'string' ? p : (p?.text || ''))).join('').trim();
  return String(v).trim();
}

/* Разбор экспорта Telegram Desktop: объект с messages[], массив сообщений
   или «result» из Bot API. */
function parseTelegramImport(raw) {
  let data = raw;
  if (typeof data === 'string') data = JSON.parse(data);
  const list = Array.isArray(data) ? data : (data.messages || data.result || []);
  if (!Array.isArray(list)) throw new Error('В файле нет списка сообщений');
  const title = !Array.isArray(data) ? (data.name || data.title || '') : '';
  return {
    title: String(title).trim(),
    messages: list
      .map((m) => ({ at: importDate(m.date), author: String(m.from || '').trim(), text: importText(m.text) }))
      .filter((m) => m.text),
  };
}

/* Разбор текстового чата WhatsApp: строки вида
   «[12.05.2024, 14:30:05] Иван: текст» или «12.05.24, 14:30 - Иван: текст». */
function parseWhatsAppImport(raw) {
  const lines = String(raw).split(/\r?\n/);
  const out = [];
  let title = '';
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    // Заголовок экспорта: «Символы чата WhatsApp с ...»
    if (!out.length && !/^\[?\d/.test(trimmed)) { title = trimmed; continue }
    const m = /^\[?(\d{1,2}[./-]\d{1,2}[./-]\d{2,4}(?:,\s*\d{1,2}:\d{2}(?::\d{2})?)?)\]?\s*[-–]?\s*(?:([^:]{1,60}):\s*)?([\s\S]+)$/.exec(trimmed);
    if (!m) continue;
    const text = (m[3] || '').trim();
    if (!text) continue;
    out.push({ at: importDate(m[1]), author: (m[2] || '').trim(), text });
  }
  return { title, messages: out };
}

/* Простой список «Имя: текст» — для всего остального (VK, OK, MAX, выгрузка
   из почтового ящика): дата берётся текущей, порядок сохраняется. */
function parseTextImport(raw) {
  return String(raw)
    .split(/\r?\n/)
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed) return null;
      const m = /^([^:]{1,60}):\s*([\s\S]+)$/.exec(trimmed);
      if (!m) return { at: new Date().toISOString(), author: '', text: trimmed };
      return { at: new Date().toISOString(), author: m[1].trim(), text: m[2].trim() };
    })
    .filter(Boolean);
}

function parseImport(format, content) {
  if (format === 'telegram') return parseTelegramImport(content);
  if (format === 'whatsapp') return parseWhatsAppImport(content);
  return { title: '', messages: parseTextImport(content) };
}

app.post('/api/import', auth, (req, res) => {
  const format = IMPORT_FORMATS.includes(req.body.format) ? req.body.format : 'text';
  const content = req.body.content;
  if (content == null || String(content) === '') return res.status(400).json({ error: 'Нет данных для импорта' });
  if (Buffer.byteLength(String(content), 'utf8') > IMPORT_MAX_BYTES) {
    return res.status(400).json({ error: 'Файл слишком большой (до 3 МБ)' });
  }

  let parsed;
  try {
    parsed = parseImport(format, content);
  } catch (e) {
    return res.status(400).json({ error: 'Не удалось разобрать файл: ' + (e.message || 'формат не распознан') });
  }
  if (!parsed.messages.length) return res.status(400).json({ error: 'В файле не найдено ни одного сообщения' });

  const kind = req.body.kind === 'group' ? 'group' : 'channel';
  const fallback = parsed.title || (format === 'whatsapp' ? 'Импортированный чат' : 'Импорт');
  const title = String(req.body.name || '').trim().slice(0, 40) || String(fallback).slice(0, 40);
  if (!title) return res.status(400).json({ error: 'Нужно название' });

  const isPublic = !!req.body.is_public;
  const handle = isPublic ? normalizeHandle(req.body.handle) : '';
  if (isPublic && !handle) return res.status(400).json({ error: 'Публичному сообществу нужен адрес от 4 символов (a-z, 0-9, _)' });
  if (handle && handleTaken(handle)) return res.status(409).json({ error: 'Такой адрес уже занят' });

  const trimmed = parsed.messages.slice(0, IMPORT_MAX_MESSAGES);
  let key;
  if (kind === 'group') {
    const id = 'g' + crypto.randomBytes(4).toString('hex');
    groups[id] = {
      id,
      name: title,
      handle: handle || null,
      description: String(req.body.description || '').slice(0, 200),
      avatar: null,
      members: [req.userId],
      admins: [req.userId],
      owner: req.userId,
      is_public: isPublic,
      imported_from: format,
      created_at: new Date().toISOString(),
    };
    key = groupKey(id);
  } else {
    const id = 'ch' + crypto.randomBytes(4).toString('hex');
    channels[id] = {
      id,
      name: title,
      handle: handle || null,
      description: String(req.body.description || '').slice(0, 200),
      avatar: null,
      owner: req.userId,
      admins: [req.userId],
      members: [req.userId],
      is_public: isPublic,
      imported_from: format,
      created_at: new Date().toISOString(),
    };
    key = channelKey(id);
  }

  // Импортируем в хронологическом порядке: в экспорте порядок обычно уже
  // правильный, но у разных выгрузок он бывает обратным.
  const sorted = [...trimmed].sort((a, b) => a.at.localeCompare(b.at));
  const list = [];
  for (const m of sorted) {
    // В группе автор исходного чата важен, поэтому ставим его в текст.
    const text = kind === 'group' && m.author ? `${m.author}: ${m.text}`.slice(0, 4000) : m.text.slice(0, 4000);
    list.push({
      id: uuidv4(),
      chat_key: key,
      sender_id: req.userId,
      content: text,
      kind: 'text',
      status: 'read',
      created_at: m.at,
      import_author: m.author || null,
      import_format: format,
    });
  }
  chats[key] = list;
  logEvent(key, 'created', req.userId, `${eventActor(req.userId)} перенёс(ла) ${kind === 'group' ? 'группу' : 'канал'} «${title}» из ${format === 'whatsapp' ? 'WhatsApp' : format === 'telegram' ? 'Telegram' : 'другого чата'}`);
  broadcastUsers();
  persist();

  res.json({
    chat: chatSummary(key, req.userId),
    imported: list.length,
    skipped: parsed.messages.length - list.length,
    invite: inviteCard((() => {
      const code = makeInviteCode();
      invites[code] = { code, chat_key: key, creator_id: req.userId, uses: 0, created_at: new Date().toISOString() };
      return invites[code];
    })(), req.userId),
  });
});

/* ==================== ДРУЗЬЯ ==================== */

// Получить друзей текущего пользователя
app.get('/api/friends', auth, (req, res) => {
  const list = friends[req.userId] || [];
  const friendsList = list.map((fid) => {
    const u = users[fid];
    if (!u) return null;
    return publicUser(u, req.userId);
  }).filter(Boolean);
  res.json({ friends: friendsList });
});

// Отправить заявку в друзья
app.post('/api/friends/request/send', auth, (req, res) => {
  const toId = String(req.body.user_id || '');
  if (!toId || toId === req.userId) return res.status(400).json({ error: 'Некорректный пользователь' });
  const key = req.userId + ':' + toId;
  if (friendRequests[key]) return res.status(409).json({ error: 'Заявка уже отправлена' });
  // Проверим, не друзья ли уже
  if ((friends[req.userId] || []).includes(toId)) return res.status(409).json({ error: 'Уже в друзьях' });
  friendRequests[key] = { from: req.userId, to: toId, at: Date.now() };
  persist();
  broadcastTo([toId], { type: 'friend_request', from: req.userId });
  res.json({ ok: true });
});

// Принять заявку в друзья
app.post('/api/friends/request/accept', auth, (req, res) => {
  const fromId = String(req.body.from_id || '');
  const key = fromId + ':' + req.userId;
  const reqData = friendRequests[key];
  if (!reqData) return res.status(404).json({ error: 'Заявка не найдена' });
  delete friendRequests[key];
  // Добавляем друг к другу
  if (!friends[fromId]) friends[fromId] = [];
  if (!friends[req.userId]) friends[req.userId] = [];
  if (!friends[fromId].includes(req.userId)) friends[fromId].push(req.userId);
  if (!friends[req.userId].includes(fromId)) friends[req.userId].push(fromId);
  persist();
  broadcastTo([fromId], { type: 'friend_request_accepted', from: req.userId });
  res.json({ ok: true });
});

// Отклонить заявку в друзья
app.post('/api/friends/request/decline', auth, (req, res) => {
  const fromId = String(req.body.from_id || '');
  const key = fromId + ':' + req.userId;
  delete friendRequests[key];
  persist();
  res.json({ ok: true });
});

// Удалить из друзей
app.delete('/api/friends/:id', auth, (req, res) => {
  const friendId = req.params.id;
  if (!friendId) return res.status(400).json({ error: 'Не указан друг' });
  if (friends[req.userId]) {
    friends[req.userId] = friends[req.userId].filter((f) => f !== friendId);
  }
  if (friends[friendId]) {
    friends[friendId] = friends[friendId].filter((f) => f !== req.userId);
  }
  persist();
  res.json({ ok: true });
});

/* ---------- Блокировка контактов ----------
   Заблокировать можно любого, кроме себя. Блокировка не удаляет историю:
   диалог остаётся, но заблокированный человек не может писать мне и звонить. */
app.post('/api/blocks/:id', auth, (req, res) => {
  const otherId = req.params.id;
  if (!otherId) return res.status(400).json({ error: 'Не указан контакт' });
  if (otherId === req.userId) return res.status(400).json({ error: 'Нельзя заблокировать себя' });
  if (!users[otherId]) return res.status(404).json({ error: 'Пользователь не найден' });
  blocksOf(req.userId).add(otherId);
  // Блокировка снимает дружбу и отзывает заявки в обе стороны — иначе заблокированный
  // остался бы в друзьях и мог писать.
  if (friends[req.userId]) friends[req.userId] = friends[req.userId].filter((f) => f !== otherId);
  if (friends[otherId]) friends[otherId] = friends[otherId].filter((f) => f !== req.userId);
  for (const k of Object.keys(friendRequests)) {
    const r = friendRequests[k];
    if ((r.from === req.userId && r.to === otherId) || (r.from === otherId && r.to === req.userId)) {
      delete friendRequests[k];
    }
  }
  broadcastUsers();
  persist();
  res.json({ ok: true, blocked: otherId });
});

app.delete('/api/blocks/:id', auth, (req, res) => {
  const otherId = req.params.id;
  blocksOf(req.userId).delete(otherId);
  broadcastUsers();
  persist();
  res.json({ ok: true, blocked: otherId });
});

app.get('/api/blocks', auth, (req, res) => {
  const list = Array.from(blocksOf(req.userId))
    .filter((id) => users[id])
    .map((id) => publicUser(users[id], req.userId));
  res.json({ blocks: list });
});
app.get('/api/friends/requests/incoming', auth, (req, res) => {
  const requests = Object.values(friendRequests)
    .filter((data) => data.to === req.userId)
    .map((data) => {
      const u = users[data.from];
      return u ? { ...data, user: publicUser(u, req.userId) } : null;
    })
    .filter(Boolean);
  res.json({ requests });
});

// Получить исходящие заявки
app.get('/api/friends/requests/outgoing', auth, (req, res) => {
  const requests = Object.values(friendRequests)
    .filter((data) => data.from === req.userId)
    .map((data) => {
      const u = users[data.to];
      return u ? { ...data, user: publicUser(u, req.userId) } : null;
    })
    .filter(Boolean);
  res.json({ requests });
});

/* ---------- Поиск и каналы ==================== */

app.get('/api/discover', auth, (req, res) => {
  const q = String(req.query.q || '').trim().toLowerCase();
  const match = (s) => !q || String(s || '').toLowerCase().includes(q);

  const chans = Object.values(channels)
    .filter((c) => c.is_public && (match(c.name) || match(c.handle) || match(c.description)))
    .map((c) => ({
      type: 'channel', id: c.id, key: channelKey(c.id), name: c.name, handle: c.handle,
      description: c.description, members: c.members.length, avatar: c.avatar,
      subscribed: c.members.includes(req.userId),
    }));

  const grs = Object.values(groups)
    .filter((g) => g.is_public && (match(g.name) || match(g.handle) || match(g.description)))
    .map((g) => ({
      type: 'group', id: g.id, key: groupKey(g.id), name: g.name, handle: g.handle,
      description: g.description, members: g.members.length,
      subscribed: g.members.includes(req.userId),
    }));

  const srvs = Object.values(servers)
    .filter((s) => s.is_public && (match(s.name) || match(s.handle) || match(s.description)))
    .map((s) => ({
      type: 'server', id: s.id, key: 'sv:' + s.id, name: s.name, handle: s.handle,
      description: s.description, members: s.members.length, avatar: s.avatar || null,
      channels: serverChannels(s.id).length,
      subscribed: s.members.includes(req.userId),
    }));

  const people = Object.values(users)
    .filter((u) => u.id !== req.userId && (match(u.name) || match(u.username)))
    .map((u) => ({ type: 'user', id: u.id, key: pairKey(req.userId, u.id), name: u.name, handle: u.username, description: u.bio }));

  res.json({ channels: chans, groups: grs, servers: srvs, users: people });
});

/* ==================== ИСТОРИЯ СООБЩЕСТВА, ПОИСК ПО ТЕЛЕФОНУ, ПРИГЛАШЕНИЯ, ГРУППОВЫЕ ЗВОНКИ ==================== */

/* ---------- Журнал событий сообщества ----------
   «История сообщества» — лента публичных событий группы/канала: создание,
   вступление по ссылке, выход, переименование, звонки. Пишется автоматически
   из точек, где меняются участники или настройки, и отдаётся отдельным
   эндпоинтом. Хранится в памяти и в DATA_FILE наравне с остальным состоянием. */

/* ---------- Пропущенные звонки ----------
   Запись ведём для звонящего в его историю тоже: «кому я звонил без ответа»
   полезно, когда человек звонит одному и тому же контакту повторно. */
function recordMissedCall(toId, fromId, video) {
  if (!toId || !fromId || toId === fromId) return;
  if (!missedCalls[toId]) missedCalls[toId] = [];
  // Дубли одного и того же звонка (переподключение, повторный offer) схлопываем.
  const recent = missedCalls[toId][missedCalls[toId].length - 1];
  if (recent && recent.from_id === fromId && Date.now() - new Date(recent.at).getTime() < 30000) return;
  missedCalls[toId].push({
    id: uuidv4(),
    from_id: fromId,
    video: !!video,
    at: new Date().toISOString(),
    read: false,
  });
  if (missedCalls[toId].length > 100) missedCalls[toId] = missedCalls[toId].slice(-100);
}

function missedCallsOf(userId) {
  return (missedCalls[userId] || []).map((c) => {
    const u = users[c.from_id];
    return {
      id: c.id,
      from_id: c.from_id,
      name: u ? u.name : 'Удалённый аккаунт',
      avatar: u ? u.avatar : null,
      video: c.video,
      at: c.at,
      read: c.read,
    };
  });
}

function logEvent(key, type, actorId, text) {
  if (!key || (!key.startsWith('g:') && !key.startsWith('c:'))) return null;
  if (!chatEvents[key]) chatEvents[key] = [];
  const ev = {
    id: uuidv4(),
    chat_key: key,
    type,
    actor_id: actorId || null,
    text: String(text || '').slice(0, 160),
    at: new Date().toISOString(),
  };
  chatEvents[key].push(ev);
  if (chatEvents[key].length > 200) chatEvents[key] = chatEvents[key].slice(-200);
  return ev;
}

function eventActor(id) {
  const u = users[id];
  return u ? u.name : 'Участник';
}

app.get('/api/chats/:key/events', auth, (req, res) => {
  const key = decodeURIComponent(req.params.key);
  if (!canAccess(req.userId, key)) return res.status(403).json({ error: 'Нет доступа к чату' });
  const list = (chatEvents[key] || []).slice(-100).reverse();
  res.json({
    chat_key: key,
    events: list.map((e) => ({
      ...e,
      actor: e.actor_id ? { id: e.actor_id, name: eventActor(e.actor_id), avatar: (users[e.actor_id] || {}).avatar || null } : null,
    })),
  });
});

/* ---------- Поиск по имени пользователя (@username) ----------
   В отличие от /discover (где поиск подстрокой по имени и хэндлу и где
   возвращаются все), здесь цель — найти конкретную регистрацию: точное
   совпадение хэндла даёт одного человека, а частичное — список кандидатов.
   Пользователи с privacy=invisible не находятся, как и в поиске по номеру. */

app.get('/api/lookup-username', auth, (req, res) => {
  const raw = String(req.query.username || req.query.q || '').trim();
  const handle = normalizeHandle(raw);
  if (!handle) {
    return res.status(400).json({ error: 'Имя пользователя должно быть не короче 4 символов: letters, digits, _' });
  }

  const visible = (u) => u.privacy !== 'invisible';
  const exact = Object.values(users).find((u) => visible(u) && u.username === handle);
  if (exact) {
    return res.json({
      found: true,
      username: handle,
      user: publicUser(exact, req.userId),
      chat_key: pairKey(req.userId, exact.id),
      is_self: exact.id === req.userId,
    });
  }

  // Точного нет — показываем похожие, чтобы можно было добрать хэндл руками.
  const candidates = Object.values(users)
    .filter((u) => visible(u) && u.id !== req.userId && u.username && u.username.includes(handle))
    .sort((a, b) => a.username.length - b.username.length || a.username.localeCompare(b.username))
    .slice(0, 12)
    .map((u) => publicUser(u, req.userId));

  res.json({ found: false, username: handle, candidates });
});

app.get('/api/lookup-phone', auth, (req, res) => {
  const raw = String(req.query.phone || '').trim();
  const phone = normalizePhone(raw);
  if (!phone) return res.status(400).json({ error: 'Введите номер телефона в формате +7 999 123-45-67' });
  const found = findUserByPhone(phone);
  if (!found) return res.json({ found: false, phone: formatPhone(phone) });
  if (found.privacy === 'invisible') return res.json({ found: false, hidden: true, phone: formatPhone(phone) });
  const meId = req.userId;
  // Скрытый номер нельзя найти и по вводу номера: иначе тумблер бесполезен.
  if (found.hide_phone && found.id !== meId) {
    return res.json({ found: false, hidden: true, phone: formatPhone(phone) });
  }
  res.json({
    found: true,
    phone: formatPhone(phone),
    user: publicUser(found, meId),
    chat_key: pairKey(meId, found.id),
    is_self: found.id === meId,
  });
});

/* ---------- Приглашения по ссылке ----------
   Админ группы/канала создаёт короткодний код. Ссылка выглядит как
   <origin>/#/join/<code>: клиент при старте читает hash и предлагает войти. */

function makeInviteCode() {
  let code;
  do { code = crypto.randomBytes(5).toString('base64url').replace(/[-_]/g, 'x').slice(0, 8); }
  while (invites[code]);
  return code;
}

function inviteCard(inv, meId) {
  const meta = chatMetaOf(inv.chat_key);
  return {
    code: inv.code,
    chat_key: inv.chat_key,
    uses: inv.uses,
    created_at: inv.created_at,
    creator: inv.creator_id ? { id: inv.creator_id, name: eventActor(inv.creator_id) } : null,
    title: meta ? meta.title : 'Сообщество',
  };
}

app.post('/api/invites', auth, (req, res) => {
  const key = String(req.body.chat_key || '');
  if (!key || (!key.startsWith('g:') && !key.startsWith('c:')))
    return res.status(400).json({ error: 'Приглашать можно только в группу или канал' });
  if (!isAdmin(req.userId, key)) return res.status(403).json({ error: 'Только владелец или админ' });
  const code = makeInviteCode();
  invites[code] = { code, chat_key: key, creator_id: req.userId, uses: 0, created_at: new Date().toISOString() };
  logEvent(key, 'invite_created', req.userId, `${eventActor(req.userId)} создал(а) ссылку-приглашение`);
  res.json({ invite: inviteCard(invites[code], req.userId) });
});

app.get('/api/invites', auth, (req, res) => {
  const key = decodeURIComponent(String(req.query.chat_key || ''));
  if (!key) return res.status(400).json({ error: 'Не указан чат' });
  if (!isAdmin(req.userId, key)) return res.status(403).json({ error: 'Только владелец или админ' });
  const list = Object.values(invites).filter((i) => i.chat_key === key);
  res.json({ invites: list.map((i) => inviteCard(i, req.userId)) });
});

app.get('/api/invites/:code', auth, (req, res) => {
  const inv = invites[req.params.code];
  if (!inv) return res.status(404).json({ error: 'Приглашение не найдено или истекло' });
  const meta = chatMetaOf(inv.chat_key);
  if (!meta) return res.status(404).json({ error: 'Сообщество недоступно' });
  const already = (meta.members || []).includes(req.userId);
  res.json({
    invite: { code: inv.code, chat_key: inv.chat_key, uses: inv.uses },
    chat: { key: inv.chat_key, type: meta.type, title: meta.title, description: meta.description, members: (meta.members || []).length },
    already_member: already,
  });
});

app.post('/api/invites/:code/join', auth, (req, res) => {
  const inv = invites[req.params.code];
  if (!inv) return res.status(404).json({ error: 'Приглашение не найдено или истекло' });
  const meta = chatMetaOf(inv.chat_key);
  if (!meta) return res.status(410).json({ error: 'Сообщество удалено' });
  if (meta.members.includes(req.userId)) {
    return res.json({ chat: chatSummary(inv.chat_key, req.userId), already: true });
  }
  meta.members.push(req.userId);
  inv.uses += 1;
  if (!chats[inv.chat_key]) chats[inv.chat_key] = [];
  logEvent(inv.chat_key, 'joined', req.userId, `${eventActor(req.userId)} присоединился(лась) по ссылке`);
  broadcastTo(membersOf(inv.chat_key), { type: 'chat_updated', chat_key: inv.chat_key });
  broadcastTo(meta.members, { type: 'users', users: usersSnapshot(req.userId) });
  res.json({ chat: chatSummary(inv.chat_key, req.userId) });
});

app.delete('/api/invites/:code', auth, (req, res) => {
  const inv = invites[req.params.code];
  if (!inv) return res.status(404).json({ error: 'Приглашение не найдено' });
  if (!isAdmin(req.userId, inv.chat_key)) return res.status(403).json({ error: 'Только владелец или админ' });
  delete invites[inv.code];
  logEvent(inv.chat_key, 'invite_revoked', req.userId, `${eventActor(req.userId)} отозвал(а) ссылку-приглашение`);
  res.json({ ok: true });
});

// Мета-карточка сообщества по ключу: тип, название, участники, описание
function chatMetaOf(key) {
  if (key.startsWith('g:')) {
    const g = groups[key.slice(2)];
    return g ? { type: 'group', title: g.name, description: g.description, members: g.members } : null;
  }
  if (key.startsWith('c:')) {
    const c = channels[key.slice(2)];
    return c ? { type: 'channel', title: c.name, description: c.description, members: c.members } : null;
  }
  return null;
}

/* ---------- Групповые звонки ----------
   Комната живёт, пока в ней есть участники. Сигнализация идёт через тот же WS,
   но рассылается всем членам комнаты (mesh: каждый с каждым). */

function callCard(call, meId) {
  return {
    id: call.id,
    chat_key: call.chat_key,
    video: !!call.video,
    host_id: call.host_id,
    host: { id: call.host_id, name: eventActor(call.host_id) },
    members: call.members.slice(),
    me_id: meId,
    started_at: call.started_at,
  };
}

app.post('/api/group-calls', auth, (req, res) => {
  const key = String(req.body.chat_key || '');
  if (!key || (!key.startsWith('g:') && !key.startsWith('c:')))
    return res.status(400).json({ error: 'Групповой звонок возможен только в группе или канале' });
  if (!membersOf(key).includes(req.userId)) return res.status(403).json({ error: 'Звонить могут только участники' });
  const meta = chatMetaOf(key);
  // Комната на чат одна: если уже идёт — присоединяемся к существующей
  let call = Object.values(groupCalls).find((c) => c.chat_key === key && c.members.length);
  if (!call) {
    const id = 'gc' + crypto.randomBytes(4).toString('hex');
    call = groupCalls[id] = {
      id,
      chat_key: key,
      host_id: req.userId,
      video: !!req.body.video,
      members: [req.userId],
      started_at: new Date().toISOString(),
    };
    logEvent(key, 'call_started', req.userId, `${eventActor(req.userId)} начал(а) групповой ${call.video ? 'видео' : 'аудио'}-звонок`);
  } else if (!call.members.includes(req.userId)) {
    call.members.push(req.userId);
  }
  const payload = { type: 'group_call', action: 'start', call: callCard(call, req.userId) };
  // Шлём всем участникам чата, а не только уже состоящим в комнате: остальные должны
  // увидеть, что идёт звонок, и получить возможность присоединиться.
  broadcastTo(membersOf(key), payload, req.userId);
  res.json({ call: callCard(call, req.userId) });
});

app.get('/api/group-calls', auth, (req, res) => {
  const key = decodeURIComponent(String(req.query.chat_key || ''));
  const call = Object.values(groupCalls).find((c) => c.chat_key === key && c.members.length);
  if (!call) return res.json({ call: null });
  res.json({ call: callCard(call, req.userId) });
});

app.post('/api/group-calls/:id/leave', auth, (req, res) => {
  const call = groupCalls[req.params.id];
  if (!call) return res.json({ ok: true });
  call.members = call.members.filter((m) => m !== req.userId);
  const payload = { type: 'group_call', action: 'leave', call_id: call.id, user_id: req.userId };
  broadcastTo(call.members, payload, req.userId);
  if (!call.members.length) {
    logEvent(call.chat_key, 'call_ended', call.host_id, 'Групповой звонок завершён');
    broadcastTo(membersOf(call.chat_key), { type: 'group_call', action: 'end', call_id: call.id });
    delete groupCalls[call.id];
  }
  res.json({ ok: true, empty: !call.members.length });
});

/* ==================== ИСТОРИИ (24 часа) ==================== */

function storyCard(s, meId) {
  return {
    ...s,
    seen: (s.views || []).includes(meId),
    views: (s.views || []).length,
  };
}

app.get('/api/stories', auth, (req, res) => {
  const now = Date.now();
  const groupsByAuthor = {};
  for (const [uid, list] of Object.entries(stories)) {
    const alive = list.filter((s) => s.expires > now).sort((a, b) => a.created_at.localeCompare(b.created_at));
    stories[uid] = stories[uid].filter((s) => s.expires > now);
    if (!stories[uid].length) { delete stories[uid]; continue; }
    const u = users[uid];
    if (!u) continue;
    groupsByAuthor[uid] = {
      user: publicUser(u, req.userId),
      items: alive.map((s) => storyCard(s, req.userId)),
    };
  }
  const out = Object.values(groupsByAuthor);
  out.sort((a, b) => (a.user.id === req.userId ? -1 : b.user.id === req.userId ? 1 : b.items[b.items.length - 1].created_at.localeCompare(a.items[a.items.length - 1].created_at)));
  res.json({ stories: out });
});

app.post('/api/stories', auth, (req, res) => {
  const { kind = 'photo', media = null, caption = '' } = req.body;
  if (!['photo', 'video', 'text'].includes(kind)) return res.status(400).json({ error: 'Неверный тип истории' });
  if (kind !== 'text' && !(media && media.url)) return res.status(400).json({ error: 'Нет вложения' });
  if (!['photo', 'video'].includes(kind) && !String(caption || '').trim()) return res.status(400).json({ error: 'Нет текста истории' });

  const story = {
    id: uuidv4(),
    author_id: req.userId,
    kind,
    media: media || null,
    caption: String(caption || '').slice(0, 200),
    created_at: new Date().toISOString(),
    expires: Date.now() + STORY_TTL,
    views: [],
  };
  if (!stories[req.userId]) stories[req.userId] = [];
  stories[req.userId].push(story);

  broadcast({ type: 'story_new', story: storyCard(story, req.userId) });
  res.json({ story: storyCard(story, req.userId) });
});

app.post('/api/stories/:id/view', auth, (req, res) => {
  for (const list of Object.values(stories)) {
    const s = list.find((x) => x.id === req.params.id);
    if (s) {
      if (s.author_id !== req.userId && !s.views.includes(req.userId)) s.views.push(req.userId);
      return res.json({ ok: true, views: s.views.length });
    }
  }
  res.status(404).json({ error: 'История не найдена' });
});

app.delete('/api/stories/:id', auth, (req, res) => {
  const list = stories[req.userId] || [];
  const idx = list.findIndex((s) => s.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: 'История не найдена' });
  const [removed] = list.splice(idx, 1);
  if (!list.length) delete stories[req.userId];
  broadcast({ type: 'story_deleted', story_id: removed.id });
  res.json({ ok: true });
});

/* ==================== УДАЛЕНИЕ СООБЩЕНИЙ ==================== */

app.delete('/api/messages/:id', auth, (req, res) => {
  const key = decodeURIComponent(String(req.query.chat_key || ''));
  const candidates = key && chats[key] ? [[key, chats[key]]] : Object.entries(chats);
  for (const [chatKey, list] of candidates) {
    const idx = list.findIndex((m) => m.id === req.params.id);
    if (idx === -1) continue;
    const msg = list[idx];
    const mine = msg.sender_id === req.userId;
    if (!mine && !isAdmin(req.userId, chatKey)) return res.status(403).json({ error: 'Удалить можно только своё сообщение' });
    if (!canAccess(req.userId, chatKey, { write: true })) return res.status(403).json({ error: 'Нет доступа к чату' });
    const [removed] = list.splice(idx, 1);
    if (pins[chatKey]?.message_id === removed.id) delete pins[chatKey];
    broadcastTo(membersOf(chatKey), { type: 'delete', message_id: removed.id, chat_key: chatKey });
    return res.json({ ok: true });
  }
  res.status(404).json({ error: 'Сообщение не найдено' });
});

/* ==================== WEBSOCKET ====================
   Один и тот же обработчик вешаем на оба сервера: страница, открытая по
   https://192.168.x.x:3443, соединяется по wss на том же порту. Иначе камера
   работает, а сообщения и звонки — нет. */

function handleSocket(ws, req) {
  const url = new URL(req.url, 'http://localhost');
  const token = url.searchParams.get('token');
  const userId = token && sessions.get(token);
  if (!userId || !users[userId]) return ws.close();

  if (!sockets.has(userId)) sockets.set(userId, new Set());
  const set = sockets.get(userId);
  const firstConnection = set.size === 0;
  set.add(ws);
  ws.userId = userId;
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });

  if (firstConnection) {
    users[userId].last_seen = new Date().toISOString();
    broadcastUsers();
  }
  ws.send(JSON.stringify({ type: 'users', users: usersSnapshot(userId) }));

  // Пропущенные звонки отдаём при подключении: человек, который был офлайн,
  // узнаёт о них сразу, а не когда сам об этом вспомнит.
  const missed = missedCallsOf(userId).filter((c) => !c.read);
  if (missed.length) {
    ws.send(JSON.stringify({ type: 'missed_calls', missed }));
  }

  ws.on('message', (raw) => {
    let data;
    try { data = JSON.parse(raw.toString()); } catch { return; }

    switch (data.type) {
      case 'typing': {
        const key = data.chat_key;
        if (!key) break;
        broadcastTo(recipientsOf(key, userId), { type: 'typing', chat_key: key, user_id: userId });
        break;
      }

      case 'read': {
        const key = data.chat_key;
        if (!key) break;
        if (key.startsWith('c:')) {
          const list = chats[key] || [];
          const last = list[list.length - 1];
          if (last) settingsOf(key, userId).last_read_at = last.created_at;
          break;
        }
        const list = chats[key] || [];
        let changed = false;
        list.forEach((m) => {
          if (m.sender_id !== userId && m.status !== 'read') { m.status = 'read'; changed = true; }
        });
        if (changed) {
          broadcastTo(recipientsOf(key, userId), { type: 'read_all', chat_key: key, reader_id: userId });
        }
        break;
      }

      // ---- Сигнализация WebRTC для аудио/видеозвонков ----
      case 'call': {
        const to = data.to;
        if (!to || !users[to]) break;
        // Заблокированный не может позвонить:offer отклоняется сразу,
        // чтобы у звонящего не висели гудки в пустоту.
        if (isBlockedBy(userId, to)) {
          send(userId, { type: 'call', action: 'reject', call_id: data.call_id, to, reason: 'blocked' });
          break;
        }
        const relay = {
          type: 'call',
          action: data.action,           // offer | answer | ice | reject | ended | ringing
          call_id: data.call_id,
          from: userId,
          from_name: users[userId].name,
          from_avatar: users[userId].avatar,
          video: !!data.video,
          sdp: data.sdp,
          candidate: data.candidate,
          reason: data.reason,
        };
        if (data.action === 'offer') {
          if (!isOnline(to)) {
            // Абонент офлайн: звонок не теряем, а кладём в пропущенные. Когда
            // он подключится, увидит, что ему звонили, и сможет перезвонить.
            recordMissedCall(to, userId, !!data.video);
            send(userId, { type: 'call', action: 'missed', call_id: data.call_id, to });
            break;
          }
        }
        broadcastTo(recipientsOf(data.chat_key || pairKey(userId, to), userId), relay);
        if (data.action === 'offer') send(userId, relay); // дублируем другим вкладкам звонящего
        break;
      }

      // ---- Mesh-сигнализация группового звонка: ретрансляция всем, кроме отправителя ----
      case 'group_call': {
        const call = groupCalls[data.call_id];
        if (!call) break;
        if (!call.members.includes(userId)) break;
        if (data.action === 'leave') {
          call.members = call.members.filter((m) => m !== userId);
          broadcastTo(call.members, { type: 'group_call', action: 'leave', call_id: call.id, user_id: userId });
          if (!call.members.length) {
            logEvent(call.chat_key, 'call_ended', call.host_id, 'Групповой звонок завершён');
            delete groupCalls[call.id];
          }
          break;
        }
        const relay = {
          type: 'group_call',
          action: data.action,           // offer | answer | ice
          call_id: call.id,
          from: userId,
          from_name: users[userId].name,
          target: data.target || null,   // ретранслируем только адресату, если он в комнате
          sdp: data.sdp,
          candidate: data.candidate,
        };
        const audience = relay.target && call.members.includes(relay.target)
          ? [relay.target]
          : call.members;
        broadcastTo(audience, relay, userId);
        break;
      }

      default:
        break;
    }
  });

  const cleanup = () => {
    const s = sockets.get(userId);
    if (!s) return;
    s.delete(ws);
    if (s.size === 0) {
      sockets.delete(userId);
      users[userId].last_seen = new Date().toISOString();
      broadcastUsers();
    }
  };
  ws.on('close', cleanup);
  ws.on('error', cleanup);
}

const wss = new WebSocketServer({ server });
wss.on('connection', handleSocket);
let httpsWss = null;

const heartbeat = setInterval(() => {
  for (const [, set] of sockets) {
    for (const ws of set) {
      if (!ws.isAlive) { ws.terminate(); continue; }
      ws.isAlive = false;
      try { ws.ping(); } catch { /* игнорируем */ }
    }
  }
}, 25000);
wss.on('close', () => clearInterval(heartbeat));
if (httpsWss) httpsWss.on('close', () => clearInterval(heartbeat));

/* ==================== ОШИБКИ ЗАГРУЗКИ ==================== */

// multer бросает MulterError (размер, число файлов, поле), и без этого обработчика
// Express отдаёт 500 с HTML-страницей стека — браузер показывает «Ошибка сервера»
// вместо понятной причины. Клиент ждёт JSON, поэтому отвечаем 413/400 с текстом.
app.use('/api', (err, req, res, next) => {
  if (!err) return next();
  if (err instanceof multer.MulterError) {
    if (err.code === 'LIMIT_FILE_SIZE') {
      return res.status(413).json({
        error: `Файл больше ${config.upload.maxSizeMb} МБ. Видео сожмите или загрузите файлом.`,
        code: err.code,
        max_mb: config.upload.maxSizeMb,
      });
    }
    if (err.code === 'LIMIT_FILE_COUNT') {
      return res.status(400).json({ error: 'За один раз можно отправить не больше 10 файлов.', code: err.code });
    }
    if (err.code === 'LIMIT_UNEXPECTED_FILE') {
      return res.status(400).json({ error: 'Неожиданное поле файла: ' + err.field, code: err.code });
    }
    return res.status(400).json({ error: 'Не удалось загрузить файл: ' + err.message, code: err.code });
  }
  // Обрыв соединения во время загрузки (пользователь отменил, сеть пропала).
  if (/aborted|ECONNRESET|ETIMEDOUT/i.test(err.message || '')) {
    return res.status(499).json({ error: 'Загрузка прервана. Попробуйте снова.' });
  }
  console.error('Ошибка запроса ' + req.method + ' ' + req.originalUrl + ':', err.message);
  return res.status(500).json({ error: err.message || 'Внутренняя ошибка сервера' });
});

/* ==================== БОЕВОЙ СЕРТИФИКАТ ДОМЕНА ==================== */

/* Ищет готовый сертификат домена: сначала явные пути из конфига, затем стандартные
   раскладки certbot (certs/live/<домен>/) и win-acme (certs/<домен>.pem).
   Возвращает { key, cert, source } или null — вызывающий тогда поднимает
   самоподписанный сертификат для локальной сети. */
function loadPublicTls() {
  const domain = config.https.domain;
  const candidates = [];
  if (config.https.certFile && config.https.keyFile) {
    candidates.push([config.https.certFile, config.https.keyFile, 'TLS_CERT_FILE/TLS_KEY_FILE']);
  }
  if (domain) {
    const live = path.join(config.https.dir, 'live', domain);
    candidates.push([path.join(live, 'fullchain.pem'), path.join(live, 'privkey.pem'), 'certbot']);
    candidates.push([path.join(live, 'cert.pem'), path.join(live, 'privkey.pem'), 'certbot']);
    candidates.push([path.join(config.https.dir, domain + '.pem'), path.join(config.https.dir, domain + '-key.pem'), 'win-acme']);
  }
  for (const [certPath, keyPath, source] of candidates) {
    try {
      const cert = fs.readFileSync(certPath, 'utf8');
      const key = fs.readFileSync(keyPath, 'utf8');
      const x = new crypto.X509Certificate(cert.includes('-----BEGIN') ? cert : Buffer.from(cert));
      if (new Date(x.validTo).getTime() < Date.now()) {
        console.log('  Сертификат ' + domain + ' просрочен (' + x.validTo + '), обновите его');
        continue;
      }
      publicTlsLoaded = true;
      return { key, cert, source, notAfter: new Date(x.validTo) };
    } catch { /* этого варианта нет — пробуем следующий */ }
  }
  return null;
}

/* ==================== SPA ==================== */

app.get(/^(?!\/api|\/ws|\/uploads|\/auth).*/, (_req, res) => {
  res.sendFile(path.join(__dirname, 'client', 'dist', 'index.html'));
});

const PORT = process.env.PORT || 3000;
function onHttpUp() {
  // PORT может быть 0 (Electron просит свободный порт) — берём реальный из сокета
  const real = server.address().port;
  const gw = smsGateway();
  // При реальном шлюзе писать про demo вредно: админ ищет глазами именно эту
  // строку, чтобы понять, подхватились ли ключи из secrets.js.
  const smsLine = config.sms.provider === 'demo'
    ? 'demo (код показывается на экране)'
    : `${config.sms.provider} — ${gw.name}: ` +
      (gw.ready ? 'ключи заданы' : 'НЕ хватает ' + gw.missing.join(', ') + ' (подробности: npm run doctor)');
  console.log('\n  MAXgram запущен: http://localhost:' + real);
  console.log('  SMS-провайдер: ' + smsLine + '\n');

  // HTTPS вторым портом. Ошибку не валим: без него мессенджер работает, просто
  // камера на других устройствах будет недоступна — об этом скажет экран сети.
  if (!config.https.enabled) return;

  // Боевой сертификат домена важнее самоподписанного: с ним адрес чистый
  // (https://maxgram.ru без порта) и браузер не показывает предупреждение.
  const publicTls = config.https.domain ? loadPublicTls() : null;
  if (publicTls) {
    try {
      const srv = https.createServer({ key: publicTls.key, cert: publicTls.cert }, app);
      // wss поднимаем только после успешного listen: WebSocketServer с опцией
      // server переизлучает ошибки сервера, а необработанный 'error' роняет процесс.
      let listening = false;
      srv.on('error', (e) => {
        if (listening) return;
        console.log('  HTTPS на ' + config.https.publicPort + ' не поднялся: ' + e.message);
        httpsServer = null;
        publicTlsLoaded = false;
        startLocalHttps();
      });
      srv.listen(config.https.publicPort, () => {
        listening = true;
        httpsServer = srv;
        httpsWss = new WebSocketServer({ server: srv });
        httpsWss.on('connection', handleSocket);
        httpsWss.on('close', () => clearInterval(heartbeat));
        httpsWss.on('error', (e) => console.log('  HTTPS websocket: ' + e.message));
        const hp = srv.address().port;
        httpsCertInfo = { port: hp, hosts: [config.https.domain], created: false, notAfter: publicTls.notAfter, public: true };
        console.log('  HTTPS (боевой сертификат, ' + publicTls.source + '): https://' +
          config.https.domain + (hp === 443 ? '' : ':' + hp));
        console.log('  Действует до ' + publicTls.notAfter.toLocaleDateString('ru-RU') + ' — браузер не ругается.');
        if (hp === 443) console.log('  http-адрес теперь сам редиректится на https.\n');
        else console.log('');
      });
      return;
    } catch (e) {
      console.log('  Боевой сертификат не подошёл: ' + e.message);
      publicTlsLoaded = false;
    }
  }
  startLocalHttps();
}

/* Порт фиксирован (3700 в десктопе), чтобы origin не менялся между запусками:
   localStorage хранит токен входа, а он привязан к адресу. Но если порт всё же
   занят (висит прежний процесс, другое приложение) — не падаем, а берём свободный.
   Это редкий случай; в обычном приложении порт стабилен и вход сохраняется. */
let httpRetried = false;
server.on('error', (e) => {
  if (e.code === 'EADDRINUSE' && !httpRetried) {
    httpRetried = true;
    console.log('  Порт ' + PORT + ' занят, HTTP берёт свободный');
    server.listen(0, onHttpUp);
    return;
  }
  console.log('  HTTP не поднялся: ' + e.message);
});
server.listen(PORT, onHttpUp);

// Локальный HTTPS: самоподписанный сертификат на отдельном порту. Нужен, чтобы
// камера и микрофон работали в домашней сети до появления боевого сертификата.
//
// Порт по умолчанию фиксирован (3443), чтобы адрес не менялся между запусками:
// его диктуют другим устройствам и запоминают. Но в десктопе рядом с обычным
// сервером он бывает занят — тогда второй экземпляр молча оставался без HTTPS и
// экран «Доступ по сети» писал, что камера не заработает. Поэтому при занятом
// порте поднимаемся на свободном, а не отключаем HTTPS вовсе.
function startLocalHttps(port = config.https.port, retried = false) {
  if (!config.https.enabled || httpsServer) return;
  try {
    const hosts = lanAddresses();
    const { key, cert, created, notAfter } = ensureCert(config.https.dir, { hosts });
    const srv = https.createServer({ key, cert }, app);
    // WebSocketServer с опцией server переизлучает ошибки сервера как свои,
    // а необработанный 'error' в Node роняет процесс. Поэтому вешаем wss только
    // после успешного listen, когда порт уже наш.
    let listening = false;
    srv.on('error', (e) => {
      if (listening) return;
      httpsServer = null;
      httpsCertInfo = null;
      if (e.code === 'EADDRINUSE' && !retried) {
        console.log('  Порт ' + port + ' занят, HTTPS берёт свободный');
        startLocalHttps(0, true);
        return;
      }
      console.log('  HTTPS не поднялся: ' + e.message);
    });
    srv.listen(port, () => {
      listening = true;
      httpsServer = srv;
      httpsWss = new WebSocketServer({ server: srv });
      httpsWss.on('connection', handleSocket);
      httpsWss.on('close', () => clearInterval(heartbeat));
      httpsWss.on('error', (e) => console.log('  HTTPS websocket: ' + e.message));
      const hp = srv.address().port;
      httpsCertInfo = { port: hp, hosts, created, notAfter };
      const where = hosts.length ? hosts.map((ip) => `https://${ip}:${hp}`).join('  ') : `https://localhost:${hp}`;
      console.log('  HTTPS для камеры и звонков: ' + where);
      console.log('  Сертификат ' + (created ? 'создан' : 'переиспользован') + ', действует до ' +
        notAfter.toLocaleDateString('ru-RU') + ' (принять один раз в браузере)\n');
    });
  } catch (e) {
    console.log('  HTTPS не поднялся: ' + e.message + '\n');
  }
}

// Для десктоп-обёртки (electron/main.js), которая подключает сервер как модуль
module.exports = { app, server };
