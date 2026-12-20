
const { app, BrowserWindow, dialog } = require('electron');
const path = require('path');
const fs = require('fs');

let mainWindow = null;
let backendStarted = false;

const gotLock = app.requestSingleInstanceLock();

if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  function startBackend() {
    if (backendStarted) return;

    const dataDirectory = path.join(
      app.getPath('userData'),
      'database'
    );

    fs.mkdirSync(dataDirectory, { recursive: true });

    process.env.LUCHIK_DATA_DIR = dataDirectory;
    process.env.PORT = '3000';
    process.env.HOST = '127.0.0.1';

    try {
      const serverPath = path.join(
        app.getAppPath(),
        'server',
        'index.js'
      );

      require(serverPath);
      backendStarted = true;

      console.log('Лучик: сервер загружен');
    } catch (error) {
      console.error('Ошибка запуска сервера:', error);

      dialog.showErrorBox(
        'Ошибка сервера Лучика',
        'Не удалось запустить сервер.\n\n' + error.message
      );
    }
  }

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

  app.whenReady().then(() => {
    startBackend();
    createWindow();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createWindow();
      }
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });
}
