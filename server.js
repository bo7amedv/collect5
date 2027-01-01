const express = require('express');
const http = require('http');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });

const ALL_LETTERS = [
  'أ','ب','ت','ث','ج','ح','خ','د','ذ','ر','ز','س','ش','ص',
  'ض','ط','ظ','ع','غ','ف','ق','ك','ل','م','ن','هـ','و','ي'
];

const CATEGORIES = ['human', 'animal', 'plant', 'object', 'country'];
const rooms = new Map();

function makeCode() {
  return Math.random().toString(36).substring(2, 6).toUpperCase();
}

function normalize(text) {
  return String(text || '').trim()
    .replace(/^ال/, '')
    .replace(/[إأآا]/g, 'ا')
    .replace(/ة$/, 'ه')
    .toLowerCase();
}

function normalizeFirstChar(char) {
  if (['إ','أ','آ','ا'].includes(char)) return 'أ';
  if (char === 'ه') return 'هـ';
  return char;
}

function autoSuggestGrades(room) {
  const grades = {};
  room.players.forEach(p => { grades[p.id] = {}; });

  CATEGORIES.forEach(cat => {
    const counts = {};
    const valid = {};

    room.players.forEach(p => {
      const raw = (room.answers[p.id]?.[cat]?.value || '').trim();
      if (!raw || normalizeFirstChar(raw[0]) !== room.letter) {
        valid[p.id] = null;
        return;
      }
      const norm = normalize(raw);
      valid[p.id] = norm;
      counts[norm] = (counts[norm] || 0) + 1;
    });

    room.players.forEach(p => {
      const norm = valid[p.id];
      if (!norm) grades[p.id][cat] = 0;
      else if (counts[norm] === 1) grades[p.id][cat] = 10;
      else if (counts[norm] === 2) grades[p.id][cat] = 5;
      else grades[p.id][cat] = 1;
    });
  });

  return grades;
}

function triggerFreeze(code, finisherName) {
  const room = rooms.get(code);
  if (!room || room.phase !== 'playing') return;
  room.phase = 'freeze';

  io.to(code).emit('round_frozen', { finisherName: finisherName || 'انتهى الوقت' });

  let count = 3;
  const iv = setInterval(() => {
    if (!rooms.has(code)) return clearInterval(iv);
    count--;
    if (count > 0) {
      io.to(code).emit('freeze_tick', { count });
    } else {
      clearInterval(iv);
      room.phase = 'review';
      room.currentGrades = autoSuggestGrades(room);
      io.to(code).emit('open_live_review', {
        round: room.currentRound,
        letter: room.letter,
        hostId: room.hostId,
        players: room.players,
        answers: room.answers,
        grades: room.currentGrades
      });
    }
  }, 1000);
}

io.on('connection', (socket) => {
  socket.on('create_room', ({ name, totalRounds }) => {
    const code = makeCode();
    const rounds = Math.min(10, Math.max(1, Number(totalRounds) || 3));
    const room = {
      code,
      hostId: socket.id,
      totalRounds: rounds,
      currentRound: 0,
      letter: '',
      phase: 'lobby',
      players: [{ id: socket.id, name: name || 'الهوست', score: 0, finished: false }],
      answers: {},
      currentGrades: {}
    };
    rooms.set(code, room);
    socket.join(code);
    socket.emit('room_created', { code, room, myId: socket.id });
  });

  socket.on('join_room', ({ code, name }) => {
    const roomCode = (code || '').trim().toUpperCase();
    const room = rooms.get(roomCode);
    if (!room) return socket.emit('error_msg', 'الغرفة غير موجودة');

    room.players.push({ id: socket.id, name: name || 'لاعب', score: 0, finished: false });
    socket.join(roomCode);
    socket.emit('joined_ok', { code: roomCode, myId: socket.id });
    io.to(roomCode).emit('room_updated', room);
  });

  socket.on('start_round', ({ code }) => {
    const room = rooms.get(code);
    if (!room || room.hostId !== socket.id) return;

    room.currentRound += 1;
    room.phase = 'playing';
    room.letter = ALL_LETTERS[Math.floor(Math.random() * ALL_LETTERS.length)];
    room.answers = {};
    room.players.forEach((p) => {
      p.finished = false;
      room.answers[p.id] = {};
      CATEGORIES.forEach((c) => { room.answers[p.id][c] = { value: '', locked: false }; });
    });

    io.to(code).emit('round_started', {
      round: room.currentRound,
      totalRounds: room.totalRounds,
      letter: room.letter,
      players: room.players
    });
  });

  socket.on('lock_category', ({ code, category, value }) => {
    const room = rooms.get(code);
    if (!room || room.phase !== 'playing' || !room.answers[socket.id]) return;
    room.answers[socket.id][category] = { value: String(value || '').trim(), locked: true };
  });

  socket.on('player_done', ({ code }) => {
    const room = rooms.get(code);
    if (!room || room.phase !== 'playing') return;
    const player = room.players.find((p) => p.id === socket.id);
    if (player) player.finished = true;
    triggerFreeze(code, player ? player.name : 'أحد اللاعبين');
  });

  socket.on('time_up', ({ code }) => {
    const room = rooms.get(code);
    if (!room || room.hostId !== socket.id || room.phase !== 'playing') return;
    triggerFreeze(code, 'انتهى الوقت ⏱️');
  });

  socket.on('host_update_grade', ({ code, playerId, category, value }) => {
    const room = rooms.get(code);
    if (!room || room.hostId !== socket.id || room.phase !== 'review') return;
    if (!room.currentGrades[playerId]) room.currentGrades[playerId] = {};
    room.currentGrades[playerId][category] = Number(value);

    io.to(code).emit('live_grade_updated', { playerId, category, value: Number(value) });
  });

  socket.on('submit_host_grades', ({ code }) => {
    const room = rooms.get(code);
    if (!room || room.hostId !== socket.id) return;

    const roundPoints = {};
    room.players.forEach((p) => {
      const pGrades = room.currentGrades[p.id] || {};
      const sum = CATEGORIES.reduce((acc, c) => acc + (Number(pGrades[c]) || 0), 0);
      p.score += sum;
      roundPoints[p.id] = { grades: pGrades, sum };
    });

    room.phase = 'results';
    io.to(code).emit('round_results', {
      round: room.currentRound,
      totalRounds: room.totalRounds,
      letter: room.letter,
      players: room.players,
      answers: room.answers,
      roundPoints
    });
  });

  socket.on('disconnect', () => {
    for (const [code, room] of rooms.entries()) {
      const idx = room.players.findIndex((p) => p.id === socket.id);
      if (idx !== -1) {
        room.players.splice(idx, 1);
        if (room.players.length === 0) rooms.delete(code);
        else io.to(code).emit('room_updated', room);
      }
    }
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`Server running on ${PORT}`));
