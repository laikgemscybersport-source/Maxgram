import React, { useState, useRef, useEffect, useCallback } from 'react'
import { api } from '../api'
import { fmtDur, recordVoice, recordCircle, canRecord } from '../media'
import { listDevices, camId, micId, setCamId, setMicId, audioConstraints, deviceName } from '../devices.js'
import { StaticMap } from './MediaMessage.jsx'
import {
  IconPhoto, IconFile, IconPin, IconCamera, IconCircle, IconUserPlus,
  IconCalendar, IconClose, IconMic, IconSend,
  IconDocument, IconPoll, IconArticle,
} from './Icons.jsx'
import { Avatar, colorFor, initials } from './ui.jsx'
import { DevicePicker, useDeviceList } from './DeviceSelector.jsx'

/* ==================== Меню вложений ==================== */

export function AttachMenu({ onPick, onClose, community }) {
  // В группах и каналах набор другой: документ, опрос и статья — то, что
  // публикуют в сообществах. В личке они не нужны, поэтому не показываем.
  const items = community
    ? [
        { k: 'photo', label: 'Фото или видео', icon: <IconPhoto width={22} height={22} />, color: '#e17076' },
        { k: 'file', label: 'Документ', icon: <IconDocument width={22} height={22} />, color: '#7b68ee' },
        { k: 'poll', label: 'Опрос', icon: <IconPoll width={22} height={22} />, color: '#4fb3a9' },
        { k: 'article', label: 'Статья', icon: <IconArticle width={22} height={22} />, color: '#f0a500' },
        { k: 'circle', label: 'Видеокружок', icon: <IconCircle width={22} height={22} />, color: '#3390ec' },
        { k: 'location', label: 'Геолокация', icon: <IconPin width={22} height={22} />, color: '#2bb673' },
        { k: 'event', label: 'Мероприятие', icon: <IconCalendar width={22} height={22} />, color: '#e17076' },
      ]
    : [
        { k: 'photo', label: 'Фото или видео', icon: <IconPhoto width={22} height={22} />, color: '#e17076' },
        { k: 'file', label: 'Файл', icon: <IconFile width={22} height={22} />, color: '#7b68ee' },
        { k: 'circle', label: 'Видеокружок', icon: <IconCircle width={22} height={22} />, color: '#f0a500' },
        { k: 'location', label: 'Геолокация', icon: <IconPin width={22} height={22} />, color: '#4fb3a9' },
        { k: 'contact', label: 'Контакт', icon: <IconUserPlus width={22} height={22} />, color: '#3390ec' },
        { k: 'event', label: 'Мероприятие', icon: <IconCalendar width={22} height={22} />, color: '#2bb673' },
      ]

  return (
    <>
      <div className="backdrop" onClick={onClose} style={{ zIndex: 15 }} />
      <div className="attach-menu" style={{ zIndex: 16 }}>
        {items.map((it) => (
          <button key={it.k} className="attach-item" onClick={() => onPick(it.k)}>
            <span className="attach-ico" style={{ background: it.color }}>{it.icon}</span>
            {it.label}
          </button>
        ))}
      </div>
    </>
  )
}

/* ==================== Запись голоса ==================== */

export function VoiceRecorder({ onCancel, onDone }) {
  const [sec, setSec] = useState(0)
  const [ready, setReady] = useState(false)
  const [err, setErr] = useState('')
  const rec = useRef(null)
  const tick = useRef(null)

  useEffect(() => {
    if (!canRecord()) { setErr('Браузер не поддерживает запись звука'); return }
    recordVoice({
      onStop: (blob, dur) => onDone(blob, dur),
      onError: setErr,
    }).then((r) => {
      if (!r) return
      rec.current = r
      setReady(true)
      tick.current = setInterval(() => setSec((s) => s + 1), 1000)
    })
    return () => {
      clearInterval(tick.current)
      if (rec.current) rec.current.cancel()
    }
  }, [])

  const stop = () => { clearInterval(tick.current); rec.current?.stop() }
  const cancel = () => { clearInterval(tick.current); rec.current?.cancel(); onCancel() }

  return (
    <div className="recorder">
      <button className="rec-x" onClick={cancel}><IconClose width={20} height={20} /></button>
      <div className="rec-time">{fmtDur(sec)}</div>
      <div className="rec-wave">{Array.from({ length: 18 }).map((_, i) => <span key={i} style={{ animationDelay: i * 0.07 + 's' }} />)}</div>
      <button className="rec-stop" onClick={stop} disabled={!ready}>
        <span className="rec-stop-dot" />
      </button>
      {err && <div className="rec-err">{err}</div>}
    </div>
  )
}

