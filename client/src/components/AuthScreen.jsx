import React, { useState, useRef, useEffect } from 'react'
import { api } from '../api'
import { IconBrandMark, IconArrowLeft, IconClose } from './Icons.jsx'
import { COUNTRIES, searchCountries, formatByCountry, fullNumber, maxLen } from '../countries.js'

// Экран входа: телефон → код из SMS → создание профиля, плюс OAuth-провайдеры
export default function AuthScreen({ onAuthed }) {
  const [step, setStep] = useState('phone') // phone | code | profile
  const [phone, setPhone] = useState('')
  // Страна номера: РФ по умолчанию, выбор раскрывается отдельным списком.
  const [country, setCountry] = useState(COUNTRIES[0])
  const [countryOpen, setCountryOpen] = useState(false)
  const [countryQuery, setCountryQuery] = useState('')
  const [code, setCode] = useState('')
  const [demoCode, setDemoCode] = useState(null)
  const [ttl, setTtl] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [providers, setProviders] = useState({})
  const [smsProvider, setSmsProvider] = useState('demo')
  const [smsInfo, setSmsInfo] = useState({ ready: true, name: 'demo', missing: [] })
  // Публичный сайт без реального SMS-шлюза: вход по номеру выключен на сервере,
  // поэтому форма с кодом не должна даже показываться — иначе человек введёт
  // номер, нажмёт «Получить код» и получит отказ без объяснения.
  const [smsDisabled, setSmsDisabled] = useState(false)

  const [name, setName] = useState('')
  const [username, setUsername] = useState('')
  const [bio, setBio] = useState('')
  // Номер раньше принадлежал удалённому аккаунту: сервер сообщает об этом,
  // чтобы человек понимал, почему после кода снова просят профиль.
  const [deletedInfo, setDeletedInfo] = useState(null)

  const codeRef = useRef(null)
  const timerRef = useRef(null)

  useEffect(() => {
    api.providers().then((d) => {
      setProviders(d.providers || {})
      setSmsProvider(d.sms_provider || 'demo')
      setSmsDisabled(!!d.sms_disabled)
      setSmsInfo({
        ready: d.sms_ready !== false,
        name: d.sms_name || d.sms_provider || 'demo',
        missing: d.sms_missing || [],
      })
    }).catch(() => {})
    return () => clearInterval(timerRef.current)
  }, [])

  useEffect(() => {
    if (step === 'code' && codeRef.current) codeRef.current.focus()
  }, [step])

  const startCountdown = (sec) => {
    setTtl(sec)
    clearInterval(timerRef.current)
    timerRef.current = setInterval(() => setTtl((t) => (t <= 1 ? 0 : t - 1)), 1000)
  }

  const formatInput = (raw) => {
    let d = raw.replace(/\D/g, '')
    // Российский «8» — это просто 7 с другим первым циклом.
    if (country.dial === '7' && d.startsWith('8')) d = '7' + d.slice(1)
    // Если номер введён без кода страны, дописываем его вперёд.
    if (d && !d.startsWith(country.dial)) d = country.dial + d
    d = d.slice(0, country.dial.length + maxLen(country))
    return formatByCountry(d, country)
  }

  // Полный номер для отправки на сервер: E.164 с кодом выбранной страны.
  const numberDigits = () => phone.replace(/\D/g, '')
  const numberReady = () => numberDigits().length >= country.dial.length + 6
  const submitNumber = () => askCode(fullNumber(numberDigits(), country))

  // Меню стран закрывается кликом вне и Esc: иначе оно остаётся поверх формы.
  useEffect(() => {
    if (!countryOpen) return
    const onDown = (e) => {
      if (!e.target.closest?.('.country-picker')) setCountryOpen(false)
    }
    const onKey = (e) => { if (e.key === 'Escape') setCountryOpen(false) }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [countryOpen])

  const askCode = async (number) => {
    setError('')
    setBusy(true)
    try {
      const res = await api.sendCode(number || fullNumber(numberDigits(), country))
      setDemoCode(res.demo_code || null)
      setCode('')
      setStep('code')
      startCountdown(res.ttl_sec || 300)
      if (!res.sent && !res.demo) setError('SMS не отправлены: проверьте настройки провайдера')
    } catch (e) {
      setError(e.message)
    } finally {
      setBusy(false)
    }
  }

  const checkCode = async (value) => {
    setError('')
    setBusy(true)
    try {
      const res = await api.verifyCode(fullNumber(numberDigits(), country), value)
      if (res.needs_profile) {
        if (res.deleted_account) {
          setDeletedInfo(res)
          // Подставляем прежнее имя: чаще всего человек возвращается в свой же аккаунт.
          if (res.suggested_name) setName((n) => n || res.suggested_name)
          if (res.suggested_username) setUsername((u) => u || res.suggested_username)
        } else {
          setDeletedInfo(null)
        }
        setStep('profile')
      } else if (res.token) {
        onAuthed(res.token, res.user)
      }
    } catch (e) {
      setError(e.message)
      setCode('')
      if (codeRef.current) codeRef.current.value = ''
    } finally {
      setBusy(false)
    }
  }

  const onCodeChange = (raw) => {
    const digits = raw.replace(/\D/g, '').slice(0, 5)
    setCode(digits)
    if (digits.length === 5) checkCode(digits)
  }

  const finishRegister = async () => {
    setError('')
    if (!name.trim()) return setError('Укажите имя')
    setBusy(true)
    try {
      const res = await api.register({ phone: fullNumber(numberDigits(), country), name: name.trim(), username, bio })
      onAuthed(res.token, res.user)
    } catch (e) {
      setError(e.message)
    } finally {
      setBusy(false)
    }
  }

  const startOauth = async (id) => {
    setError('')
    if (!providers[id]?.configured) {
      setError(`${providers[id]?.label || id}: нужно вписать client_id и client_secret в messenger/secrets.js — образец в secrets.example.js, проверка npm run doctor`)
      return
    }
    setBusy(true)
    try {
      localStorage.removeItem('mg:oauth:done')
      const { url } = await api.oauthStart(id)
      const win = window.open(url, '_blank', 'width=520,height=680')

      // Сервер сам меняет code на профиль и кладёт наш токен в localStorage,
      // который общий с этим окном (один origin) — остаётся его подхватить.
      const poll = setInterval(async () => {
        if (localStorage.getItem('mg:oauth:done') !== id) return
        clearInterval(poll)
        clearTimeout(guard)
        localStorage.removeItem('mg:oauth:done')
        try { win && win.close() } catch { /* уже закрыто */ }
        const token = localStorage.getItem('mg-token')
        if (!token) {
          setError('Не удалось получить сессию — попробуйте ещё раз')
          setBusy(false)
          return
        }
        try {
          const { user } = await api.me()
          onAuthed(token, user)
        } catch (e) {
          setError(e.message || 'Сессия не подтверждена')
          setBusy(false)
        }
      }, 400)

      const guard = setTimeout(() => {
        clearInterval(poll)
        if (busy) setBusy(false)
      }, 180000)
      void guard
    } catch (e) {
      setError(e.message)
      setBusy(false)
    }
  }

  return (
    <div className="login">
      <div className="login-card">
        <IconBrandMark size={76} className="login-logo-img" />

        {step === 'phone' && (
          <>
            <h1>MAXgram</h1>
            {smsDisabled ? (
              <>
                <p>Вход по номеру телефона на этом сайте не настроен.</p>
                <div className="auth-note auth-note-warn">
                  Администратору: включите реальный SMS-шлюз
                  (<b>SMS_PROVIDER=smsgate</b>, <b>smsru</b>, <b>smsaero</b> или <b>twilio</b>
                  {' '}с ключами) либо вход через Google (<b>GOOGLE_CLIENT_ID</b> и
                  {' '}<b>GOOGLE_CLIENT_SECRET</b>). Демо-режим с кодом на экране на публичном
                  сайте закрыт: иначе под чужим номером смог бы войти любой.
                </div>
              </>
            ) : (
              <>
                <p>Введите номер телефона — мы отправим SMS с кодом подтверждения.</p>
                <div className="phone-row">
                  {/* Код страны: кнопка открывает список с поиском, потому что
                      стран много и скроллить весь список неудобно. */}
                  <div className="country-picker">
                    <button
                      type="button"
                      className="country-btn"
                      onClick={() => { setCountryOpen((v) => !v); setCountryQuery('') }}
                      title="Выбрать страну"
                    >
                      <span className="country-flag">{country.flag}</span>
                      <span className="country-dial">+{country.dial}</span>
                      <span className="country-caret">▾</span>
                    </button>
                    {countryOpen && (
                      <div className="country-menu">
                        <input
                          className="search-input country-search"
                          autoFocus
                          placeholder="Поиск страны или код"
                          value={countryQuery}
                          onChange={(e) => setCountryQuery(e.target.value)}
                        />
                        <div className="country-list">
                          {searchCountries(countryQuery).map((c, i) => (
                            <button
                              key={c.name + c.dial + i}
                              type="button"
                              className={`country-item ${c.dial === country.dial && c.name === country.name ? 'active' : ''}`}
                              onClick={() => {
                                setCountry(c)
                                setPhone(formatByCountry(c.dial, c))
                                setCountryOpen(false)
                              }}
                            >
                              <span className="country-flag">{c.flag}</span>
                              <span className="country-name">{c.name}</span>
                              <span className="country-code">+{c.dial}</span>
                            </button>
                          ))}
                          {!searchCountries(countryQuery).length && (
                            <div className="country-empty">Страна не найдена</div>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                  <input
                    className="search-input phone-input"
                    placeholder={country.dial === '7' ? '999 123-45-67' : 'Номер'}
                    inputMode="tel"
                    value={phone}
                    onChange={(e) => setPhone(formatInput(e.target.value))}
                    onKeyDown={(e) => e.key === 'Enter' && numberReady() && submitNumber()}
                  />
                </div>
                {error && <div className="auth-error">{error}</div>}
                <button className="auth-primary" disabled={busy || !numberReady()} onClick={submitNumber}>
                  {busy ? 'Отправляем…' : 'Получить код по SMS'}
                </button>
              </>
            )}

            <div className="auth-divider">или войдите через</div>
            <div className="oauth-grid">
              {Object.entries(providers).map(([id, p]) => (
                <button key={id} className={`oauth-btn oauth-${id}`} onClick={() => startOauth(id)} title={p.configured ? 'Войти' : 'Не настроен'}>
                  <span className="oauth-ico">{id === 'google' ? 'G' : id.slice(0, 1).toUpperCase()}</span>
                  {p.label}
                  {!p.configured && <span className="oauth-off">не настроен</span>}
                </button>
              ))}
            </div>
            {!smsDisabled && smsProvider === 'demo' && (
              <p className="auth-note">
                Демо-режим SMS: код покажется на экране. Реальная доставка включается в messenger/secrets.js
              </p>
            )}
            {!smsDisabled && smsProvider !== 'demo' && !smsInfo.ready && (
              <p className="auth-note auth-note-warn">
                Выбран шлюз {smsInfo.name}, но не хватает ключей: {smsInfo.missing.join(', ')}. Пока вход по SMS недоступен.
              </p>
            )}
            {!smsDisabled && smsProvider !== 'demo' && smsInfo.ready && (
              <p className="auth-note">SMS отправляет {smsInfo.name}</p>
            )}
          </>
        )}

        {step === 'code' && (
          <>
            <button className="auth-back" onClick={() => { setStep('phone'); setError(''); clearInterval(timerRef.current) }}>
              <IconArrowLeft width={20} height={20} /> Назад
            </button>
            <h1>Код подтверждения</h1>
            <p>Мы отправили 5-значный код на {phone}</p>

            {demoCode && (
              <div className="demo-code">
                Демо-режим: ваш код <b>{demoCode}</b>
                <button className="demo-fill" onClick={() => onCodeChange(demoCode)}>Подставить</button>
              </div>
            )}

            <input
              ref={codeRef}
              className="search-input code-input"
              style={{ width: '100%', marginBottom: 12, textAlign: 'center', fontSize: 26, letterSpacing: 10 }}
              placeholder="•••••"
              inputMode="numeric"
              value={code}
              onChange={(e) => onCodeChange(e.target.value)}
            />
            {error && <div className="auth-error">{error}</div>}

            <button className="auth-ghost" disabled={busy || ttl > 0} onClick={askCode}>
              {ttl > 0 ? `Отправить снова через ${ttl} с` : 'Отправить код ещё раз'}
            </button>
          </>
        )}

        {step === 'profile' && (
          <>
            <h1>Новый аккаунт</h1>
            <p>Номер {phone} подтверждён. Создайте личный профиль.</p>
            {deletedInfo && (
              <div className="auth-note auth-note-warn">
                Этот номер раньше принадлежал удалённому аккаунту
                {deletedInfo.suggested_name ? ` (${deletedInfo.suggested_name})` : ''}.
                Войти в него нельзя, но номер свободен — создайте новый профиль, даже под другим именем.
              </div>
            )}
            <div className="field">
              <label>Имя *</label>
              <input className="search-input" value={name} onChange={(e) => setName(e.target.value)} placeholder="Как вас зовут" maxLength={40} />
            </div>
            <div className="field">
              <label>Имя пользователя</label>
              <div className="username-wrap">
                <span>@</span>
                <input className="search-input" value={username} onChange={(e) => setUsername(e.target.value.replace(/[^a-zA-Z0-9_]/g, ''))} placeholder="nickname" maxLength={24} />
              </div>
            </div>
            <div className="field">
              <label>О себе</label>
              <input className="search-input" value={bio} onChange={(e) => setBio(e.target.value)} placeholder="Пара слов о вас" maxLength={140} />
            </div>
            {error && <div className="auth-error">{error}</div>}
            <button className="auth-primary" disabled={busy} onClick={finishRegister}>
              {busy ? 'Создаём…' : 'Создать профиль'}
            </button>
            <button className="auth-ghost" onClick={() => setStep('code')}>
              <IconClose width={16} height={16} /> Назад к коду
            </button>
          </>
        )}
      </div>
    </div>
  )
}
