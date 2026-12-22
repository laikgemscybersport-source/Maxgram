/*
 * Десктоп-обёртка MAXgram (Electron).
 *
 * Идея: сервер из server.js поднимается внутри приложения на свободном порту,
 * а окно показывает http://127.0.0.1:<порт>. Данные и загрузки лежат в папке
 * профиля Windows (%APPDATA%\maxgram), поэтому переписка не теряется после
 * закрытия программы, а обычный веб-сервер на :3000 остаётся нетронутым.
 */
const { app, BrowserWindow, shell, session, Menu, ipcMain } = require('electron')
const path = require('path')
const fs = require('fs')

// ELECTRON_RUN_AS_NODE превращает исполняемый файл в обычный интерпретатор Node:
// окно не появляется, процесс сразу завершается с кодом 0. Встречается в CI и
// агентских оболочках. Перезапускаем себя без этой переменной.
if (process.env.ELECTRON_RUN_AS_NODE) {
  delete process.env.ELECTRON_RUN_AS_NODE
  require('child_process').spawn(process.execPath, process.argv.slice(1), {
    detached: true,
    stdio: 'ignore',
    env: process.env,
  }).unref()
  process.exit(0)
}

// В GUI-режиме консоль недоступна, поэтому все фатальные ошибки пишутся в файл.
// Пишем в temp: папка userData может ещё не существовать в момент старта.
const LOG_FILE = path.join(require('os').tmpdir(), 'maxgram-desktop.log')
const log = (msg) => {
  try {
    fs.appendFileSync(LOG_FILE, new Date().toISOString() + ' ' + msg + '\n')
  } catch { /* диск недоступен — остаётся только молча упасть */ }
}
process.on('uncaughtException', (e) => log('uncaughtException: ' + (e && e.stack ? e.stack : e)))
process.on('unhandledRejection', (e) => log('unhandledRejection: ' + (e && e.stack ? e.stack : e)))

// Порядок важен: переменные должны вступить в силу до require('../server.js')
const DATA_DIR = app.getPath('userData')
process.env.DATA_FILE = path.join(DATA_DIR, 'maxgram-data.json')
process.env.UPLOAD_DIR = path.join(DATA_DIR, 'uploads')
// Порт фиксированный, а не случайный: браузер хранит токен входа в localStorage,
// а localStorage привязан к адресу (origin). При случайном порте адрес менялся
// при каждом запуске, токен не находили и приложение каждый раз просило
// регистрацию заново. Если порт окажется занят — server.js поднимется на
// свободном, это единственная ситуация, когда вход придётся пройти повторно.
process.env.PORT = process.env.PORT || '3700'

// Ключи внешних сервисов в собранном приложении не могут лежать в asar (он только
// для чтения), поэтому им отведено место рядом с данными. Файл создаётся при первом
// запуске: пользователю не нужно ничего копировать из папки установки.
const SECRETS_FILE = path.join(DATA_DIR, 'secrets.js')
process.env.MAXGRAM_SECRETS = SECRETS_FILE
if (!fs.existsSync(SECRETS_FILE)) {
  const template = `/*
 * Ключи внешних сервисов приложения MAXgram.
 * Сохраните файл и перезапустите приложение.
 * Полный образец с пояснениями: messenger/secrets.example.js в исходниках.
 */
module.exports = {
  // Сколько кодов входить по номеру можно за час: с одного номера и с одного IP.
  // Для личного телефона 5 маловато, для публичного сервера — наоборот, уменьшите.
  sms_limit_phone: 15,
  sms_limit_ip: 60,

  sms: {
    // 'demo' — код показывается на экране; 'smsgate' — приложение SMS Gateway for
    // Android + облако sms-gateway.app; 'textbee' — то же приложение, но облако textbee.dev;
    // 'http' — свой шлюз на телефоне с SIM;
    // 'smsru' | 'smsaero' | 'twilio' — коммерческий шлюз (ключи в кабинете провайдера)
    provider: 'demo',

    // SMS Gateway for Android: приложение на телефоне с SIM само опрашивает облако
    // шлюза, поэтому телефон может быть в любой сети. Ключ — в дашборде
    // https://app.sms-gateway.app → Settings / API. Расход — SMS вашего тарифа.
    smsgate: {
      base_url: 'https://app.sms-gateway.app/api/v1',
      key: '',                 // вид: sboxk_live_…
      username: '',            // альтернатива ключу для self-hosted сервера шлюза
      password: '',
      device_id: '',           // если телефонов несколько — id нужного
    },

    // TextBee (textbee.dev): то же приложение на Android с SIM, но облако и API другие.
    // Ключ от sms-gateway.app здесь не работает, и наоборот.
    // Ключ: https://app.textbee.dev/dashboard → API keys (вид txb_…).
    textbee: {
      base_url: 'https://api.textbee.dev/api/v1',
      api_key: '',             // вид: txb_…
      device_id: '',           // id устройства из панели или из GET /gateway/devices
    },

    // Свой шлюз: приложение на Android поднимает HTTP-сервер в домашней сети,
    // здесь — его адрес и имена полей. Расход — SMS вашего тарифа.
    http: {
      url: '',                 // например http://192.168.1.50:8080/send
      method: 'POST',          // POST или GET
      format: 'form',          // form или json
      phone_field: 'to',
      text_field: 'message',
      token: '',               // → Authorization: Bearer …
      expect: '',              // подстрока успеха, если шлюз всегда отвечает 200
      extra: '',               // {"password":"1234"}
    },

    smsru: { api_id: '', api_key: '', from: 'sms-RU' },
    smsaero: { email: '', api_key: '', from: 'MAXgram' },
    twilio: { account_sid: '', auth_token: '', from: '', service_sid: '' },
  },

  // ---------- Вход через соцсети (OAuth) ----------
  // Доступен только Google: Яндекс, VK и OK убраны из серверного кода.
  // Кнопка на экране входа работает сразу, если вписать client_id и client_secret.
  //
  // Клиент в Google Cloud Console создаётся одного из двух типов:
  //   «Desktop app» — redirect URI http://localhost; для таких клиентов Google
  //     принимает localhost с любым портом и путём, поэтому вход работает и
  //     локально, и на туннеле без правок. Такой клиент требует PKCE — он уже
  //     включён на сервере, ничего дополнительно настраивать не нужно.
  //   «Веб-приложение» — для боевого HTTPS-домена; тогда в «Авторизованные URI
  //     перенаправления» добавьте https://<ваш-домен>/auth/google/callback и
  //     укажите этот домен в public_url ниже.
  // Ключи: https://console.cloud.google.com/apis/credentials → «Создать учётные
  // данные» → «Идентификатор клиента OAuth». Если Google выдал JSON-файл, поля
  // называются в нём так же: client_id и client_secret.
  oauth: {
    google: { client_id: '', client_secret: '' },
  },

  public_url: '',
};
`;
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true })
    fs.writeFileSync(SECRETS_FILE, template, 'utf8')
    log('создан файл ключей: ' + SECRETS_FILE)
  } catch (e) {
    log('не удалось создать ' + SECRETS_FILE + ': ' + e.message)
  }
}