/* ==================== Запись видеокружка ==================== */

export function CircleRecorder({ onCancel, onDone }) {
  const [sec, setSec] = useState(0)
  const [recording, setRecording] = useState(false)
  const [ready, setReady] = useState(false)
  const [err, setErr] = useState('')
  const [camIdx, setCamIdx] = useState(0)
  const [hasMany, setHasMany] = useState(false)
  const [picker, setPicker] = useState(null) // 'mic' | 'cam'
  const videoRef = useRef(null)
  const streamRef = useRef(null)
  const recordingRef = useRef(false)
  const rec = useRef(null)
  const tick = useRef(null)

  const { mics, cameras, refresh } = useDeviceList()

  const killStream = () => {
    streamRef.current?.getTracks().forEach((t) => t.stop())
    streamRef.current = null
  }

  useEffect(() => {
    // Браузер отдаёт navigator.mediaDevices только в защищённом контексте.
    // На ПК мессенджер часто открыт по http://IP — иначе выглядит как «камеры нет».
    if (!canRecord()) {
      setErr(window.isSecureContext === false
        ? 'Камера доступна только по https или через localhost'
        : 'Браузер не поддерживает видеозапись')
      return
    }
    return () => {
      clearInterval(tick.current)
      if (rec.current) rec.current.cancel()
      killStream()
    }
  }, [])

  // facingMode применяется только когда камера выбрана явно — иначе они
  // конфликтуют и getUserMedia падает на ПК с одной веб-камерой. Список
  // перечитывается на месте: state-`cameras` в момент первого вызова ещё пуст.
  const openCam = useCallback(async () => {
    const devices = await listDevices()
    const want = camId()
    const picked = want && devices.some((d) => d.kind === 'videoinput' && d.deviceId === want)
    return navigator.mediaDevices.getUserMedia({
      video: {
        width: { ideal: 640 },
        height: { ideal: 640 },
        ...(picked ? { deviceId: { exact: want } }
          : { facingMode: camIdx === 0 ? 'user' : 'environment' }),
      },
      audio: audioConstraints(devices),
    })
  }, [camIdx])

  // Камера открывается один раз при монтировании и остаётся открытой всю сессию:
  // тот же поток показывает себя в круге и пишется MediaRecorder'ом. Переоткрытие
  // на ПК давало чёрный круг и NotReadableError (камера ещё не освобождена).
  useEffect(() => {
    if (!canRecord()) return
    let alive = true
    setReady(false)
    openCam().then(async (stream) => {
      if (!alive) { stream.getTracks().forEach((t) => t.stop()); return }
      streamRef.current = stream
      if (videoRef.current) {
        videoRef.current.srcObject = stream
        videoRef.current.play?.().catch(() => {})
      }
      setReady(true)
      // До получения доступа браузер отдаёт устройства с пустыми deviceId и без
      // label — список в пикере был пустым и выбрать веб-камеру было нельзя.
      const ds = await refresh()
      const cams = ds.filter((d) => d.kind === 'videoinput')
      setHasMany(cams.length > 1)
      // Если сохранённая камера исчезла (отключили), снимаем выбор, иначе
      // каждое следующее открытие падало бы на deviceId.exact.
      if (camId() && !cams.some((d) => d.deviceId === camId())) setCamId('')
    }).catch((e) => {
      if (!alive) return
      setErr(e?.name === 'NotAllowedError' ? 'Разрешите доступ к камере' : 'Камера недоступна')
    })
    return () => {
      alive = false
      // Во время записи поток принадлежит MediaRecorder — не трогаем его.
      if (!recordingRef.current) killStream()
    }
  }, [openCam, refresh])

  // Смена устройства во время показа предпросмотра: пересобираем поток.
  const switchTo = async () => {
    if (recordingRef.current) return
    killStream()
    setErr('')
    setReady(false)
    try {
      const stream = await openCam()
      streamRef.current = stream
      if (videoRef.current) {
        videoRef.current.srcObject = stream
        videoRef.current.play?.().catch(() => {})
      }
      setReady(true)
    } catch (e) {
      // Выбранная камера могла быть занята другим приложением — возвращаемся к
      // системной, иначе круг остаётся чёрным до перезахода в рекордер.
      setCamId('')
      try {
        const stream = await openCam()
        streamRef.current = stream
        if (videoRef.current) {
          videoRef.current.srcObject = stream
          videoRef.current.play?.().catch(() => {})
        }
        setReady(true)
      } catch {
        setErr(e?.name === 'NotAllowedError' ? 'Разрешите доступ к камере' : 'Камера недоступна')
      }
    }
  }

  const start = async () => {
    setErr('')
    if (!streamRef.current) {
      try {
        streamRef.current = await openCam()
        if (videoRef.current) videoRef.current.srcObject = streamRef.current
      } catch {
        setErr('Нет доступа к камере')
        return
      }
    }
    const r = await recordCircle({
      stream: streamRef.current,
      onStop: (blob, dur) => onDone(blob, dur),
      onError: (m) => { setErr(m); setRecording(false); recordingRef.current = false },
    })
    if (!r) return
    rec.current = r
    recordingRef.current = true
    setRecording(true)
    tick.current = setInterval(() => setSec((s) => s + 1), 1000)
  }

  const stop = () => {
    clearInterval(tick.current)
    setRecording(false)
    recordingRef.current = false
    rec.current?.stop()
    killStream()
  }
  const cancel = () => {
    clearInterval(tick.current)
    if (rec.current) rec.current.cancel()
    recordingRef.current = false
    onCancel()
  }

  // Зеркалим только фронтальную камеру и только когда она не выбрана вручную
  // (для выбранной deviceId ориентация неизвестна).
  const mirror = camIdx === 0 && !camId()
  const close = () => setPicker(null)

  return (
    <div className="circle-rec">
      <div className="circle-frame">
        <video ref={videoRef} className={mirror ? 'mirror' : ''} autoPlay playsInline muted />
        {!ready && !err && <div className="circle-hint">Включаем камеру…</div>}
        {ready && !recording && !err && <div className="circle-hint subtle">Нажмите, чтобы записать</div>}
        {recording && <span className="circle-rec-dot" />}
      </div>
      <div className="circle-time">{fmtDur(sec)}</div>

      {/* Выбор устройств: микрофон и камера (стрелки как в звонках на ПК) */}
      <div className="circle-devices">
        <div className="call-device">
          <span className="circle-device-ico"><IconMic width={18} height={18} /></span>
          <DevicePicker
            open={picker === 'mic'}
            onToggle={() => setPicker(picker === 'mic' ? null : 'mic')}
            onClose={close}
            items={mics}
            value={micId()}
            placeholder="Микрофон"
            title={deviceName(mics, micId(), 'Выбрать микрофон')}
            note="Звук пишется в видеокружок"
            onChange={(id) => { setMicId(id); close(); switchTo() }}
          />
          <span className="circle-device-name">{deviceName(mics, micId(), 'по умолчанию')}</span>
        </div>
        <div className="call-device">
          <span className="circle-device-ico"><IconCamera width={18} height={18} /></span>
          <DevicePicker
            open={picker === 'cam'}
            onToggle={() => setPicker(picker === 'cam' ? null : 'cam')}
            onClose={close}
            items={cameras}
            value={camId()}
            placeholder="Камера"
            title={deviceName(cameras, camId(), 'Выбрать камеру')}
            note="Превью обновится сразу"
            onChange={(id) => { setCamId(id); close(); switchTo() }}
          />
          <span className="circle-device-name">{deviceName(cameras, camId(), 'по умолчанию')}</span>
        </div>
      </div>

      <div className="circle-actions">
        <button className="rec-x" onClick={cancel}><IconClose width={22} height={22} /></button>
        {recording ? (
          <button className="rec-stop big" onClick={stop}><span className="rec-stop-dot" /></button>
        ) : (
          <button className="circle-go" onClick={start} disabled={!ready || !!err} />
        )}
        {hasMany && !camId() ? (
          <button className="rec-x" onClick={() => setCamIdx((i) => (i + 1) % 2)}>⟳</button>
        ) : <span className="circle-slot" />}
      </div>
      {err && <div className="rec-err">{err}</div>}
    </div>
  )
}

