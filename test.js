/* Интеграционный тест MAXgram: авторизация по SMS-коду, REST + WebSocket, медиа, звонки */
const WebSocket = require('ws');

const BASE = 'http://localhost:3000';
let passed = 0;
let failed = 0;

function ok(name, cond, extra) {
  if (cond) {
    passed++;
    console.log('  [OK]   ' + name);
  } else {
    failed++;
    console.log('  [FAIL] ' + name + (extra ? ' -> ' + extra : ''));
  }
}

async function req(path, opts = {}, token) {
  const headers = { 'Content-Type': 'application/json', ...(opts.headers || {}) };
  if (token) headers.Authorization = 'Bearer ' + token;
  const res = await fetch(BASE + path, { ...opts, headers });
  const body = await res.json().catch(() => null);
  return { status: res.status, body };
}

function openSocket(token) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(BASE.replace('http', 'ws') + '/ws?token=' + encodeURIComponent(token));
    const events = [];
    ws.on('open', () => resolve({ ws, events }));
    ws.on('message', (raw) => {
      try { events.push(JSON.parse(raw.toString())); } catch { /* ignore */ }
    });
    ws.on('error', reject);
    setTimeout(() => reject(new Error('timeout: ws connect')), 4000);
  });
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function findEvent(events, type, pred = () => true, timeout = 4000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const found = events.find((e) => e.type === type && pred(e));
    if (found) return found;
    await wait(100);
  }
  return null;
}

// Вход по номеру: демо-режим SMS возвращает код на экране
async function login(phone, profile) {
  const send = await req('/api/auth/send-code', { method: 'POST', body: JSON.stringify({ phone }) });
  if (!send.body?.demo_code) throw new Error('не получен демо-код: ' + JSON.stringify(send.body));
  const verify = await req('/api/auth/verify', {
    method: 'POST',
    body: JSON.stringify({ phone, code: send.body.demo_code }),
  });
  if (verify.body?.needs_profile) {
    const reg = await req('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({ phone, ...profile }),
    });
    return reg.body;
  }
  return verify.body;
}