let win = null
let server = null

/* ---------- Демонстрация экрана ----------
   Браузер сам показывает диалог «что показать», Electron — нет: без обработчика
   getDisplayMedia просто отклоняется. Поэтому источник выбирает отдельное окно
   со списком экранов и окон (electron/screen-picker.html), а здесь мы отдаём
   этот выбор обратно в setDisplayMediaRequestHandler. */
let pickerWin = null
let pendingCapture = null   // { resolve } — обещание выбора для текущего запроса
let lastSources = []        // кэш: по id из окна нужен объект DesktopCapturerSource

// Список источников для окна выбора. Иконка приложения отдельным полем: в
// браузере под превью стоит значок программы, и без него список окон не узнать.
// Превью крупнее миниатюр (480×270): в сетке они показываются примерно такого
// размера, и мелкая картинка мылит заголовок окна.
async function screenSources() {
  const { desktopCapturer } = require('electron')
  const list = await desktopCapturer.getSources({
    types: ['screen', 'window'],
    thumbnailSize: { width: 480, height: 270 },
    fetchWindowIcons: true,
  })
  lastSources = list
  return list.map((s) => ({
    id: s.id,
    name: s.name,
    kind: s.id.startsWith('screen:') ? 'screen' : 'window',
    thumbnail: s.thumbnail && !s.thumbnail.isEmpty() ? s.thumbnail.toDataURL() : null,
    // appIcon есть только у окон и только при fetchWindowIcons: true.
    icon: s.appIcon && !s.appIcon.isEmpty() ? s.appIcon.toDataURL() : null,
  }))
}

function openScreenPicker(parent) {
  if (pickerWin) {
    // Повторный запрос при уже открытом окне — просто показываем его.
    pickerWin.focus()
    return new Promise((resolve) => { pendingCapture = { resolve } })
  }
  return new Promise((resolve) => {
    pendingCapture = { resolve }
    const modalParent = parent && !parent.isDestroyed() ? parent : null
    pickerWin = new BrowserWindow({
      // Крупное окно: превью источников в браузере показаны крупно, и в мелкой
      // сетке заголовки окон не читаются.
      width: 1080,
      height: 720,
      minWidth: 720,
      minHeight: 480,
      // Модальность привязываем только к живому родительскому окну: с parent и
      // без него окно не показывается, и выбор экрана выглядит как отмена.
      parent: modalParent || undefined,
      modal: !!modalParent,
      backgroundColor: '#17212b',
      autoHideMenuBar: true,
      resizable: true,
      title: 'Демонстрация экрана',
      icon: path.join(__dirname, 'build', 'icon.ico'),
      webPreferences: {
        preload: path.join(__dirname, 'screen-picker-preload.js'),
        spellcheck: false,
      },
    })
    // Ответ приходит из окна выбора: id источника либо отмена. Слушатели снимаем
    // в done, иначе каждый следующий запрос навешивал бы ещё одну пару.
    const onChoose = (_e, id) => done(id || null)
    const onCancel = () => done(null)
    function done(value) {
      const cb = pendingCapture
      pendingCapture = null
      ipcMain.off('screen-choose', onChoose)
      ipcMain.off('screen-cancel', onCancel)
      if (pickerWin && !pickerWin.isDestroyed()) pickerWin.close()
      pickerWin = null
      if (cb) cb.resolve(value)
    }
    ipcMain.once('screen-choose', onChoose)
    ipcMain.once('screen-cancel', onCancel)
    pickerWin.on('closed', () => {
      pickerWin = null
      // Окно закрыли крестиком — считаем это отменой, иначе запрос висит вечно.
      if (pendingCapture) done(null)
    })
    pickerWin.loadFile(path.join(__dirname, 'screen-picker.html')).catch((e) => {
      log('не удалось открыть выбор экрана: ' + e.message)
      done(null)
    })
  })
}