/* ==================== Выбор геолокации ==================== */

export function LocationComposer({ onCancel, onSend }) {
  const [pos, setPos] = useState(null)
  const [manual, setManual] = useState({ lat: '', lng: '', name: '' })
  const [err, setErr] = useState('')

  const locate = () => {
    setErr('')
    if (!navigator.geolocation) { setErr('Геолокация недоступна в этом браузере'); return }
    // Браузер отдаёт координаты только в защищённом контексте (https или localhost).
    // По http://192.168… запрос молча падает с PERMISSION_DENIED, поэтому говорим
    // прямо: нужно открыть приложение по https-адресу из «Доступа по сети».
    if (window.isSecureContext === false) {
      setErr('Геолокация работает только по https или через localhost. Откройте приложение по https-адресу (меню → «Доступ по сети»).')
      return
    }
    navigator.geolocation.getCurrentPosition(
      (p) => setPos({ lat: p.coords.latitude, lng: p.coords.longitude, name: 'Моё местоположение' }),
      (e) => setErr(e.code === 1 ? 'Вы запретили доступ к геолокации' : 'Не удалось определить координаты'),
      { enableHighAccuracy: true, timeout: 10000 }
    )
  }

  const submit = (loc) => { onSend(loc); onCancel() }

  return (
    <Modal title="Отправить геолокацию" onClose={onCancel}>
      <button className="auth-primary" onClick={locate}>Определить моё местоположение</button>
      {err && <div className="auth-error">{err}</div>}

      {pos && (
        <div className="loc-preview">
          <StaticMap lat={pos.lat} lng={pos.lng} w={300} h={160} />
          <div className="loc-info">
            <div className="loc-name">{pos.name}</div>
            <div className="loc-coords">{pos.lat.toFixed(5)}, {pos.lng.toFixed(5)}</div>
          </div>
          <button className="auth-primary" onClick={() => submit(pos)}>
            <IconSend width={18} height={18} /> Отправить
          </button>
        </div>
      )}

      <div className="divider-or">или введите координаты вручную</div>
      <div className="row2">
        <input className="search-input" placeholder="Широта" value={manual.lat}
          onChange={(e) => setManual({ ...manual, lat: e.target.value })} inputMode="decimal" />
        <input className="search-input" placeholder="Долгота" value={manual.lng}
          onChange={(e) => setManual({ ...manual, lng: e.target.value })} inputMode="decimal" />
      </div>
      <input className="search-input" placeholder="Название места" value={manual.name}
        onChange={(e) => setManual({ ...manual, name: e.target.value })} />
      <button
        className="auth-ghost"
        disabled={!manual.lat || !manual.lng || isNaN(+manual.lat) || isNaN(+manual.lng)}
        onClick={() => submit({ lat: +manual.lat, lng: +manual.lng, name: manual.name || 'Место' })}
      >
        Отправить координаты
      </button>
    </Modal>
  )
}

