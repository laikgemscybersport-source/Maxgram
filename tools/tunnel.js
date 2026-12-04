// tools/tunnel.js — Cloudflare Tunnel для maxgram.ru (вариант B)
//
// Пробрасывает maxgram.ru на локальный сервер без открытия портов и без
// сертификатов: HTTPS терминирует Cloudflare, до origin идёт http://localhost.
//
//   node tools/tunnel.js check                — что мешает запустить туннель прямо сейчас
//   node tools/tunnel.js setup [имя]          — создать туннель + DNS + конфиг (нужен cloudflared login)
//   node tools/tunnel.js token <токен>        — сохранить токен из дашборда Cloudflare (проще всего)
//   node tools/tunnel.js run [--port=N]       — запустить туннель
//   node tools/tunnel.js status               — состояние туннеля и проверка домена
//   node tools/tunnel.js delete               — удалить туннель и записи
//   node tools/tunnel.js quick [--port=N]     — временный URL без домена (для проверки)
//
// Два пути настройки, выбирайте по удобству:
//   A) token — создаёте туннель в дашборде One (Zero Trust → Networks → Tunnels),
//      копируете туда же командy `cloudflared run --token ...`. Прав на создание
//      зоны не нужно. Работает даже когда maxgram.ru ещё не в Cloudflare.
//   B) setup — требует `cloudflared login` и чтобы домен уже был зоной Cloudflare
//      с правами Zone:DNS:Edit. Текущий токен в cert.pem видит только voyach.ru.
//
// После появления хоста в DNS: node tools/tunnel.js status покажет, отвечает ли домен.

'use strict';

