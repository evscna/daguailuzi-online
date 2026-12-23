const crypto = require('crypto');
const path = require('path');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*' },
  pingInterval: 15000,
  pingTimeout: 25000
});

app.use(express.static(path.join(__dirname, 'public')));
app.get('/health', (_req, res) => res.json({ ok: true, rooms: rooms.size }));

const LEVEL_ORDER = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14];
const AVATARS = ['😎', '🧔', '🧑‍💼', '👩', '🧢', '👧'];
const AI_NAMES = ['静安阿明', '陆家嘴小陈', '外滩林姐', '徐家汇大伟', '虹桥琳琳', '浦东老王'];
const rooms = new Map();

function createDeck3() {
  const cards = [];
  let id = 1;
  for (let d = 0; d < 3; d++) {
    for (let s = 0; s < 4; s++) {
      for (let r = 2; r <= 14; r++) {
        cards.push({ id: id++, suit: s, rank: r, isWild: false });
      }
    }
    cards.push({ id: id++, suit: -1, rank: 16, isWild: true });
    cards.push({ id: id++, suit: -1, rank: 17, isWild: true });
  }
  return cards;
}

function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function cardPower(rank, trumpRank) {
  if (rank === 17) return 100;
  if (rank === 16) return 99;
  if (rank === trumpRank) return 90;
  return rank;
}

function currentTrump(room) {
  const idx = room.dealerTeam === 'red' ? room.redLevelIdx : room.blueLevelIdx;
  return LEVEL_ORDER[Math.min(idx, LEVEL_ORDER.length - 1)];
}

function getOrCreateRoom(rawCode) {
  const code = String(rawCode || 'SH8826').trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8) || 'SH8826';
  if (!rooms.has(code)) {
    rooms.set(code, {
      code,
      round: 1,
      started: false,
      gameOver: false,
      dealer: 0,
      dealerTeam: 'red',
      redLevelIdx: 0,
      blueLevelIdx: 0,
      redScore: 0,
      blueScore: 0,
      turn: 0,
      lastPlay: null,
      passCount: 0,
      finishOrder: [],
      seats: Array(6).fill(null), // { token, socketId, name, avatar, team, isAI, connected, lastAction, finishedRank }
      hands: Array(6).fill(null).map(() => []),
      aiTimer: null
    });
  }
  return rooms.get(code);
}

function publicState(room) {
  return {
    code: room.code,
    round: room.round,
    started: room.started,
    gameOver: room.gameOver,
    dealer: room.dealer,
    dealerTeam: room.dealerTeam,
    redLevelIdx: room.redLevelIdx,
    blueLevelIdx: room.blueLevelIdx,
    redScore: room.redScore,
    blueScore: room.blueScore,
    trumpRank: currentTrump(room),
    turn: room.turn,
    lastPlay: room.lastPlay,
    passCount: room.passCount,
    finishOrder: room.finishOrder,
    seats: room.seats.map((p, idx) => ({
      seat: idx,
      team: idx % 2 === 0 ? 'red' : 'blue',
      occupied: Boolean(p),
      name: p ? p.name : `空位 ${idx + 1}`,
      avatar: p ? p.avatar : '🪑',
      isAI: p ? p.isAI : false,
      connected: p ? (p.isAI || p.connected) : false,
      cardCount: room.hands[idx] ? room.hands[idx].length : 0,
      lastAction: p ? p.lastAction : null,
      finishedRank: p ? p.finishedRank : null
    }))
  };
}

function emitRoom(room) {
  io.to(room.code).emit('roomState', publicState(room));
}

function activeCount(room) {
  return room.seats.filter(p => p && p.finishedRank === null).length;
}

function nextActiveSeat(room, from) {
  let cur = (from + 1) % 6;
  for (let i = 0; i < 6; i++) {
    if (room.seats[cur] && room.seats[cur].finishedRank === null) return cur;
    cur = (cur + 1) % 6;
  }
  return from;
}