/* ==================== Выбор контакта ==================== */

export function ContactComposer({ users, meId, onCancel, onSend }) {
  const list = users.filter((u) => u.id !== meId)
  return (
    <Modal title="Поделиться контактом" onClose={onCancel}>
      <div className="picker-list">
        {list.map((u) => (
          <button key={u.id} className="login-user" onClick={() => {
            onSend({ userId: u.id, name: u.name, phone: u.phone, phone_raw: (u.phone || '').replace(/\D/g, '') })
            onCancel()
          }}>
            <Avatar user={u} size="sm" ring={false} />
            <div>
              <div className="name">{u.name}</div>
              <div className="hint">{u.phone}</div>
            </div>
          </button>
        ))}
      </div>
    </Modal>
  )
}

/* ==================== Создание мероприятия ==================== */

export function EventComposer({ onCancel, onSend }) {
  const [ev, setEv] = useState({ title: '', start: '', end: '', place: '', note: '' })
  const set = (k) => (e) => setEv({ ...ev, [k]: e.target.value })

  const submit = () => {
    if (!ev.title.trim() || !ev.start) return
    onSend({
      title: ev.title.trim(),
      start: ev.start,
      end: ev.end || null,
      place: ev.place.trim(),
      note: ev.note.trim(),
    })
    onCancel()
  }

  const min = ev.start || new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16)

  return (
    <Modal title="Новое мероприятие" onClose={onCancel}>
      <input className="search-input" placeholder="Название *" value={ev.title} onChange={set('title')} maxLength={80} />
      <div className="row2">
        <div className="field"><label>Начало</label><input className="search-input" type="datetime-local" value={ev.start} min={min} onChange={set('start')} /></div>
        <div className="field"><label>Окончание</label><input className="search-input" type="datetime-local" value={ev.end} min={ev.start || min} onChange={set('end')} /></div>
      </div>
      <input className="search-input" placeholder="Место проведения" value={ev.place} onChange={set('place')} maxLength={120} />
      <textarea className="search-input" placeholder="Описание" value={ev.note} onChange={set('note')} rows={3} style={{ resize: 'vertical' }} maxLength={500} />
      <button className="auth-primary" disabled={!ev.title.trim() || !ev.start} onClick={submit}>
        <IconCalendar width={18} height={18} /> Отправить приглашение
      </button>
    </Modal>
  )
}