const fs = require('fs');
const path = require('path');
const http = require('http');
const { execFileSync, execSync, spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const CF_DIR = path.join(ROOT, 'certs', 'cloudflare');
const CONF_FILE = path.join(CF_DIR, 'config.yml');
const STATE_FILE = path.join(CF_DIR, 'state.json');
const CF = path.join(ROOT, 'bin', 'cloudflared.exe');
// Родительский cloudflared хранит cert.pem и credentials здесь
const HOME_CF = path.join(process.env.USERPROFILE || process.env.HOME || '', '.cloudflared');

const argv = process.argv.slice(2);
const cmd = argv[0] || 'check';
const flags = argv.filter((a) => a.startsWith('--'));
const positional = argv.filter((a) => !a.startsWith('--'));
const getFlag = (name, def) => {
  const f = flags.find((x) => x.startsWith('--' + name + '='));
  return f ? f.split('=').slice(1).join('=') : def;
};

function log(...args) { console.log('[tunnel]', ...args); }
function die(msg) { console.error('[tunnel] ОШИБКА: ' + msg); process.exit(1); }

function needCloudflared() {
  if (!fs.existsSync(CF)) die('bin/cloudflared.exe не найден — скачайте cloudflared для Windows в bin/');
}

// args передаём массивом: execFileSync не использует оболочку, кавычки не нужны
function cli(args, opts = {}) {
  try {
    const out = execFileSync(CF, args, {
      encoding: 'utf8',
      cwd: ROOT,
      stdio: opts.silent ? ['ignore', 'pipe', 'pipe'] : 'inherit',
      timeout: opts.timeout || 60000,
      env: { ...process.env, ...(opts.env || {}) },
    });
    return out || '';
  } catch (e) {
    const detail = String(e.stderr || e.message || '').trim();
    if (opts.silent) throw new Error(detail || 'cloudflared завершился с ошибкой');
    die('cloudflared ' + args.join(' ') + ' — ' + (detail.split('\n').slice(-3).join(' ') || 'ошибка'));
  }
}

/* ==================== домен ==================== */

function cleanDomain(v) {
  return String(v || '').trim()
    .replace(/^https?:\/\//i, '')
    .replace(/^www\./i, '')
    .replace(/\/.*$/, '')
    .toLowerCase();
}

function configuredDomain() {
  if (process.env.DOMAIN) return cleanDomain(process.env.DOMAIN);
  try {
    const s = require(path.join(ROOT, 'secrets.js'));
    if (s && s.domain) return cleanDomain(s.domain);
  } catch { /* secrets.js может отсутствовать */ }
  try {
    const cfg = require(path.join(ROOT, 'config.js'));
    if (cfg && cfg.https && cfg.https.domain) return cleanDomain(cfg.https.domain);
  } catch { /* конфиг не прочитался — не критично */ }
  return 'maxgram.ru';
}

function originUrl() {
  const port = getFlag('port', process.env.PORT || 3000);
  return 'http://127.0.0.1:' + port;
}

/* ==================== состояние ==================== */

function readState() {
  try { return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')); } catch { return {}; }
}

function writeState(patch) {
  fs.mkdirSync(CF_DIR, { recursive: true });
  const st = Object.assign(readState(), patch);
  fs.writeFileSync(STATE_FILE, JSON.stringify(st, null, 2), { mode: 0o600 });
  return st;
}

// ingress-конфиг для локального запуска: хост → наш сервер, остальное 404
function writeIngressConfig(hostname, tunnelId, credFile) {
  fs.mkdirSync(CF_DIR, { recursive: true });
  const yml = [
    '# Создан tools/tunnel.js — правьте через него, а не руками',
    'tunnel: ' + tunnelId,
    'credentials-file: ' + credFile.replace(/\\/g, '\\\\'),
    '',
    'ingress:',
    '  - hostname: ' + hostname,
    '    service: ' + originUrl(),
    '  - service: http_status:404',
    '',
  ].join('\n');
  fs.writeFileSync(CONF_FILE, yml);
  return yml;
}

/* ==================== check ==================== */

// Отвечает на главный вопрос пользователя: почему домен ещё не работает
function cmdCheck() {
  needCloudflared();
  const domain = configuredDomain();
  const st = readState();
  log('Домен из конфига: ' + domain);

  // 1. cloudflared
  try {
    const v = execSync(`"${CF}" --version`, { encoding: 'utf8' }).split('\n')[0];
    log('cloudflared: ' + v.trim());
  } catch { log('cloudflared: НЕ РАБОТАЕТ'); }

  // 2. локальный сервер
  const origin = originUrl();
  const local = new Promise((resolve) => {
    const req = http.get(origin, (res) => { resolve('отвечает (HTTP ' + res.statusCode + ')'); res.resume(); });
    req.on('error', (e) => resolve('не отвечает (' + e.code + ')'));
    req.setTimeout(4000, () => { req.destroy(); resolve('таймаут'); });
  });

  // 3. cert.pem — есть ли доступ к нужной зоне
  const certPem = path.join(HOME_CF, 'cert.pem');
  if (fs.existsSync(certPem)) {
    try {
      const b64 = fs.readFileSync(certPem, 'utf8').replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
      const j = JSON.parse(Buffer.from(b64, 'base64').toString());
      log('cert.pem: токен привязан к зоне ' + j.zoneID + ' (аккаунт ' + j.accountID + ')');
      log('  Если это не зона ' + domain + ' — команда setup не сможет создать DNS-запись, используйте token.');
    } catch { log('cert.pem: не удалось разобрать — права на зоны неизвестны'); }
  } else {
    log('cert.pem: нет — команда setup не сработает, используйте token');
  }

  // 4. DNS домена
  const dns = new Promise((resolve) => {
    const req = require('https').get('https://dns.google/resolve?name=' + domain + '&type=A', (res) => {
      let d = '';
      res.on('data', (c) => d += c);
      res.on('end', () => {
        try {
          const j = JSON.parse(d);
          const ans = (j.Answer || []).filter((a) => a.type === 1 || a.type === 5).map((a) => a.data);
          resolve(j.Status === 0 && ans.length ? 'указывает на ' + ans.join(', ') : 'не настроен (Status ' + j.Status + ')');
        } catch { resolve('не удалось проверить DNS'); }
      });
    });
    req.on('error', () => resolve('нет интернета для DNS-запроса'));
    req.setTimeout(6000, () => { req.destroy(); resolve('таймаут DNS'); });
  });

  Promise.all([local, dns]).then(([localRes, dnsRes]) => {
    log('Локальный сервер ' + origin + ': ' + localRes);
    log('DNS ' + domain + ': ' + dnsRes);
    log('Туннель настроен: ' + (st.name ? st.name + ' (' + (st.tunnel_id || 'без ID') + ')' : 'нет'));
    log('');
    if (dnsRes.indexOf('не настроен') === 0) {
      log('Главная загвоздка — DNS. Ни один из вариантов не заработает, пока');
      log('maxgram.ru не указывает на этот компьютер:');
      log('  1. У регистратора (REGRU) NS стоят ns1/ns2.webdomain.ru, и зона там не создана');
      log('     → заведите в панели webdomain A-запись maxgram.ru и www на внешний IP,');
      log('     либо перенесите домен в Cloudflare и правьте NS там.');
      log('  2. Вариант B (туннель) дополнительно требует, чтобы домен был зоной Cloudflare.');
      log('  3. Вариант A (Let\'s Encrypt) требует доступного порта 80 (проброс на роутере).');
    } else if (localRes.indexOf('не отвечает') === 0) {
      log('DNS в порядке, но локальный сервер не запущен: node server.js');
    } else {
      log('Похоже, всё готово — запускайте: node tools/tunnel.js run');
    }
  });
}

/* ==================== token (рекомендуемый путь) ==================== */

function cmdToken(tokenArg) {
  needCloudflared();
  let token = tokenArg;
  if (!token) {
    // Токен может быть спрятан в выводе дашборда: вытаскиваем после --token
    const raw = fs.existsSync(path.join(CF_DIR, 'token.txt')) ? fs.readFileSync(path.join(CF_DIR, 'token.txt'), 'utf8').trim() : '';
    token = process.env.CF_TUNNEL_TOKEN || process.env.TUNNEL_TOKEN || raw;
  }
  if (!token) {
    log('Токен не передан.');
    log('Как получить: https://one.dash.cloudflare.com → Networks → Tunnels → Create tunnel');
    log('→ Cloudflared → скопировать строку после --token и выполнить:');
    log('  node tools/tunnel.js token "eyJ..."');
    log('');
    log('Либо сохраните токен в certs/cloudflare/token.txt (файл в .gitignore).');
    process.exit(1);
  }

  // argfile: токен не попадает в argv/список процессов и не светится в истории команд
  fs.mkdirSync(CF_DIR, { recursive: true });
  const tokenFile = path.join(CF_DIR, 'token.txt');
  fs.writeFileSync(tokenFile, token.trim() + '\n', { mode: 0o600 });
  const st = writeState({ mode: 'token', token_file: tokenFile, updated: new Date().toISOString() });
  log('Токен сохранён: ' + path.relative(ROOT, tokenFile));
  log('Запуск: node tools/tunnel.js run');
  log('');
  log('Не забудьте в дашборде добавить Public Hostname:');
  log('  Domain: ' + configuredDomain() + '   Service: ' + originUrl());
  if (st.name) log('(или используйте существующий туннель ' + st.name + ')');
}

/* ==================== setup (cloudflared login) ==================== */

function cmdSetup(nameArg) {
  needCloudflared();
  const domain = configuredDomain();
  const name = nameArg || 'maxgram';
  const certPem = path.join(HOME_CF, 'cert.pem');
  if (!fs.existsSync(certPem)) {
    die('Нет ' + certPem + '. Выполните: bin\\cloudflared.exe tunnel login (откроется браузер)');
  }

  log('Создаю туннель "' + name + '" (нужны права Tunnel:Edit в аккаунте)...');
  let out = '';
  try { out = cli(['tunnel', '--no-autoupdate', 'create', name], { silent: true }); }
  catch (e) { die('Не создал: ' + e.message + '\n  Скорее всего токен из cert.pem не видит нужную зону — используйте node tools/tunnel.js token'); }
  log(out.trim());

  const idMatch = out.match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/);
  if (!idMatch) die('Не нашёл Tunnel ID в выводе cloudflared');
  const tunnelId = idMatch[1];
  const cred = path.join(HOME_CF, tunnelId + '.json');

  writeState({ mode: 'local', name, tunnel_id: tunnelId, domain, credentials_file: cred, created: new Date().toISOString() });
  writeIngressConfig(domain, tunnelId, cred);
  log('Ingress-конфиг: ' + path.relative(ROOT, CONF_FILE) + ' → ' + originUrl());

  log('Привязываю DNS-имя ' + domain + ' (нужны права Zone:DNS:Edit для этой зоны)...');
  try {
    cli(['tunnel', '--no-autoupdate', 'route', 'dns', '--config', CONF_FILE, name, domain], { silent: true });
    log('CNAME создан ✓');
  } catch (e) {
    log('Не вышло: ' + String(e.message).split('\n').slice(0, 2).join(' '));
    log('Это ожидаемо, если maxgram.ru ещё не подключён к Cloudflare.');
    log('Запишите CNAME вручную, когда зона появится:');
    log('  ' + domain + ' → ' + tunnelId + '.cfargotunnel.com');
  }
  log('');
  log('Запуск: node tools/tunnel.js run');
}

/* ==================== run ==================== */

function cmdRun() {
  needCloudflared();
  const st = readState();
  if (!st.mode) die('Туннель не настроен. node tools/tunnel.js token <токен>  или  node tools/tunnel.js setup');

  const args = ['tunnel', '--no-autoupdate', 'run'];
  let child;
  if (st.mode === 'token') {
    const file = st.token_file || path.join(CF_DIR, 'token.txt');
    const token = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim() : '';
    if (!token) die('Файл с токеном потерян (' + path.relative(ROOT, file) + '). Запишите токен заново: node tools/tunnel.js token "eyJ..."');
    log('Запускаю туннель из дашборда Cloudflare → ' + originUrl());
    // TUNNEL_TOKEN — штатная переменная cloudflared: токен не виден в списке процессов
    child = spawn(CF, args, { cwd: ROOT, stdio: 'inherit', env: { ...process.env, NO_AUTOUPDATE: 'true', TUNNEL_TOKEN: token } });
  } else {
    if (!fs.existsSync(CONF_FILE)) die('Нет ' + path.relative(ROOT, CONF_FILE) + '. Выполните: node tools/tunnel.js setup');
    log('Запускаю туннель ' + (st.name || st.tunnel_id) + ' → ' + originUrl());
    child = spawn(CF, args.concat(['--config', CONF_FILE]), { cwd: ROOT, stdio: 'inherit', env: { ...process.env, NO_AUTOUPDATE: 'true' } });
  }

  child.on('exit', (code) => {
    if (code) log('cloudflared завершился с кодом ' + code);
    process.exit(code || 0);
  });
  process.on('SIGINT', () => { child.kill(); process.exit(0); });
}

/* ==================== status ==================== */

function cmdStatus() {
  needCloudflared();
  const st = readState();
  const domain = configuredDomain();
  if (!st.mode) { log('Туннель не настроен. node tools/tunnel.js token <токен>  или  setup'); }
  else {
    log('Режим: ' + st.mode + (st.name ? ' (туннель ' + st.name + ', id ' + (st.tunnel_id || 'в дашборде') + ')' : ''));
    try {
      const out = cli(['tunnel', '--no-autoupdate', 'list', '-o', 'json'], { silent: true });
      const list = JSON.parse(out || '[]');
      const mine = list.find((t) => st.tunnel_id ? t.uuid === st.tunnel_id : t.name === st.name);
      if (mine) log('Статус в Cloudflare: ' + (mine.status || 'unknown') + ', соединений: ' + (mine.connections != null ? mine.connections : '?'));
      else log('Туннель не найден в списке аккаунта (токен видит другую зону?)');
    } catch (e) { log('Не удалось получить список туннелей: ' + String(e.message).split('\n')[0]); }
  }

  // И главное — отвечает ли домен снаружи
  return new Promise((resolve) => {
    const req = require('https').get('https://dns.google/resolve?name=' + domain + '&type=A', (res) => {
      let d = '';
      res.on('data', (c) => d += c);
      res.on('end', () => {
        try {
          const j = JSON.parse(d);
          const ans = (j.Answer || []).filter((a) => a.type === 1 || a.type === 5).map((a) => a.data);
          log('DNS ' + domain + ': ' + (j.Status === 0 && ans.length ? ans.join(', ') : 'не настроен'));
        } catch { log('DNS ' + domain + ': не удалось проверить'); }
        resolve();
      });
    });
    req.on('error', () => { log('DNS ' + domain + ': нет связи'); resolve(); });
    req.setTimeout(6000, () => { req.destroy(); log('DNS ' + domain + ': таймаут'); resolve(); });
  });
}

/* ==================== delete ==================== */

function cmdDelete() {
  needCloudflared();
  const st = readState();
  if (!st.mode) { log('Нечего удалять — туннель не настроен.'); return; }
  if (st.mode === 'local' && (st.name || st.tunnel_id)) {
    try { cli(['tunnel', '--no-autoupdate', 'delete', '--force', st.tunnel_id || st.name], { silent: true }); log('Туннель удалён.'); }
    catch (e) { log('Не удалось удалить туннель: ' + String(e.message).split('\n')[0]); log('Удалите в дашборде: One → Networks → Tunnels.'); }
  } else {
    log('Режим token: туннель живёт в дашборде Cloudflare — удалите его там (One → Networks → Tunnels).');
  }
  for (const f of [CONF_FILE, path.join(CF_DIR, 'token.txt'), STATE_FILE]) { try { fs.unlinkSync(f); } catch { } }
  log('Локальные файлы убраны: ' + path.relative(ROOT, CF_DIR));
}

/* ==================== quick ==================== */

function cmdQuick() {
  needCloudflared();
  log('Временный туннель (поддомен trycloudflare.com) → ' + originUrl());
  log('Годится проверить звонки/камеру снаружи, но для maxgram.ru не подходит:');
  log('адрес меняется при каждом запуске и сертификат выдаёт Cloudflare для своего домена.');
  const child = spawn(CF, ['tunnel', '--no-autoupdate', '--url', originUrl()], { cwd: ROOT, stdio: 'inherit' });
  child.on('exit', (code) => process.exit(code || 0));
  process.on('SIGINT', () => { child.kill(); process.exit(0); });
}

/* ==================== запуск ==================== */

switch (cmd) {
  case 'check': cmdCheck(); break;
  case 'setup': cmdSetup(positional[0]); break;
  case 'token': cmdToken(positional[0]); break;
  case 'run': cmdRun(); break;
  case 'status': cmdStatus(); break;
  case 'delete': cmdDelete(); break;
  case 'quick': cmdQuick(); break;
  default:
    console.log(`
Использование:
  node tools/tunnel.js check                 — почему домен ещё не работает (начните с этого)
  node tools/tunnel.js token "<токен>"       — туннель из дашборда Cloudflare (рекомендую)
  node tools/tunnel.js setup [имя]           — туннель через cloudflared login
  node tools/tunnel.js run [--port=3000]     — запустить
  node tools/tunnel.js status                — состояние + DNS
  node tools/tunnel.js delete                — убрать настройки
  node tools/tunnel.js quick                 — временный trycloudflare-адрес

Флаги: --port=N  (куда туннелить, по умолчанию 3000), DOMAIN, CF_TUNNEL_TOKEN
`);
    process.exit(cmd === 'help' ? 0 : 1);
}
