/*
 * Preload для окна выбора источника демонстрации экрана.
 *
 * Electron не показывает свой диалог захвата экрана (в отличие от браузера),
 * поэтому источник выбирает это окно: main отдаёт список экранов и окон с
 * превью, пользователь нажимает нужный — id возвращается в main, который и
 * передаёт его в getDisplayMedia через setDisplayMediaRequestHandler.
 */
const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('screenPicker', {
  // Список источников: [{ id, name, thumbnail (dataURL), kind }]
  sources: () => ipcRenderer.invoke('screen-sources'),
  // Выбран источник: main продолжит захват. send, а не invoke — окно закрывается
  // сразу после ответа, и дожидааться подтверждения уже некому.
  choose: (id) => ipcRenderer.send('screen-choose', id),
  // Отмена или закрытие окна: захват отменяется
  cancel: () => ipcRenderer.send('screen-cancel'),
})