// Захват экрана: показываем окно выбора и отдаём выбранный источник в звонок.
function requestScreenCapture(parent) {
  return openScreenPicker(parent).then((id) => {
    if (!id) return null
    const source = lastSources.find((s) => s.id === id) || null
    if (!source) {
      log('выбранный источник пропал: ' + id)
      return null
    }
    log('демонстрация: ' + source.name)
    return source
  })
}

const startServer = () =>
  new Promise((resolve, reject) => {
    try {
      ;({ server } = require('../server.js'))
    } catch (e) {
      return reject(e)
    }
    const ready = () => resolve(server.address().port)
    server.listening ? ready() : server.once('listening', ready)
    server.once('error', reject)
  })

async function createWindow() {
  // Микрофон и камера нужны для звонков и видеокружков.
  // Check-спрашивает «разрешено ли вообще», request — «разрешить этот вызов».
  // В Electron 45 без check-обработчика getUserMedia блокируется до того, как
  // дойдёт до request-обработчика, и камера в десктопе просто не открывается.
  //
  // Отдельно про экран: getDisplayMedia запрашивает разрешение 'display-capture',
  // а НЕ 'media'. Без него Chromium отклоняет запрос сам, не доходя до
  // setDisplayMediaRequestHandler — и демонстрация выглядит как «отменена».
  const MEDIA_PERMISSIONS = ['media', 'mediaKeySystem', 'audioCapture', 'videoCapture', 'notifications', 'geolocation']
  const CAPTURE_PERMISSIONS = [...MEDIA_PERMISSIONS, 'display-capture']
  session.defaultSession.setPermissionCheckHandler((_wc, permission) =>
    CAPTURE_PERMISSIONS.includes(permission))
  session.defaultSession.setPermissionRequestHandler((_wc, permission, cb) => {
    cb(CAPTURE_PERMISSIONS.includes(permission))
  })

  // getDisplayMedia: без этого обработчика демонстрация экрана в приложении
  // отклоняется сразу — Electron не показывает свой диалог выбора источника.
  session.defaultSession.setDisplayMediaRequestHandler((request, callback) => {
    log('запрос демонстрации экрана: ' + JSON.stringify(request.videoConstraints || {}))
    requestScreenCapture(win).then(
      (source) => {
        log(source ? 'источник выбран: ' + source.name : 'выбор отменён пользователем')
        callback(source ? { video: source } : null)
      },
      (e) => {
        log('ошибка выбора экрана: ' + (e && e.message ? e.message : e))
        callback(null)
      }
    )
  })

  win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 900,
    minHeight: 560,
    backgroundColor: '#0e1621',
    autoHideMenuBar: true,
    title: 'MAXgram',
    icon: path.join(__dirname, 'build', 'icon.ico'),
    webPreferences: { spellcheck: false },
  })

  // Ссылки вне приложения открываем в обычном браузере
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) shell.openExternal(url)
    return { action: 'deny' }
  })

  let port
  try {
    port = await startServer()
    log('сервер поднялся на порту ' + port)
  } catch (e) {
    log('сервер не поднялся: ' + (e && e.stack ? e.stack : e))
    const { dialog } = require('electron')
    dialog.showErrorBox('MAXgram не запустился', String(e && e.message ? e.message : e))
    app.quit()
    return
  }

  await win.loadURL(`http://127.0.0.1:${port}/`)
  win.on('closed', () => { win = null })
}

// Один экземпляр: повторный запуск поднимает уже открытое окно
if (!app.requestSingleInstanceLock()) app.quit()
app.on('second-instance', () => {
  if (win) win.isMinimized() ? win.restore() : win.focus()
})

// Запросы окна выбора экрана: список источников (invoke) и ответ пользователя.
ipcMain.handle('screen-sources', () => screenSources().catch((e) => {
  log('не удалось получить источники экрана: ' + (e && e.message ? e.message : e))
  return []
}))

app.whenReady().then(() => {
  Menu.setApplicationMenu(null)
  createWindow()
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow() })
})

app.on('window-all-closed', () => {
  if (server) { try { server.close() } catch { /* уже закрыт */ } }
  if (process.platform !== 'darwin') app.quit()
})
