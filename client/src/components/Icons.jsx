// Набор SVG-иконок в стиле Telegram / MAX
const base = {
  width: 24,
  height: 24,
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 2,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
}

export const IconSearch = (p) => (
  <svg {...base} {...p}>
    <circle cx="11" cy="11" r="7" />
    <line x1="21" y1="21" x2="16.65" y2="16.65" />
  </svg>
)

export const IconSend = (p) => (
  <svg {...base} viewBox="0 0 24 24" {...p}>
    <path d="M22 2 11 13" />
    <path d="M22 2 15 22l-4-9-9-4 20-7z" />
  </svg>
)

export const IconMenu = (p) => (
  <svg {...base} {...p}>
    <line x1="3" y1="6" x2="21" y2="6" />
    <line x1="3" y1="12" x2="21" y2="12" />
    <line x1="3" y1="18" x2="21" y2="18" />
  </svg>
)

export const IconClose = (p) => (
  <svg {...base} {...p}>
    <line x1="18" y1="6" x2="6" y2="18" />
    <line x1="6" y1="6" x2="18" y2="18" />
  </svg>
)

export const IconAttach = (p) => (
  <svg {...base} {...p}>
    <path d="M21.44 11.05 12.19 20.3a5.5 5.5 0 0 1-7.78-7.78l8.84-8.83a3.67 3.67 0 0 1 5.19 5.18l-8.63 8.63a1.83 1.83 0 0 1-2.59-2.59l7.9-7.88" />
  </svg>
)

export const IconEmoji = (p) => (
  <svg {...base} {...p}>
    <circle cx="12" cy="12" r="10" />
    <path d="M8 14s1.5 2 4 2 4-2 4-2" />
    <line x1="9" y1="9" x2="9.01" y2="9" />
    <line x1="15" y1="9" x2="15.01" y2="9" />
  </svg>
)

export const IconMic = (p) => (
  <svg {...base} {...p}>
    <path d="M12 2a3 3 0 0 1 3 3v6a3 3 0 0 1-6 0V5a3 3 0 0 1 3-3z" />
    <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
    <line x1="12" y1="19" x2="12" y2="23" />
    <line x1="8" y1="23" x2="16" y2="23" />
  </svg>
)

export const IconPhone = (p) => (
  <svg {...base} {...p}>
    <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6A19.79 19.79 0 0 1 2.12 4.18 2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.13.96.36 1.9.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.9.34 1.85.57 2.81.7A2 2 0 0 1 22 16.92z" />
  </svg>
)

export const IconVideo = (p) => (
  <svg {...base} {...p}>
    <polygon points="23 7 16 12 23 17 23 7" />
    <rect x="1" y="5" width="15" height="14" rx="2" ry="2" />
  </svg>
)

export const IconMore = (p) => (
  <svg {...base} {...p}>
    <circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none" />
    <circle cx="12" cy="5" r="1.6" fill="currentColor" stroke="none" />
    <circle cx="12" cy="19" r="1.6" fill="currentColor" stroke="none" />
  </svg>
)

export const IconCheck = (p) => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" {...p}>
    <polyline points="20 6 9 17 4 12" />
  </svg>
)

export const IconChecks = (p) => (
  <svg width="20" height="16" viewBox="0 0 28 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" {...p}>
    <polyline points="17 6 8.5 17 4.5 13" />
    <polyline points="24 6 15.5 17 14.8 16.2" />
  </svg>
)

export const IconMoon = (p) => (
  <svg {...base} {...p}>
    <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
  </svg>
)

export const IconSun = (p) => (
  <svg {...base} {...p}>
    <circle cx="12" cy="12" r="4" />
    <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
  </svg>
)

export const IconEdit = (p) => (
  <svg {...base} {...p}>
    <path d="M12 20h9" />
    <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4 12.5-12.5z" />
  </svg>
)

export const IconChats = (p) => (
  <svg {...base} {...p}>
    <path d="M21 11.5a8.38 8.38 0 0 1-8.5 8.5 8.5 8.5 0 0 1-3.8-.9L3 21l1.9-5.7a8.5 8.5 0 1 1 16.1-3.8z" />
  </svg>
)

export const IconContacts = (p) => (
  <svg {...base} {...p}>
    <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
    <circle cx="9" cy="7" r="4" />
    <path d="M22 21v-2a4 4 0 0 0-3-3.87" />
    <path d="M16 3.13a4 4 0 0 1 0 7.75" />
  </svg>
)