function startRound(room) {
  if (room.aiTimer) { clearTimeout(room.aiTimer); room.aiTimer = null; }
  // Auto-fill any empty seats with AI so game can always start
  for (let i = 0; i < 6; i++) {
    if (!room.seats[i]) {
      room.seats[i] = {
        token: 'AI-' + i,
        socketId: null,
        name: AI_NAMES[i],
        avatar: AVATARS[i],
        team: i % 2 === 0 ? 'red' : 'blue',
        isAI: true,
        connected: true,
        lastAction: null,
        finishedRank: null
      };
    } else {
      room.seats[i].lastAction = null;
      room.seats[i].finishedRank = null;
    }
  }

  const deck = shuffle(createDeck3());
  room.started = true;
  room.gameOver = false;
  room.lastPlay = null;
  room.passCount = 0;
  room.finishOrder = [];
  room.turn = room.dealer;

  for (let i = 0; i < 6; i++) {
    room.hands[i] = deck.slice(i * 27, (i + 1) * 27);
    const p = room.seats[i];
    if (p && !p.isAI && p.socketId) {
      io.to(p.socketId).emit('deal', { seat: i, hand: room.hands[i], room: publicState(room) });
    }
  }

  emitRoom(room);
  maybeScheduleAI(room);
}

function settleRound(room) {
  const firstSeat = room.finishOrder[0];
  const winTeam = firstSeat % 2 === 0 ? 'red' : 'blue';
  const loseTeam = winTeam === 'red' ? 'blue' : 'red';
  const loseRanks = room.seats
    .filter(p => p && p.team === loseTeam)
    .map(p => p.finishedRank)
    .sort((a, b) => a - b);

  let caught = 0;
  for (let r = 6; r >= 4; r--) {
    if (loseRanks.includes(r)) caught++;
    else break;
  }

  let pts = 0;
  let levelUp = 0;
  let summary = '';
  if (caught === 3) {
    pts = 8; levelUp = 3;
    summary = `${winTeam === 'red' ? '红队' : '蓝队'}包揽一二三名，抓对手三家（大贡）！+${pts}分`;
  } else if (caught === 2) {
    pts = 5; levelUp = 2;
    summary = `${winTeam === 'red' ? '红队' : '蓝队'}获得头游并抓住对手两家！+${pts}分`;
  } else if (caught === 1) {
    pts = 3; levelUp = 1;
    summary = `${winTeam === 'red' ? '红队' : '蓝队'}获得头游并抓住对手一家！+${pts}分`;
  } else {
    const winRanks = room.seats.filter(p => p && p.team === winTeam).map(p => p.finishedRank);
    pts = winRanks.includes(6) ? 0 : 1;
    levelUp = 0;
    summary = '平局！头游与末游同队（或交错），双方不升级、不进贡。';
  }

  if (winTeam === 'red') {
    room.redScore += pts;
    if (room.dealerTeam === 'red') {
      room.redLevelIdx = Math.min(LEVEL_ORDER.length - 1, room.redLevelIdx + levelUp);
    } else {
      room.dealerTeam = 'red';
      room.dealer = firstSeat;
    }
  } else {
    room.blueScore += pts;
    if (room.dealerTeam === 'blue') {
      room.blueLevelIdx = Math.min(LEVEL_ORDER.length - 1, room.blueLevelIdx + levelUp);
    } else {
      room.dealerTeam = 'blue';
      room.dealer = firstSeat;
    }
  }

  room.gameOver = true;
  io.to(room.code).emit('roundResult', {
    winTeam,
    caught,
    pts,
    summary,
    room: publicState(room)
  });
  room.round++;
}