/* ==================== Опрос ==================== */

export function PollComposer({ onCancel, onSend }) {
  const [question, setQuestion] = useState('')
  // Два варианта по умолчанию: меньше двух опрос не имеет смысла.
  const [options, setOptions] = useState(['', ''])
  const [anonymous, setAnonymous] = useState(true)
  const [multiple, setMultiple] = useState(false)

  const setOpt = (i) => (e) => {
    const next = options.slice()
    next[i] = e.target.value
    setOptions(next)
  }
  const addOpt = () => { if (options.length < 10) setOptions([...options, '']) }
  const removeOpt = (i) => {
    if (options.length <= 2) return
    setOptions(options.filter((_, idx) => idx !== i))
  }
  const ready = question.trim() && options.filter((o) => o.trim()).length >= 2

  const submit = () => {
    if (!ready) return
    onSend({
      question: question.trim(),
      options: options.map((o) => o.trim()).filter(Boolean),
      anonymous,
      multiple,
    })
    onCancel()
  }

  return (
    <Modal title="Новый опрос" onClose={onCancel}>
      <input
        className="search-input"
        placeholder="Вопрос *"
        value={question}
        onChange={(e) => setQuestion(e.target.value)}
        maxLength={300}
      />
      {options.map((o, i) => (
        <div key={i} className="poll-row">
          <input
            className="search-input"
            placeholder={`Вариант ${i + 1}`}
            value={o}
            onChange={setOpt(i)}
            maxLength={120}
          />
          {options.length > 2 && (
            <button className="icon-btn" title="Убрать вариант" onClick={() => removeOpt(i)}>
              <IconClose width={16} height={16} />
            </button>
          )}
        </div>
      ))}
      {options.length < 10 && (
        <button className="link-btn" onClick={addOpt}>+ Добавить вариант</button>
      )}
      <label className="check-row">
        <input type="checkbox" checked={anonymous} onChange={(e) => setAnonymous(e.target.checked)} />
        Анонимный опрос
      </label>
      <label className="check-row">
        <input type="checkbox" checked={multiple} onChange={(e) => setMultiple(e.target.checked)} />
        Можно выбрать несколько вариантов
      </label>
      <button className="auth-primary" disabled={!ready} onClick={submit}>
        <IconPoll width={18} height={18} /> Опубликовать опрос
      </button>
    </Modal>
  )
}

/* ==================== Статья ==================== */

export function ArticleComposer({ onCancel, onSend }) {
  const [title, setTitle] = useState('')
  const [content, setContent] = useState('')
  const ready = title.trim() && content.trim()

  const submit = () => {
    if (!ready) return
    onSend({ title: title.trim(), content: content.trim() })
    onCancel()
  }

  return (
    <Modal title="Новая статья" onClose={onCancel}>
      <input
        className="search-input"
        placeholder="Заголовок *"
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        maxLength={200}
      />
      <textarea
        className="search-input"
        placeholder="Текст статьи *"
        value={content}
        onChange={(e) => setContent(e.target.value)}
        rows={8}
        style={{ resize: 'vertical' }}
        maxLength={10000}
      />
      <button className="auth-primary" disabled={!ready} onClick={submit}>
        <IconArticle width={18} height={18} /> Опубликовать статью
      </button>
    </Modal>
  )
}

/* ==================== Обёртка модального окна ==================== */

function Modal({ title, children, onClose }) {
  return (
    <>
      <div className="backdrop" onClick={onClose} style={{ zIndex: 17 }} />
      <div className="modal-card" style={{ zIndex: 18 }}>
        <div className="modal-head">
          <h2>{title}</h2>
          <button className="icon-btn" onClick={onClose}><IconClose /></button>
        </div>
        <div className="modal-body">{children}</div>
      </div>
    </>
  )
}

export { Modal }