export const IconSettings = (p) => (
  <svg {...base} {...p}>
    <circle cx="12" cy="12" r="3" />
    <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.6a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9v.09a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
  </svg>
)

export const IconArrowLeft = (p) => (
  <svg {...base} {...p}>
    <line x1="19" y1="12" x2="5" y2="12" />
    <polyline points="12 19 5 12 12 5" />
  </svg>
)

export const IconMicOff = (p) => (
  <svg {...base} {...p}>
    <line x1="1" y1="1" x2="23" y2="23" />
    <path d="M9 9v3a3 3 0 0 0 5.12 2.12M15 9.34V5a3 3 0 0 0-5.94-.6" />
    <path d="M19 10v2a7 7 0 0 1-.11 1.23M12 19v4M8 23h8" />
  </svg>
)

export const IconVideoOff = (p) => (
  <svg {...base} {...p}>
    <line x1="1" y1="1" x2="23" y2="23" />
    <path d="M16 16v2a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h2m5 0h4a2 2 0 0 1 2 2v3l4-3v10" />
  </svg>
)

export const IconSwitchCamera = (p) => (
  <svg {...base} {...p}>
    <path d="M20 16V8a2 2 0 0 0-1-1.73l-3-1.73" />
    <path d="M4 8v8a2 2 0 0 0 1 1.73l3 1.73" />
    <polyline points="8 3 4 8 9 9" />
    <polyline points="16 21 20 16 15 15" />
    <circle cx="12" cy="12" r="3" />
  </svg>
)

export const IconPin = (p) => (
  <svg {...base} {...p}>
    <path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z" />
    <circle cx="12" cy="10" r="3" />
  </svg>
)

export const IconCamera = (p) => (
  <svg {...base} {...p}>
    <path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z" />
    <circle cx="12" cy="13" r="4" />
  </svg>
)

export const IconPhoto = (p) => (
  <svg {...base} {...p}>
    <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
    <circle cx="8.5" cy="8.5" r="1.5" />
    <polyline points="21 15 16 10 5 21" />
  </svg>
)

export const IconPlay = (p) => (
  <svg viewBox="0 0 24 24" fill="currentColor" {...p}>
    <polygon points="6 3 20 12 6 21 6 3" />
  </svg>
)

export const IconPause = (p) => (
  <svg viewBox="0 0 24 24" fill="currentColor" {...p}>
    <rect x="6" y="4" width="4" height="16" rx="1" />
    <rect x="14" y="4" width="4" height="16" rx="1" />
  </svg>
)

export const IconBookmark = (p) => (
  <svg {...base} {...p}>
    <path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z" />
  </svg>
)

export const IconDownload = (p) => (
  <svg {...base} {...p}>
    <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
    <polyline points="7 10 12 15 17 10" />
    <line x1="12" y1="15" x2="12" y2="3" />
  </svg>
)

export const IconCalendar = (p) => (
  <svg {...base} {...p}>
    <rect x="3" y="4" width="18" height="18" rx="2" ry="2" />
    <line x1="16" y1="2" x2="16" y2="6" />
    <line x1="8" y1="2" x2="8" y2="6" />
    <line x1="3" y1="10" x2="21" y2="10" />
  </svg>
)

export const IconUserPlus = (p) => (
  <svg {...base} {...p}>
    <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
    <circle cx="9" cy="7" r="4" />
    <line x1="19" y1="8" x2="19" y2="14" />
    <line x1="22" y1="11" x2="16" y2="11" />
  </svg>
)

export const IconCircle = (p) => (
  <svg {...base} {...p}>
    <circle cx="12" cy="12" r="9" />
    <circle cx="12" cy="12" r="3.5" fill="currentColor" stroke="none" />
  </svg>
)

export const IconFile = (p) => (
  <svg {...base} {...p}>
    <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
    <polyline points="14 2 14 8 20 8" />
  </svg>
)

export const IconLogout = (p) => (
  <svg {...base} {...p}>
    <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
    <polyline points="16 17 21 12 16 7" />
    <line x1="21" y1="12" x2="9" y2="12" />
  </svg>
)

/* ---------- Действия с сообщениями ---------- */

export const IconReply = (p) => (
  <svg {...base} {...p}>
    <polyline points="9 14 4 9 9 4" />
    <path d="M20 20v-7a4 4 0 0 0-4-4H4" />
  </svg>
)

