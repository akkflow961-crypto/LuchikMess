
const {
  app,
  BrowserWindow,
  dialog
} = require('electron');

const path = require('path');

let mainWindow = null;
let stopBackend = null;
let isQuitting = false;

const gotLock = app.requestSingleInstanceLock();

if (!gotLock) {
  app.quit();
} else {

  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) {
        mainWindow.restore();
      }

      mainWindow.focus();
    }
  });

  function createWindow() {
    mainWindow = new BrowserWindow({
      width: 1200,
      height: 800,
      minWidth: 850,
      minHeight: 600,
      title: 'Лучик',
      backgroundColor: '#171923',
      autoHideMenuBar: true,

      webPreferences: {
        preload: path.join(__dirname, 'preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false
      }
    });

    mainWindow.loadFile(
      path.join(__dirname, 'index.html')
    );

    mainWindow.on('closed', () => {
      mainWindow = null;
    });
  }

  async function startApplication() {
    try {
      // Папка для базы данных пользователя
      const dataDirectory = path.join(
        app.getPath('userData'),
        'database'
      );

      require('fs').mkdirSync(dataDirectory, {
        recursive: true
      });

      // Настройки сервера задаём ДО загрузки index.js
      process.env.LUCHIK_DATA_DIR = dataDirectory;
      process.env.PORT = '3000';
      process.env.HOST = '127.0.0.1';

      // Загружаем сервер
      const backend = require(
        path.join(app.getAppPath(), 'server', 'index.js')
      );

      stopBackend = backend.stopServer;

      // Запускаем API
      await backend.startServer();

      console.log('Сервер Лучика успешно запущен.');

      // Открываем окно после запуска API
      createWindow();

    } catch (error) {
      console.error('Ошибка запуска Лучика:', error);

      dialog.showErrorBox(
        'Ошибка запуска Лучика',
        'Не удалось запустить сервер.\n\n' +
        error.message
      );

      app.quit();
    }
  }

  app.whenReady().then(startApplication);

  app.on('activate', () => {
    if (
      BrowserWindow.getAllWindows().length === 0 &&
      !isQuitting
    ) {
      createWindow();
    }
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });

  // Корректная остановка сервера при выходе
  app.on('before-quit', (event) => {
    if (isQuitting) return;

    event.preventDefault();
    isQuitting = true;

    Promise.resolve()
      .then(() => {
        if (stopBackend) {
          return stopBackend();
        }
      })
      .catch(error => {
        console.error('Ошибка остановки сервера:', error);
      })
      .finally(() => {
        app.quit();
      });
  });
}
