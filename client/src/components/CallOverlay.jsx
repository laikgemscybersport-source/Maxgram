import React, { useEffect, useRef, useState } from 'react'
import { Avatar } from './ui.jsx'
import { startRingtone, stopAllRingtone } from '../ringtone.js'
import {
  IconPhone,
  IconClose,
  IconMic,
  IconVideo,
  IconMicOff,
  IconVideoOff,
  IconSwitchCamera,
  IconHeadphones,
  IconScreenShare,
} from './Icons.jsx'
import { DevicePicker, useDeviceList, micId, speakerId, camId, setMicId, setSpeakerId, setCamId, applySink } from './DeviceSelector.jsx'

// Полноэкранное окно звонка.
export default function CallOverlay({ call, video, state, peer, micOn, camOn, onAccept, onReject, onHangup, onToggleMic, onToggleCam, onSwitchCamera, onToggleScreen, screenOn, note }) {
  const remoteRef = useRef(null)
  const localRef = useRef(null)
  const screenRef = useRef(null)
  const [secs, setSecs] = useState(0)
  const [picker, setPicker] = useState(null) // 'mic' | 'spk' | 'cam'

  const { mics, speakers, cameras } = useDeviceList()

  // Вывод собеседника идёт в выбранные наушники (setSinkId).
  useEffect(() => {
    if (remoteRef.current) applySink(remoteRef.current, speakers)
  }, [call.remote, state, speakers])

  useEffect(() => {
    if (remoteRef.current && call.remote && remoteRef.current.srcObject !== call.remote) {
      remoteRef.current.srcObject = call.remote
    }
  }, [call.remote, state])

  useEffect(() => {
    if (localRef.current && call.local && localRef.current.srcObject !== call.local) {
      localRef.current.srcObject = call.local
    }
  }, [call.local])

  // Показ экрана. Свой — в большом окне (вместо камеры), чужой — тоже в большом
  // окне, если он демонстрирует. Без этого выбранное окно нигде не появляется:
  // камеры мы их гасим, и остаётся чёрный прямоугольник.
  const screenStream = call.remoteScreen || call.localScreen || null
  useEffect(() => {
    if (!screenRef.current) return
    if (screenRef.current.srcObject !== screenStream) {
      screenRef.current.srcObject = screenStream
    }
  }, [screenStream])

  // Пип: когда я демонстрирую — моё окно, иначе моё лицо.
  const pipStream = call.localScreen || call.local
  useEffect(() => {
    if (!localRef.current) return
    if (localRef.current.srcObject !== pipStream) {
      localRef.current.srcObject = pipStream
    }
  }, [pipStream])

  useEffect(() => {
    if (state !== 'active') return setSecs(0)
    const t = setInterval(() => setSecs((s) => s + 1), 1000)
    return () => clearInterval(t)
  }, [state])

  // Рингтон: звенит, пока вызов не принят/не сброшен. Incoming — звонкий сигнал,
  // outgoing — гудок набора. Смена состояния или закрытие окна останавливает звук.
  useEffect(() => {
    if (state === 'ringing') startRingtone(call.incoming ? 'incoming' : 'outgoing')
    else stopAllRingtone()
    return () => stopAllRingtone()
  }, [state, call.incoming])

  const mm = String(Math.floor(secs / 60)).padStart(2, '0')
  const ss = String(secs % 60).padStart(2, '0')

  const label =
    state === 'ringing' ? (call.incoming ? 'Входящий звонок…' : 'Гудки…')
    : state === 'connecting' ? 'Соединение…'
    : state === 'active' ? `${mm}:${ss}`
    : 'Завершён'

  const avatarUser = { id: peer?.id || 'x', name: peer?.name || 'Звонок', avatar: peer?.avatar }
  const close = () => setPicker(null)
  const nameOf = (list, id, fb) => list.find((d) => d.deviceId === id)?.label || fb

  return (
    <div className="call-overlay">
      {/* Пока идёт демонстрация, главное окно занимает экран, а не камера. */}
      <video ref={screenRef} autoPlay playsInline muted={!!call.localScreen} className={screenStream ? 'call-video' : 'call-video hidden'} />
      <video ref={remoteRef} autoPlay playsInline className={video && !screenStream ? 'call-video' : 'call-video hidden'} />
      {!video && !screenStream && <div className="call-poster"><Avatar user={avatarUser} size="xl" ring={false} /></div>}

      {/* Пип: своё окно при демонстрации или своё лицо. */}
      {(call.localScreen || (video && call.local)) && (
        <video ref={localRef} autoPlay playsInline muted className="call-pip" />
      )}

      <div className="call-top">
        <div className="call-name">{peer?.name || 'Неизвестный'}</div>
        <div className="call-state">{label}</div>
      </div>

      {note && <div className="call-note">{note}</div>}

      {screenStream && (
        <div className="call-note call-note-screen">
          <span className="live-dot" />
          {call.localScreen ? 'Вы демонстрируете экран' : `${peer?.name || 'Собеседник'} демонстрирует экран`}
          <span className="live-badge">В ЭФИРЕ</span>
        </div>
      )}

      <div className="call-controls">
        {state === 'ringing' && call.incoming ? (
          <>
            <button className="call-btn accept" onClick={onAccept} title="Ответить">
              <IconPhone width={26} height={26} />
            </button>
            <button className="call-btn reject" onClick={onReject} title="Отклонить">
              <IconClose width={26} height={26} />
            </button>
          </>
        ) : (
          <>
            {/* Микрофон: вкл/выкл + выбор устройства */}
            <div className="call-device">
              <button className={`call-btn ${micOn ? '' : 'off'}`} onClick={onToggleMic} title="Микрофон">
                {micOn ? <IconMic width={24} height={24} /> : <IconMicOff width={24} height={24} />}
              </button>
              <DevicePicker
                open={picker === 'mic'}
                onToggle={() => setPicker(picker === 'mic' ? null : 'mic')}
                onClose={close}
                items={mics}
                value={micId()}
                placeholder="Микрофон"
                title={nameOf(mics, micId(), 'Выбрать микрофон')}
                note="Сработает при следующем звонке"
                onChange={(id) => { setMicId(id); close() }}
              />
            </div>

            {/* Наушники: куда выводить звук собеседника */}
            <div className="call-device">
              <button className="call-btn" title="Наушники"><IconHeadphones width={24} height={24} /></button>
              <DevicePicker
                open={picker === 'spk'}
                onToggle={() => setPicker(picker === 'spk' ? null : 'spk')}
                onClose={close}
                items={speakers}
                value={speakerId()}
                placeholder="Наушники"
                title={nameOf(speakers, speakerId(), 'Выбрать наушники')}
                note="Звук переключается сразу"
                onChange={(id) => { setSpeakerId(id); close() }}
              />
            </div>

            {video && (
              <>
                <div className="call-device">
                  <button className={`call-btn ${camOn ? '' : 'off'}`} onClick={onToggleCam} title="Камера">
                    {camOn ? <IconVideo width={24} height={24} /> : <IconVideoOff width={24} height={24} />}
                  </button>
                  <DevicePicker
                    open={picker === 'cam'}
                    onToggle={() => setPicker(picker === 'cam' ? null : 'cam')}
                    onClose={close}
                    items={cameras}
                    value={camId()}
                    placeholder="Камера"
                    title={nameOf(cameras, camId(), 'Выбрать камеру')}
                    note="Сработает при следующем звонке"
                    onChange={(id) => { setCamId(id); close() }}
                  />
                </div>
                <button className="call-btn" onClick={onSwitchCamera} title="Сменить камеру">
                  <IconSwitchCamera width={24} height={24} />
                </button>
              </>
            )}

            {/* Демонстрация экрана: доступна и без видео — экран идёт отдельной дорожкой */}
            <button
              className={`call-btn ${screenOn ? 'on' : ''}`}
              onClick={onToggleScreen}
              title={screenOn ? 'Остановить демонстрацию' : 'Показать экран'}
            >
              <IconScreenShare width={24} height={24} />
            </button>

            <button className="call-btn reject" onClick={onHangup} title="Завершить">
              <IconPhone width={24} height={24} style={{ transform: 'rotate(135deg)' }} />
            </button>
          </>
        )}
      </div>
    </div>
  )
}