export const IconPinUp = (p) => (
  <svg {...base} {...p}>
    <path d="M12 17v5" />
    <path d="M9 3h6l1 6 2.5 2.5H5.5L8 9z" />
  </svg>
)

export const IconCopy = (p) => (
  <svg {...base} {...p}>
    <rect x="9" y="9" width="12" height="12" rx="2" />
    <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
  </svg>
)

export const IconForward = (p) => (
  <svg {...base} {...p}>
    <polyline points="15 14 20 9 15 4" />
    <path d="M4 20v-7a4 4 0 0 1 4-4h12" />
  </svg>
)

export const IconTrash = (p) => (
  <svg {...base} {...p}>
    <polyline points="3 6 5 6 21 6" />
    <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
    <path d="M10 11v6M14 11v6" />
    <path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2" />
  </svg>
)

export const IconSelect = (p) => (
  <svg {...base} {...p}>
    <path d="M4 4h6M4 10h4M4 20v-4a2 2 0 0 1 2-2h4" />
    <rect x="13" y="13" width="8" height="8" rx="1.5" />
  </svg>
)

/* ---------- Чат, канал, история ---------- */

export const IconMega = (p) => (
  <svg {...base} {...p}>
    <path d="M3 11v3a1 1 0 0 0 1 1h2l5 4V6L6 10H4a1 1 0 0 0-1 1z" />
    <path d="M15 9a4 4 0 0 1 0 6" />
    <path d="M18 6a8 8 0 0 1 0 12" />
  </svg>
)

export const IconEye = (p) => (
  <svg {...base} {...p}>
    <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7-10-7-10-7z" />
    <circle cx="12" cy="12" r="3" />
  </svg>
)

export const IconEyeOff = (p) => (
  <svg {...base} {...p}>
    <path d="M17.75 17.75A10.9 10.9 0 0 1 12 19c-6.4 0-10-7-10-7a19.4 19.4 0 0 1 5.06-5.94" />
    <path d="M9.9 4.24A10.9 10.9 0 0 1 12 5c6.4 0 10 7 10 7a19.6 19.6 0 0 1-2.74 3.93" />
    <line x1="2" y1="2" x2="22" y2="22" />
  </svg>
)

export const IconMoon2 = (p) => (
  <svg {...base} {...p}>
    <path d="M21 12.8A8.5 8.5 0 1 1 11.2 3a6.6 6.6 0 0 0 9.8 9.8z" />
  </svg>
)

export const IconBellOff = (p) => (
  <svg {...base} {...p}>
    <path d="M8.7 3.5A5.5 5.5 0 0 1 17.5 8c0 4 1.5 5.5 1.5 5.5H7" />
    <path d="M6.5 8.5C6.5 12 5 13.5 5 13.5" />
    <path d="M10.5 19a2 2 0 0 0 3 0" />
    <line x1="3" y1="3" x2="21" y2="21" />
  </svg>
)

export const IconWallpaper = (p) => (
  <svg {...base} {...p}>
    <rect x="3" y="3" width="18" height="18" rx="2" />
    <circle cx="8.5" cy="8.5" r="1.8" />
    <path d="M21 15l-5-5L5 21" />
  </svg>
)

export const IconExport = (p) => (
  <svg {...base} {...p}>
    <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
    <polyline points="7 8 12 3 17 8" />
    <line x1="12" y1="3" x2="12" y2="15" />
  </svg>
)

export const IconBroom = (p) => (
  <svg {...base} {...p}>
    <path d="M14 3l7 7-4 4-7-7z" />
    <path d="M10 7l-7 7v5a2 2 0 0 0 2 2h5l7-7" />
  </svg>
)

export const IconPlus = (p) => (
  <svg {...base} {...p}>
    <line x1="12" y1="5" x2="12" y2="19" />
    <line x1="5" y1="12" x2="19" y2="12" />
  </svg>
)

export const IconLock = (p) => (
  <svg {...base} {...p}>
    <rect x="4" y="10" width="16" height="11" rx="2" />
    <path d="M8 10V7a4 4 0 0 1 8 0v3" />
  </svg>
)

export const IconGlobe = (p) => (
  <svg {...base} {...p}>
    <circle cx="12" cy="12" r="9" />
    <line x1="3" y1="12" x2="21" y2="12" />
    <path d="M12 3a15 15 0 0 1 0 18 15 15 0 0 1 0-18z" />
  </svg>
)

