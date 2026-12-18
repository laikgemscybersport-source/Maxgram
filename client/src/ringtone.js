// Рингтон звонков на Web Audio API — без внешних файлов.
//
// Два режима:
//   incoming — звонкий повторяющийся сигнал входящего вызова;
//   outgoing — классический гудок (425 Гц, 1 с вкл / 4 с выкл).
//
// AudioContext создаётся лениво и возобновляется при старте: браузеры держат его
// в suspended, пока не было жеста пользователя. К моменту звонка пользователь уже
// нажимал кнопки, поэтому resume() проходит.

let ctx = null
let nodes = null      // { gain, timer, oscs[] } — активный рингтон
let master = null

function ensureCtx() {
  if (!ctx) {
    const AC = window.AudioContext || window.webkitAudioContext
    if (!AC) return null
    ctx = new AC()
    master = ctx.createGain()
    master.gain.value = 0.5 // общая громкость, чтобы не оглушать
    master.connect(ctx.destination)
  }
  if (ctx.state === 'suspended') ctx.resume().catch(() => {})
  return ctx
}

// Один тональный импульс: osc -> envelope -> master.
function burst(freq, startAt, dur, type = 'sine', peak = 0.6) {
  const osc = ctx.createOscillator()
  const g = ctx.createGain()
  osc.type = type
  osc.frequency.value = freq
  // Короткие нарастание/спад, чтобы не было щелчков.
  g.gain.setValueAtTime(0.0001, startAt)
  g.gain.exponentialRampToValueAtTime(peak, startAt + 0.02)
  g.gain.setValueAtTime(peak, startAt + dur - 0.05)
  g.gain.exponentialRampToValueAtTime(0.0001, startAt + dur)
  osc.connect(g)
  g.connect(master)
  osc.start(startAt)
  osc.stop(startAt + dur + 0.05)
  return osc
}

// Убирает все активные осцилляторы и таймер повтора.
function teardown() {
  if (!nodes) return
  clearInterval(nodes.timer)
  for (const o of nodes.oscs || []) {
    try { o.stop() } catch { /* уже остановлен */ }
  }
  nodes = null
}

export function stopRingtone() {
  teardown()
}

// Входящий: двойной «звон-звон» с паузами. Повторяем паттерн раз в 3 секунды.
function playIncoming() {
  const c = ensureCtx()
  if (!c) return
  teardown()
  const oscs = []
  const cycle = () => {
    const t = c.currentTime + 0.05
    // Два коротких сигнала с интервалом, как в телефонном аппарате.
    oscs.push(burst(880, t, 0.35, 'sine', 0.5))
    oscs.push(burst(1100, t + 0.45, 0.35, 'sine', 0.5))
    oscs.push(burst(880, t + 1.0, 0.35, 'sine', 0.5))
    oscs.push(burst(1100, t + 1.45, 0.35, 'sine', 0.5))
  }
  cycle()
  nodes = { oscs, timer: setInterval(cycle, 3000) }
}

// Исходящий: гудок 425 Гц, 1 с вкл / 4 с выкл — привычный звук набора номера.
function playOutgoing() {
  const c = ensureCtx()
  if (!c) return
  teardown()
  const oscs = []
  const cycle = () => {
    oscs.push(burst(425, c.currentTime + 0.05, 1.0, 'sine', 0.35))
  }
  cycle()
  nodes = { oscs, timer: setInterval(cycle, 5000) }
}

// Запуск рингтона. kind: 'incoming' | 'outgoing'. Повторный вызов той же kind
// ничего не меняет; смена kind перезапускает звук.
let current = null
export function startRingtone(kind) {
  if (current === kind) return
  current = kind
  if (kind === 'incoming') playIncoming()
  else playOutgoing()
}

export function stopRingtoneIf(kind) {
  if (current === kind) {
    teardown()
    current = null
  }
}

// Остановить любой рингтон и сбросить состояние.
export function stopAllRingtone() {
  teardown()
  current = null
}