function checkRoundEnd(room) {
  const redLeft = room.seats.filter(p => p && p.team === 'red' && p.finishedRank === null).length;
  const blueLeft = room.seats.filter(p => p && p.team === 'blue' && p.finishedRank === null).length;
  if (redLeft === 0 || blueLeft === 0) {
    const rem = room.seats
      .map((p, idx) => ({ p, idx, len: room.hands[idx].length }))
      .filter(x => x.p && x.p.finishedRank === null)
      .sort((a, b) => a.len - b.len);
    rem.forEach(({ p, idx }) => {
      p.finishedRank = room.finishOrder.length + 1;
      room.finishOrder.push(idx);
    });
    settleRound(room);
    emitRoom(room);
    return true;
  }
  return false;
}

function performPlay(room, seat, cardIds, evalObj) {
  const p = room.seats[seat];
  if (!p) return;
  const idSet = new Set(cardIds);
  const hand = room.hands[seat];
  const played = hand.filter(c => idSet.has(c.id));
  if (played.length !== cardIds.length) return;

  room.hands[seat] = hand.filter(c => !idSet.has(c.id));
  p.lastAction = { type: 'play', cards: played, eval: evalObj };
  room.lastPlay = { seat, cards: played, eval: evalObj };
  room.passCount = 0;

  if (!p.isAI && p.socketId) {
    io.to(p.socketId).emit('handUpdate', { hand: room.hands[seat] });
  }

  if (room.hands[seat].length === 0 && p.finishedRank === null) {
    p.finishedRank = room.finishOrder.length + 1;
    room.finishOrder.push(seat);
    if (checkRoundEnd(room)) return;
  }

  room.turn = nextActiveSeat(room, seat);
  emitRoom(room);
  maybeScheduleAI(room);
}

function performPass(room, seat) {
  const p = room.seats[seat];
  if (!p) return;
  p.lastAction = { type: 'pass' };
  room.passCount++;

  const lastSeat = room.lastPlay ? room.lastPlay.seat : -1;
  const lastFinished = lastSeat >= 0 && room.seats[lastSeat] && room.seats[lastSeat].finishedRank !== null;
  const needed = lastFinished ? activeCount(room) : activeCount(room) - 1;

  if (room.passCount >= needed && room.lastPlay) {
    let leader = lastSeat;
    if (lastFinished) {
      const mates = [(lastSeat + 2) % 6, (lastSeat + 4) % 6].filter(s => room.seats[s] && room.seats[s].finishedRank === null);
      leader = mates.length ? mates[0] : nextActiveSeat(room, lastSeat);
    }
    room.lastPlay = null;
    room.passCount = 0;
    room.seats.forEach(pl => { if (pl) pl.lastAction = null; });
    room.turn = leader;
  } else {
    room.turn = nextActiveSeat(room, seat);
  }

  emitRoom(room);
  maybeScheduleAI(room);
}

// Simple server-side AI fallback so empty seats can play automatically
function maybeScheduleAI(room) {
  if (room.aiTimer) clearTimeout(room.aiTimer);
  if (!room.started || room.gameOver) return;
  const cur = room.seats[room.turn];
  if (!cur || !cur.isAI || cur.finishedRank !== null) return;

  room.aiTimer = setTimeout(() => {
    if (!room.started || room.gameOver) return;
    const hand = room.hands[room.turn];
    const target = room.lastPlay ? room.lastPlay.eval : null;
    const trump = currentTrump(room);

    // Lead lowest single if no target
    if (!target) {
      const sorted = [...hand].sort((a, b) => cardPower(a.rank, trump) - cardPower(b.rank, trump));
      const c = sorted[0];
      performPlay(room, room.turn, [c.id], {
        count: 1, category: 'SINGLE', catWeight: 0,
        power: cardPower(c.rank, trump), tieBreak: [],
        label: `单张 ${c.rank === 17 ? '大怪' : c.rank === 16 ? '小怪' : ({11:'J',12:'Q',13:'K',14:'A'}[c.rank] || c.rank)}`
      });
      return;
    }

    // Try beating single/pair/triple quickly
    if (target.count === 1) {
      const beater = [...hand]
        .filter(c => cardPower(c.rank, trump) > target.power)
        .sort((a, b) => cardPower(a.rank, trump) - cardPower(b.rank, trump))[0];
      if (beater && !(room.seats[room.lastPlay.seat].team === cur.team && Math.random() < 0.7)) {
        performPlay(room, room.turn, [beater.id], {
          count: 1, category: 'SINGLE', catWeight: 0,
          power: cardPower(beater.rank, trump), tieBreak: [],
          label: `单张 ${beater.rank === 17 ? '大怪' : beater.rank === 16 ? '小怪' : ({11:'J',12:'Q',13:'K',14:'A'}[beater.rank] || beater.rank)}`
        });
        return;
      }
    }
    performPass(room, room.turn);
  }, 850);
}