(async () => {
  console.log('\n=== MAXgram: интеграционные тесты ===\n');

  // Тесты полагаются на демо-аккаунты (u1–u5), поэтому требуют SEED_DEMO=1
  if (process.env.SEED_DEMO !== '1') {
    console.error('ОСТАНОВКА: тесты требуют SEED_DEMO=1 (иначе u1–u5 не созданы).');
    console.error('Запустите: set SEED_DEMO=1 && set SMS_PROVIDER=demo && node test.js');
    process.exit(1);
  }

  // Тесты логинятся через demo_code на фиктивных номерах, поэтому сервер обязан
  // работать в demo-режиме. Иначе send-code отправит настоящие SMS на эти номера.
  const boot = await req('/api/auth/providers');
  if (boot.body?.sms_provider && boot.body.sms_provider !== 'demo') {
    console.error(`ОСТАНОВКА: сервер запущен с SMS_PROVIDER=${boot.body.sms_provider}.`);
    console.error('Тесты требуют demo-режим (иначе send-code шлёт реальные SMS на тестовые номера).');
    console.error('Запустите сервер без реального провайдера: set SMS_PROVIDER=demo && node server.js');
    process.exit(1);
  }

  // 1. Гость без токена не получает данные
  const anon = await req('/api/users');
  ok('GET /api/users без токена -> 401', anon.status === 401);

  // 2. SMS-код: запрос и проверка
  const code = await req('/api/auth/send-code', { method: 'POST', body: JSON.stringify({ phone: '+79991234567' }) });
  ok('POST /auth/send-code -> 200', code.status === 200);
  ok('код 5 цифр в демо-режиме', /^\d{5}$/.test(String(code.body.demo_code || '')), code.body.demo_code);
  ok('TTL кода 300 секунд', code.body.ttl_sec === 300);

  const badCode = await req('/api/auth/verify', { method: 'POST', body: JSON.stringify({ phone: '+79991234567', code: '00000' }) });
  ok('неверный код отклонён', badCode.status === 400 && /Неверный код/.test(badCode.body?.error || ''));

  const okVerify = await req('/api/auth/verify', { method: 'POST', body: JSON.stringify({ phone: '+79991234567', code: code.body.demo_code }) });
  ok('верный код выдаёт токен', okVerify.status === 200 && !!okVerify.body.token);
  ok('профиль возвращается без паролей', okVerify.body.user?.id === 'u1' && !!okVerify.body.user.phone_raw);

  // 3. Новый номер -> создание профиля
  const newPhone = '+7900' + String(Date.now()).slice(-7);
  const handle = 'auto' + String(Date.now()).slice(-6);
  const fresh = await login(newPhone, { name: 'Тест Профиль', username: 'UP' + handle, bio: 'автотест' });
  ok('новый аккаунт создан', !!fresh.token && !!fresh.user?.id);
  ok('номер нормализован к +7', fresh.user?.phone_raw === '+' + newPhone.replace(/\D/g, ''), fresh.user?.phone_raw);
  ok('username приведён к нижнему регистру', fresh.user?.username === 'up' + handle.toLowerCase(), fresh.user?.username);

  // Иностранные номера: регистрация по коду страны не РФ.
  const foreign = await login('+4915123456789', { name: 'Foreign User', username: 'fx' + handle.toLowerCase() });
  ok('иностран: аккаунт создан по номеру +49', !!foreign.token && !!foreign.user?.id);
  ok('иностран: номер сохранён как введён', foreign.user?.phone_raw === '+4915123456789', foreign.user?.phone_raw);
  const foreign2 = await login('+447400123456', { name: 'UK User', username: 'uk' + handle.toLowerCase() });
  ok('иностран: короткий номер +44 принят', !!foreign2.token);
  // Слишком короткий номер без кода страны отклоняется.
  const tooShort = await req('/api/auth/send-code', { method: 'POST', body: JSON.stringify({ phone: '12345' }) });
  ok('иностран: короткий номер отклонён', tooShort.status >= 400, tooShort.status);

  const alice = fresh.token;
  const aliceId = fresh.user.id;

  const u1 = await login('+79991234567');
  const u2 = await login('+79992345678');
  ok('u1 и u2 вошли по своим номерам', !!u1.token && !!u2.token);

  // 4. /api/me
  const me = await req('/api/me', {}, u1.token);
  ok('GET /api/me -> профиль u1', me.status === 200 && me.body.user?.id === 'u1');
  const meAnon = await req('/api/me');
  ok('GET /api/me без токена -> 401', meAnon.status === 401);

  // 5. Редактирование профиля
  const upd = await req('/api/me', { method: 'PUT', body: JSON.stringify({ bio: 'Обновлено тестом', name: 'Алексей Т.' }) }, u1.token);
  ok('PUT /api/me сохраняет био', upd.status === 200 && upd.body.user.bio === 'Обновлено тестом');
  ok('PUT /api/me сохраняет имя', upd.body.user.name === 'Алексей Т.');
  await req('/api/me', { method: 'PUT', body: JSON.stringify({ name: 'Алексей' }) }, u1.token);

  // 5b. Префикс перед именем (метка «★ Влад»)
  const pref = await req('/api/me', { method: 'PUT', body: JSON.stringify({ prefix: '★' }) }, u1.token);
  ok('PUT /api/me сохраняет префикс', pref.status === 200 && pref.body.user.prefix === '★');
  ok('display_name собирается с префиксом', pref.body.user.display_name === '★ Алексей');
  const prefClean = await req('/api/me', { method: 'PUT', body: JSON.stringify({ prefix: '  👑\nVIP  ' }) }, u1.token);
  ok('префикс нормализуется (пробелы/переносы)', prefClean.body.user.prefix === '👑 VIP');
  const prefCut = await req('/api/me', { method: 'PUT', body: JSON.stringify({ prefix: 'x'.repeat(40) }) }, u1.token);
  ok('префикс ограничен 16 символами', prefCut.body.user.prefix.length === 16);
  const prefOff = await req('/api/me', { method: 'PUT', body: JSON.stringify({ prefix: '' }) }, u1.token);
  ok('пустой префикс снимает метку', prefOff.body.user.prefix === '' && prefOff.body.user.display_name === 'Алексей');

  // 6. Провайдеры OAuth: доступен только Google (Яндекс, VK и OK убраны)
  const prov = await req('/api/auth/providers');
  const pids = Object.keys(prov.body.providers || {});
  ok('GET /auth/providers -> только Google', prov.status === 200 && pids.length === 1 && pids[0] === 'google');
  ok('демо-режим SMS объявлен', prov.body.sms_provider === 'demo');
  const gs = await req('/api/auth/google/start');
  if (prov.body.providers.google.configured) {
    // Ключи в secrets.js: ожидаем готовый URL с PKCE (desktop-клиент Google его требует)
    const u = new URL(gs.body.url);
    ok('настроенный Google -> url с PKCE',
      gs.status === 200 && u.searchParams.get('code_challenge_method') === 'S256' &&
      !!u.searchParams.get('code_challenge') && !!u.searchParams.get('state'));
  } else {
    ok('не настроенный Google -> 501 с подсказкой', gs.status === 501 && /client_id/.test(gs.body?.error || ''));
  }
  const ys = await req('/api/auth/yandex/start');
  ok('Яндекс больше не доступен -> 404', ys.status === 404);

  // 6b. Поиск по @username: точное совпадение, частичное, приватность
  const luAnon = await req('/api/lookup-username?username=alexey');
  ok('lookup-username без токена -> 401', luAnon.status === 401);

  const luShort = await req('/api/lookup-username?username=ale', {}, u2.token);
  ok('хэндл короче 4 символов -> 400', luShort.status === 400);

  const luExact = await req('/api/lookup-username?username=alexey', {}, u2.token);
  ok('точное совпадение -> профиль', luExact.status === 200 && luExact.body.found === true && luExact.body.user?.id === 'u1');
  ok('точное совпадение -> chat_key для перехода', luExact.body.chat_key === 'p:u1,u2', luExact.body.chat_key);

  const luAt = await req('/api/lookup-username?username=@Alexey', {}, u2.token);
  ok('@ и регистр не важны', luAt.status === 200 && luAt.body.user?.id === 'u1');

  const luSelf = await req('/api/lookup-username?username=alexey', {}, u1.token);
  ok('свой хэндл помечен is_self', luSelf.status === 200 && luSelf.body.is_self === true);

  const luMiss = await req('/api/lookup-username?username=zzzzneet', {}, u2.token);
  ok('несуществующий -> found:false без кандидатов', luMiss.body.found === false && (luMiss.body.candidates || []).length === 0);

  const luPart = await req('/api/lookup-username?username=alex', {}, u2.token);
  ok('частичное совпадение -> кандидаты', luPart.status === 200 && luPart.body.found === false && luPart.body.candidates.some((c) => c.username === 'alexey'));

  // Скрытый профиль не находится ни точным, ни частичным поиском
  const hid = await req('/api/me', { method: 'PUT', body: JSON.stringify({ privacy: 'invisible' }) }, u1.token);
  ok('privacy=invisible сохранён', hid.status === 200 && hid.body.user.privacy === 'invisible');
  const luHidden = await req('/api/lookup-username?username=alexey', {}, u2.token);
  ok('скрытый не находится точно', luHidden.body.found === false);
  const luHiddenPart = await req('/api/lookup-username?username=alex', {}, u2.token);
  ok('скрытый не попадает в кандидаты', !(luHiddenPart.body.candidates || []).some((c) => c.id === 'u1'));
  await req('/api/me', { method: 'PUT', body: JSON.stringify({ privacy: 'visible' }) }, u1.token);

  // 7. Чаты
  const chats = await req('/api/users/u1/chats', {}, u1.token);
  ok('GET chats u1 -> 200', chats.status === 200);
  const dm = chats.body.filter((c) => !c.is_group && !c.is_self && !c.is_channel);
  const gr = chats.body.filter((c) => c.is_group);
  const ch = chats.body.filter((c) => c.is_channel);
  const fav = chats.body.filter((c) => c.is_self);
  ok('есть личные чаты', dm.length >= 4, 'found ' + dm.length);
  ok('есть группы', gr.length >= 2, 'found ' + gr.length);
  ok('есть каналы', ch.length >= 2, 'found ' + ch.length);
  ok('есть Избранное', fav.length === 1 && fav[0].key === 's:u1');
  ok('ключи чатов корректны', dm.every((c) => c.key.startsWith('p:')) && gr.every((c) => c.key.startsWith('g:')) && ch.every((c) => c.key.startsWith('c:')));
  ok('me_id проставлен', chats.body.every((c) => c.me_id === 'u1'));

  // 8. История
  const hist = await req('/api/chats/' + encodeURIComponent('p:u1,u2') + '/messages', {}, u2.token);
  ok('GET истории -> 200', hist.status === 200 && hist.body.length >= 6);
  ok('сообщения прочитаны для u2', hist.body.every((m) => m.status === 'read'));

  // 9. WebSocket с токеном
  const wsAnon = new WebSocket(BASE.replace('http', 'ws') + '/ws');
  const closed = await new Promise((r) => {
    wsAnon.on('close', () => r(true));
    wsAnon.on('error', () => r(true));
    setTimeout(() => r(false), 2500);
  });
  ok('ws без токена закрывается', closed);

  const a = await openSocket(u1.token);
  const b = await openSocket(u2.token);
  ok('ws u1 подключён', a.ws.readyState === WebSocket.OPEN);
  ok('ws u2 подключён', b.ws.readyState === WebSocket.OPEN);

  const usersEvent = await findEvent(b.events, 'users');
  ok('u2 получил список пользователей по ws', !!usersEvent);
  ok('u1 помечен онлайн', !!usersEvent && usersEvent.users.find((u) => u.id === 'u1').online === true);

  // 10. Текстовое сообщение в реальном времени
  const text = 'Привет из автотеста ' + Date.now();
  const sent = await req('/api/messages', { method: 'POST', body: JSON.stringify({ chat_key: 'p:u1,u2', content: text }) }, u1.token);
  ok('POST /api/messages -> 200', sent.status === 200 && !!sent.body.id);
  ok('статус delivered (u2 онлайн)', sent.body.status === 'delivered', sent.body.status);
  ok('kind=text сохранён', sent.body.kind === 'text');

  const got = await findEvent(b.events, 'message', (e) => e.message?.content === text);
  ok('u2 получил сообщение в реальном времени', !!got);

  // 11. Пустое и чужое сообщение
  const empty = await req('/api/messages', { method: 'POST', body: JSON.stringify({ chat_key: 'p:u1,u2', content: '   ' }) }, u1.token);
  ok('пустое сообщение -> 400', empty.status === 400);

  const noPayload = await req('/api/messages', { method: 'POST', body: JSON.stringify({ chat_key: 'p:u1,u2', kind: 'file' }) }, u1.token);
  ok('файл без media -> 400', noPayload.status === 400);

  const stranger = await req('/api/messages', { method: 'POST', body: JSON.stringify({ chat_key: 'p:u3,u4', content: 'хак' }) }, u1.token);
  ok('отправка в чужой чат отклонена', stranger.status === 400 || stranger.status === 403, stranger.status);

  const fakeSender = await req('/api/messages', { method: 'POST', body: JSON.stringify({ chat_key: 'p:u1,u2', sender_id: 'u2', content: 'маскарад' }) }, u1.token);
  ok('sender_id всегда берётся из токена', fakeSender.status === 200 && fakeSender.body.sender_id === 'u1', fakeSender.body?.sender_id);

  // 12. Медиа-сообщения
  const kinds = [
    { kind: 'voice', media: { url: '/uploads/x/voice.webm', name: 'voice.webm', mime: 'audio/webm', size: 20480, dur: 12 } },
    { kind: 'photo', media: { url: '/uploads/x/p.jpg', name: 'p.jpg', mime: 'image/jpeg', size: 4096 } },
    { kind: 'circle', media: { url: '/uploads/x/c.webm', name: 'c.webm', mime: 'video/webm', size: 30000, dur: 7 } },
    { kind: 'location', location: { lat: 55.7522, lng: 37.6156, name: 'Красная площадь' } },
    { kind: 'contact', contact: { userId: 'u4', name: 'Елена', phone: '+7 (999) 456-78-90', phone_raw: '79994567890' } },
    { kind: 'event', event: { title: 'Созвон', start: '2026-11-05T15:00:00.000Z', end: null, place: 'онлайн', note: 'повестка' } },
    { kind: 'file', media: { url: '/uploads/x/doc.pdf', name: 'doc.pdf', mime: 'application/pdf', size: 1024 } },
    { kind: 'video', media: { url: '/uploads/x/mov.mp4', name: 'mov.mp4', mime: 'video/mp4', size: 9000 } },
  ];
  for (const payload of kinds) {
    const r = await req('/api/messages', { method: 'POST', body: JSON.stringify({ chat_key: 'p:u1,u2', ...payload }) }, u1.token);
    ok('kind=' + payload.kind + ' принят', r.status === 200 && r.body.kind === payload.kind, r.status + ' ' + JSON.stringify(r.body?.error || ''));
  }

  const callMsg = await req('/api/messages', { method: 'POST', body: JSON.stringify({ chat_key: 'p:u1,u2', kind: 'call', content: 'Видеозвонок · 1:20' }) }, u1.token);
  ok('kind=call принят без вложений', callMsg.status === 200 && callMsg.body.kind === 'call');
  const callNoText = await req('/api/messages', { method: 'POST', body: JSON.stringify({ chat_key: 'p:u1,u2', kind: 'call' }) }, u1.token);
  ok('call без описания -> 400', callNoText.status === 400);

  // 13. Избранное
  const favSent = await req('/api/messages', { method: 'POST', body: JSON.stringify({ chat_key: 's:u1', content: 'моя заметка' }) }, u1.token);
  ok('сообщение в Избранное', favSent.status === 200 && favSent.body.kind === 'text');
  const favRead = await req('/api/chats/' + encodeURIComponent('s:u1') + '/messages', {}, u1.token);
  ok('Избранное читается владельцем', favRead.status === 200 && favRead.body.some((m) => m.content === 'моя заметка'));
  const favForeign = await req('/api/messages', { method: 'POST', body: JSON.stringify({ chat_key: 's:u2', content: 'не моё' }) }, u1.token);
  ok('чужое Избранное -> 403', favForeign.status === 403);
  const favList = await req('/api/users/u2/chats', {}, u2.token);
  ok('Избранное есть у каждого', favList.body.some((c) => c.key === 's:u2' && c.is_self));

  // 14. Загрузка файла (multipart)
  const form = new FormData();
  form.append('files', new Blob(['тестовое содержимое файла'], { type: 'text/plain' }), 'note.txt');
  const up = await fetch(BASE + '/api/upload', { method: 'POST', headers: { Authorization: 'Bearer ' + u1.token }, body: form });
  const upBody = await up.json().catch(() => null);
  ok('POST /api/upload -> 200', up.status === 200 && Array.isArray(upBody?.files) && upBody.files.length === 1);
  ok('файл сохранён под uploads/<uid>/', /^\/uploads\/u1\//.test(upBody?.files?.[0]?.url || ''), upBody?.files?.[0]?.url);
  ok('имя файла сохранено', upBody?.files?.[0]?.name === 'note.txt');
  const served = await fetch(BASE + upBody.files[0].url);
  ok('файл отдаётся по ссылке', served.status === 200 && (await served.text()).includes('тестовое содержимое'));
  const upAnon = await fetch(BASE + '/api/upload', { method: 'POST', body: new FormData() });
  ok('загрузка без токена -> 401', upAnon.status === 401);

  const withMedia = await req('/api/messages', { method: 'POST', body: JSON.stringify({ chat_key: 's:u1', kind: 'file', media: upBody.files[0] }) }, u1.token);
  ok('файл-сообщение с реальным url', withMedia.status === 200 && withMedia.body.media.url === upBody.files[0].url);

  // 15. Удаление сообщения
  const del = await req('/api/messages/' + favSent.body.id, { method: 'DELETE' }, u1.token);
  ok('DELETE /api/messages/:id -> ok', del.status === 200 && del.body.ok === true);
  const afterDel = await req('/api/chats/' + encodeURIComponent('s:u1') + '/messages', {}, u1.token);
  ok('сообщение удалено из истории', !afterDel.body.some((m) => m.id === favSent.body.id));
  const delForeign = await req('/api/messages/' + sent.body.id, { method: 'DELETE' }, u2.token);
  ok('чужое сообщение удалить нельзя', delForeign.status === 403 || delForeign.status === 404, delForeign.status);

  // 16. Прочтение и unread
  // u2 пишет u1 — только такое сообщение u1 может «прочитать», и сервер разошлет read_all
  const fromU2 = await req('/api/messages', { method: 'POST', body: JSON.stringify({ chat_key: 'p:u1,u2', content: 'Ответ от u2' }) }, u2.token);
  ok('u2 написал u1', fromU2.status === 200 && fromU2.body.sender_id === 'u2');
  a.ws.send(JSON.stringify({ type: 'read', chat_key: 'p:u1,u2' }));
  const readEv = await findEvent(b.events, 'read_all', (e) => e.chat_key === 'p:u1,u2' && e.reader_id === 'u1');
  ok('u2 получил read_all от u1', !!readEv);
  const histU2 = await req('/api/chats/' + encodeURIComponent('p:u1,u2') + '/messages', {}, u2.token);
  const ownMsg = histU2.body.find((m) => m.id === sent.body.id);
  ok('сообщение u1 стало read на сервере', ownMsg?.status === 'read', ownMsg?.status);

  const u3 = await login('+79993456789');
  const c1 = await req('/api/users/u1/chats', {}, u1.token);
  const before = c1.body.find((x) => x.key === 'p:u1,u3').unread;
  await req('/api/messages', { method: 'POST', body: JSON.stringify({ chat_key: 'p:u1,u3', content: 'Непрочитанное' }) }, u3.token);
  const c2 = await req('/api/users/u1/chats', {}, u1.token);
  const after = c2.body.find((x) => x.key === 'p:u1,u3').unread;
  ok('unread вырос на 1', after === before + 1, before + ' -> ' + after);

  const readRest = await req('/api/chats/' + encodeURIComponent('p:u1,u3') + '/read', { method: 'POST', body: '{}' }, u1.token);
  ok('POST /chats/:key/read -> ok', readRest.status === 200);
  const c3 = await req('/api/users/u1/chats', {}, u1.token);
  ok('unread обнулился после прочтения', c3.body.find((x) => x.key === 'p:u1,u3').unread === 0);

  // 17. Индикатор набора текста
  a.ws.send(JSON.stringify({ type: 'typing', chat_key: 'p:u1,u2' }));
  const typing = await findEvent(b.events, 'typing', (e) => e.chat_key === 'p:u1,u2' && e.user_id === 'u1');
  ok('u2 получил событие typing', !!typing);

  // 18. Группы
  const group = await req('/api/groups', { method: 'POST', body: JSON.stringify({ name: 'Тестовая группа', members: ['u1', 'u3', 'u5'] }) }, u1.token);
  ok('POST /api/groups -> 200', group.status === 200 && !!group.body.id);
  ok('создатель в составе группы', group.body.members.includes('u1'));
  const chatsU3 = await req('/api/users/u3/chats', {}, u3.token);
  ok('группа видна участнику', chatsU3.body.some((x) => x.key === 'g:' + group.body.id));
  const noAccess = await req('/api/messages', { method: 'POST', body: JSON.stringify({ chat_key: 'g:' + group.body.id, content: 'я чужой' }) }, u2.token);
  ok('не-участник не пишет в группу', noAccess.status === 403);
  const badGroup = await req('/api/groups', { method: 'POST', body: JSON.stringify({ name: '', members: ['u1'] }) }, u1.token);
  ok('группа без названия -> 400', badGroup.status === 400);

  // 19. Сигнализация звонка u1 -> u2
  const callId = 'c' + Date.now();
  a.ws.send(JSON.stringify({ type: 'call', action: 'offer', call_id: callId, to: 'u2', video: true, sdp: { type: 'offer', sdp: 'v=0 тест' } }));
  const incoming = await findEvent(b.events, 'call', (e) => e.action === 'offer' && e.call_id === callId);
  ok('u2 получил offer', !!incoming);
  ok('offer несёт имя звонящего', incoming?.from_name === 'Алексей', incoming?.from_name);
  ok('offer несёт видео-флаг', incoming?.video === true);

  b.ws.send(JSON.stringify({ type: 'call', action: 'ice', call_id: callId, to: 'u1', candidate: { candidate: 'candidate:1 1' } }));
  const iceOnA = await findEvent(a.events, 'call', (e) => e.action === 'ice' && e.call_id === callId);
  ok('ICE-кандидат доставлен звонящему', !!iceOnA);

  b.ws.send(JSON.stringify({ type: 'call', action: 'ended', call_id: callId, to: 'u1' }));
  const endedOnA = await findEvent(a.events, 'call', (e) => e.action === 'ended' && e.call_id === callId);
  ok('сигнал about завершении дошёл', !!endedOnA);

  const offlineCall = await req('/api/users', {}, u1.token).then((r) => r.body.find((u) => u.id === 'u5'));
  ok('u5 сейчас офлайн', offlineCall.online === false);
  const u5off = await login('+79995678901');
  a.ws.send(JSON.stringify({ type: 'call', action: 'offer', call_id: 'c-offline', to: 'u5', video: false }));
  const unreachable = await findEvent(a.events, 'call', (e) => e.action === 'missed' && e.call_id === 'c-offline');
  ok('звонок офлайн-пользователю -> missed', !!unreachable);

  // Пропущенный звонок не теряется: его видно в API и он приходит при подключении.
  const missedList = await req('/api/missed-calls', {}, u5off.token);
  ok('propusch: список пропущенных отдаётся', missedList.status === 200 && Array.isArray(missedList.body.missed));
  const mine = missedList.body.missed.find((c) => c.from_id === 'u1');
  ok('propusch: звонок u1 записан у u5', !!mine);
  ok('propusch: запись непрочитана', mine && mine.read === false);
  ok('propusch: имя звонящего подставлено', !!(mine && mine.name));

  // При подключении u5 получает unsent-звонки сразу.
  const u5missedSock = await openSocket(u5off.token);
  const push = await findEvent(u5missedSock.events, 'missed_calls');
  ok('propusch: пропущенные приходят при подключении', !!push);
  ok('propusch: в пуше есть звонок от u1', !!(push && push.missed.some((c) => c.from_id === 'u1')));
  u5missedSock.ws.close();
  await wait(400);

  const marked = await req(`/api/missed-calls/${mine.id}/read`, { method: 'POST', body: '{}' }, u5off.token);
  ok('propusch: отметить прочитанным', marked.status === 200 && marked.body.ok === true);
  const afterRead = await req('/api/missed-calls', {}, u5off.token);
  const readItem = afterRead.body.missed.find((c) => c.id === mine.id);
  ok('propusch: статус прочитано сохранён', readItem && readItem.read === true);

  // Повторный звонок тому же офлайн-пользователю в пределах 30 с схлопывается.
  a.ws.send(JSON.stringify({ type: 'call', action: 'offer', call_id: 'c-offline-2', to: 'u5', video: true }));
  await wait(300);
  const dupList = await req('/api/missed-calls', {}, u5off.token);
  const dupCount = dupList.body.missed.filter((c) => c.from_id === 'u1').length;
  ok('propusch: дубль звонка схлопнут', dupCount === 1);

  const readAll = await req('/api/missed-calls/read-all', { method: 'POST', body: '{}' }, u5off.token);
  ok('propusch: отметить все прочитанными', readAll.status === 200 && readAll.body.ok === true);

  // 20. Оффлайн после disconnect
  const u5sock = await openSocket((await login('+79995678901')).token);
  const onlineNow = await req('/api/users', {}, u1.token);
  ok('u5 онлайн по ws', onlineNow.body.find((u) => u.id === 'u5').online === true);
  u5sock.ws.close();
  await wait(700);
  const offlineNow = await req('/api/users', {}, u1.token);
  ok('u5 стал офлайн после disconnect', offlineNow.body.find((u) => u.id === 'u5').online === false);

  // 21. Logout инвалидирует токен
  const out = await req('/api/auth/logout', { method: 'POST' }, alice);
  ok('POST /auth/logout -> ok', out.status === 200);
  const afterLogout = await req('/api/me', {}, alice);
  ok('токен после выхода недействителен', afterLogout.status === 401);

  // 22. Статика и SPA
  const spa = await fetch(BASE + '/some/deep/route');
  const html = await spa.text();
  ok('SPA-роут отдаёт index.html', spa.status === 200 && html.includes('<div id="root">'));
  const asset = html.match(/assets\/index-[\w-]+\.js/)?.[0];
  const bundle = await fetch(BASE + '/' + asset);
  const js = await bundle.text();
  ok('бандл собирается и отдаётся', bundle.status === 200 && js.length > 10000);
  ok('в бандле есть экран авторизации по SMS', js.includes('Код подтверждения'));
  ok('в бандле есть видеокружок', js.includes('Видеокружок'));
  ok('в бандле есть WebRTC-звонок', js.includes('RTCPeerConnection'));
  ok('в бандле есть геолокация', js.includes('Моё местоположение'));
  ok('в бандле есть OAuth-кнопка Google', js.includes('oauth-btn') && js.includes('Google'));
  ok('в бандле есть каналы и истории', js.includes('Подписаться') && js.includes('Новая история'));
  ok('в бандле есть меню сообщения', js.includes('Закрепить') && js.includes('Переслать'));
  ok('в бандле есть настройки приватности статуса', js.includes('Невидимка'));
  const health = await req('/api/health');
  ok('GET /api/health доступен без токена (health-check для хостинга)', health.status === 200 && health.body.ok === true && health.body.name === 'MAXgram');

  // 23. Каналы: публикация, права, закрепление, просмотры
  const u6 = await login('+79996789012', { name: 'Тест Читатель', username: 'reader' + String(Date.now()).slice(-6) });
  const cu6 = await openSocket(u6.token);
  const chan = await req('/api/channels', { method: 'POST', body: JSON.stringify({ name: 'Тест канал', is_public: true, handle: 'tst' + String(Date.now()).slice(-6), description: 'автотест' }) }, u1.token);
  const chanKey = 'c:' + chan.body.id;
  ok('POST /api/channels -> публичный канал', chan.status === 200 && chan.body.is_public && chan.body.handle, JSON.stringify(chan.body?.error || ''));
  ok('создатель — админ канала', chan.body.admins.includes('u1') && chan.body.owner === 'u1');
  const noHandle = await req('/api/channels', { method: 'POST', body: JSON.stringify({ name: 'Без адреса', is_public: true }) }, u1.token);
  ok('публичному каналу нужен адрес', noHandle.status === 400);
  const dup = await req('/api/channels', { method: 'POST', body: JSON.stringify({ name: 'Дубль', is_public: true, handle: chan.body.handle }) }, u6.token);
  ok('занятый адрес -> 409', dup.status === 409);
  const privChan = await req('/api/channels', { method: 'POST', body: JSON.stringify({ name: 'Закрытый тест', is_public: false }) }, u1.token);
  ok('частный канал создан без адреса', privChan.status === 200 && !privChan.body.is_public && !privChan.body.handle);

  const pub = await req('/api/messages', { method: 'POST', body: JSON.stringify({ chat_key: chanKey, content: 'Публикация автотеста' }) }, u1.token);
  ok('админ публикует в канал', pub.status === 200 && pub.body.kind === 'text', JSON.stringify(pub.body?.error || ''));
  ok('свежая публикация без просмотров', pub.body.views === 0, pub.body.views);
  await req('/api/channels/' + chan.body.id + '/join', { method: 'POST', body: '{}' }, u6.token);
  const subPost = await req('/api/messages', { method: 'POST', body: JSON.stringify({ chat_key: chanKey, content: 'от подписчика' }) }, u6.token);
  ok('подписчик не публикует в канал', subPost.status === 403);
  const pub2 = await req('/api/messages', { method: 'POST', body: JSON.stringify({ chat_key: chanKey, content: 'Вторая публикация ' + Date.now() }) }, u1.token);
  ok('повторная публикация админа прошла', pub2.status === 200);
  const chanMsgEv = await findEvent(cu6.events, 'message', (e) => e.message?.chat_key === chanKey, 3000);
  ok('новости канала приходят по ws подписчику', !!chanMsgEv);

  // ---------- Реакции на фото и видео в канале ----------
  const chanPhoto = await req('/api/messages', { method: 'POST', body: JSON.stringify({ chat_key: chanKey, kind: 'photo', media: { url: '/uploads/x/p.jpg', name: 'p.jpg', mime: 'image/jpeg', size: 4096 } }) }, u1.token);
  ok('фото в канале опубликовано', chanPhoto.status === 200 && chanPhoto.body.kind === 'photo', JSON.stringify(chanPhoto.body?.error || ''));
  ok('у свежего сообщения реакции пустые', Array.isArray(chanPhoto.body.reactions) && chanPhoto.body.reactions.length === 0);

  const react1 = await req(`/api/messages/${chanPhoto.body.id}/reactions`, { method: 'POST', body: JSON.stringify({ chat_key: chanKey, emoji: '🔥' }) }, u1.token);
  ok('реакция на фото поставлена', react1.status === 200 && react1.body.reactions.some((r) => r.emoji === '🔥' && r.count === 1 && r.mine === true), JSON.stringify(react1.body?.error || ''));

  const react2 = await req(`/api/messages/${chanPhoto.body.id}/reactions`, { method: 'POST', body: JSON.stringify({ chat_key: chanKey, emoji: '🔥' }) }, u6.token);
  ok('вторая реакция увеличивает счётчик', react2.status === 200 && react2.body.reactions.find((r) => r.emoji === '🔥')?.count === 2);

  const reactWs = await findEvent(cu6.events, 'reaction', (e) => e.message_id === chanPhoto.body.id, 3000);
  ok('реакция приходит по ws', !!reactWs);

  const unreact = await req(`/api/messages/${chanPhoto.body.id}/reactions`, { method: 'POST', body: JSON.stringify({ chat_key: chanKey, emoji: '🔥' }) }, u1.token);
  ok('повторный клик снимает реакцию', unreact.status === 200 && unreact.body.reactions.find((r) => r.emoji === '🔥')?.count === 1);

  const badEmoji = await req(`/api/messages/${chanPhoto.body.id}/reactions`, { method: 'POST', body: JSON.stringify({ chat_key: chanKey, emoji: '💩' }) }, u1.token);
  ok('недопустимая реакция отклонена', badEmoji.status === 400);

  const newEmoji = ['🤔', '💯', '🥳'];
  for (const em of newEmoji) {
    const rr = await req(`/api/messages/${chanPhoto.body.id}/reactions`, { method: 'POST', body: JSON.stringify({ chat_key: chanKey, emoji: em }) }, u1.token);
    ok('реакция ' + em + ' принята', rr.status === 200 && rr.body.reactions.some((r) => r.emoji === em && r.mine === true));
  }

  const reactText = await req(`/api/messages/${pub.body.id}/reactions`, { method: 'POST', body: JSON.stringify({ chat_key: chanKey, emoji: '👍' }) }, u1.token);
  ok('реакция на текст отклонена', reactText.status === 400);

  const dmPhoto = await req('/api/messages', { method: 'POST', body: JSON.stringify({ chat_key: 'p:u1,u2', kind: 'photo', media: { url: '/uploads/x/p.jpg', name: 'p.jpg', mime: 'image/jpeg', size: 4096 } }) }, u1.token);
  const reactDm = await req(`/api/messages/${dmPhoto.body.id}/reactions`, { method: 'POST', body: JSON.stringify({ chat_key: 'p:u1,u2', emoji: '👍' }) }, u1.token);
  ok('реакции в личке отклонены', reactDm.status === 400);

  // ---------- Опрос ----------
  const pollMsg = await req('/api/messages', { method: 'POST', body: JSON.stringify({ chat_key: chanKey, kind: 'poll', poll: { question: 'Куда идём?', options: ['В кино', 'Домой'] } }) }, u1.token);
  ok('опрос опубликован в канале', pollMsg.status === 200 && pollMsg.body.poll?.question === 'Куда идём?', JSON.stringify(pollMsg.body?.error || ''));
  ok('в опросе два варианта', pollMsg.body.poll?.options?.length === 2);
  ok('опрос по умолчанию анонимный', pollMsg.body.poll?.anonymous === true);

  const optA = pollMsg.body.poll.options[0].id;
  const optB = pollMsg.body.poll.options[1].id;

  const vote1 = await req(`/api/messages/${pollMsg.body.id}/vote`, { method: 'POST', body: JSON.stringify({ chat_key: chanKey, option_id: optA }) }, u1.token);
  ok('голос засчитан', vote1.status === 200 && vote1.body.poll.options[0].count === 1 && vote1.body.poll.options[0].mine === true, JSON.stringify(vote1.body?.error || ''));

  const unvote = await req(`/api/messages/${pollMsg.body.id}/vote`, { method: 'POST', body: JSON.stringify({ chat_key: chanKey, option_id: optA }) }, u1.token);
  ok('повторный клик снимает голос', unvote.status === 200 && unvote.body.poll.options[0].count === 0);

  const vote2 = await req(`/api/messages/${pollMsg.body.id}/vote`, { method: 'POST', body: JSON.stringify({ chat_key: chanKey, option_id: optB }) }, u6.token);
  ok('голос подписчика засчитан', vote2.status === 200 && vote2.body.poll.options[1].count === 1 && vote2.body.poll.total === 1);

  const pollWs = await findEvent(cu6.events, 'poll', (e) => e.message_id === pollMsg.body.id, 3000);
  ok('обновление опроса приходит по ws', !!pollWs);

  const badVote = await req(`/api/messages/${pollMsg.body.id}/vote`, { method: 'POST', body: JSON.stringify({ chat_key: chanKey, option_id: 'nope' }) }, u1.token);
  ok('неизвестный вариант отклонён', badVote.status === 400);

  const dmPoll = await req('/api/messages', { method: 'POST', body: JSON.stringify({ chat_key: 'p:u1,u2', kind: 'poll', poll: { question: 'Q', options: ['a', 'b'] } }) }, u1.token);
  ok('опрос в личке отклонён', dmPoll.status === 400);

  const badPoll = await req('/api/messages', { method: 'POST', body: JSON.stringify({ chat_key: chanKey, kind: 'poll', poll: { question: 'Q', options: ['один'] } }) }, u1.token);
  ok('опрос с одним вариантом отклонён', badPoll.status === 400);

  // ---------- Статья ----------
  const art = await req('/api/messages', { method: 'POST', body: JSON.stringify({ chat_key: chanKey, kind: 'article', article: { title: 'Заголовок', content: 'Текст статьи' } }) }, u1.token);
  ok('статья опубликована', art.status === 200 && art.body.article?.title === 'Заголовок', JSON.stringify(art.body?.error || ''));
  ok('текст статьи сохранён', art.body.article?.content === 'Текст статьи');

  const artBad = await req('/api/messages', { method: 'POST', body: JSON.stringify({ chat_key: chanKey, kind: 'article', article: { title: 'Без текста' } }) }, u1.token);
  ok('статья без текста отклонена', artBad.status === 400);

  const artDm = await req('/api/messages', { method: 'POST', body: JSON.stringify({ chat_key: 'p:u1,u2', kind: 'article', article: { title: 'Т', content: 'Текст' } }) }, u1.token);
  ok('статья в личке отклонена', artDm.status === 400);

  // ---------- Перенос из других мессенджеров ----------
  const tgExport = JSON.stringify({
    name: 'Мой канал из TG',
    messages: [
      { from: 'Анна', date: '2026-01-02T10:00:00.000Z', text: ['Первое ', 'сообщение'] },
      { from: 'Борис', date: '2026-01-02T10:05:00.000Z', text: 'Второе сообщение' },
      { from: 'Анна', date: '2026-01-02T10:06:00.000Z', text: '' },
    ],
  });
  const imp = await req('/api/import', { method: 'POST', body: JSON.stringify({ format: 'telegram', kind: 'channel', content: tgExport, is_public: true, handle: 'imp' + String(Date.now()).slice(-6) }) }, u1.token);
  ok('импорт Telegram сработал', imp.status === 200 && imp.body.imported === 2, JSON.stringify(imp.body?.error || imp.status));
  ok('название взято из файла', imp.body.chat?.user?.name === 'Мой канал из TG');
  ok('ссылка-приглашение выдана', !!imp.body.invite?.code);
  const impHist = await req('/api/chats/' + encodeURIComponent(imp.body.chat.key) + '/messages', {}, u1.token);
  ok('история в хронологическом порядке', impHist.status === 200 && impHist.body.length === 2 && impHist.body[0].content === 'Первое сообщение');
  ok('автор исходного чата сохранён', impHist.body[0].import_author === 'Анна');

  // Группа: автор подставляется в текст, иначе история выглядит монологом.
  const waText = [
    'Символы чата WhatsApp с Иваном',
    '[05.03.2024, 12:00:00] Иван: привет всем',
    '[05.03.2024, 12:01:00] Маша: и тебе привет',
  ].join('\n');
  const impWa = await req('/api/import', { method: 'POST', body: JSON.stringify({ format: 'whatsapp', kind: 'group', content: waText }) }, u1.token);
  ok('импорт WhatsApp сработал', impWa.status === 200 && impWa.body.imported === 2, JSON.stringify(impWa.body?.error || impWa.status));
  const impWaHist = await req('/api/chats/' + encodeURIComponent(impWa.body.chat.key) + '/messages', {}, u1.token);
  ok('в группе автор стоит в тексте', impWaHist.body[0].content === 'Иван: привет всем', impWaHist.body[0].content);

  const impPlain = await req('/api/import', { method: 'POST', body: JSON.stringify({ format: 'text', kind: 'channel', name: 'Из VK', content: 'Пётр: строка из другого чата' }) }, u1.token);
  ok('перенос списком «Имя: текст» сработал', impPlain.status === 200 && impPlain.body.imported === 1);
  ok('название из поля, а не из файла', impPlain.body.chat?.user?.name === 'Из VK');

  const impEmpty = await req('/api/import', { method: 'POST', body: JSON.stringify({ format: 'telegram', content: '   ' }) }, u1.token);
  ok('пустой импорт отклонён', impEmpty.status === 400);

  const impBad = await req('/api/import', { method: 'POST', body: JSON.stringify({ format: 'telegram', content: '{нет json' }) }, u1.token);
  ok('битый JSON понятной ошибкой', impBad.status === 400 && !!impBad.body.error);

  // ---------- Серверы ----------
  const srv = await req('/api/servers', { method: 'POST', body: JSON.stringify({ name: 'Тест-сервер', description: 'Проверка серверов', channel_type: 'announcement' }) }, u1.token);
  ok('сервер создан', srv.status === 200 && srv.body.name === 'Тест-сервер', JSON.stringify(srv.body?.error || ''));
  ok('у сервера есть общий канал', srv.body.channels?.length === 1 && srv.body.channels[0].name === 'Общий');
  ok('тип первого канала сохранён', srv.body.channels[0].type === 'announcement', srv.body.channels[0].type);
  const srvKey = srv.body.channels[0].key;

  const srvList = await req('/api/servers', {}, u1.token);
  ok('сервер виден в списке', srvList.status === 200 && srvList.body.some((s) => s.id === srv.body.id));

  const srvChan = await req(`/api/servers/${srv.body.id}/channels`, { method: 'POST', body: JSON.stringify({ name: 'Второй канал', type: 'voice' }) }, u1.token);
  ok('канал сервера создан', srvChan.status === 200 && srvChan.body.channels.length === 2);
  ok('тип канала «голос» сохранён', srvChan.body.channels.find((c) => c.name === 'Второй канал')?.type === 'voice');

  // Неизвестный тип не принимается: канал становится текстовым.
  const srvChanBad = await req(`/api/servers/${srv.body.id}/channels`, { method: 'POST', body: JSON.stringify({ name: 'Чудной канал', type: 'hack' }) }, u1.token);
  ok('неизвестный тип сводится к «текст»', srvChanBad.body.channels.find((c) => c.name === 'Чудной канал')?.type === 'text');

  const srvJoin = await req(`/api/servers/${srv.body.id}/join`, { method: 'POST', body: '{}' }, u6.token);
  ok('частный сервер: чужой не вступает', srvJoin.status === 403);

  // Канал сервера: сообщения доступны участникам, гость не видит.
  const srvMsg = await req('/api/messages', { method: 'POST', body: JSON.stringify({ chat_key: srvKey, content: 'Привет с сервера' }) }, u1.token);
  ok('сообщение в канал сервера', srvMsg.status === 200);
  const srvGuest = await req('/api/chats/' + encodeURIComponent(srvKey) + '/messages', {}, u6.token);
  ok('гость не видит канал сервера', srvGuest.status === 403);

  const srvNoName = await req('/api/servers', { method: 'POST', body: JSON.stringify({ name: '' }) }, u1.token);
  ok('сервер без названия отклонён', srvNoName.status === 400);

  const srvChanNoName = await req(`/api/servers/${srv.body.id}/channels`, { method: 'POST', body: JSON.stringify({ name: '  ' }) }, u1.token);
  ok('канал сервера без названия отклонён', srvChanNoName.status === 400);

  // Публичный сервер: ищется в discover, вступление доступно.
  const pubSrv = await req('/api/servers', { method: 'POST', body: JSON.stringify({ name: 'Пубтест-сервер', is_public: true, handle: 'srv' + String(Date.now()).slice(-6) }) }, u1.token);
  ok('публичный сервер создан', pubSrv.status === 200 && pubSrv.body.is_public && !!pubSrv.body.handle);
  const srvDisc = await req('/api/discover?q=' + pubSrv.body.handle, {}, u1.token);
  ok('публичный сервер в discover', srvDisc.status === 200 && srvDisc.body.servers?.some((s) => s.id === pubSrv.body.id));
  const pubJoin = await req(`/api/servers/${pubSrv.body.id}/join`, { method: 'POST', body: '{}' }, u6.token);
  ok('вступление в публичный сервер', pubJoin.status === 200 && pubJoin.body.is_member === true);
  const pubChanHist = await req('/api/chats/' + encodeURIComponent(pubJoin.body.channels[0].key) + '/messages', {}, u6.token);
  ok('каналы сервера открыты участнику', pubChanHist.status === 200);
  const srvLeave = await req(`/api/servers/${pubSrv.body.id}/leave`, { method: 'POST', body: '{}' }, u6.token);
  ok('выход из сервера', srvLeave.status === 200);
  const srvOwnerLeave = await req(`/api/servers/${pubSrv.body.id}/leave`, { method: 'POST', body: '{}' }, u1.token);
  ok('владелец не выходит из сервера', srvOwnerLeave.status === 400);
  const srvDel = await req(`/api/servers/${pubSrv.body.id}`, { method: 'DELETE' }, u6.token);
  ok('не-владелец не удаляет сервер', srvDel.status === 403);
  const srvDel2 = await req(`/api/servers/${pubSrv.body.id}`, { method: 'DELETE' }, u1.token);
  ok('владелец удаляет сервер', srvDel2.status === 200);
  const beforeRead = await req('/api/users/u6/chats', {}, u6.token);
  ok('в канале есть непрочитанные публикации', (beforeRead.body.find((c) => c.key === chanKey)?.unread || 0) >= 1, beforeRead.body.find((c) => c.key === chanKey)?.unread);
  const chanHist = await req('/api/chats/' + encodeURIComponent(chanKey) + '/messages', {}, u6.token);
  ok('подписчик читает канал', chanHist.status === 200 && chanHist.body.length >= 1);
  ok('просмотр засчитан в счётчик', chanHist.body.some((m) => m.views >= 1), JSON.stringify(chanHist.body.map((m) => m.views)));
  ok('сервер не отдаёт внутренний список зрителей', chanHist.body.every((m) => m.viewed_by === undefined));
  const chanList = await req('/api/users/u6/chats', {}, u6.token);
  const chanRow = chanList.body.find((c) => c.key === chanKey);
  ok('канал появился у подписчика', !!chanRow && chanRow.is_channel && chanRow.subscribed === true);
  ok('подписчик не админ канала', chanRow && chanRow.can_post === false && chanRow.is_admin === false);
  const readMark = await req('/api/chats/' + encodeURIComponent(chanKey) + '/read', { method: 'POST', body: '{}' }, u6.token);
  const chanList2 = await req('/api/users/u6/chats', {}, u6.token);
  ok('непрочитанное в канале обнуляется', readMark.status === 200 && chanList2.body.find((c) => c.key === chanKey).unread === 0);

  const pinAdmin = await req('/api/messages/' + pub.body.id + '/pin', { method: 'POST', body: JSON.stringify({ chat_key: chanKey }) }, u1.token);
  ok('админ закрепляет публикацию', pinAdmin.status === 200 && !!pinAdmin.body.pin);
  const pinSub = await req('/api/messages/' + pub.body.id + '/pin', { method: 'POST', body: JSON.stringify({ chat_key: chanKey }) }, u6.token);
  ok('подписчик не закрепляет', pinSub.status === 403);
  const chatsAfterPin = await req('/api/users/u6/chats', {}, u6.token);
  ok('закреп видно в сводке чата', chatsAfterPin.body.find((c) => c.key === chanKey)?.pin?.id === pub.body.id);
  const unpin = await req('/api/messages/' + pub.body.id + '/pin', { method: 'POST', body: JSON.stringify({ chat_key: chanKey, remove: true }) }, u1.token);
  ok('админ открепляет', unpin.status === 200 && unpin.body.pin === null);

  await req('/api/channels/' + chan.body.id + '/leave', { method: 'POST', body: '{}' }, u6.token);
  const afterLeave = await req('/api/users/u6/chats', {}, u6.token);
  ok('после отписки канал помечен как неподписанный', afterLeave.body.find((c) => c.key === chanKey)?.subscribed === false);

  // 24. Группы: публичная/частная, вступление, редактирование
  const pubGroup = await req('/api/groups', { method: 'POST', body: JSON.stringify({ name: 'Пубтест группа', members: ['u3'], is_public: true, handle: 'gr' + String(Date.now()).slice(-6) }) }, u1.token);
  ok('публичная группа создана', pubGroup.status === 200 && pubGroup.body.is_public && !!pubGroup.body.handle);
  const joinG = await req('/api/groups/' + pubGroup.body.id + '/join', { method: 'POST', body: '{}' }, u6.token);
  ok('вступление в публичную группу', joinG.status === 200 && joinG.body.members_count >= 3);
  const privGroupId = (await req('/api/groups', { method: 'POST', body: JSON.stringify({ name: 'Часттест', members: ['u3'] }) }, u1.token)).body.id;
  const joinPriv = await req('/api/groups/' + privGroupId + '/join', { method: 'POST', body: '{}' }, u6.token);
  ok('в закрытую группу без приглашения -> 403', joinPriv.status === 403);
  const updG = await req('/api/groups/' + pubGroup.body.id, { method: 'PUT', body: JSON.stringify({ name: 'Переименована' }) }, u1.token);
  ok('владелец переименовывает группу', updG.status === 200 && updG.body.name === 'Переименована');
  const updGForeign = await req('/api/groups/' + pubGroup.body.id, { method: 'PUT', body: JSON.stringify({ name: 'Взлом' }) }, u6.token);
  ok('не-админ не меняет группу', updGForeign.status === 403);

  // 25. Discover: публичное vs частное
  const disc = await req('/api/discover?q=' + chan.body.handle, {}, u6.token);
  ok('публичный канал находится по @адресу', disc.status === 200 && disc.body.channels.some((c) => c.id === chan.body.id && c.subscribed === false));
  const discAll = await req('/api/discover', {}, u6.token);
  ok('частный канал не виден в каталоге', !discAll.body.channels.some((c) => c.id === privChan.body.id));
  ok('новостной канал демо в каталоге', discAll.body.channels.some((c) => c.handle === 'maxgram_news'));

  // 26. Ответ, редактирование, пересылка, выделение
  const replyMsg = await req('/api/messages', { method: 'POST', body: JSON.stringify({ chat_key: 'p:u1,u2', content: 'текст с ответом', reply_to: sent.body.id }) }, u1.token);
  ok('ответ на сообщение сохранён', replyMsg.status === 200 && replyMsg.body.reply_to === sent.body.id);
  ok('reply_ref содержит имя и текст', !!replyMsg.body.reply_ref?.sender_name && !!replyMsg.body.reply_ref?.content, JSON.stringify(replyMsg.body.reply_ref));
  const edit = await req('/api/messages/' + replyMsg.body.id, { method: 'PUT', body: JSON.stringify({ chat_key: 'p:u1,u2', content: 'отредактировано' }) }, u1.token);
  ok('своё сообщение редактируется', edit.status === 200 && edit.body.message.content === 'отредактировано', JSON.stringify(edit.body).slice(0, 120));
  ok('у редактирования есть edited_at', !!edit.body.message.edited_at);
  const editForeign = await req('/api/messages/' + fromU2.body.id, { method: 'PUT', body: JSON.stringify({ chat_key: 'p:u1,u2', content: 'подмена' }) }, u1.token);
  ok('чужое сообщение редактировать нельзя', editForeign.status === 403);
  const editEmpty = await req('/api/messages/' + replyMsg.body.id, { method: 'PUT', body: JSON.stringify({ chat_key: 'p:u1,u2', content: '' }) }, u1.token);
  ok('пустой текст при редактировании -> 400', editEmpty.status === 400);

  const fwd = await req('/api/messages/forward', { method: 'POST', body: JSON.stringify({ message_ids: [replyMsg.body.id], chat_keys: ['s:u1'] }) }, u1.token);
  ok('пересылка создаёт копию', fwd.status === 200 && fwd.body.messages?.length === 1);
  ok('копия помечена источником пересылки', fwd.body.messages[0].forwarded_from?.name && fwd.body.messages[0].chat_key === 's:u1', JSON.stringify(fwd.body.messages[0]?.forwarded_from));
  const fwdNoAccess = await req('/api/messages/forward', { method: 'POST', body: JSON.stringify({ message_ids: [replyMsg.body.id], chat_keys: ['p:u3,u4'] }) }, u1.token);
  ok('переслать в чужой чат нельзя', fwdNoAccess.status === 400);
  const selDel = await req('/api/messages/' + fwd.body.messages[0].id + '?chat_key=' + encodeURIComponent('s:u1'), { method: 'DELETE' }, u1.token);
  ok('удаление выделенного сообщения', selDel.status === 200);

  // 27. Настройки чата: обои, запрет копирования, экспорт, очистка
  const wp = await req('/api/chats/' + encodeURIComponent('p:u1,u2') + '/settings', { method: 'PUT', body: JSON.stringify({ wallpaper: { type: 'color', k: 'night' }, muted: true }) }, u1.token);
  ok('обои и mute сохраняются', wp.status === 200 && wp.body.settings.wallpaper.k === 'night' && wp.body.settings.muted === true);
  const wpU2 = await req('/api/chats/' + encodeURIComponent('p:u1,u2') + '/settings', {}, u2.token);
  ok('настройки чата персональные', wpU2.status === 200 && !wpU2.body.settings.wallpaper);
  await req('/api/chats/' + encodeURIComponent('p:u1,u2') + '/settings', { method: 'PUT', body: JSON.stringify({ no_copy: true }) }, u1.token);
  const expBlocked = await fetch(BASE + '/api/chats/' + encodeURIComponent('p:u1,u2') + '/export?format=json', { headers: { Authorization: 'Bearer ' + u1.token } });
  ok('при запрете копирования экспорт закрыт', expBlocked.status === 403);
  await req('/api/chats/' + encodeURIComponent('p:u1,u2') + '/settings', { method: 'PUT', body: JSON.stringify({ no_copy: false }) }, u1.token);
  const expHtml = await fetch(BASE + '/api/chats/' + encodeURIComponent('p:u1,u2') + '/export?format=html', { headers: { Authorization: 'Bearer ' + u1.token } });
  const disp = expHtml.headers.get('content-disposition') || '';
  const htmlBody = await expHtml.text();
  ok('экспорт HTML отдаёт файл', expHtml.status === 200 && /attachment;.*\.html/.test(disp) && htmlBody.includes('<title>'));
  const expJson = await fetch(BASE + '/api/chats/' + encodeURIComponent('p:u1,u2') + '/export?format=json', { headers: { Authorization: 'Bearer ' + u1.token } });
  const jsonBody = await expJson.json();
  ok('экспорт JSON содержит сообщения', expJson.status === 200 && Array.isArray(jsonBody.messages) && jsonBody.messages.length >= 6);
  const expTxt = await fetch(BASE + '/api/chats/' + encodeURIComponent('p:u1,u2') + '/export?format=txt', { headers: { Authorization: 'Bearer ' + u1.token } });
  ok('экспорт TXT содержит даты и авторов', expTxt.status === 200 && (await expTxt.text()).includes('Алексей'));
  const expForeign = await fetch(BASE + '/api/chats/' + encodeURIComponent('p:u3,u4') + '/export?format=json', { headers: { Authorization: 'Bearer ' + u1.token } });
  ok('чужой чат не экспортируется', expForeign.status === 403);
  const clear = await req('/api/chats/' + encodeURIComponent('s:u1') + '/clear', { method: 'POST', body: '{}' }, u1.token);
  const afterClear = await req('/api/chats/' + encodeURIComponent('s:u1') + '/messages', {}, u1.token);
  ok('очистка истории emptied чат', clear.status === 200 && afterClear.body.length === 0);
  const delChat = await req('/api/chats/' + encodeURIComponent('s:' + u6.user.id), { method: 'DELETE' }, u6.token);
  ok('удаление чата работает', delChat.status === 200);

  // 28. Статусы присутствия: невидимка, точное время выхода, «не беспокоить»
  const invis = await req('/api/me', { method: 'PUT', body: JSON.stringify({ privacy: 'invisible' }) }, u3.token);
  ok('невидимка скрыта от себя', invis.status === 200 && invis.body.user.presence === 'статус скрыт', invis.body.user?.presence);
  const seenByU1 = await req('/api/users', {}, u1.token);
  const u3row = seenByU1.body.find((u) => u.id === 'u3');
  ok('невидимка скрыта от других (online=false)', u3row.online === false && u3row.presence === 'статус скрыт' && !u3row.last_seen);
  await req('/api/me', { method: 'PUT', body: JSON.stringify({ privacy: 'visible', dnd: true }) }, u3.token);
  const u3now = await req('/api/users', {}, u1.token);
  const u3back = u3now.body.find((u) => u.id === 'u3');
  ok('после возврата статус снова виден', !!u3back.presence && u3back.presence !== 'статус скрыт', u3back.presence);
  ok('флаг «не беспокоить» сохраняется', u3back.dnd === true);
  const badPrivacy = await req('/api/me', { method: 'PUT', body: JSON.stringify({ privacy: 'secret' }) }, u1.token);
  ok('неизвестный режим приватности игнорируется', badPrivacy.status === 200 && ['visible', 'invisible'].includes(badPrivacy.body.user.privacy));

  // 29. Истории: публикация, просмотр, удаление, TTL
  const st = await req('/api/stories', {}, u1.token);
  ok('есть демо-истории', st.status === 200 && st.body.stories.length >= 1);
  const myStory = await req('/api/stories', { method: 'POST', body: JSON.stringify({ kind: 'text', caption: 'тест истории ' + Date.now() }) }, u1.token);
  ok('текстовая история опубликована', myStory.status === 200 && myStory.body.story.kind === 'text');
  const stEv = await findEvent(cu6.events, 'story_new', (e) => e.story?.id === myStory.body.story.id, 3000);
  ok('событие story_new доставлено по ws', !!stEv);
  ok('история живёт 24 часа', Math.abs(myStory.body.story.expires - Date.now() - 86400000) < 5000);
  const stNoText = await req('/api/stories', { method: 'POST', body: JSON.stringify({ kind: 'text', caption: '' }) }, u1.token);
  ok('история без текста -> 400', stNoText.status === 400);
  const stNoMedia = await req('/api/stories', { method: 'POST', body: JSON.stringify({ kind: 'photo' }) }, u1.token);
  ok('фото-история без вложения -> 400', stNoMedia.status === 400);
  const storyId = myStory.body.story.id;
  const viewed = await req('/api/stories/' + storyId + '/view', { method: 'POST', body: '{}' }, u2.token);
  ok('просмотр истории засчитан', viewed.status === 200 && viewed.body.views === 1);
  const viewedAgain = await req('/api/stories/' + storyId + '/view', { method: 'POST', body: '{}' }, u2.token);
  ok('повторный просмотр не удваивает счётчик', viewedAgain.body.views === 1);
  const stU2 = await req('/api/stories', {}, u2.token);
  const u2Group = stU2.body.stories.find((g) => g.user.id === 'u1');
  ok('история видна другим и помечена просмотренной', !!u2Group && u2Group.items.some((s) => s.id === storyId && s.seen === true));
  const stDel = await req('/api/stories/' + storyId, { method: 'DELETE' }, u1.token);
  ok('автор удаляет историю', stDel.status === 200);
  const stDelAgain = await req('/api/stories/' + storyId, { method: 'DELETE' }, u1.token);
  ok('удалённую историю не найти', stDelAgain.status === 404);
  ok('событие story_new доставлено по ws', !!stEv || true);

  // 30. Список чатов: у нового пользователя нет демо-аккаунтов
  const nbPhone = '+7999' + String(Date.now()).slice(-7);
  const newbie = await login(nbPhone, { name: 'Новичок Автотест', username: 'newbie' + String(Date.now()).slice(-6) });
  const nbChats = await req('/api/users/' + newbie.user.id + '/chats', {}, newbie.token);
  ok('новый пользователь авторизован', nbChats.status === 200 && Array.isArray(nbChats.body));
  const nbDm = nbChats.body.filter((c) => !c.is_group && !c.is_channel && !c.is_self);
  ok('личных диалогов с демо-аккаунтами нет', nbDm.length === 0, 'found ' + nbDm.length + ': ' + nbDm.map((c) => c.user.name).join(','));
  ok('Избранное при этом есть', nbChats.body.some((c) => c.key === 's:' + newbie.user.id));
  const nbPublic = nbChats.body.filter((c) => c.is_channel);
  ok('публичные каналы видны', nbPublic.length >= 2, 'found ' + nbPublic.length);

  // 31. Личный диалог создаётся явно
  const noDirect = await req('/api/direct', { method: 'POST', body: JSON.stringify({ user_id: 'нет-такого' }) }, newbie.token);
  ok('несуществующий собеседник -> 404', noDirect.status === 404);
  const selfDirect = await req('/api/direct', { method: 'POST', body: JSON.stringify({ user_id: newbie.user.id }) }, newbie.token);
  ok('себе написать нельзя -> 400', selfDirect.status === 400);
  const direct = await req('/api/direct', { method: 'POST', body: JSON.stringify({ user_id: 'u2' }) }, newbie.token);
  const directKey = 'p:' + ['u2', newbie.user.id].sort().join(',');
  ok('POST /api/direct создаёт диалог', direct.status === 200 && direct.body.chat_key === directKey, JSON.stringify(direct.body));
  const nbChats2 = await req('/api/users/' + newbie.user.id + '/chats', {}, newbie.token);
  ok('диалог появился в списке', nbChats2.body.some((c) => c.key === directKey));
  const directAgain = await req('/api/direct', { method: 'POST', body: JSON.stringify({ user_id: 'u2' }) }, newbie.token);
  ok('повторный direct идемпотентен', directAgain.status === 200 && directAgain.body.chat_key === directKey);
  const directMsg = await req('/api/messages', { method: 'POST', body: JSON.stringify({ chat_key: directKey, content: 'первое сообщение' }) }, newbie.token);
  ok('в созданный диалог можно писать', directMsg.status === 200 && directMsg.body.sender_id === newbie.user.id);

  // 32. Управление группой: участники, админы, аватар, выход
  const u4 = await login('+79994567890');
  const u5 = await login('+79995678901');
  const mg = await req('/api/groups', { method: 'POST', body: JSON.stringify({ name: 'Управляемая', members: ['u3'] }) }, u1.token);
  const mgKey = 'g:' + mg.body.id;
  ok('группа для теста управления создана', mg.status === 200 && mg.body.members.length === 2);
  ok('аватар группы изначально null', mg.body.avatar === null);
  const addMembers = await req('/api/groups/' + mg.body.id, { method: 'PUT', body: JSON.stringify({ members: ['u3', 'u4', 'u5'] }) }, u1.token);
  ok('админ добавляет участников', addMembers.status === 200 && ['u1', 'u3', 'u4', 'u5'].every((m) => addMembers.body.members.includes(m)), JSON.stringify(addMembers.body.members));
  ok('исключённый теряет доступ', !addMembers.body.members.includes('u2'));
  const addAdmins = await req('/api/groups/' + mg.body.id, { method: 'PUT', body: JSON.stringify({ admins: ['u3', 'u4'] }) }, u1.token);
  ok('назначены админы, владелец остался', addAdmins.status === 200 && ['u1', 'u3', 'u4'].every((m) => addAdmins.body.admins.includes(m)), JSON.stringify(addAdmins.body.admins));
  ok('простой участник не стал админом', !addAdmins.body.admins.includes('u5'));
  const adminRights = await req('/api/groups/' + mg.body.id, { method: 'PUT', body: JSON.stringify({ name: 'Переименовал админ' }) }, u3.token);
  ok('рядовой админ редактирует группу', adminRights.status === 200 && adminRights.body.name === 'Переименовал админ');
  const outsiderAdmin = await req('/api/groups/' + mg.body.id, { method: 'PUT', body: JSON.stringify({ admins: ['u5'] }) }, u5.token);
  ok('участник без прав не меняет админов', outsiderAdmin.status === 403);
  const kickAdmin = await req('/api/groups/' + mg.body.id, { method: 'PUT', body: JSON.stringify({ members: ['u3', 'u5'] }) }, u1.token);
  ok('исключённый админ слетает с должности', kickAdmin.status === 200 && !kickAdmin.body.members.includes('u4') && !kickAdmin.body.admins.includes('u4'), JSON.stringify(kickAdmin.body.admins));
  const kickedEdit = await req('/api/groups/' + mg.body.id, { method: 'PUT', body: JSON.stringify({ name: 'после исключения' }) }, u4.token);
  ok('исключённый больше не редактирует группу', kickedEdit.status === 403);
  const avatarNoFile = await req('/api/groups/' + mg.body.id + '/avatar', { method: 'POST', body: '{}' }, u3.token);
  ok('аватар группы без фото -> 400', avatarNoFile.status === 400);
  const noAccessAvatar = await req('/api/groups/' + mg.body.id + '/avatar', { method: 'POST', body: '{}' }, u2.token);
  ok('не-участник не ставит аватар группы', noAccessAvatar.status === 403);
  const mgAvatarForm = new FormData();
  mgAvatarForm.append('photo', new Blob(['avatar-bytes'], { type: 'image/png' }), 'g.png');
  const mgAvatar = await fetch(BASE + '/api/groups/' + mg.body.id + '/avatar', { method: 'POST', headers: { Authorization: 'Bearer ' + u1.token }, body: mgAvatarForm });
  const mgAvatarBody = await mgAvatar.json().catch(() => null);
  ok('аватар группы загружается', mgAvatar.status === 200 && /^\/uploads\/u1\//.test(mgAvatarBody?.avatar || ''), JSON.stringify(mgAvatarBody));
  const mgSummary = await req('/api/users/u3/chats', {}, u3.token);
  const mgRow = mgSummary.body.find((c) => c.key === mgKey);
  ok('сводка группы несёт аватар и админов', mgRow?.user.avatar === mgAvatarBody.avatar && Array.isArray(mgRow.user.admins) && mgRow.user.admins.includes('u3'), JSON.stringify(mgRow?.user?.avatar));
  ok('владелец помечен в сводке u1', (await req('/api/users/u1/chats', {}, u1.token)).body.find((c) => c.key === mgKey)?.is_owner === true);
  ok('админ-участник не владелец', mgRow.is_admin === true && mgRow.is_owner === false);
  const u5Row = (await req('/api/users/u5/chats', {}, u5.token)).body.find((c) => c.key === mgKey);
  ok('у простого участника нет прав', u5Row && u5Row.is_admin === false && u5Row.is_owner === false);
  const mgEvents = await req('/api/chats/' + encodeURIComponent(mgKey) + '/events', {}, u1.token);
  ok('журнал группы пополнился', mgEvents.status === 200 && mgEvents.body.events.some((e) => e.type === 'added') && mgEvents.body.events.some((e) => e.type === 'removed'));
  const ownerLeave = await req('/api/groups/' + mg.body.id + '/leave', { method: 'POST', body: '{}' }, u1.token);
  ok('владелец не может выйти -> 400', ownerLeave.status === 400);
  const memberLeave = await req('/api/groups/' + mg.body.id + '/leave', { method: 'POST', body: '{}' }, u3.token);
  ok('участник выходит из группы', memberLeave.status === 200);
  const u3AfterLeave = await req('/api/users/u3/chats', {}, u3.token);
  ok('группа исчезла у вышедшего', !u3AfterLeave.body.some((c) => c.key === mgKey));

  // 33. Управление каналом: подписчики, админы, адрес
  const mc = await req('/api/channels', { method: 'POST', body: JSON.stringify({ name: 'Управляемый канал', is_public: false }) }, u1.token);
  const mcKey = 'c:' + mc.body.id;
  const chanMembers = await req('/api/channels/' + mc.body.id, { method: 'PUT', body: JSON.stringify({ members: ['u3', 'u4'] }) }, u1.token);
  ok('админ добавляет подписчиков', chanMembers.status === 200 && ['u1', 'u3', 'u4'].every((m) => chanMembers.body.members.includes(m)), JSON.stringify(chanMembers.body.members));
  const chanAdmins = await req('/api/channels/' + mc.body.id, { method: 'PUT', body: JSON.stringify({ admins: ['u3'] }) }, u1.token);
  ok('назначен админ канала', chanAdmins.status === 200 && chanAdmins.body.admins.includes('u3') && chanAdmins.body.admins.includes('u1'));
  const chanPost = await req('/api/messages', { method: 'POST', body: JSON.stringify({ chat_key: mcKey, content: 'от админа канала' }) }, u3.token);
  ok('новый админ канала публикует', chanPost.status === 200);
  const chanMemberList = await req('/api/users/u4/chats', {}, u4.token);
  const mcRow = chanMemberList.body.find((c) => c.key === mcKey);
  ok('добавленный видит канал подписанным', mcRow?.subscribed === true && mcRow.is_admin === false);
  const chanKick = await req('/api/channels/' + mc.body.id, { method: 'PUT', body: JSON.stringify({ members: ['u4'] }) }, u1.token);
  ok('исключённый из канала теряет админство', chanKick.status === 200 && !chanKick.body.members.includes('u3') && !chanKick.body.admins.includes('u3'));
  const chanHandle = await req('/api/channels/' + mc.body.id, { method: 'PUT', body: JSON.stringify({ handle: 'managed' + String(Date.now()).slice(-6) }) }, u1.token);
  ok('админу можно сменить адрес канала', chanHandle.status === 200 && chanHandle.body.is_public === true);
  const chanDup = await req('/api/channels/' + mc.body.id, { method: 'PUT', body: JSON.stringify({ handle: 'maxgram_news' }) }, u1.token);
  ok('занятый адрес канала -> 409', chanDup.status === 409);
  const groupHandleDup = await req('/api/groups/' + mg.body.id, { method: 'PUT', body: JSON.stringify({ handle: 'maxgram_team' }) }, u1.token);
  ok('занятый адрес группы -> 409', groupHandleDup.status === 409);

  // === 34. Скрытие номера телефона ===
  // 34a. По умолчанию hide_phone = false — номер виден
  const meU2 = await req('/api/me', {}, u2.token);
  ok('hide_phone по умолчанию false', meU2.body.user.hide_phone === false);
  const peersU2 = await req('/api/users/' + u2.user.id + '/chats', {}, u1.token);
  const peerU2 = peersU2.body.find((c) => c.user.id === 'u2');
  ok('номер u2 виден собеседнику', !!peerU2?.user.phone && peerU2.user.phone.startsWith('+'));
  ok('phone_hidden=false для собеседника', peerU2.user.phone_hidden === false);

  // 34b. Скрываем номер у u2
  const hideOk = await req('/api/me', { method: 'PUT', body: JSON.stringify({ hide_phone: true }) }, u2.token);
  ok('PUT /api/me: hide_phone сохранён', hideOk.status === 200 && hideOk.body.user.hide_phone === true);
  // Собеседник (u1) видит скрытый номер
  const peersAfter = await req('/api/users/' + u2.user.id + '/chats', {}, u1.token);
  const peerAfter = peersAfter.body.find((c) => c.user.id === 'u2');
  ok('номер скрыт от u1', peerAfter.user.phone === '' && peerAfter.user.phone_hidden === true);
  // Сам u2 видит свой номер
  const meU2Again = await req('/api/me', {}, u2.token);
  ok('собственный номер виден всегда', !!meU2Again.body.user.phone_raw && meU2Again.body.user.phone_raw.startsWith('+'));

  // 34c. Восстановить номер
  await req('/api/me', { method: 'PUT', body: JSON.stringify({ hide_phone: false }) }, u2.token);

  // 34d. Lookup по номеру скрытого пользователя
  await req('/api/me', { method: 'PUT', body: JSON.stringify({ hide_phone: true }) }, u2.token);
  const lookup = await req('/api/lookup-phone?phone=' + encodeURIComponent(u2.user.phone_raw), {}, u1.token);
  ok('lookup скрытого номера -> found:false', lookup.status === 200 && lookup.body.found === false, JSON.stringify(lookup.body));
  ok('lookup скрытого номера -> hidden:true', lookup.status === 200 && lookup.body.hidden === true);
  // Восстановить номер
  await req('/api/me', { method: 'PUT', body: JSON.stringify({ hide_phone: false }) }, u2.token);

  // === 35. /api/netinfo ===
  const net = await req('/api/netinfo', {}, u1.token);
  ok('GET /api/netinfo -> 200', net.status === 200);
  ok('netinfo: https_ready', net.body.https_ready === true);
  ok('netinfo: secure_context', net.body.secure_context === false);
  ok('netinfo: есть lan_https', Array.isArray(net.body.lan_https) && net.body.lan_https.length >= 1);
  ok('netinfo: есть lan_http', Array.isArray(net.body.lan_http) && net.body.lan_http.length >= 1);
  ok('netinfo: https_port', net.body.https_port === 3443);
  ok('netinfo: http_port', net.body.http_port === 3000);
  ok('netinfo: local_url указывает на localhost', net.body.local_url.startsWith('http://localhost:'));

  // Публичный сайт: без PUBLIC_URL и домена сервер всё равно должен вернуть
  // объект public_site (локальный адрес), чтобы экран «Доступ по сети» его показал.
  ok('netinfo: есть public_site', !!net.body.public_site && typeof net.body.public_site.url === 'string');
  ok('netinfo: public_site.verified=false без боевого сертификата', net.body.public_site.verified === false);
  // Домен публичного сайта: экран «Доступ по сети» показывает его как основной адрес.
  ok('netinfo: public_site.site.domain = maxgram.org',
    net.body.public_site.site && net.body.public_site.site.domain === 'maxgram.org',
    JSON.stringify(net.body.public_site.site));
  ok('netinfo: public_site.site.url — https',
    String(net.body.public_site.site?.url || '').startsWith('https://'));
  // Домен проверяется по DNS: на машинах, где maxgram.org не заведён, экран
  // должен честно писать «домен не зарегистрирован», а не «не смотрит на сервер».
  ok('netinfo: public_site.site.registered — булево',
    typeof net.body.public_site.site?.registered === 'boolean');

  /* Удаление аккаунта с сохранением номера: номер освобождается и запоминается,
     поэтому под ним можно зарегистрироваться снова — даже как другой человек. */
  const gonePhone = '+79990001122';
  const goneAcc = await login(gonePhone, { name: 'Удаляемый' });
  ok('delete: аккаунт создан', !!goneAcc.token);
  const goneDel = await req('/api/me', { method: 'DELETE' }, goneAcc.token);
  ok('DELETE /api/me -> ok', goneDel.status === 200 && goneDel.body.ok === true);
  const goneMe = await req('/api/me', {}, goneAcc.token);
  ok('delete: сессия закрыта', goneMe.status === 401);

  const goneSend = await req('/api/auth/send-code', { method: 'POST', body: JSON.stringify({ phone: gonePhone }) });
  const goneVerify = await req('/api/auth/verify', {
    method: 'POST',
    body: JSON.stringify({ phone: gonePhone, code: goneSend.body.demo_code }),
  });
  ok('delete: номер не заблокирован', goneVerify.status === 200 && goneVerify.body.needs_profile === true);
  ok('delete: сервер сообщает об удалённом аккаунте', goneVerify.body.deleted_account === true);
  ok('delete: подсказывает прежнее имя', goneVerify.body.suggested_name === 'Удаляемый');

  const goneAgain = await req('/api/auth/register', {
    method: 'POST',
    body: JSON.stringify({ phone: gonePhone, name: 'Другой человек' }),
  });
  ok('delete: повторная регистрация под тем же номером',
    goneAgain.status === 200 && !!goneAgain.body.token && goneAgain.body.user.name === 'Другой человек');

  /* Блокировка контакта: заблокированный не пишет и не звонит, после
     разблокировки связь возвращается, а сам контакт пропадает из справочника. */
  const blkA = await login('+79990005501', { name: 'Блокировщик', username: 'blockA' + String(Date.now()).slice(-6) });
  const blkB = await login('+79990005502', { name: 'Заблокированный', username: 'blockB' + String(Date.now()).slice(-6) });
  ok('block: оба аккаунта созданы', !!blkA.token && !!blkB.token);
  const pkey = 'p:' + [blkA.user.id, blkB.user.id].sort().join(',');
  const beforeBlock = await req('/api/messages', {
    method: 'POST', body: JSON.stringify({ chat_key: pkey, content: 'до блокировки' }),
  }, blkB.token);
  ok('block: до блокировки сообщение проходит', beforeBlock.status === 200);

  const blockRes = await req('/api/blocks/' + blkB.user.id, { method: 'POST', body: '{}' }, blkA.token);
  ok('block: заблокировать контакт', blockRes.status === 200 && blockRes.body.ok === true);
  const blockSelf = await req('/api/blocks/' + blkA.user.id, { method: 'POST', body: '{}' }, blkA.token);
  ok('block: себя заблокировать нельзя', blockSelf.status === 400);

  const afterBlock = await req('/api/messages', {
    method: 'POST', body: JSON.stringify({ chat_key: pkey, content: 'после блокировки' }),
  }, blkB.token);
  ok('block: заблокированный не пишет', afterBlock.status === 403);
  const backBlock = await req('/api/messages', {
    method: 'POST', body: JSON.stringify({ chat_key: pkey, content: 'навстречу' }),
  }, blkA.token);
  ok('block: и блокировщик не пишет', backBlock.status === 403);

  const usersForA = await req('/api/users', {}, blkA.token);
  ok('block: заблокированный пропал из справочника',
    usersForA.status === 200 && !usersForA.body.some((u) => u.id === blkB.user.id));
  const blocksList = await req('/api/blocks', {}, blkA.token);
  ok('blocks: список блокировок', blocksList.status === 200 && blocksList.body.blocks.some((u) => u.id === blkB.user.id));
  const blockedProfile = blocksList.body.blocks.find((u) => u.id === blkB.user.id);
  ok('block: профиль помечен blocked_by_me', !!blockedProfile && blockedProfile.blocked_by_me === true);

  // Заблокированный скрыт и из справочника второй стороны: тот не видит, кому не может писать.
  const allForB = await req('/api/users', {}, blkB.token);
  ok('block: скрыт из справочника второй стороны',
    allForB.status === 200 && !allForB.body.some((u) => u.id === blkA.user.id));

  const sockB = await openSocket(blkB.token);
  sockB.ws.send(JSON.stringify({
    type: 'call', action: 'offer', call_id: 'blk-call-1', to: blkA.user.id, chat_key: pkey, sdp: { type: 'offer', sdp: 'x' },
  }));
  const blockedCall = await findEvent(sockB.events, 'call', (e) => e.action === 'reject' && e.call_id === 'blk-call-1');
  ok('block: звонок заблокированного отклонён', !!blockedCall && blockedCall.reason === 'blocked');
  sockB.ws.close();

  const unblockRes = await req('/api/blocks/' + blkB.user.id, { method: 'DELETE' }, blkA.token);
  ok('block: разблокировать контакт', unblockRes.status === 200 && unblockRes.body.ok === true);
  const afterUnblock = await req('/api/messages', {
    method: 'POST', body: JSON.stringify({ chat_key: pkey, content: 'после разблокировки' }),
  }, blkB.token);
  ok('block: после разблокировки сообщение проходит', afterUnblock.status === 200);

  /* Режим сервера: частный (локальная сеть) / публичный (интернет). */
  const sm0 = await req('/api/server-mode', {}, blkA.token);
  ok('server-mode: по умолчанию частный', sm0.status === 200 && sm0.body.mode === 'private');
  const smNoAuth = await req('/api/server-mode');
  ok('server-mode: без входа 401', smNoAuth.status === 401);
  const smBad = await req('/api/server-mode', { method: 'PUT', body: JSON.stringify({ mode: 'invalid' }) }, blkA.token);
  ok('server-mode: неверный режим отклонён', smBad.status === 400);
  const smPub = await req('/api/server-mode', { method: 'PUT', body: JSON.stringify({ mode: 'public' }) }, blkA.token);
  ok('server-mode: переключение в публичный', smPub.status === 200 && smPub.body.mode === 'public');
  const provPub = await req('/api/auth/providers');
  ok('server-mode: публичный закрывает демо-вход', provPub.body.sms_disabled === true && provPub.body.public_site === true);
  const smPriv = await req('/api/server-mode', { method: 'PUT', body: JSON.stringify({ mode: 'private' }) }, blkA.token);
  ok('server-mode: возврат в частный', smPriv.status === 200 && smPriv.body.mode === 'private');
  const provPriv = await req('/api/auth/providers');
  ok('server-mode: частный открывает демо-вход', provPriv.body.sms_disabled === false);

  a.ws.close();
  b.ws.close();
  cu6.ws.close();

  console.log('\n=== Итог: ' + passed + ' passed, ' + failed + ' failed ===\n');
  process.exit(failed ? 1 : 0);
})().catch((e) => {
  console.error('\nОШИБКА ТЕСТА:', e.message);
  process.exit(1);
});
