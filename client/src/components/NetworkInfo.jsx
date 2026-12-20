import React, { useEffect, useState } from 'react'
import { api } from '../api'
import { copyText } from '../clipboard'
import { IconGlobe, IconClose, IconCopy, IconCheck, IconVideo, IconLock } from './Icons.jsx'

/*
 * Экран «Доступ по сети».
 *
 * Смысл: мессенджер живёт на одном ПК, а пользоваться им хотят с телефона и
 * других компьютеров. Обычный http-адрес в локальной сети годится для чатов,
 * но браузер не даёт камеру и микрофон вне «безопасного контекста» — поэтому
 * для видеокружка и видеозвонка нужен именно https-адрес.
 *
 * Адреса берём с сервера (/api/netinfo): только он знает свои сетевые
 * интерфейсы. Если HTTPS не поднялся, честно говорим, что камера будет
 * недоступна, вместо тихой поломки при первом звонке.
 */
export default function NetworkInfo({ onClose }) {
  const [info, setInfo] = useState(null)
  const [err, setErr] = useState('')
  const [copied, setCopied] = useState('')
  // Режим сервера: private (только локальная сеть) или public (доступ из интернета).
  const [mode, setMode] = useState(null)
  const [modeBusy, setModeBusy] = useState(false)

  useEffect(() => {
    let alive = true
    api.netinfo()
      .then((data) => { if (alive) setInfo(data) })
      .catch((e) => { if (alive) setErr(e.message || 'Не удалось получить адреса') })
    api.getServerMode()
      .then((data) => { if (alive) setMode(data.mode) })
      .catch(() => { if (alive) setMode('private') })
    return () => { alive = false }
  }, [])

  const changeMode = async (next) => {
    if (!next || next === mode || modeBusy) return
    setModeBusy(true)
    try {
      const res = await api.setServerMode(next)
      setMode(res.mode)
      setErr('')
    } catch (e) {
      setErr(e.message || 'Не удалось переключить режим')
    } finally {
      setModeBusy(false)
    }
  }

  const copy = async (url) => {
    if (await copyText(url)) {
      setCopied(url)
      setTimeout(() => setCopied(''), 1500)
    } else {
      setErr('Буфер обмена недоступен — скопируйте адрес вручную')
    }
  }

  const secure = typeof window !== 'undefined' && window.isSecureContext
  const primary = info?.lan_https?.[0] || info?.lan_http?.[0] || ''

  return (
    <>
      <div className="backdrop" onClick={onClose} style={{ zIndex: 12 }} />
      <div className="modal-card net-card">
        <div className="modal-head">
          <h2>Доступ по сети</h2>
          <button className="icon-btn" onClick={onClose} title="Закрыть"><IconClose /></button>
        </div>

        <div className="modal-body">
          <p className="net-lead">
            Откройте этот адрес на телефоне или другом компьютере в той же сети —
            и сможете писать, звонить и записывать видеокружки.
          </p>

          {err && <div className="auth-error">{err}</div>}
          {!info && !err && <div className="net-loading">Собираю адреса…</div>}

          {/* Режим сервера. Частный — только локальная сеть; публичный — доступ из
              интернета, и тогда вход по коду на экране закрыт. */}
          {mode && (
            <>
              <div className="hint-line">Режим сервера</div>
              <div className="net-mode">
                <button
                  className={`net-mode-btn ${mode === 'private' ? 'active' : ''}`}
                  disabled={modeBusy || mode === 'private'}
                  onClick={() => changeMode('private')}
                >
                  <IconLock width={16} height={16} /> Частный
                </button>
                <button
                  className={`net-mode-btn ${mode === 'public' ? 'active' : ''}`}
                  disabled={modeBusy || mode === 'public'}
                  onClick={() => changeMode('public')}
                >
                  <IconGlobe width={16} height={16} /> Публичный
                </button>
              </div>
              <div className="net-note">
                {mode === 'public'
                  ? 'Публичный: сервер доступен из интернета. Демо-вход с кодом на экране закрыт — нужен реальный SMS-шлюз или Google.'
                  : 'Частный: сервер доступен только из локальной сети и с этого компьютера. Код для входа показывается на экране.'}
              </div>
            </>
          )}

          {info && (
            <>
              <div className="hint-line">Основной адрес</div>
              {primary ? (
                <div className="net-main">
                  <span className="net-url">{primary}</span>
                  <button className="net-copy" onClick={() => copy(primary)} title="Скопировать">
                    {copied === primary ? <IconCheck width={18} height={18} /> : <IconCopy width={18} height={18} />}
                  </button>
                </div>
              ) : (
                <div className="net-warn">
                  Сетевые адреса не найдены. Проверьте, что компьютер подключён к Wi-Fi или кабелю.
                </div>
              )}

              {primary.startsWith('https') && (
                <div className="net-note">
                  <IconLock width={16} height={16} />
                  <span>
                    Сертификат самоподписанный: браузер один раз покажет предупреждение.
                    Нажмите «Дополнительно» → «Перейти на сайт» — это безопасно, сертификат создан вашим же сервером.
                  </span>
                </div>
              )}

              {!info.https_ready && (
                <div className="net-warn">
                  HTTPS не запущен, поэтому камера и микрофон на других устройствах работать не будут.
                  Запустите сервер заново без переменной <b>HTTPS=0</b>.
                </div>
              )}

              {info.lan_https?.length > 1 && (
                <>
                  <div className="hint-line">Все адреса HTTPS</div>
                  <div className="net-list">
                    {info.lan_https.map((u) => (
                      <div key={u} className="net-row">
                        <IconVideo width={16} height={16} />
                        <span className="net-url">{u}</span>
                        <button className="net-copy" onClick={() => copy(u)} title="Скопировать">
                          {copied === u ? <IconCheck width={16} height={16} /> : <IconCopy width={16} height={16} />}
                        </button>
                      </div>
                    ))}
                  </div>
                </>
              )}

              {info.lan_http?.length > 0 && (
                <>
                  <div className="hint-line">Только чаты (без камеры)</div>
                  <div className="net-list">
                    {info.lan_http.map((u) => (
                      <div key={u} className="net-row muted">
                        <IconGlobe width={16} height={16} />
                        <span className="net-url">{u}</span>
                        <button className="net-copy" onClick={() => copy(u)} title="Скопировать">
                          {copied === u ? <IconCheck width={16} height={16} /> : <IconCopy width={16} height={16} />}
                        </button>
                      </div>
                    ))}
                  </div>
                </>
              )}

              {info.public_site && (() => {
                const ps = info.public_site
                // Домен сайта (maxgram.org) — главный адрес публичного сайта.
                // Текущий адрес сервера показываем ниже: он нужен, пока домен не
                // смотрит на этот сервер.
                const siteUrl = ps.site?.url || ps.url
                const siteDomain = ps.site?.domain || ps.host
                const live = !!ps.site?.live
                // registered=false — домена нет в DNS: открыть его нельзя, пока
                // он не зарегистрирован. Это не то же самое, что «домен есть,
                // но не смотрит на сервер».
                const missing = ps.site?.registered === false
                return (
                  <>
                    <div className="hint-line">Публичный сайт</div>
                    <div className="net-row">
                      {ps.verified
                        ? <IconLock width={16} height={16} />
                        : <IconGlobe width={16} height={16} />}
                      <span className="net-url">{siteUrl}</span>
                      <span className={`net-tag ${live ? 'net-tag-ok' : 'net-tag-wait'}`}>
                        {live ? (ps.verified ? 'работает' : 'без сертификата') : missing ? 'домен не зарегистрирован' : 'не смотрит на сервер'}
                      </span>
                      <button className="net-copy" onClick={() => copy(siteUrl)} title="Скопировать">
                        {copied === siteUrl ? <IconCheck width={16} height={16} /> : <IconCopy width={16} height={16} />}
                      </button>
                    </div>
                    {ps.url !== siteUrl && (
                      <div className="net-row muted">
                        <IconGlobe width={16} height={16} />
                        <span className="net-url">Текущий адрес: {ps.url}</span>
                        <button className="net-copy" onClick={() => copy(ps.url)} title="Скопировать">
                          {copied === ps.url ? <IconCheck width={16} height={16} /> : <IconCopy width={16} height={16} />}
                        </button>
                      </div>
                    )}
                    <div className={`net-note ${ps.verified ? '' : 'net-note-warn'}`}>
                      {ps.verified ? (
                        <span>
                          <b>{siteDomain}</b> — {ps.note}
                          {' '}Доступ открыт через интернет: вход по SMS или Google.
                        </span>
                      ) : (
                        <span>
                          <b>{siteDomain}</b> — {ps.note}
                        </span>
                      )}
                    </div>
                  </>
                )
              })()}

              {/* Публичный сайт через репозиторий: Render разворачивает проект по
                  render.yaml и выдаёт адрес с настоящим HTTPS-сертификатом —
                  камера, микрофон и вход по SMS работают из интернета без
                  самоподписанного предупреждения. */}
              {info.deploy && !info.public_site?.verified && (
                <div className="net-deploy">
                  <div className="net-deploy-head">
                    <IconGlobe width={16} height={16} />
                    <span>Сайт в интернете с настоящим HTTPS</span>
                  </div>
                  <p className="net-deploy-text">
                    Разверните мессенджер из репозитория на Render: он соберёт проект по
                    <b> render.yaml</b> и выдаст адрес вида <b>https://…onrender.com</b> с
                    валидным сертификатом. Камера, микрофон и звонки будут работать у всех,
                    без предупреждений браузера.
                  </p>
                  <div className="net-deploy-actions">
                    <a className="net-deploy-btn" href={info.deploy.url} target="_blank" rel="noreferrer">
                      Развернуть сайт
                    </a>
                    <a className="net-deploy-repo" href={info.deploy.repo} target="_blank" rel="noreferrer">
                      Репозиторий
                    </a>
                  </div>
                </div>
              )}

              {info.public_url && !info.public_site && (
                <>
                  <div className="hint-line">Публичный адрес</div>
                  <div className="net-row">
                    <IconGlobe width={16} height={16} />
                    <span className="net-url">{info.public_url}</span>
                    <button className="net-copy" onClick={() => copy(info.public_url)} title="Скопировать">
                      {copied === info.public_url ? <IconCheck width={16} height={16} /> : <IconCopy width={16} height={16} />}
                    </button>
                  </div>
                </>
              )}

              <div className="net-status">
                {secure
                  ? 'Сейчас страница открыта в безопасном контексте — камера и микрофон доступны.'
                  : 'Сейчас страница открыта по http: камера и микрофон здесь недоступны, используйте https-адрес выше.'}
              </div>
            </>
          )}
        </div>
      </div>
    </>
  )
}
