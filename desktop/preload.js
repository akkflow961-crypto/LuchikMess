const { contextBridge } = require('electron');
contextBridge.exposeInMainWorld('luchikDesktop', { platform: process.platform, version: '1.0.0' });
