// Показывает содержимое asar-архива собранного приложения.
//   node tools/check-asar.js               # desktop/
//   node tools/check-asar.js desktop13     # любую другую папку сборки
// Важно: ищем именно в корне архива — иначе endsWith('server.js') находит
// node_modules/ws/lib/websocket-server.js и проверка врёт.
const path = require('path')
const asar = require('@electron/asar')

const which = process.argv[2] || 'desktop'
const asarPath = path.join(__dirname, '..', which, 'win-unpacked', 'resources', 'app.asar')
const list = asar.listPackage(asarPath).map((e) => e.replace(/\\/g, '/'))
console.log(`${which}: записей ${list.length}`)

const root = (name) => list.find((e) => e === '/' + name)
const KEY = ['server.js', 'config.js', 'package.json', 'client/dist/index.html']
for (const k of KEY) {
  const found = root(k)
  console.log((found ? '  есть   ' : '  НЕТ    ') + k)
}

const assets = list.filter((e) => /^\/client\/dist\/assets\/.+\.(js|css)$/.test(e))
console.log('  бандл клиента:', assets.length ? assets.join(', ') : 'НЕ НАЙДЕН')

const uploads = list.filter((e) => e.startsWith('/uploads/'))
if (uploads.length) console.log('  вложений в asar:', uploads.length, '(должно быть 0 — uploads вне архива)')
