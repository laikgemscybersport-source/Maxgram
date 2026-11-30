/*
 * Копирование в буфер обмена.
 *
 * navigator.clipboard доступен только в безопасном контексте (https:// или
 * localhost). На http://192.168.x.x:3000 браузер его не отдаёт, и «Копировать»
 * молча падало с «Браузер запретил доступ». Поэтому сначала пробуем современный
 * API, а при отказе — execCommand('copy') через скрытое поле: он работает и по
 * http, если вызван по клику пользователя (что здесь и происходит).
 */
export async function copyText(text) {
  const value = String(text ?? '');
  if (navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(value);
      return true;
    } catch {
      /* разрешение не выдано или страница не в фокусе — уходим в fallback */
    }
  }
  return legacyCopy(value);
}

function legacyCopy(value) {
  const ta = document.createElement('textarea');
  ta.value = value;
  // readonly — чтобы на мобильном не полезла автозамена и предпросмотр.
  ta.setAttribute('readonly', '');
  ta.style.cssText = 'position:fixed;top:0;left:0;width:2em;height:2em;padding:0;border:0;opacity:0;pointer-events:none;';
  document.body.appendChild(ta);
  const selection = document.getSelection && document.getSelection();
  const savedRange = selection && selection.rangeCount ? selection.getRangeAt(0) : null;
  ta.select();
  ta.setSelectionRange(0, value.length);
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  ta.remove();
  // Возвращаем выделение, которое было до копирования, если оно было.
  if (selection && savedRange) {
    try {
      selection.removeAllRanges();
      selection.addRange(savedRange);
    } catch { /* восстановить выделение не критично */ }
  }
  return ok;
}
