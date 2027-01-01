const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const {
  SADOH_QUESTIONS,
  THINK_DIFF_QUESTIONS,
  FAST_QUESTIONS
} = require('./questions');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*', methods: ['GET', 'POST'] }
});

app.get('/', (req, res) => {
  res.json({ status: 'ok', app: 'مجلس بوحامد', time: new Date().toISOString() });
});

app.get('/health', (req, res) => {
  res.status(200).send('OK');
});

const ALL_LETTERS = [
  'أ','ب','ت','ث','ج','ح','خ','د','ذ','ر','ز','س','ش','ص',
  'ض','ط','ظ','ع','غ','ف','ق','ك','ل','م','ن','هـ','و','ي'
];
const COLLECT5_CATS = ['human', 'animal', 'plant', 'object', 'country'];

const rooms = new Map();

function makeCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  for (let i = 0; i < 4; i++) out += chars[Math.floor(Math.random() * chars.length)];
  return out;
}

function shuffle(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function normalize(text) {
  return String(text || '')
    .trim()
    .replace(/^ال/, '')
    .replace(/[أإآا]/g, 'ا')
    .replace(/ة$/g, 'ه')
    .replace(/ى$/g, 'ي')
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

function normalizeExact(text) {
  return String(text || '').trim().replace(/\s+/g, ' ');
}

function normalizeArabicAnswer(text) {
  return String(text || '')
    .trim()
    .toLowerCase()
    // إزالة التشكيل والكشيدة وعلامات الترقيم الشائعة
    .replace(/[\u064B-\u065F\u0670ـ.,،!؟?()\[\]"'«»:;-]/g, '')
    // توحيد الهمزات والألف والتاء المربوطة والألف المقصورة
    .replace(/[أإآا]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي')
    // إزالة (ال) التعريف من بداية الكلمة أو بعد مسافة
    .replace(/(^|\s)ال(?=\S)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

function publicRoom(room) {
  return {
    code: room.code,
    hostId: room.hostId,
    selectedGame: room.selectedGame,
    players: room.players.map(p => ({
      id: p.id,
      name: p.name,
      sessionScore: p.sessionScore,
      gameScore: p.gameScore
    })),
    settings: room.settings,
    phase: room.phase
  };
}

function clearRoomTimers(room) {
  if (!room) return;
  if (room.timer) { clearInterval(room.timer); room.timer = null; }
  if (room.freezeTimer) { clearInterval(room.freezeTimer); room.freezeTimer = null; }
}

function emitLobby(room) {
  io.to(room.code).emit('room_updated', publicRoom(room));
}

function finishGameToPodium(room, gameName) {
  clearRoomTimers(room);
  room.phase = 'podium';
  // Add gameScore into sessionScore
  room.players.forEach(p => {
    p.sessionScore = (p.sessionScore || 0) + (p.gameScore || 0);
  });
  const sorted = [...room.players].sort((a, b) => b.gameScore - a.gameScore);
  io.to(room.code).emit('game_finished_podium', {
    gameName,
    players: sorted.map(p => ({
      id: p.id,
      name: p.name,
      score: p.gameScore,
      sessionScore: p.sessionScore
    }))
  });
  emitLobby(room);
}

io.on('connection', (socket) => {
  socket.on('create_room', ({ name, game = 'collect5' }) => {
    let code = makeCode();
    while (rooms.has(code)) code = makeCode();

    const player = {
      id: socket.id,
      name: String(name || 'الهوست').trim().slice(0, 20),
      sessionScore: 0,
      gameScore: 0
    };

    const room = {
      code,
      hostId: socket.id,
      selectedGame: game,
      phase: 'lobby',
      players: [player],
      settings: {
        collect5Rounds: 3,
        sadohRounds: 5,
        sadohDiscussMinutes: 2,
        sadohImpostorMode: 'auto', // 'auto' or 1..3
        thinkDiffRounds: 10,
        fastRounds: 5,
        fastDifficulty: 'random',
        fastAttempts: 3,
        fastSeconds: 60
      },
      timer: null,
      freezeTimer: null,
      gameState: null
    };

    rooms.set(code, room);
    socket.join(code);
    socket.emit('room_created', { code, myId: socket.id, room: publicRoom(room) });
  });

  socket.on('join_room', ({ code, name }) => {
    const cleanCode = String(code || '').trim().toUpperCase();
    const room = rooms.get(cleanCode);
    if (!room) {
      socket.emit('error_msg', 'الغرفة غير موجودة! تأكد من الكود أو أن الهوست أنشأها.');
      return;
    }
    if (room.players.length >= 12) {
      socket.emit('error_msg', 'الغرفة ممتلئة (الحد الأقصى 12 لاعباً).');
      return;
    }
    const existing = room.players.find(p => p.id === socket.id);
    if (!existing) {
      room.players.push({
        id: socket.id,
        name: String(name || 'لاعب').trim().slice(0, 20),
        sessionScore: 0,
        gameScore: 0
      });
    }
    socket.join(cleanCode);
    socket.emit('joined_ok', { code: cleanCode, myId: socket.id, room: publicRoom(room) });
    emitLobby(room);
  });

  socket.on('select_game', ({ code, game }) => {
    const room = rooms.get(code);
    if (!room || room.hostId !== socket.id) return;
    room.selectedGame = game;
    emitLobby(room);
  });

  socket.on('update_settings', ({ code, settings }) => {
    const room = rooms.get(code);
    if (!room || room.hostId !== socket.id) return;
    room.settings = { ...room.settings, ...settings };
    emitLobby(room);
  });

  socket.on('return_to_lobby', ({ code }) => {
    const room = rooms.get(code);
    if (!room || room.hostId !== socket.id) return;
    clearRoomTimers(room);
    room.phase = 'lobby';
    room.players.forEach(p => { p.gameScore = 0; });
    room.gameState = null;
    io.to(room.code).emit('back_to_lobby', publicRoom(room));
  });

  // =========================================================
  // START SELECTED GAME
  // =========================================================
  socket.on('start_selected_game', ({ code }) => {
    const room = rooms.get(code);
    if (!room || room.hostId !== socket.id) return;
    clearRoomTimers(room);
    room.players.forEach(p => { p.gameScore = 0; });

    const g = room.selectedGame;
    if (g === 'collect5') {
      startCollect5Game(room);
    } else if (g === 'sadoh') {
      if (room.players.length < 4) {
        socket.emit('error_msg', 'لعبة «صادوه» تتطلب 4 لاعبين على الأقل!');
        return;
      }
      startSadohGame(room);
    } else if (g === 'thinkdiff') {
      if (room.players.length < 3) {
        socket.emit('error_msg', 'لعبة «فكر غيرهم» تتطلب 3 لاعبين على الأقل!');
        return;
      }
      startThinkDiffGame(room);
    } else if (g === 'fast') {
      startFastGame(room);
    }
  });

  // =========================================================
  // 1) COLLECT 5 (جمع 5) — Auto-save without per-field confirm
  // =========================================================
  function startCollect5Game(room) {
    const totalRounds = Math.max(1, Math.min(10, parseInt(room.settings.collect5Rounds, 10) || 3));
    room.gameState = {
      type: 'collect5',
      round: 0,
      totalRounds,
      usedLetters: [],
      letter: '',
      answers: {},
      grades: {},
      frozen: false
    };
    startCollect5Round(room);
  }

  function startCollect5Round(room) {
    const st = room.gameState;
    clearRoomTimers(room);
    st.round++;
    st.frozen = false;
    const avail = ALL_LETTERS.filter(l => !st.usedLetters.includes(l));
    const pool = avail.length ? avail : ALL_LETTERS;
    st.letter = pool[Math.floor(Math.random() * pool.length)];
    st.usedLetters.push(st.letter);
    st.answers = {};
    st.grades = {};
    room.players.forEach(p => {
      st.answers[p.id] = {};
      COLLECT5_CATS.forEach(c => { st.answers[p.id][c] = ''; });
    });
    room.phase = 'collect5_play';
    io.to(room.code).emit('c5_round_started', {
      round: st.round,
      totalRounds: st.totalRounds,
      letter: st.letter
    });
  }

  // Auto-save every keystroke
  socket.on('c5_update_answer', ({ code, category, value }) => {
    const room = rooms.get(code);
    if (!room || !room.gameState || room.gameState.type !== 'collect5' || room.gameState.frozen) return;
    if (!COLLECT5_CATS.includes(category)) return;
    if (!room.gameState.answers[socket.id]) room.gameState.answers[socket.id] = {};
    room.gameState.answers[socket.id][category] = String(value || '');
  });

  function freezeCollect5(room, finisherName) {
    const st = room.gameState;
    if (!st || st.frozen) return;
    st.frozen = true;
    clearRoomTimers(room);
    io.to(room.code).emit('c5_round_frozen', { finisherName });
    let count = 3;
    room.freezeTimer = setInterval(() => {
      count--;
      if (count > 0) {
        io.to(room.code).emit('c5_freeze_tick', { count });
      } else {
        clearInterval(room.freezeTimer);
        room.freezeTimer = null;
        openCollect5Review(room);
      }
    }, 1000);
  }

  function openCollect5Review(room) {
    const st = room.gameState;
    st.grades = {};
    room.players.forEach(p => {
      st.grades[p.id] = {};
      COLLECT5_CATS.forEach(c => {
        const val = String(st.answers[p.id]?.[c] || '').trim();
        st.grades[p.id][c] = val.length > 0 ? 10 : 0;
      });
    });
    // Auto-detect duplicates -> suggest 5
    COLLECT5_CATS.forEach(c => {
      const counts = {};
      room.players.forEach(p => {
        const norm = normalize(st.answers[p.id]?.[c]);
        if (norm) counts[norm] = (counts[norm] || 0) + 1;
      });
      room.players.forEach(p => {
        const norm = normalize(st.answers[p.id]?.[c]);
        if (norm && counts[norm] > 1) st.grades[p.id][c] = 5;
      });
    });

    room.phase = 'collect5_review';
    io.to(room.code).emit('c5_open_review', {
      round: st.round,
      totalRounds: st.totalRounds,
      letter: st.letter,
      players: room.players.map(p => ({ id: p.id, name: p.name })),
      answers: st.answers,
      grades: st.grades
    });
  }

  socket.on('c5_player_done', ({ code }) => {
    const room = rooms.get(code);
    if (!room || !room.gameState || room.gameState.type !== 'collect5') return;
    const player = room.players.find(p => p.id === socket.id);
    freezeCollect5(room, player ? player.name : 'لاعب');
  });

  socket.on('c5_time_up', ({ code }) => {
    const room = rooms.get(code);
    if (!room || !room.gameState || room.gameState.type !== 'collect5') return;
    freezeCollect5(room, 'انتهى الوقت');
  });

  socket.on('c5_host_grade', ({ code, playerId, category, value }) => {
    const room = rooms.get(code);
    if (!room || room.hostId !== socket.id || !room.gameState || room.gameState.type !== 'collect5') return;
    if (!room.gameState.grades[playerId]) room.gameState.grades[playerId] = {};
    room.gameState.grades[playerId][category] = Number(value) || 0;
    io.to(room.code).emit('c5_grade_updated', { playerId, category, value: Number(value) || 0 });
  });

  socket.on('c5_submit_grades', ({ code }) => {
    const room = rooms.get(code);
    if (!room || room.hostId !== socket.id || !room.gameState || room.gameState.type !== 'collect5') return;
    const st = room.gameState;
    room.players.forEach(p => {
      let sum = 0;
      COLLECT5_CATS.forEach(c => { sum += Number(st.grades[p.id]?.[c] || 0); });
      p.gameScore = (p.gameScore || 0) + sum;
    });
    if (st.round >= st.totalRounds) {
      finishGameToPodium(room, 'جمع 5');
    } else {
      startCollect5Round(room);
    }
  });

  // =========================================================
  // 2) SADOH (صادوه)
  // =========================================================
  function startSadohGame(room) {
    const totalRounds = Math.max(5, Math.min(10, parseInt(room.settings.sadohRounds, 10) || 5));
    room.gameState = {
      type: 'sadoh',
      round: 0,
      totalRounds,
      pool: shuffle(SADOH_QUESTIONS),
      impostorIds: [],
      currentQ: null,
      answers: {},
      votes: {},
      answeredCount: 0
    };
    startSadohRound(room);
  }

  function pickImpostorCount(playerCount, mode) {
    if (playerCount <= 4) return 1;
    let maxAllowed = 2;
    if (playerCount >= 8) maxAllowed = 3;
    if (mode !== 'auto') {
      const m = parseInt(mode, 10);
      if (m >= 1 && m <= maxAllowed) return m;
    }
    return 1 + Math.floor(Math.random() * maxAllowed);
  }

  function startSadohRound(room) {
    const st = room.gameState;
    clearRoomTimers(room);
    st.round++;
    if (!st.pool.length) st.pool = shuffle(SADOH_QUESTIONS);
    st.currentQ = st.pool.pop();
    st.answers = {};
    st.votes = {};
    st.answeredCount = 0;

    const impCount = pickImpostorCount(room.players.length, room.settings.sadohImpostorMode);
    const shuffledIds = shuffle(room.players.map(p => p.id));
    st.impostorIds = shuffledIds.slice(0, impCount);

    room.phase = 'sadoh_answer';
    room.players.forEach(p => {
      const isImp = st.impostorIds.includes(p.id);
      io.to(p.id).emit('sadoh_round_started', {
        round: st.round,
        totalRounds: st.totalRounds,
        question: isImp ? st.currentQ.i : st.currentQ.c,
        impostorCount: impCount,
        timerSeconds: 15
      });
    });

    let timeLeft = 15;
    room.timer = setInterval(() => {
      timeLeft--;
      io.to(room.code).emit('sadoh_tick', { timeLeft });
      if (timeLeft <= 0) {
        clearRoomTimers(room);
        openSadohDiscussion(room);
      }
    }, 1000);
  }

  socket.on('sadoh_submit_answer', ({ code, answer }) => {
    const room = rooms.get(code);
    if (!room || !room.gameState || room.gameState.type !== 'sadoh') return;
    if (room.phase !== 'sadoh_answer') return;
    const st = room.gameState;
    if (st.answers[socket.id] === undefined) {
      st.answers[socket.id] = String(answer || '').trim() || '—';
      st.answeredCount++;
      if (st.answeredCount >= room.players.length) {
        clearRoomTimers(room);
        openSadohDiscussion(room);
      }
    }
  });

  function openSadohDiscussion(room) {
    const st = room.gameState;
    room.phase = 'sadoh_discuss';
    const discussMin = Math.max(1, Math.min(5, parseInt(room.settings.sadohDiscussMinutes, 10) || 2));
    let timeLeft = discussMin * 60;

    const answersList = room.players.map(p => ({
      id: p.id,
      name: p.name,
      answer: st.answers[p.id] || 'لم يُجب'
    }));

    io.to(room.code).emit('sadoh_open_discuss', {
      round: st.round,
      totalRounds: st.totalRounds,
      citizenQuestion: st.currentQ.c, // كشف سؤال المواطنين للجميع بما فيهم النصاب
      answers: answersList,
      players: room.players.map(p => ({ id: p.id, name: p.name })),
      discussSeconds: timeLeft,
      impostorCount: st.impostorIds.length
    });

    room.timer = setInterval(() => {
      timeLeft--;
      io.to(room.code).emit('sadoh_discuss_tick', { timeLeft });
      if (timeLeft <= 0) {
        clearRoomTimers(room);
        scoreSadohRound(room);
      }
    }, 1000);
  }

  socket.on('sadoh_vote', ({ code, targetId }) => {
    const room = rooms.get(code);
    if (!room || !room.gameState || room.gameState.type !== 'sadoh') return;
    if (room.phase !== 'sadoh_discuss') return;
    const st = room.gameState;
    st.votes[socket.id] = targetId;
    io.to(room.code).emit('sadoh_vote_progress', {
      votedCount: Object.keys(st.votes).length,
      totalPlayers: room.players.length
    });
    if (Object.keys(st.votes).length >= room.players.length) {
      clearRoomTimers(room);
      scoreSadohRound(room);
    }
  });

  socket.on('sadoh_end_discuss', ({ code }) => {
    const room = rooms.get(code);
    if (!room || room.hostId !== socket.id || !room.gameState || room.gameState.type !== 'sadoh') return;
    clearRoomTimers(room);
    scoreSadohRound(room);
  });

  function scoreSadohRound(room) {
    const st = room.gameState;
    const roundPoints = {};
    room.players.forEach(p => { roundPoints[p.id] = 0; });

    // Citizens who voted for an impostor get +10
    room.players.forEach(p => {
      if (!st.impostorIds.includes(p.id)) {
        const votedFor = st.votes[p.id];
        if (votedFor && st.impostorIds.includes(votedFor)) {
          roundPoints[p.id] += 10;
        }
      }
    });

    // Impostor gets +10 for every other player who did NOT vote for them
    st.impostorIds.forEach(impId => {
      let didNotVoteForImp = 0;
      room.players.forEach(p => {
        if (p.id === impId) return;
        if (st.votes[p.id] !== impId) didNotVoteForImp++;
      });
      roundPoints[impId] += didNotVoteForImp * 10;
    });

    room.players.forEach(p => {
      p.gameScore = (p.gameScore || 0) + roundPoints[p.id];
    });

    room.phase = 'sadoh_round_result';
    io.to(room.code).emit('sadoh_round_result', {
      round: st.round,
      totalRounds: st.totalRounds,
      impostorNames: st.impostorIds.map(id => room.players.find(p => p.id === id)?.name || ''),
      impostorQuestion: st.currentQ.i,
      citizenQuestion: st.currentQ.c,
      roundPoints,
      players: room.players.map(p => ({ id: p.id, name: p.name, score: p.gameScore }))
    });
  }

  socket.on('sadoh_next_round', ({ code }) => {
    const room = rooms.get(code);
    if (!room || room.hostId !== socket.id || !room.gameState || room.gameState.type !== 'sadoh') return;
    if (room.gameState.round >= room.gameState.totalRounds) {
      finishGameToPodium(room, 'صادوه');
    } else {
      startSadohRound(room);
    }
  });

  // =========================================================
  // 3) THINK DIFFERENT (فكر غيرهم) — 10 rounds
  // =========================================================
  function startThinkDiffGame(room) {
    room.gameState = {
      type: 'thinkdiff',
      round: 0,
      totalRounds: 10,
      pool: shuffle(THINK_DIFF_QUESTIONS),
      currentQ: '',
      answers: {},
      grades: {}
    };
    startThinkDiffRound(room);
  }

  function startThinkDiffRound(room) {
    const st = room.gameState;
    clearRoomTimers(room);
    st.round++;
    if (!st.pool.length) st.pool = shuffle(THINK_DIFF_QUESTIONS);
    st.currentQ = st.pool.pop();
    st.answers = {};
    st.grades = {};
    room.phase = 'td_answer';

    let timeLeft = 25;
    io.to(room.code).emit('td_round_started', {
      round: st.round,
      totalRounds: st.totalRounds,
      question: st.currentQ,
      timerSeconds: timeLeft
    });

    room.timer = setInterval(() => {
      timeLeft--;
      io.to(room.code).emit('td_tick', { timeLeft });
      if (timeLeft <= 0) {
        clearRoomTimers(room);
        openThinkDiffReview(room);
      }
    }, 1000);
  }

  socket.on('td_submit_answer', ({ code, answer }) => {
    const room = rooms.get(code);
    if (!room || !room.gameState || room.gameState.type !== 'thinkdiff') return;
    if (room.phase !== 'td_answer') return;
    const st = room.gameState;
    if (st.answers[socket.id] === undefined) {
      st.answers[socket.id] = String(answer || '').trim();
      io.to(room.code).emit('td_progress', {
        answeredCount: Object.keys(st.answers).length,
        totalPlayers: room.players.length
      });
      if (Object.keys(st.answers).length >= room.players.length) {
        clearRoomTimers(room);
        openThinkDiffReview(room);
      }
    }
  });

  function openThinkDiffReview(room) {
    const st = room.gameState;
    room.phase = 'td_review';
    const counts = {};
    room.players.forEach(p => {
      const norm = normalize(st.answers[p.id]);
      if (norm) counts[norm] = (counts[norm] || 0) + 1;
    });
    room.players.forEach(p => {
      const norm = normalize(st.answers[p.id]);
      if (!norm) st.grades[p.id] = 0;
      else if (counts[norm] > 1) st.grades[p.id] = 10;
      else st.grades[p.id] = 50;
    });

    io.to(room.code).emit('td_open_review', {
      round: st.round,
      totalRounds: st.totalRounds,
      question: st.currentQ,
      players: room.players.map(p => ({ id: p.id, name: p.name })),
      answers: st.answers,
      grades: st.grades
    });
  }

  socket.on('td_host_grade', ({ code, playerId, value }) => {
    const room = rooms.get(code);
    if (!room || room.hostId !== socket.id || !room.gameState || room.gameState.type !== 'thinkdiff') return;
    room.gameState.grades[playerId] = Number(value) || 0;
    io.to(room.code).emit('td_grade_updated', { playerId, value: Number(value) || 0 });
  });

  socket.on('td_submit_grades', ({ code }) => {
    const room = rooms.get(code);
    if (!room || room.hostId !== socket.id || !room.gameState || room.gameState.type !== 'thinkdiff') return;
    const st = room.gameState;
    room.players.forEach(p => {
      p.gameScore = (p.gameScore || 0) + Number(st.grades[p.id] || 0);
    });
    if (st.round >= st.totalRounds) {
      finishGameToPodium(room, 'فكر غيرهم');
    } else {
      startThinkDiffRound(room);
    }
  });

  // =========================================================
  // 4) FAST (عالسريع) — Exact match, chat attempts, 60/90s
  // =========================================================
  function startFastGame(room) {
    const diff = room.settings.fastDifficulty || 'random';
    const filtered = diff === 'random'
      ? FAST_QUESTIONS
      : FAST_QUESTIONS.filter(q => q.diff === diff);
    const totalRounds = Math.max(1, Math.min(15, parseInt(room.settings.fastRounds, 10) || 5));
    room.gameState = {
      type: 'fast',
      round: 0,
      totalRounds,
      maxAttempts: Math.max(3, Math.min(5, parseInt(room.settings.fastAttempts, 10) || 3)),
      roundSeconds: parseInt(room.settings.fastSeconds, 10) === 90 ? 90 : 60,
      pool: shuffle(filtered.length ? filtered : FAST_QUESTIONS),
      currentQ: null,
      attemptsUsed: {},
      solvedIds: [],
      chatLog: []
    };
    startFastRound(room);
  }

  function startFastRound(room) {
    const st = room.gameState;
    clearRoomTimers(room);
    st.round++;
    if (!st.pool.length) st.pool = shuffle(FAST_QUESTIONS);
    st.currentQ = st.pool.pop();
    st.attemptsUsed = {};
    st.solvedIds = [];
    st.chatLog = [];
    room.phase = 'fast_play';

    let timeLeft = st.roundSeconds;
    io.to(room.code).emit('fast_round_started', {
      round: st.round,
      totalRounds: st.totalRounds,
      question: st.currentQ.q,
      diff: st.currentQ.diff,
      maxAttempts: st.maxAttempts,
      timerSeconds: timeLeft
    });

    room.timer = setInterval(() => {
      timeLeft--;
      io.to(room.code).emit('fast_tick', { timeLeft });
      if (timeLeft <= 0) {
        clearRoomTimers(room);
        endFastRound(room);
      }
    }, 1000);
  }

  socket.on('fast_guess', ({ code, guess }) => {
    const room = rooms.get(code);
    if (!room || !room.gameState || room.gameState.type !== 'fast') return;
    if (room.phase !== 'fast_play') return;
    const st = room.gameState;
    const player = room.players.find(p => p.id === socket.id);
    if (!player) return;
    if (st.solvedIds.includes(socket.id)) return;

    const used = st.attemptsUsed[socket.id] || 0;
    if (used >= st.maxAttempts) return;

    const cleanGuess = normalizeExact(guess);
    if (!cleanGuess) return;

    st.attemptsUsed[socket.id] = used + 1;
    const normGuess = normalizeArabicAnswer(guess);
    const exactAnswer = normalizeExact(st.currentQ.a);
    const normAnswer = normalizeArabicAnswer(st.currentQ.a);
    const isCorrect =
      cleanGuess === exactAnswer ||
      (normGuess && normAnswer && normGuess === normAnswer);

    let awarded = 0;
    if (isCorrect) {
      // maxAttempts=5: 1->50, 2->40, 3->30, 4->20, 5->10
      // maxAttempts=3: 1->30, 2->20, 3->10
      awarded = Math.max(10, (st.maxAttempts - used) * 10);
      st.solvedIds.push(socket.id);
      player.gameScore = (player.gameScore || 0) + awarded;
    }

    const entry = {
      name: player.name,
      guess: isCorrect ? '✅ إجابة صحيحة!' : cleanGuess,
      attemptNum: used + 1,
      isCorrect,
      awarded
    };
    st.chatLog.push(entry);
    io.to(room.code).emit('fast_chat_entry', {
      entry,
      playerId: socket.id,
      attemptsUsed: st.attemptsUsed[socket.id],
      solved: isCorrect
    });

    const allDone = room.players.every(p =>
      st.solvedIds.includes(p.id) || (st.attemptsUsed[p.id] || 0) >= st.maxAttempts
    );
    if (allDone) {
      clearRoomTimers(room);
      endFastRound(room);
    }
  });

  function endFastRound(room) {
    const st = room.gameState;
    room.phase = 'fast_round_result';
    io.to(room.code).emit('fast_round_result', {
      round: st.round,
      totalRounds: st.totalRounds,
      answer: st.currentQ.a,
      players: room.players.map(p => ({ id: p.id, name: p.name, score: p.gameScore }))
    });
  }

  socket.on('fast_next_round', ({ code }) => {
    const room = rooms.get(code);
    if (!room || room.hostId !== socket.id || !room.gameState || room.gameState.type !== 'fast') return;
    if (room.gameState.round >= room.gameState.totalRounds) {
      finishGameToPodium(room, 'عالسريع');
    } else {
      startFastRound(room);
    }
  });

  // =========================================================
  // DISCONNECT
  // =========================================================
  socket.on('disconnect', () => {
    rooms.forEach((room, code) => {
      const idx = room.players.findIndex(p => p.id === socket.id);
      if (idx !== -1) {
        room.players.splice(idx, 1);
        if (room.players.length === 0) {
          clearRoomTimers(room);
          rooms.delete(code);
        } else {
          if (room.hostId === socket.id) {
            room.hostId = room.players[0].id;
          }
          emitLobby(room);
        }
      }
    });
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log('Majlis BouHamed Server running on port', PORT));
