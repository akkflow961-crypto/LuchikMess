
require('dotenv').config();

const express = require('express');
const http = require('http');
const cors = require('cors');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const { Server } = require('socket.io');
const db = require('./db');

const app = express();
const server = http.createServer(app);

const PORT = Number(process.env.PORT || 3000);
const SECRET = process.env.JWT_SECRET || 'development-only-change-this-secret';

app.use(cors({ origin: true }));
app.use(express.json({ limit: '2mb' }));

const io = new Server(server, {
  cors: { origin: true },
  pingInterval: 25000,
  pingTimeout: 20000
});

// --------------------
// ВСПОМОГАТЕЛЬНЫЕ ФУНКЦИИ
// --------------------

function safeUser(user) {
  return {
    id: user.id,
    code: user.code,
    username: user.username,
    email: user.email,
    avatar: user.avatar,
    bio: user.bio,
    status: user.status
  };
}

function makeCode() {
  return 'LUCH-' + crypto.randomInt(100000, 999999);
}

function getMembership(conversationId, userId) {
  return db.prepare(
    'SELECT 1 FROM conversation_members WHERE conversation_id=? AND user_id=?'
  ).get(conversationId, userId);
}

function getUser(userId) {
  return db.prepare('SELECT * FROM users WHERE id=?').get(userId);
}

function getMessage(messageId) {
  return db.prepare(`
    SELECT
      m.id,
      m.body,
      m.created_at,
      u.id AS user_id,
      u.username,
      u.avatar
    FROM messages m
    JOIN users u ON u.id=m.sender_id
    WHERE m.id=?
  `).get(messageId);
}

function joinUserConversations(userId, socket) {
  const conversations = db.prepare(
    'SELECT conversation_id FROM conversation_members WHERE user_id=?'
  ).all(userId);

  for (const conversation of conversations) {
    socket.join(`conversation:${conversation.conversation_id}`);
  }
}

// --------------------
// ОБРАБОТКА ОШИБОК
// --------------------

app.get('/api/health', (req, res) => {
  res.json({
    ok: true,
    name: 'Лучик API',
    version: '1.1.0'
  });
});

function auth(req, res, next) {
  const token = (req.headers.authorization || '')
    .replace(/^Bearer\s+/i, '');

  try {
    req.user = jwt.verify(token, SECRET);
    next();
  } catch {
    res.status(401).json({
      error: 'Требуется войти в аккаунт'
    });
  }
}

// --------------------
// РЕГИСТРАЦИЯ
// --------------------

app.post('/api/auth/register', async (req, res) => {
  try {
    const { username, email, password } = req.body || {};

    if (!username || username.trim().length < 2) {
      return res.status(400).json({
        error: 'Имя должно содержать минимум 2 символа'
      });
    }

    if (!email || !/^\S+@\S+\.\S+$/.test(email)) {
      return res.status(400).json({
        error: 'Укажите корректную почту'
      });
    }

    if (!password || password.length < 8) {
      return res.status(400).json({
        error: 'Пароль должен содержать минимум 8 символов'
      });
    }

    const normalizedEmail = email.trim().toLowerCase();

    const hash = await bcrypt.hash(password, 12);

    let code;

    do {
      code = makeCode();
    } while (
      db.prepare('SELECT id FROM users WHERE code=?').get(code)
    );

    const result = db.prepare(`
      INSERT INTO users (code, username, email, password_hash)
      VALUES (?, ?, ?, ?)
    `).run(code, username.trim(), normalizedEmail, hash);

    const user = getUser(result.lastInsertRowid);

    const token = jwt.sign(
      { id: user.id },
      SECRET,
      { expiresIn: '30d' }
    );

    res.json({
      token,
      user: safeUser(user)
    });

  } catch (error) {
    console.error('Ошибка регистрации:', error);

    res.status(400).json({
      error: error.code === 'SQLITE_CONSTRAINT_UNIQUE'
        ? 'Почта уже зарегистрирована'
        : 'Не удалось создать аккаунт'
    });
  }
});

// --------------------
// ВХОД
// --------------------

app.post('/api/auth/login', async (req, res) => {
  try {
    const { email, password } = req.body || {};

    const user = db.prepare(
      'SELECT * FROM users WHERE email=?'
    ).get(String(email || '').trim().toLowerCase());

    if (!user || !(await bcrypt.compare(
      password || '',
      user.password_hash
    ))) {
      return res.status(401).json({
        error: 'Неверная почта или пароль'
      });
    }

    const token = jwt.sign(
      { id: user.id },
      SECRET,
      { expiresIn: '30d' }
    );

    res.json({
      token,
      user: safeUser(user)
    });

  } catch (error) {
    console.error('Ошибка входа:', error);

    res.status(500).json({
      error: 'Ошибка сервера при входе'
    });
  }
});

