
// --------------------
// ЗАПУСК И ОСТАНОВКА СЕРВЕРА
// --------------------

const HOST = process.env.HOST || '127.0.0.1';

let databaseClosed = false;

function startServer() {
  return new Promise((resolve, reject) => {
    if (server.listening) {
      return resolve(server);
    }

    const onError = (error) => {
      server.removeListener('listening', onListening);
      reject(error);
    };

    const onListening = () => {
      server.removeListener('error', onError);

      console.log('--------------------------------');
      console.log('Лучик API запущен!');
      console.log(`HTTP: http://localhost:${PORT}`);
      console.log(`Health: http://localhost:${PORT}/api/health`);
      console.log('Socket.IO готов к подключениям');
      console.log('--------------------------------');

      resolve(server);
    };

    server.once('error', onError);
    server.once('listening', onListening);

    server.listen(PORT, HOST);
  });
}

function stopServer() {
  return new Promise((resolve, reject) => {
    if (databaseClosed) {
      return resolve();
    }

    const closeDatabase = () => {
      try {
        if (!databaseClosed) {
          db.close();
          databaseClosed = true;
        }

        console.log('База данных Лучика закрыта.');
        resolve();
      } catch (error) {
        reject(error);
      }
    };

    if (!server.listening) {
      io.close(closeDatabase);
      return;
    }

    io.close(closeDatabase);
  });
}

// При обычном запуске через Node.js
if (require.main === module) {
  startServer().catch(error => {
    console.error('Ошибка запуска Лучика:', error);
    process.exitCode = 1;
  });

  process.once('SIGINT', async () => {
    try {
      await stopServer();
    } catch (error) {
      console.error('Ошибка остановки:', error);
    }

    process.exit(0);
  });

  process.once('SIGTERM', async () => {
    try {
      await stopServer();
    } catch (error) {
      console.error('Ошибка остановки:', error);
    }

    process.exit(0);
  });
}

// Для управления сервером из Electron
module.exports = {
  startServer,
  stopServer,
  app,
  io
};