export const IconStory = (p) => (
  <svg {...base} {...p}>
    <circle cx="12" cy="12" r="9" strokeDasharray="4 3" />
    <circle cx="12" cy="12" r="3.5" fill="currentColor" stroke="none" />
  </svg>
)

export const IconCheckCircle = (p) => (
  <svg {...base} {...p}>
    <circle cx="12" cy="12" r="9" />
    <polyline points="8 12.5 11 15.5 16.5 9.5" />
  </svg>
)

export const IconPencil2 = (p) => (
  <svg {...base} {...p}>
    <path d="M12 20h9" />
    <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z" />
  </svg>
)

export const IconLogo = (p) => (
  <svg viewBox="0 0 24 24" fill="currentColor" {...p}>
    <path d="M21.9 4.3 18.5 19.6c-.25 1.1-.9 1.37-1.83.85l-5.04-3.72-2.43 2.34c-.27.27-.5.5-1 .5l.36-5.14 9.36-8.46c.41-.36-.09-.57-.63-.21L5.8 12.99.9 11.43c-1.05-.33-1.07-1.05.22-1.56l19.5-7.52c.81-.31 1.53.2 1.28 1.95z" />
  </svg>
)

/* Логотип MAXgram для экранов входа: синяя плитка со скруглёнными углами и
   белая «М» — тот же глиф, что в PWA-иконке (tools/gen-pwa-icons.js). */
export const IconBrandMark = ({ size = 76, ...p }) => (
  <svg width={size} height={size} viewBox="0 0 100 100" {...p}>
    <defs>
      <linearGradient id="mg-brand" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stopColor="#4fa3ff" />
        <stop offset="100%" stopColor="#1e6fd9" />
      </linearGradient>
    </defs>
    <rect width="100" height="100" rx="24" fill="url(#mg-brand)" />
    <path
      d="M25 75 V25 L50 55 L75 25 V75"
      fill="none"
      stroke="#fff"
      strokeWidth="8"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
)

export const IconHistory = (p) => (
  <svg {...base} {...p}>
    <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
    <path d="M3 3v5h5" />
    <path d="M12 7v5l3.5 2" />
  </svg>
)

export const IconLink = (p) => (
  <svg {...base} {...p}>
    <path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7" />
    <path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7" />
  </svg>
)

export const IconUsers = (p) => (
  <svg {...base} {...p}>
    <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
    <circle cx="9" cy="7" r="4" />
    <path d="M23 21v-2a4 4 0 0 0-3-3.87" />
    <path d="M16 3.13a4 4 0 0 1 0 7.75" />
  </svg>
)

export const IconPhoneGroup = (p) => (
  <svg {...base} {...p}>
    <path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1 1 .4 1.9.7 2.8a2 2 0 0 1-.5 2.1L8.1 9.9a16 16 0 0 0 6 6
l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.5 2.8.6a2 2 0 0 1 1.7 2z" />
    <circle cx="18.5" cy="5.5" r="2.5" />
  </svg>
)

export const IconChevronDown = (p) => (
  <svg {...base} {...p}>
    <polyline points="6 9 12 15 18 9" />
  </svg>
)

export const IconHeadphones = (p) => (
  <svg {...base} {...p}>
    <path d="M3 18v-6a9 9 0 0 1 18 0v6" />
    <path d="M21 19a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3zM3 19a2 2 0 0 0 2 2h1a2 2 0 0 0 2-2v-3a2 2 0 0 0-2-2H3z" />
  </svg>
)

// Заблокировать контакт: перечёркнутый круг.
export const IconBlock = (p) => (
  <svg {...base} {...p}>
    <circle cx="12" cy="12" r="9" />
    <line x1="5.6" y1="5.6" x2="18.4" y2="18.4" />
  </svg>
)

// Демонстрация экрана: монитор со стрелкой вверх.
export const IconScreenShare = (p) => (
  <svg {...base} {...p}>
    <rect x="2" y="4" width="20" height="13" rx="2" />
    <path d="M8 21h8" />
    <path d="M12 17v4" />
    <path d="M12 13V8" />
    <path d="M9.5 10.5 12 8l2.5 2.5" />
  </svg>
)

/* Эффекты камеры: четыре фигуры вместо привычной «wand» — так они выглядят
  в интерфейсе, который просили повторить. */
