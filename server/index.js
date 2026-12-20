require('dotenv').config();
const express = require('express');
const http = require('http');
const cors = require('cors');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { Server } = require('socket.io');
const crypto = require('crypto');
const db = require('./db');
const app = express();
const server = http.createServer(app);
const PORT = Number(process.env.PORT || 3000);
const SECRET = process.env.JWT_SECRET || 'development-only-change-this-secret';
app.use(cors({ origin: true }));
app.use(express.json({ limit: '2mb' }));
const io = new Server(server, { cors: { origin: true } });
const safeUser = u => ({ id: u.id, code: u.code, username: u.username, email: u.email, avatar: u.avatar, bio: u.bio, status: u.status });
function auth(req, res, next) {
  const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  try { req.user = jwt.verify(token, SECRET); next(); }
  catch { res.status(401).json({ error: 'Требуется войти в аккаунт' }); }
}
function makeCode() { return 'LUCH-' + crypto.randomInt(100000, 999999); }
function getMembership(conversationId, userId) {
  return db.prepare('SELECT 1 FROM conversation_members WHERE conversation_id=? AND user_id=?').get(conversationId, userId);
}
app.get('/api/health', (req, res) => res.json({ ok: true, name: 'Лучик API', version: '1.0.0' }));
app.post('/api/auth/register', async (req, res) => {
  try {
    const { username, email, password } = req.body || {};
    if (!username || username.trim().length < 2) return res.status(400).json({ error: 'Имя должно содержать минимум 2 символа' });
    if (!email || !/^\S+@\S+\.\S+$/.test(email)) return res.status(400).json({ error: 'Укажите корректную почту' });
    if (!password || password.length < 8) return res.status(400).json({ error: 'Пароль должен содержать минимум 8 символов' });
    const hash = await bcrypt.hash(password, 12);
    let code; do { code = makeCode(); } while (db.prepare('SELECT id FROM users WHERE code=?').get(code));
    const result = db.prepare('INSERT INTO users (code,username,email,password_hash) VALUES (?,?,?,?)').run(code, username.trim(), email.toLowerCase(), hash);
    const user = db.prepare('SELECT * FROM users WHERE id=?').get(result.lastInsertRowid);
    const token = jwt.sign({ id: user.id }, SECRET, { expiresIn: '30d' });
    res.json({ token, user: safeUser(user) });
  } catch (e) { res.status(400).json({ error: e.code === 'SQLITE_CONSTRAINT_UNIQUE' ? 'Почта уже зарегистрирована' : 'Не удалось создать аккаунт' }); }
});
app.post('/api/auth/login', async (req, res) => {
  const { email, password } = req.body || {};
  const user = db.prepare('SELECT * FROM users WHERE email=?').get(String(email || '').toLowerCase());
  if (!user || !(await bcrypt.compare(password || '', user.password_hash))) return res.status(401).json({ error: 'Неверная почта или пароль' });
  res.json({ token: jwt.sign({ id: user.id }, SECRET, { expiresIn: '30d' }), user: safeUser(user) });
});
app.get('/api/me', auth, (req, res) => {
  const user = db.prepare('SELECT * FROM users WHERE id=?').get(req.user.id);
  if (!user) return res.status(404).json({ error: 'Аккаунт не найден' });
  res.json({ user: safeUser(user) });
});
app.patch('/api/me', auth, (req, res) => {
  const { username, bio, avatar, status } = req.body || {};
  db.prepare('UPDATE users SET username=COALESCE(?,username), bio=COALESCE(?,bio), avatar=COALESCE(?,avatar), status=COALESCE(?,status) WHERE id=?')
    .run(username?.trim() || null, bio ?? null, avatar ?? null, status ?? null, req.user.id);
  res.json({ user: safeUser(db.prepare('SELECT * FROM users WHERE id=?').get(req.user.id)) });
});
app.post('/api/friends/request', auth, (req, res) => {
  const code = String(req.body.code || '').trim().toUpperCase();
  const target = db.prepare('SELECT * FROM users WHERE code=?').get(code);
  if (!target) return res.status(404).json({ error: 'Пользователь с таким кодом не найден' });
  if (target.id === req.user.id) return res.status(400).json({ error: 'Нельзя добавить самого себя' });
  const existing = db.prepare(`SELECT * FROM friendships WHERE (requester_id=? AND addressee_id=?) OR (requester_id=? AND addressee_id=?)`).get(req.user.id,target.id,target.id,req.user.id);
  if (existing) return res.status(409).json({ error: existing.status === 'accepted' ? 'Вы уже друзья' : 'Заявка уже существует' });
  db.prepare('INSERT INTO friendships (requester_id,addressee_id) VALUES (?,?)').run(req.user.id,target.id);
  io.to(`user:${target.id}`).emit('friend:request', { from: safeUser(db.prepare('SELECT * FROM users WHERE id=?').get(req.user.id)) });
  res.json({ ok: true, message: 'Заявка отправлена' });
});
app.get('/api/friends', auth, (req, res) => {
  const rows = db.prepare(`SELECT f.id,f.status,f.requester_id,f.addressee_id,u.id AS uid,u.code,u.username,u.email,u.avatar,u.bio,u.status AS presence
    FROM friendships f JOIN users u ON u.id=CASE WHEN f.requester_id=? THEN f.addressee_id ELSE f.requester_id END
    WHERE f.requester_id=? OR f.addressee_id=? ORDER BY f.created_at DESC`).all(req.user.id,req.user.id,req.user.id);
  res.json({ friends: rows.map(r => ({ requestId:r.id, state:r.status, direction:r.requester_id===req.user.id?'sent':'received', user:{id:r.uid,code:r.code,username:r.username,email:r.email,avatar:r.avatar,bio:r.bio,status:r.presence} })) });
});
app.post('/api/friends/:id/accept', auth, (req, res) => {
  const result = db.prepare("UPDATE friendships SET status='accepted' WHERE id=? AND addressee_id=? AND status='pending'").run(Number(req.params.id),req.user.id);
  if (!result.changes) return res.status(404).json({ error: 'Заявка не найдена' });
  res.json({ ok:true });
});
app.delete('/api/friends/:id', auth, (req, res) => {
  db.prepare('DELETE FROM friendships WHERE id=? AND (requester_id=? OR addressee_id=?)').run(Number(req.params.id),req.user.id,req.user.id);
  res.json({ ok:true });
});
app.get('/api/conversations', auth, (req, res) => {
  const rows = db.prepare(`SELECT c.id,c.kind,c.title,c.created_at,
    (SELECT body FROM messages WHERE conversation_id=c.id ORDER BY id DESC LIMIT 1) last_message,
    (SELECT created_at FROM messages WHERE conversation_id=c.id ORDER BY id DESC LIMIT 1) last_at
    FROM conversations c JOIN conversation_members m ON m.conversation_id=c.id WHERE m.user_id=? ORDER BY COALESCE(last_at,c.created_at) DESC`).all(req.user.id);
  const enriched = rows.map(c => {
    const members = db.prepare('SELECT u.id,u.code,u.username,u.avatar FROM conversation_members m JOIN users u ON u.id=m.user_id WHERE m.conversation_id=?').all(c.id);
    return { ...c, members };
  });
  res.json({ conversations: enriched });
});
app.post('/api/conversations/direct', auth, (req, res) => {
  const friendId = Number(req.body.userId);
  const friendship = db.prepare("SELECT id FROM friendships WHERE status='accepted' AND ((requester_id=? AND addressee_id=?) OR (requester_id=? AND addressee_id=?))").get(req.user.id,friendId,friendId,req.user.id);
  if (!friendship) return res.status(403).json({ error: 'Сначала добавьте пользователя в друзья' });
  let conv = db.prepare(`SELECT c.id FROM conversations c JOIN conversation_members a ON a.conversation_id=c.id AND a.user_id=? JOIN conversation_members b ON b.conversation_id=c.id AND b.user_id=? WHERE c.kind='direct'`).get(req.user.id,friendId);
  if (!conv) {
    const tx = db.transaction(() => { const r=db.prepare("INSERT INTO conversations (kind,title,owner_id) VALUES ('direct','',?)").run(req.user.id); const id=r.lastInsertRowid; db.prepare('INSERT INTO conversation_members (conversation_id,user_id) VALUES (?,?),(?,?)').run(id,req.user.id,id,friendId); return id; });
    conv = { id: tx() };
  }
  res.json({ id: conv.id });
});
app.post('/api/conversations', auth, (req, res) => {
  const { title, kind='group', memberIds=[] } = req.body || {};
  if (!['group','channel'].includes(kind)) return res.status(400).json({ error:'Неверный тип' });
  if (!title || title.trim().length < 2) return res.status(400).json({ error:'Введите название' });
  const ids = [...new Set([req.user.id, ...memberIds.map(Number).filter(Number.isInteger)])];
  const tx = db.transaction(() => { const r=db.prepare('INSERT INTO conversations (kind,title,owner_id) VALUES (?,?,?)').run(kind,title.trim(),req.user.id); const id=r.lastInsertRowid; const add=db.prepare('INSERT OR IGNORE INTO conversation_members (conversation_id,user_id,role) VALUES (?,?,?)'); ids.forEach(uid=>add.run(id,uid,uid===req.user.id?'owner':'member')); return id; });
  res.json({ id: tx() });
});
app.get('/api/conversations/:id/messages', auth, (req, res) => {
  const id=Number(req.params.id); if (!getMembership(id,req.user.id)) return res.status(403).json({error:'Нет доступа'});
  const messages=db.prepare('SELECT m.id,m.body,m.created_at,u.id AS user_id,u.username,u.avatar FROM messages m JOIN users u ON u.id=m.sender_id WHERE m.conversation_id=? ORDER BY m.id DESC LIMIT 100').all(id).reverse();
  res.json({ messages });
});
app.post('/api/conversations/:id/messages', auth, (req, res) => {
  const id=Number(req.params.id), body=String(req.body.body||'').trim();
  if (!getMembership(id,req.user.id)) return res.status(403).json({error:'Нет доступа'});
  if (!body || body.length>5000) return res.status(400).json({error:'Сообщение пустое или слишком длинное'});
  const r=db.prepare('INSERT INTO messages (conversation_id,sender_id,body) VALUES (?,?,?)').run(id,req.user.id,body);
  const msg=db.prepare('SELECT m.id,m.body,m.created_at,u.id AS user_id,u.username,u.avatar FROM messages m JOIN users u ON u.id=m.sender_id WHERE m.id=?').get(r.lastInsertRowid);
  io.to(`conversation:${id}`).emit('message:new', { conversationId:id, message:msg });
  res.json({ message:msg });
});
io.use((socket,next)=>{ try { socket.user=jwt.verify(socket.handshake.auth?.token,SECRET); next(); } catch { next(new Error('Unauthorized')); } });
io.on('connection', socket=>{
  socket.join(`user:${socket.user.id}`);
  const rooms=db.prepare('SELECT conversation_id FROM conversation_members WHERE user_id=?').all(socket.user.id);
  rooms.forEach(r=>socket.join(`conversation:${r.conversation_id}`));
  socket.on('conversation:join', id=>{ if(getMembership(Number(id),socket.user.id)) socket.join(`conversation:${Number(id)}`); });
});
server.listen(PORT,()=>console.log(`Лучик API запущен: http://localhost:${PORT}`));