// --------------------
// ПРОФИЛЬ
// --------------------

app.get('/api/me', auth, (req, res) => {
  const user = getUser(req.user.id);

  if (!user) {
    return res.status(404).json({
      error: 'Аккаунт не найден'
    });
  }

  res.json({ user: safeUser(user) });
});

app.patch('/api/me', auth, (req, res) => {
  try {
    const { username, bio, avatar, status } = req.body || {};

    db.prepare(`
      UPDATE users
      SET
        username=COALESCE(?,username),
        bio=COALESCE(?,bio),
        avatar=COALESCE(?,avatar),
        status=COALESCE(?,status)
      WHERE id=?
    `).run(
      username?.trim() || null,
      bio ?? null,
      avatar ?? null,
      status ?? null,
      req.user.id
    );

    res.json({
      user: safeUser(getUser(req.user.id))
    });

  } catch (error) {
    console.error('Ошибка профиля:', error);

    res.status(500).json({
      error: 'Не удалось обновить профиль'
    });
  }
});

// --------------------
// ДРУЗЬЯ
// --------------------

app.post('/api/friends/request', auth, (req, res) => {
  try {
    const code = String(req.body.code || '')
      .trim()
      .toUpperCase();

    const target = db.prepare(
      'SELECT * FROM users WHERE code=?'
    ).get(code);

    if (!target) {
      return res.status(404).json({
        error: 'Пользователь не найден'
      });
    }

    if (target.id === req.user.id) {
      return res.status(400).json({
        error: 'Нельзя добавить самого себя'
      });
    }

    const existing = db.prepare(`
      SELECT * FROM friendships
      WHERE
        (requester_id=? AND addressee_id=?)
        OR
        (requester_id=? AND addressee_id=?)
    `).get(req.user.id, target.id, target.id, req.user.id);

    if (existing) {
      return res.status(409).json({
        error: 'Заявка или дружба уже существует'
      });
    }

    db.prepare(`
      INSERT INTO friendships (requester_id, addressee_id)
      VALUES (?, ?)
    `).run(req.user.id, target.id);

    io.to(`user:${target.id}`).emit('friend:request', {
      from: safeUser(getUser(req.user.id))
    });

    res.json({ ok: true });

  } catch (error) {
    console.error('Ошибка добавления друга:', error);

    res.status(500).json({
      error: 'Не удалось отправить заявку'
    });
  }
});

app.get('/api/friends', auth, (req, res) => {
  const rows = db.prepare(`
    SELECT
      f.id,
      f.status,
      f.requester_id,
      f.addressee_id,
      u.id AS uid,
      u.code,
      u.username,
      u.email,
      u.avatar,
      u.bio,
      u.status AS presence
    FROM friendships f
    JOIN users u ON u.id =
      CASE
        WHEN f.requester_id=? THEN f.addressee_id
        ELSE f.requester_id
      END
    WHERE f.requester_id=? OR f.addressee_id=?
    ORDER BY f.created_at DESC
  `).all(req.user.id, req.user.id, req.user.id);

  res.json({
    friends: rows.map(row => ({
      requestId: row.id,
      state: row.status,
      direction: row.requester_id === req.user.id
        ? 'sent'
        : 'received',
      user: {
        id: row.uid,
        code: row.code,
        username: row.username,
        email: row.email,
        avatar: row.avatar,
        bio: row.bio,
        status: row.presence
      }
    }))
  });
});

app.post('/api/friends/:id/accept', auth, (req, res) => {
  const result = db.prepare(`
    UPDATE friendships
    SET status='accepted'
    WHERE id=? AND addressee_id=? AND status='pending'
  `).run(Number(req.params.id), req.user.id);

  if (!result.changes) {
    return res.status(404).json({
      error: 'Заявка не найдена'
    });
  }

  res.json({ ok: true });
});

app.delete('/api/friends/:id', auth, (req, res) => {
  db.prepare(`
    DELETE FROM friendships
    WHERE id=? AND (requester_id=? OR addressee_id=?)
  `).run(Number(req.params.id), req.user.id, req.user.id);

  res.json({ ok: true });
});

// --------------------
// СОЗДАНИЕ ЛИЧНОГО ЧАТА
// --------------------