export const IconEffects = (p) => (
  <svg {...base} {...p}>
    <rect x="3" y="3" width="7" height="7" rx="2" />
    <path d="M17.5 3.2l2.6 4.4a1 1 0 0 1-.87 1.5h-5.2a1 1 0 0 1-.86-1.5l2.6-4.4a1 1 0 0 1 1.73 0z" />
    <circle cx="6.5" cy="17.5" r="3.5" />
    <path d="M17.5 14v7M14 17.5h7" />
  </svg>
)

/* Освещение лица: фонарь с лучами. */
export const IconLight = (p) => (
  <svg {...base} {...p}>
    <path d="M14.5 4.2l5.3 5.3a2 2 0 0 1 0 2.8l-4.8 4.8a2 2 0 0 1-2.8 0L6.9 11.8a2 2 0 0 1 0-2.8l4.8-4.8a2 2 0 0 1 2.8 0z" />
    <path d="M4 13.5l2.5 2.5" />
    <path d="M12 2.5v2M19 4l-1.4 1.4M21.5 11h-2" />
  </svg>
)

/* Документ: лист с загнутым углом — как в меню вложений Telegram. */
export const IconDocument = (p) => (
  <svg {...base} {...p}>
    <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
    <path d="M14 3v5h5" />
  </svg>
)

/* Опрос: столбики диаграммы с плюсом сверху. */
export const IconPoll = (p) => (
  <svg {...base} {...p}>
    <path d="M4 20V13M9 20V8M14 20V11M19 20V15" />
    <path d="M3.5 4.5h4M5.5 2.5v4" />
  </svg>
)

/* Статья: текст в рамке, как на иконке меню. */
export const IconArticle = (p) => (
  <svg {...base} {...p}>
    <rect x="3" y="4" width="18" height="16" rx="2" />
    <path d="M7 8h6M7 12h10M7 16h8" />
  </svg>
)

/* Компас: ромб с точкой — кнопка «Путешествие» в сайдбаре. */
export const IconCompass = (p) => (
  <svg {...base} {...p}>
    <path d="M12 2.6l9.4 9.4-9.4 9.4L2.6 12z" />
    <circle cx="12" cy="12" r="2.4" />
  </svg>
)

/* Сервер: стойка с двумя блоками. */
export const IconServer = (p) => (
  <svg {...base} {...p}>
    <rect x="3" y="4" width="18" height="7" rx="2" />
    <rect x="3" y="13" width="18" height="7" rx="2" />
    <path d="M7 7.5h.01M7 16.5h.01" />
  </svg>
)

/* Типы каналов сервера — по образцу Discord. */

/* Голосовой канал: динамик с волнами. */
export const IconVoiceChannel = (p) => (
  <svg {...base} {...p}>
    <path d="M11 5L6 9H3v6h3l5 4z" />
    <path d="M15.5 8.5a5 5 0 0 1 0 7" />
    <path d="M18.5 5.5a9 9 0 0 1 0 13" />
  </svg>
)

/* Форум: два речевых пузыря. */
export const IconForum = (p) => (
  <svg {...base} {...p}>
    <path d="M14 9a6 6 0 0 0-12 0v4a2 2 0 0 0 2 2h1v3l3-3h2" />
    <path d="M9 9a5 5 0 0 1 10 0v3a2 2 0 0 1-2 2h-1v3l-3-3" transform="translate(2,2) scale(.9)" />
  </svg>
)

/* Медиаконтент: гора и солнце в рамке. */
export const IconMediaChannel = (p) => (
  <svg {...base} {...p}>
    <rect x="3" y="4" width="18" height="16" rx="2" />
    <circle cx="9" cy="10" r="1.6" />
    <path d="M4 18l5-5 3 3 4-4 4 4" />
  </svg>
)

/* Объявление: рупор. */
export const IconAnnounce = (p) => (
  <svg {...base} {...p}>
    <path d="M3 10v4a1 1 0 0 0 1 1h2l4 4V5L6 9H4a1 1 0 0 0-1 1z" />
    <path d="M14 8.5a4 4 0 0 1 0 7" />
    <path d="M17 6a8 8 0 0 1 0 12" />
  </svg>
)

/* Проект: календарь с галочкой. */
export const IconProject = (p) => (
  <svg {...base} {...p}>
    <rect x="3" y="5" width="18" height="16" rx="2" />
    <path d="M8 3v4M16 3v4M3 9h18" />
    <path d="M9.5 15l2 2 3.5-3.5" />
  </svg>
)