io.on('connection', (socket) => {
  let boundRoom = null;
  let boundSeat = -1;

  socket.on('joinRoom', ({ roomCode, name, token }) => {
    const room = getOrCreateRoom(roomCode);
    const cleanName = String(name || '牌友').trim().slice(0, 12) || '牌友';

    // Reconnect by token
    if (token) {
      const existingIdx = room.seats.findIndex(p => p && !p.isAI && p.token === token);
      if (existingIdx !== -1) {
        boundRoom = room;
        boundSeat = existingIdx;
        const p = room.seats[existingIdx];
        p.socketId = socket.id;
        p.connected = true;
        p.name = cleanName;
        socket.join(room.code);
        socket.emit('joined', { seat: boundSeat, token: p.token, hand: room.hands[boundSeat], room: publicState(room), reconnected: true });
        emitRoom(room);
        return;
      }
    }

    // Prefer truly empty seat, or replace AI if game hasn't started
    let seatIdx = room.seats.findIndex(p => p === null);
    if (seatIdx === -1 && !room.started) {
      seatIdx = room.seats.findIndex(p => p && p.isAI);
    }
    if (seatIdx === -1) {
      socket.emit('errorMsg', '房间已满（6/6）');
      return;
    }

    const newToken = crypto.randomBytes(12).toString('hex');
    boundRoom = room;
    boundSeat = seatIdx;
    room.seats[seatIdx] = {
      token: newToken,
      socketId: socket.id,
      name: cleanName,
      avatar: AVATARS[seatIdx],
      team: seatIdx % 2 === 0 ? 'red' : 'blue',
      isAI: false,
      connected: true,
      lastAction: null,
      finishedRank: null
    };
    socket.join(room.code);
    socket.emit('joined', { seat: boundSeat, token: newToken, hand: room.hands[boundSeat], room: publicState(room), reconnected: false });
    emitRoom(room);
  });

  socket.on('startGame', () => {
    if (!boundRoom) return;
    startRound(boundRoom);
  });

  socket.on('playCards', ({ cardIds, evalObj }) => {
    if (!boundRoom || !boundRoom.started || boundRoom.gameOver || boundRoom.turn !== boundSeat) return;
    performPlay(boundRoom, boundSeat, cardIds, evalObj);
  });

  socket.on('pass', () => {
    if (!boundRoom || !boundRoom.started || boundRoom.gameOver || boundRoom.turn !== boundSeat || !boundRoom.lastPlay) return;
    performPass(boundRoom, boundSeat);
  });

  socket.on('chat', (msg) => {
    if (!boundRoom || boundSeat < 0) return;
    io.to(boundRoom.code).emit('chat', { seat: boundSeat, name: boundRoom.seats[boundSeat]?.name || '', text: String(msg).slice(0, 40) });
  });

  socket.on('disconnect', () => {
    if (!boundRoom || boundSeat < 0) return;
    const p = boundRoom.seats[boundSeat];
    if (p && p.socketId === socket.id) {
      p.connected = false;
      emitRoom(boundRoom);
    }
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`大怪路子 6人联机服务器已启动：http://localhost:${PORT}`);
});