app.post('/api/conversations/direct', auth, (req, res) => {
  try {
    const friendId = Number(req.body.userId);

    if (!Number.isInteger(friendId) || friendId <= 0) {
      return res.status(400).json({
        error: 'Некорректный пользователь'
      });
    }

    const friendship = db.prepare(`
      SELECT id FROM friendships
      WHERE status='accepted'
      AND (
        (requester_id=? AND addressee_id=?)
        OR
        (requester_id=? AND addressee_id=?)
      )
    `).get(req.user.id, friendId, friendId, req.user.id);

    if (!friendship) {
      return res.status(403).json({
        error: 'Сначала добавьте пользователя в друзья'
      });
    }

    let conversation = db.prepare(`
      SELECT c.id
      FROM conversations c
      JOIN conversation_members a
        ON a.conversation_id=c.id AND a.user_id=?
      JOIN conversation_members b
        ON b.conversation_id=c.id AND b.user_id=?
      WHERE c.kind='direct'
      LIMIT 1
    `).get(req.user.id, friendId);

    if (!conversation) {
      const createConversation = db.transaction(() => {
        const result = db.prepare(`
          INSERT INTO conversations (kind, title, owner_id)
          VALUES ('direct', '', ?)
        `).run(req.user.id);

        const id = result.lastInsertRowid;

        const addMember = db.prepare(`
          INSERT INTO conversation_members
          (conversation_id, user_id)
          VALUES (?, ?)
        `);

        addMember.run(id, req.user.id);
        addMember.run(id, friendId);

        return id;
      });

      conversation = {
        id: createConversation()
      };
    }

    const room = `conversation:${conversation.id}`;

    // Подключаем все активные соединения обоих пользователей
    io.in(`user:${req.user.id}`).socketsJoin(room);
    io.in(`user:${friendId}`).socketsJoin(room);

    res.json({ id: conversation.id });

  } catch (error) {
    console.error('Ошибка создания чата:', error);

    res.status(500).json({
      error: 'Не удалось создать переписку'
    });
  }
});

// --------------------
// ГРУППЫ И КАНАЛЫ
// --------------------

app.post('/api/conversations', auth, (req, res) => {
  try {
    const {
      title,
      kind = 'group',
      memberIds = []
    } = req.body || {};

    if (!['group', 'channel'].includes(kind)) {
      return res.status(400).json({
        error: 'Неверный тип переписки'
      });
    }

    if (!title || title.trim().length < 2) {
      return res.status(400).json({
        error: 'Введите название'
      });
    }

    if (!Array.isArray(memberIds)) {
      return res.status(400).json({
        error: 'Некорректный список участников'
      });
    }

    const ids = [...new Set([
      req.user.id,
      ...memberIds
        .map(Number)
        .filter(id => Number.isInteger(id) && id > 0)
    ])];

    const create = db.transaction(() => {
      const result = db.prepare(`
        INSERT INTO conversations (kind, title, owner_id)
        VALUES (?, ?, ?)
      `).run(kind, title.trim(), req.user.id);

      const id = result.lastInsertRowid;

      const add = db.prepare(`
        INSERT OR IGNORE INTO conversation_members
        (conversation_id, user_id, role)
        VALUES (?, ?, ?)
      `);

      for (const userId of ids) {
        if (!getUser(userId)) continue;

        add.run(
          id,
          userId,
          userId === req.user.id ? 'owner' : 'member'
        );
      }

      return id;
    });

    const id = create();

    // Подключаем участников, которые уже онлайн
    for (const userId of ids) {
      io.in(`user:${userId}`).socketsJoin(`conversation:${id}`);
    }

    res.json({ id });

  } catch (error) {
    console.error('Ошибка создания группы:', error);

    res.status(500).json({
      error: 'Не удалось создать группу'
    });
  }
});

// --------------------
// СПИСОК ПЕРЕПИСОК
// --------------------

app.get('/api/conversations', auth, (req, res) => {
  try {
    const rows = db.prepare(`
      SELECT
        c.id,
        c.kind,
        c.title,
        c.created_at,
        (
          SELECT body FROM messages
          WHERE conversation_id=c.id
          ORDER BY id DESC LIMIT 1
        ) AS last_message,
        (
          SELECT created_at FROM messages
          WHERE conversation_id=c.id
          ORDER BY id DESC LIMIT 1
        ) AS last_at
      FROM conversations c
      JOIN conversation_members m
        ON m.conversation_id=c.id
      WHERE m.user_id=?
      ORDER BY COALESCE(last_at,c.created_at) DESC
    `).all(req.user.id);

    const conversations = rows.map(conversation => {
      const members = db.prepare(`
        SELECT u.id, u.code, u.username, u.avatar
        FROM conversation_members m
        JOIN users u ON u.id=m.user_id
        WHERE m.conversation_id=?
      `).all(conversation.id);

      return {
        ...conversation,
        members
      };
    });

    res.json({ conversations });

  } catch (error) {
    console.error('Ошибка списка переписок:', error);

    res.status(500).json({
      error: 'Не удалось загрузить переписки'
    });
  }
});

