/* Коды стран для регистрации по номеру телефона.
   Порядок: сначала РФ и страны СНГ, потом остальное по алфавиту — так чаще
   нужное оказывается вверху списка и не требует прокрутки.

   len — сколько цифр номера вводить после кода страны (без учёта нулей,
   которые некоторые операторы требуют дописывать). Нужен только для валидации
   и форматирования; сервер всё равно принимает 10–15 цифр по E.164. */

export const COUNTRIES = [
  { code: '7', dial: '7', name: 'Россия', flag: '🇷🇺', len: 10 },
  { code: '7', dial: '7', name: 'Казахстан', flag: '🇰🇿', len: 10 },
  { code: '374', dial: '374', name: 'Армения', flag: '🇦🇲', len: 8 },
  { code: '375', dial: '375', name: 'Беларусь', flag: '🇧🇾', len: 9 },
  { code: '994', dial: '994', name: 'Азербайджан', flag: '🇦🇿', len: 9 },
  { code: '373', dial: '373', name: 'Молдова', flag: '🇲🇩', len: 8 },
  { code: '992', dial: '992', name: 'Таджикистан', flag: '🇹🇯', len: 9 },
  { code: '993', dial: '993', name: 'Туркменистан', flag: '🇹🇲', len: 8 },
  { code: '996', dial: '996', name: 'Кыргызстан', flag: '🇰🇬', len: 9 },
  { code: '998', dial: '998', name: 'Узбекистан', flag: '🇺🇿', len: 9 },

  { code: '1', dial: '1', name: 'США / Канада', flag: '🇺🇸', len: 10 },
  { code: '7', dial: '7', name: 'Абхазия', flag: '🇦🇧', len: 10 },
  { code: '20', dial: '20', name: 'Египет', flag: '🇪🇬', len: 10 },
  { code: '30', dial: '30', name: 'Греция', flag: '🇬🇷', len: 10 },
  { code: '31', dial: '31', name: 'Нидерланды', flag: '🇳🇱', len: 9 },
  { code: '32', dial: '32', name: 'Бельгия', flag: '🇧🇪', len: 9 },
  { code: '33', dial: '33', name: 'Франция', flag: '🇫🇷', len: 9 },
  { code: '34', dial: '34', name: 'Испания', flag: '🇪🇸', len: 9 },
  { code: '36', dial: '36', name: 'Венгрия', flag: '🇭🇺', len: 9 },
  { code: '39', dial: '39', name: 'Италия', flag: '🇮🇹', len: 10 },
  { code: '40', dial: '40', name: 'Румыния', flag: '🇷🇴', len: 9 },
  { code: '41', dial: '41', name: 'Швейцария', flag: '🇨🇭', len: 9 },
  { code: '43', dial: '43', name: 'Австрия', flag: '🇦🇹', len: 10 },
  { code: '44', dial: '44', name: 'Великобритания', flag: '🇬🇧', len: 10 },
  { code: '45', dial: '45', name: 'Дания', flag: '🇩🇰', len: 8 },
  { code: '46', dial: '46', name: 'Швеция', flag: '🇸🇪', len: 9 },
  { code: '47', dial: '47', name: 'Норвегия', flag: '🇳🇴', len: 8 },
  { code: '48', dial: '48', name: 'Польша', flag: '🇵🇱', len: 9 },
  { code: '49', dial: '49', name: 'Германия', flag: '🇩🇪', len: 10 },
  { code: '55', dial: '55', name: 'Бразилия', flag: '🇧🇷', len: 11 },
  { code: '81', dial: '81', name: 'Япония', flag: '🇯🇵', len: 10 },
  { code: '82', dial: '82', name: 'Южная Корея', flag: '🇰🇷', len: 9 },
  { code: '84', dial: '84', name: 'Вьетнам', flag: '🇻🇳', len: 9 },
  { code: '86', dial: '86', name: 'Китай', flag: '🇨🇳', len: 11 },
  { code: '90', dial: '90', name: 'Турция', flag: '🇹🇷', len: 10 },
  { code: '91', dial: '91', name: 'Индия', flag: '🇮🇳', len: 10 },
  { code: '92', dial: '92', name: 'Пакистан', flag: '🇵🇰', len: 10 },
  { code: '95', dial: '95', name: 'Мьянма', flag: '🇲🇲', len: 9 },
  { code: '98', dial: '98', name: 'Иран', flag: '🇮🇷', len: 10 },
  { code: '212', dial: '212', name: 'Марокко', flag: '🇲🇦', len: 9 },
  { code: '216', dial: '216', name: 'Тунис', flag: '🇹🇳', len: 8 },
  { code: '218', dial: '218', name: 'Ливия', flag: '🇱🇾', len: 9 },
  { code: '234', dial: '234', name: 'Нигерия', flag: '🇳🇬', len: 10 },
  { code: '254', dial: '254', name: 'Кения', flag: '🇰🇪', len: 9 },
  { code: '263', dial: '263', name: 'Зимбабве', flag: '🇿🇼', len: 9 },
  { code: '27', dial: '27', name: 'ЮАР', flag: '🇿🇦', len: 9 },
  { code: '351', dial: '351', name: 'Португалия', flag: '🇵🇹', len: 9 },
  { code: '352', dial: '352', name: 'Люксембург', flag: '🇱🇺', len: 9 },
  { code: '353', dial: '353', name: 'Ирландия', flag: '🇮🇪', len: 9 },
  { code: '354', dial: '354', name: 'Исландия', flag: '🇮🇸', len: 9 },
  { code: '355', dial: '355', name: 'Албания', flag: '🇦🇱', len: 8 },
  { code: '357', dial: '357', name: 'Кипр', flag: '🇨🇾', len: 8 },
  { code: '358', dial: '358', name: 'Финляндия', flag: '🇫🇮', len: 9 },
  { code: '359', dial: '359', name: 'Болгария', flag: '🇧🇬', len: 9 },
  { code: '370', dial: '370', name: 'Литва', flag: '🇱🇹', len: 8 },
  { code: '371', dial: '371', name: 'Латвия', flag: '🇱🇻', len: 8 },
  { code: '372', dial: '372', name: 'Эстония', flag: '🇪🇪', len: 7 },
  { code: '380', dial: '380', name: 'Украина', flag: '🇺🇦', len: 9 },
  { code: '381', dial: '381', name: 'Сербия', flag: '🇷🇸', len: 8 },
  { code: '382', dial: '382', name: 'Черногория', flag: '🇲🇪', len: 8 },
  { code: '385', dial: '385', name: 'Хорватия', flag: '🇭🇷', len: 8 },
  { code: '386', dial: '386', name: 'Словения', flag: '🇸🇮', len: 8 },
  { code: '387', dial: '387', name: 'Босния и Герцеговина', flag: '🇧🇦', len: 8 },
  { code: '389', dial: '389', name: 'Северная Македония', flag: '🇲🇰', len: 8 },
  { code: '420', dial: '420', name: 'Чехия', flag: '🇨🇿', len: 9 },
  { code: '421', dial: '421', name: 'Словакия', flag: '🇸🇰', len: 9 },
  { code: '504', dial: '504', name: 'Гондурас', flag: '🇭🇳', len: 8 },
  { code: '505', dial: '505', name: 'Никарагуа', flag: '🇳🇮', len: 8 },
  { code: '506', dial: '506', name: 'Коста-Рика', flag: '🇨🇷', len: 8 },
  { code: '507', dial: '507', name: 'Панама', flag: '🇵🇦', len: 8 },
  { code: '51', dial: '51', name: 'Перу', flag: '🇵🇪', len: 9 },
  { code: '52', dial: '52', name: 'Мексика', flag: '🇲🇽', len: 10 },
  { code: '53', dial: '53', name: 'Куба', flag: '🇨🇺', len: 8 },
  { code: '54', dial: '54', name: 'Аргентина', flag: '🇦🇷', len: 10 },
  { code: '56', dial: '56', name: 'Чили', flag: '🇨🇱', len: 9 },
  { code: '57', dial: '57', name: 'Колумбия', flag: '🇨🇴', len: 10 },
  { code: '58', dial: '58', name: 'Венесуэла', flag: '🇻🇪', len: 10 },
  { code: '60', dial: '60', name: 'Малайзия', flag: '🇲🇾', len: 9 },
  { code: '61', dial: '61', name: 'Австралия', flag: '🇦🇺', len: 9 },
  { code: '62', dial: '62', name: 'Индонезия', flag: '🇮🇩', len: 10 },
  { code: '63', dial: '63', name: 'Филиппины', flag: '🇵🇭', len: 10 },
  { code: '64', dial: '64', name: 'Новая Зеландия', flag: '🇳🇿', len: 9 },
  { code: '65', dial: '65', name: 'Сингапур', flag: '🇸🇬', len: 8 },
  { code: '66', dial: '66', name: 'Таиланд', flag: '🇹🇭', len: 9 },
  { code: '880', dial: '880', name: 'Бангладеш', flag: '🇧🇩', len: 10 },
  { code: '971', dial: '971', name: 'ОАЭ', flag: '🇦🇪', len: 9 },
  { code: '972', dial: '972', name: 'Израиль', flag: '🇮🇱', len: 9 },
  { code: '974', dial: '974', name: 'Катар', flag: '🇶🇦', len: 8 },
  { code: '977', dial: '977', name: 'Непал', flag: '🇳🇵', len: 10 },
  { code: '990', dial: '990', name: 'Резерв', flag: '🏳️', len: 10 },
]

