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
app.get('/health', (_req, res) => res.json({ ok: true, rooms: rooms.size, version: '5.0.0' }));

const SUITS = ['♠', '♥', '♣', '♦'];
const RANK_LABELS = { 2:'2',3:'3',4:'4',5:'5',6:'6',7:'7',8:'8',9:'9',10:'10',11:'J',12:'Q',13:'K',14:'A',16:'小怪',17:'大怪' };
const LEVEL_ORDER = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14];
const CAT_WEIGHT = { STRAIGHT: 1, FLUSH: 2, FULL_HOUSE: 3, FOUR_PLUS_ONE: 4, STRAIGHT_FLUSH: 5, FIVE_OF_A_KIND: 6 };
const AVATARS = ['😎', '🧔', '🧑‍💼', '👩', '🧢', '👧'];
const AI_NAMES = ['静安阿明', '陆家嘴小陈', '外滩林姐', '徐家汇大伟', '虹桥琳琳', '浦东老王'];
const rooms = new Map();

function createDeck3() {
  const cards = [];
  let id = 1;
  for (let d = 0; d < 3; d++) {
    for (let s = 0; s < 4; s++) {
      for (let r = 2; r <= 14; r++) cards.push({ id: id++, suit: s, rank: r, isWild: false });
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

function evaluateHand(cards, trumpRank) {
  const n = cards.length;
  if (n === 1) {
    return { count: 1, category: 'SINGLE', catWeight: 0, power: cardPower(cards[0].rank, trumpRank), tieBreak: [], label: `单张 ${RANK_LABELS[cards[0].rank]}` };
  }
  const wilds = cards.filter(c => c.isWild);
  const regulars = cards.filter(c => !c.isWild);
  const wCount = wilds.length;

  if (n === 2) {
    if (regulars.length === 0) {
      const m = Math.min(cards[0].rank, cards[1].rank);
      return { count: 2, category: 'PAIR', catWeight: 0, power: cardPower(m, trumpRank), tieBreak: [], label: m === 17 ? '对大怪' : '对小怪' };
    }
    if (regulars.length === 1 || regulars[0].rank === regulars[1].rank) {
      const r = regulars[0].rank;
      return { count: 2, category: 'PAIR', catWeight: 0, power: cardPower(r, trumpRank), tieBreak: [], label: `对${RANK_LABELS[r]}` };
    }
    return null;
  }

  if (n === 3) {
    if (regulars.length === 0) {
      const m = Math.min(...cards.map(c => c.rank));
      return { count: 3, category: 'TRIPLE', catWeight: 0, power: cardPower(m, trumpRank), tieBreak: [], label: m === 17 ? '三张大怪' : '三张小怪' };
    }
    const r0 = regulars[0].rank;
    if (regulars.every(c => c.rank === r0)) {
      return { count: 3, category: 'TRIPLE', catWeight: 0, power: cardPower(r0, trumpRank), tieBreak: [], label: `三个${RANK_LABELS[r0]}` };
    }
    return null;
  }

  if (n !== 5) return null;
  const regByRank = {};
  regulars.forEach(c => { regByRank[c.rank] = (regByRank[c.rank] || 0) + 1; });
  const uniqueRanks = Object.keys(regByRank).map(Number);
  const allSameSuit = regulars.length === 0 || regulars.every(c => c.suit === regulars[0].suit);

  if (uniqueRanks.length === 1) {
    const r = uniqueRanks[0];
    return { count: 5, category: 'FIVE_OF_A_KIND', catWeight: CAT_WEIGHT.FIVE_OF_A_KIND, power: cardPower(r, trumpRank), tieBreak: [], label: `五同 ${RANK_LABELS[r]}` };
  }
  if (uniqueRanks.length === 0) {
    return { count: 5, category: 'FIVE_OF_A_KIND', catWeight: CAT_WEIGHT.FIVE_OF_A_KIND, power: cardPower(Math.min(...cards.map(c => c.rank)), trumpRank), tieBreak: [], label: '五同怪' };
  }

  const bestStraightHigh = () => {
    if (new Set(regulars.map(c => c.rank)).size !== regulars.length) return 0;
    for (let high = 14; high >= 5; high--) {
      const needSet = new Set();
      for (let off = 4; off >= 0; off--) { let r = high - off; if (r === 1) r = 14; needSet.add(r); }
      if (regulars.every(c => needSet.has(c.rank)) && 5 - regulars.length <= wCount) return high;
    }
    return 0;
  };

  if (allSameSuit) {
    const sf = bestStraightHigh();
    if (sf > 0) return { count: 5, category: 'STRAIGHT_FLUSH', catWeight: CAT_WEIGHT.STRAIGHT_FLUSH, power: sf, tieBreak: [], label: `同花顺 (${RANK_LABELS[sf]}高)` };
  }
  if (uniqueRanks.length === 2) {
    const sorted = uniqueRanks.sort((a, b) => cardPower(b, trumpRank) - cardPower(a, trumpRank));
    for (const r of sorted) if (4 - regByRank[r] <= wCount) return { count: 5, category: 'FOUR_PLUS_ONE', catWeight: CAT_WEIGHT.FOUR_PLUS_ONE, power: cardPower(r, trumpRank), tieBreak: [], label: `四带一 (${RANK_LABELS[r]})` };
    for (const r of sorted) {
      const o = sorted.find(x => x !== r);
      if (Math.max(0, 3 - regByRank[r]) + Math.max(0, 2 - regByRank[o]) <= wCount) {
        return { count: 5, category: 'FULL_HOUSE', catWeight: CAT_WEIGHT.FULL_HOUSE, power: cardPower(r, trumpRank), tieBreak: [], label: `三带二 (${RANK_LABELS[r]})` };
      }
    }
  }
  if (allSameSuit) {
    const ps = regulars.map(c => cardPower(c.rank, trumpRank)).sort((a, b) => b - a);
    return { count: 5, category: 'FLUSH', catWeight: CAT_WEIGHT.FLUSH, power: ps[0] || 99, tieBreak: ps.slice(1), label: `同花 (${SUITS[regulars[0].suit]})` };
  }
  const st = bestStraightHigh();
  if (st > 0) return { count: 5, category: 'STRAIGHT', catWeight: CAT_WEIGHT.STRAIGHT, power: st, tieBreak: [], label: `杂顺 (${RANK_LABELS[st]}高)` };
  return null;
}

function beatsHand(cand, tgt) {
  if (!cand) return false;
  if (!tgt) return true;
  if (cand.count !== tgt.count) return false;
  if (cand.count === 5) {
    if (cand.catWeight !== tgt.catWeight) return cand.catWeight > tgt.catWeight;
    if (cand.power !== tgt.power) return cand.power > tgt.power;
    if (cand.category === 'FLUSH') {
      for (let i = 0; i < Math.min(cand.tieBreak.length, tgt.tieBreak.length); i++) {
        if (cand.tieBreak[i] !== tgt.tieBreak[i]) return cand.tieBreak[i] > tgt.tieBreak[i];
      }
    }
    return false;
  }
  return cand.power > tgt.power;
}

function findMoves(hand, target, trumpRank) {
  const moves = [];
  const byRank = {};
  const bySuit = [[], [], [], []];
  const wilds = [];
  const regulars = [];
  hand.forEach(c => {
    if (c.isWild) wilds.push(c);
    else {
      regulars.push(c);
      if (!byRank[c.rank]) byRank[c.rank] = [];
      byRank[c.rank].push(c);
      bySuit[c.suit].push(c);
    }
  });
  const add = (cards) => {
    const ev = evaluateHand(cards, trumpRank);
    if (ev && beatsHand(ev, target)) moves.push({ cards, eval: ev, wildUsed: cards.filter(c => c.isWild).length });
  };
  const counts = target ? [target.count] : [5, 3, 2, 1];
  for (const cnt of counts) {
    if (cnt === 1) {
      const seen = new Set();
      hand.forEach(c => { if (!seen.has(c.rank)) { seen.add(c.rank); add([c]); } });
    } else if (cnt === 2) {
      Object.values(byRank).forEach(g => {
        if (g.length >= 2) add(g.slice(0, 2));
        else if (g.length === 1 && wilds.length >= 1) add([g[0], wilds[0]]);
      });
      if (wilds.length >= 2) add(wilds.slice(0, 2));
    } else if (cnt === 3) {
      Object.values(byRank).forEach(g => {
        if (g.length >= 3) add(g.slice(0, 3));
        else if (g.length === 2 && wilds.length >= 1) add([...g, wilds[0]]);
        else if (g.length === 1 && wilds.length >= 2) add([g[0], wilds[0], wilds[1]]);
      });
      if (wilds.length >= 3) add(wilds.slice(0, 3));
    } else if (cnt === 5) {
      const ranksSorted = Object.keys(byRank).map(Number).sort((a, b) => cardPower(a, trumpRank) - cardPower(b, trumpRank));
      for (let hi = 5; hi <= 14; hi++) {
        const picked = []; let miss = 0;
        for (let off = 4; off >= 0; off--) {
          let r = hi - off; if (r === 1) r = 14;
          if (byRank[r] && byRank[r].length > 0) picked.push(byRank[r][0]);
          else miss++;
        }
        if (miss === 0) add(picked);
        else if (miss === 1 && wilds.length >= 1) add([...picked, wilds[0]]);
      }
      for (let s = 0; s < 4; s++) {
        const sc = [...bySuit[s]].sort((a, b) => cardPower(b.rank, trumpRank) - cardPower(a.rank, trumpRank));
        if (sc.length >= 5) { add(sc.slice(sc.length - 5)); add(sc.slice(0, 5)); }
      }
      const triples = ranksSorted.filter(r => byRank[r].length >= 3);
      const pairs = ranksSorted.filter(r => byRank[r].length >= 2);
      triples.slice(0, 4).forEach(t => pairs.slice(0, 4).forEach(p => { if (p !== t) add([...byRank[t].slice(0, 3), ...byRank[p].slice(0, 2)]); }));
      ranksSorted.filter(r => byRank[r].length >= 4).forEach(q => {
        const k = regulars.find(c => c.rank !== q);
        if (k) add([...byRank[q].slice(0, 4), k]);
      });
      ranksSorted.forEach(r => {
        const g = byRank[r];
        if (g.length >= 5) add(g.slice(0, 5));
        else if (g.length >= 4 && wilds.length >= 1) add([...g.slice(0, 4), wilds[0]]);
        else if (g.length >= 3 && wilds.length >= 2) add([...g.slice(0, 3), wilds[0], wilds[1]]);
      });
    }
  }
  return moves;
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
      dealer: Math.floor(Math.random() * 6),
      dealerTeam: 'red',
      pendingTribute: null,
      redLevelIdx: 0,
      blueLevelIdx: 0,
      redScore: 0,
      blueScore: 0,
      turn: 0,
      lastPlay: null,
      passCount: 0,
      finishOrder: [],
      seenCounts: {},
      scoreHistory: [],
      playerStats: {},
      seats: Array(6).fill(null),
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
    scoreHistory: room.scoreHistory.slice(0, 20),
    playerStats: room.playerStats,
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

function emitRoom(room) { io.to(room.code).emit('roomState', publicState(room)); }
function activeCount(room) { return room.seats.filter(p => p && p.finishedRank === null).length; }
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
  for (let i = 0; i < 6; i++) {
    if (!room.seats[i]) {
      room.seats[i] = {
        token: 'AI-' + i, socketId: null, name: AI_NAMES[i], avatar: AVATARS[i],
        team: i % 2 === 0 ? 'red' : 'blue', isAI: true, connected: true, lastAction: null, finishedRank: null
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
  room.seenCounts = {};
  if (room.round === 1) room.dealerTeam = room.dealer % 2 === 0 ? 'red' : 'blue';
  const trump = currentTrump(room);
  room.turn = room.dealer;
  for (let i = 0; i < 6; i++) {
    room.hands[i] = deck.slice(i * 27, (i + 1) * 27);
  }
  if (room.pendingTribute && room.pendingTribute.givers.length > 0) {
    const { givers, receivers } = room.pendingTribute;
    for (let i = 0; i < Math.min(givers.length, receivers.length); i++) {
      const gh = room.hands[givers[i]];
      const rh = room.hands[receivers[i]];
      if (!gh || !rh || !gh.length || !rh.length) continue;
      gh.sort((a, b) => cardPower(b.rank, trump) - cardPower(a.rank, trump));
      const trib = gh.shift();
      rh.push(trib);
      rh.sort((a, b) => cardPower(b.rank, trump) - cardPower(a.rank, trump));
      const retIdx = [...rh].map((c, idx) => ({ c, idx })).reverse().find(x => !x.c.isWild && x.c.rank !== trump)?.idx ?? (rh.length - 1);
      const ret = rh.splice(retIdx, 1)[0];
      gh.push(ret);
    }
    room.pendingTribute = null;
  }
  for (let i = 0; i < 6; i++) {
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
  const loseRanks = room.seats.filter(p => p && p.team === loseTeam).map(p => p.finishedRank).sort((a, b) => a - b);

  let caught = 0;
  for (let r = 6; r >= 4; r--) { if (loseRanks.includes(r)) caught++; else break; }

  let pts = 0, levelUp = 0, summary = '';
  if (caught === 3) { pts = 8; levelUp = 3; summary = `${winTeam === 'red' ? '红队' : '蓝队'}包揽一二三名，抓对手三家（大贡）！+${pts}分`; }
  else if (caught === 2) { pts = 5; levelUp = 2; summary = `${winTeam === 'red' ? '红队' : '蓝队'}获得头游并抓住对手两家！+${pts}分`; }
  else if (caught === 1) { pts = 3; levelUp = 1; summary = `${winTeam === 'red' ? '红队' : '蓝队'}获得头游并抓住对手一家！+${pts}分`; }
  else {
    const winRanks = room.seats.filter(p => p && p.team === winTeam).map(p => p.finishedRank).sort((a, b) => a - b);
    const isOneFiveSix = winRanks[0] === 1 && winRanks[1] === 5 && winRanks[2] === 6;
    pts = isOneFiveSix ? 0 : 1;
    summary = isOneFiveSix ? '弈棋耍大牌结算：头家+五家+尾家，得 0 分，不升级、不进贡。' : '弈棋耍大牌结算：头家+(二/三/四)+尾家，得 1 分，不升级、不进贡。';
  }

  const trumpLabel = RANK_LABELS[currentTrump(room)];
  room.dealer = firstSeat; // 下局一律由上局头游先出
  if (winTeam === 'red') {
    room.redScore += pts;
    if (room.dealerTeam === 'red') room.redLevelIdx = Math.min(LEVEL_ORDER.length - 1, room.redLevelIdx + levelUp);
    else room.dealerTeam = 'red';
  } else {
    room.blueScore += pts;
    if (room.dealerTeam === 'blue') room.blueLevelIdx = Math.min(LEVEL_ORDER.length - 1, room.blueLevelIdx + levelUp);
    else room.dealerTeam = 'blue';
  }
  room.pendingTribute = caught > 0
    ? { givers: room.finishOrder.slice(6 - caught).reverse(), receivers: room.finishOrder.slice(0, caught) }
    : null;

  room.seats.forEach(p => {
    if (!p) return;
    if (!room.playerStats[p.name]) room.playerStats[p.name] = { name: p.name, team: p.team, score: 0, firsts: 0, wins: 0, games: 0 };
    const st = room.playerStats[p.name];
    st.team = p.team;
    st.games += 1;
    if (p.team === winTeam) { st.score += pts; if (pts > 0) st.wins += 1; }
    if (p.finishedRank === 1) st.firsts += 1;
  });

  room.scoreHistory.unshift({
    round: room.round, winTeam, pts, caught, trump: trumpLabel,
    first: room.seats[firstSeat]?.name || '', summary
  });

  room.gameOver = true;
  io.to(room.code).emit('roundResult', { winTeam, caught, pts, summary, room: publicState(room) });
  room.round++;
}

function checkRoundEnd(room) {
  const redLeft = room.seats.filter(p => p && p.team === 'red' && p.finishedRank === null).length;
  const blueLeft = room.seats.filter(p => p && p.team === 'blue' && p.finishedRank === null).length;
  if (redLeft === 0 || blueLeft === 0) {
    room.seats.map((p, idx) => ({ p, idx, len: room.hands[idx].length }))
      .filter(x => x.p && x.p.finishedRank === null)
      .sort((a, b) => a.len - b.len)
      .forEach(({ p, idx }) => { p.finishedRank = room.finishOrder.length + 1; room.finishOrder.push(idx); });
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
  played.forEach(c => { room.seenCounts[c.rank] = (room.seenCounts[c.rank] || 0) + 1; });
  room.lastPlay = { seat, cards: played, eval: evalObj };
  room.passCount = 0;
  if (!p.isAI && p.socketId) io.to(p.socketId).emit('handUpdate', { hand: room.hands[seat] });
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

// Upgraded smart team-aware AI supporting all 1/2/3/5-card combos
function maybeScheduleAI(room) {
  if (room.aiTimer) clearTimeout(room.aiTimer);
  if (!room.started || room.gameOver) return;
  const seat = room.turn;
  const cur = room.seats[seat];
  if (!cur || !cur.isAI || cur.finishedRank !== null) return;

  room.aiTimer = setTimeout(() => {
    if (!room.started || room.gameOver || room.turn !== seat) return;
    const hand = room.hands[seat];
    const target = room.lastPlay ? room.lastPlay.eval : null;
    const lastPlayer = room.lastPlay ? room.seats[room.lastPlay.seat] : null;
    const trump = currentTrump(room);

    const oppCards = room.seats
      .map((pl, i) => ({ pl, len: room.hands[i].length }))
      .filter(x => x.pl && x.pl.team !== cur.team && x.pl.finishedRank === null)
      .map(x => x.len);
    const oppUrgent = oppCards.length > 0 && Math.min(...oppCards) <= 5;

    // Teammate cooperation
    if (lastPlayer && lastPlayer.team === cur.team && target) {
      const tmCards = room.hands[room.lastPlay.seat].length;
      if (tmCards <= 5 || target.count === 3 || target.catWeight >= 2 || (target.count === 1 && target.power >= 12) || (target.count === 2 && target.power >= 11) || hand.length > 5) {
        performPass(room, seat);
        return;
      }
    }

    const rankFreq = {};
    hand.forEach(c => { if (!c.isWild) rankFreq[c.rank] = (rankFreq[c.rank] || 0) + 1; });

    const moves = findMoves(hand, target, trump);
    if (moves.length === 0) { performPass(room, seat); return; }

    const tmLow = room.seats.some((pl, i) => pl && i !== seat && pl.team === cur.team && pl.finishedRank === null && room.hands[i].length <= 4);
    const unseenOf = (r) => {
      const tot = (r === 16 || r === 17) ? 3 : 12;
      return Math.max(0, tot - (room.seenCounts[r] || 0) - hand.filter(c => c.rank === r).length);
    };
    const maxUnseen = (() => {
      for (const r of [17, 16, trump, 14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2]) {
        if (unseenOf(r) > 0) return cardPower(r, trump);
      }
      return 0;
    })();
    const estTurns = (rem) => {
      const f = {}; let w = 0;
      rem.forEach(c => { if (c.isWild) w++; else f[c.rank] = (f[c.rank] || 0) + 1; });
      return Math.max(0, Object.keys(f).length - Math.floor(w * 0.5));
    };
    const baseTurns = estTurns(hand);

    const scoreMove = (m) => {
      let sc = 0;
      const ev = m.eval;
      if (m.cards.length === hand.length) return 1000;
      const used = new Set(m.cards.map(c => c.id));
      const turnsSaved = baseTurns - estTurns(hand.filter(c => !used.has(c.id)));
      const isBoss = ev.count <= 3 && ev.power >= maxUnseen;
      const breaks = ev.count < 5 && m.cards.some(c => !c.isWild && rankFreq[c.rank] > ev.count);
      if (!target) {
        if (tmLow && hand.length > 4) sc += (ev.count <= 2 ? 55 - ev.power * 1.1 : -20);
        else if (ev.count === 5) { sc += 78 - ev.catWeight * 7 - ev.power * 0.35; if (ev.catWeight >= 5 && hand.length > 7) sc -= 65; }
        else if (ev.count === 3) sc += 52 - ev.power * 0.55;
        else if (ev.count === 2) sc += 42 - ev.power * 0.6;
        else sc += 28 - ev.power * 0.72;
        if (isBoss && hand.length > 4) sc -= 38;
        if (m.wildUsed > 0 && hand.length > 6) sc -= 55 * m.wildUsed;
        if (breaks) sc -= 42;
        sc += turnsSaved * 22;
      } else {
        sc += 55 - ev.power * 0.65 - ev.catWeight * 9 + turnsSaved * 20;
        if (breaks) sc -= oppUrgent ? 8 : 44;
        if (m.wildUsed > 0) sc -= oppUrgent ? 5 : (hand.length > 6 ? 65 * m.wildUsed : 18 * m.wildUsed);
        if (oppUrgent) { if (isBoss) sc += 45; sc += ev.power * 0.4; }
        else if (isBoss && hand.length > 8) sc -= 28;
      }
      return sc;
    };

    moves.sort((a, b) => scoreMove(b) - scoreMove(a));
    const chosen = moves[0];
    if (target && !oppUrgent && hand.length > 6 && chosen.wildUsed > 0 && chosen.eval.catWeight < 5) {
      performPass(room, seat);
      return;
    }
    performPlay(room, seat, chosen.cards.map(c => c.id), chosen.eval);
  }, 750);
}

io.on('connection', (socket) => {
  let boundRoom = null;
  let boundSeat = -1;

  socket.on('joinRoom', ({ roomCode, name, token }) => {
    const room = getOrCreateRoom(roomCode);
    const cleanName = String(name || '牌友').trim().slice(0, 12) || '牌友';
    if (token) {
      const idx = room.seats.findIndex(p => p && !p.isAI && p.token === token);
      if (idx !== -1) {
        boundRoom = room; boundSeat = idx;
        room.seats[idx].socketId = socket.id;
        room.seats[idx].connected = true;
        room.seats[idx].name = cleanName;
        socket.join(room.code);
        socket.emit('joined', { seat: idx, token, hand: room.hands[idx], room: publicState(room), reconnected: true });
        emitRoom(room);
        return;
      }
    }
    let seatIdx = room.seats.findIndex(p => p === null);
    if (seatIdx === -1 && !room.started) seatIdx = room.seats.findIndex(p => p && p.isAI);
    if (seatIdx === -1) { socket.emit('errorMsg', '房间已满（6/6）'); return; }
    const newToken = crypto.randomBytes(12).toString('hex');
    boundRoom = room; boundSeat = seatIdx;
    room.seats[seatIdx] = {
      token: newToken, socketId: socket.id, name: cleanName, avatar: AVATARS[seatIdx],
      team: seatIdx % 2 === 0 ? 'red' : 'blue', isAI: false, connected: true, lastAction: null, finishedRank: null
    };
    socket.join(room.code);
    socket.emit('joined', { seat: seatIdx, token: newToken, hand: room.hands[seatIdx], room: publicState(room), reconnected: false });
    emitRoom(room);
  });

  socket.on('startGame', () => { if (boundRoom) startRound(boundRoom); });
  socket.on('resetScores', () => {
    if (!boundRoom) return;
    boundRoom.redScore = 0; boundRoom.blueScore = 0;
    boundRoom.redLevelIdx = 0; boundRoom.blueLevelIdx = 0;
    boundRoom.scoreHistory = []; boundRoom.playerStats = {};
    emitRoom(boundRoom);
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
    if (p && p.socketId === socket.id) { p.connected = false; emitRoom(boundRoom); }
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`大怪路子 v3 服务器启动：http://localhost:${PORT}`));