// --------------------
// ИСТОРИЯ СООБЩЕНИЙ
// --------------------

app.get('/api/conversations/:id/messages', auth, (req, res) => {
  try {
    const id = Number(req.params.id);

    if (!getMembership(id, req.user.id)) {
      return res.status(403).json({
        error: 'Нет доступа к переписке'
      });
    }

    const messages = db.prepare(`
      SELECT
        m.id,
        m.body,
        m.created_at,
        u.id AS user_id,
        u.username,
        u.avatar
      FROM messages m
      JOIN users u ON u.id=m.sender_id
      WHERE m.conversation_id=?
      ORDER BY m.id DESC
      LIMIT 100
    `).all(id).reverse();

    res.json({ messages });

  } catch (error) {
    console.error('Ошибка загрузки сообщений:', error);

    res.status(500).json({
      error: 'Не удалось загрузить сообщения'
    });
  }
});

// --------------------
// ОТПРАВКА СООБЩЕНИЙ
// --------------------

app.post('/api/conversations/:id/messages', auth, (req, res) => {
  try {
    const id = Number(req.params.id);
    const body = String(req.body.body || '').trim();

    if (!getMembership(id, req.user.id)) {
      return res.status(403).json({
        error: 'Нет доступа к переписке'
      });
    }

    if (!body || body.length > 5000) {
      return res.status(400).json({
        error: 'Сообщение пустое или слишком длинное'
      });
    }

    const result = db.prepare(`
      INSERT INTO messages (conversation_id, sender_id, body)
      VALUES (?, ?, ?)
    `).run(id, req.user.id, body);

    const message = getMessage(result.lastInsertRowid);

    // Рассылаем сообщение всем участникам комнаты
    io.to(`conversation:${id}`).emit('message:new', {
      conversationId: id,
      message
    });

    console.log(
      `Сообщение ${message.id} отправлено в чат ${id}`
    );

    res.json({ message });

  } catch (error) {
    console.error('Ошибка отправки сообщения:', error);

    res.status(500).json({
      error: 'Не удалось отправить сообщение'
    });
  }
});

// --------------------
// SOCKET.IO: АВТОРИЗАЦИЯ
// --------------------

io.use((socket, next) => {
  try {
    const token = socket.handshake.auth?.token;

    if (!token) {
      return next(new Error('Требуется авторизация'));
    }

    socket.user = jwt.verify(token, SECRET);

    next();

  } catch {
    next(new Error('Недействительный токен'));
  }
});

// --------------------
// SOCKET.IO: ПОДКЛЮЧЕНИЕ
// --------------------

io.on('connection', socket => {
  const userId = socket.user.id;

  console.log(
    `Socket подключён: пользователь ${userId}, socket ${socket.id}`
  );

  // Личная комната пользователя
  socket.join(`user:${userId}`);

  // Все существующие переписки
  joinUserConversations(userId, socket);

  // Ручное подключение к переписке
  socket.on('conversation:join', conversationId => {
    const id = Number(conversationId);

    if (!Number.isInteger(id)) return;

    if (getMembership(id, userId)) {
      socket.join(`conversation:${id}`);

      console.log(
        `Пользователь ${userId} вошёл в чат ${id}`
      );
    }
  });

  socket.on('disconnect', reason => {
    console.log(
      `Socket отключён: пользователь ${userId}, причина: ${reason}`
    );
  });
});

// --------------------
// НЕИЗВЕСТНЫЕ МАРШРУТЫ
// --------------------

app.use((req, res) => {
  res.status(404).json({
    error: 'Маршрут не найден'
  });
});

// --------------------
// ЗАПУСК
// --------------------

server.listen(PORT, '0.0.0.0', () => {
  console.log('--------------------------------');
  console.log('Лучик API запущен!');
  console.log(`HTTP: http://localhost:${PORT}`);
  console.log(`Health: http://localhost:${PORT}/api/health`);
  console.log('Socket.IO готов к подключениям');
  console.log('--------------------------------');
});

process.on('SIGINT', () => {
  console.log('Остановка Лучика...');

  server.close(() => {
    process.exit(0);
  });
});