/* Подбор страны по введённому тексту: по названию или коду. */
export function searchCountries(query) {
  const q = String(query || '').trim().toLowerCase()
  if (!q) return COUNTRIES
  const digits = q.replace(/\D/g, '')
  return COUNTRIES.filter((c) => {
    if (digits && c.dial.startsWith(digits)) return true
    return c.name.toLowerCase().includes(q)
  })
}

/* Форматирование набора под страну: группировка цифр как в привычном
  <num> для выбранного кода. Для РФ сохраняем прежний вид +7 (999) 123-45-67. */
export function formatByCountry(digits, country) {
  const d = String(digits || '').replace(/\D/g, '')
  if (!d) return ''
  const prefix = '+' + (country?.dial || '7')
  const rest = d.startsWith(country?.dial) ? d.slice(country.dial.length) : d
  if (!rest) return prefix
  // Для РФ и Казахстана — привычная раскладка.
  if (country?.dial === '7') {
    let out = prefix.slice(0, 2) + ' (' + rest.slice(0, 3)
    if (rest.length >= 3) out += ') ' + rest.slice(3, 6)
    if (rest.length >= 6) out += '-' + rest.slice(6, 8)
    if (rest.length >= 8) out += '-' + rest.slice(8, 10)
    return out
  }
  // Иначе: +КООД группами по 3, как в internacionalных записях.
  let out = prefix
  for (let i = 0; i < rest.length; i += 3) {
    out += (i === 0 ? ' ' : ' ') + rest.slice(i, i + 3)
  }
  return out
}

/* Полный номер в E.164: + и цифры кода страны с номером. */
export function fullNumber(digits, country) {
  const d = String(digits || '').replace(/\D/g, '')
  const dial = country?.dial || '7'
  const rest = d.startsWith(dial) ? d.slice(dial.length) : d
  return '+' + dial + rest
}

/* Сколько цифр номера (без кода страны) допустимо для страны. */
export function maxLen(country) {
  return country?.len || 12
}
