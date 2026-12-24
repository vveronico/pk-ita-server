const crypto = require("crypto");
const {
  PHASES,
  PLAYER_STATUS,
  ACTIONS,
  MIN_PLAYERS,
  MAX_PLAYERS,
  HAND_SIZE,
  MAX_DRAW_CARDS,
  DEFAULT_ANTE,
  DEFAULT_STARTING_CHIPS,
  DISCONNECT_GRACE_MS,
  ROOM_INACTIVE_TTL_MS,
  ROOM_CODE_LENGTH,
  ROOM_CODE_ALPHABET,
} = require("./constants");
const {
  getLowestRank,
  createStrippedDeck,
  shuffleDeck,
  drawCardsFromDeck,
} = require("./deck");
const { evaluateHand } = require("./handEvaluator");
const { resolvePots } = require("./potManager");

class RoomManager {
  constructor(callbacks = {}) {
    this.rooms = new Map();
    // Callbacks verso il layer WebSocket per inviare eventi asincroni (es. scadenza timer)
    this.onRoomUpdated = callbacks.onRoomUpdated || (() => {});
    this.onPrivateHand = callbacks.onPrivateHand || (() => {});
    this.onShowdown = callbacks.onShowdown || (() => {});
    this.onPlayerActionBroadcast = callbacks.onPlayerActionBroadcast || (() => {});
    this.onPlayerDrewBroadcast = callbacks.onPlayerDrewBroadcast || (() => {});
    this.onMatchFinished = callbacks.onMatchFinished || (() => {});
    this.onLobbyUpdated = callbacks.onLobbyUpdated || (() => {});
    this.onRoomClosed = callbacks.onRoomClosed || (() => {});
  }

  generateRoomCode() {
    for (let attempt = 0; attempt < 50; attempt++) {
      let code = "";
      for (let i = 0; i < ROOM_CODE_LENGTH; i++) {
        code += ROOM_CODE_ALPHABET[crypto.randomInt(0, ROOM_CODE_ALPHABET.length)];
      }
      if (!this.rooms.has(code)) return code;
    }
    return crypto.randomBytes(3).toString("hex").toUpperCase();
  }

  getRoom(roomId) {
    if (!roomId || typeof roomId !== "string") return null;
    return this.rooms.get(roomId.trim().toUpperCase()) || null;
  }

  getPublicRoomsList() {
    const list = [];
    for (const room of this.rooms.values()) {
      if (
        room.phase === PHASES.WAITING &&
        room.players.length < MAX_PLAYERS
      ) {
        const host = room.players.find((p) => p.playerId === room.hostId);
        list.push({
          roomId: room.roomId,
          hostNickname: host ? host.nickname : "Host",
          playersCount: room.players.length,
          maxPlayers: MAX_PLAYERS,
          ante: room.ante,
          startingChips: room.startingChips,
        });
      }
    }
    return list;
  }

  createRoom({ nickname, ante, startingChips, ws }) {
    const cleanNick = this.sanitizeNickname(nickname);
    if (!cleanNick) {
      return { error: { code: "INVALID_NICKNAME", message: "Nickname non valido" } };
    }

    const parsedAnte =
      Number.isInteger(ante) && ante >= 1 ? ante : DEFAULT_ANTE;
    const parsedChips =
      Number.isInteger(startingChips) && startingChips >= parsedAnte * 2
        ? startingChips
        : DEFAULT_STARTING_CHIPS;

    const roomId = this.generateRoomCode();
    const playerId = crypto.randomUUID();

    const player = {
      playerId,
      nickname: cleanNick,
      seatIndex: 0,
      chips: parsedChips,
      currentRoundBet: 0,
      totalHandBet: 0,
      status: PLAYER_STATUS.ACTIVE,
      connected: true,
      hasActedInRound: false,
      hasDrawnInRound: false,
      hand: [],
      ws,
    };

    const room = {
      roomId,
      hostId: playerId,
      phase: PHASES.WAITING,
      ante: parsedAnte,
      minBet: parsedAnte,
      startingChips: parsedChips,
      pot: 0,
      currentBet: 0,
      dealerIndex: 0,
      turnIndex: 0,
      handNumber: 0,
      currentLowestRank: 7,
      deck: [],
      discards: [],
      players: [player],
      waitingPlayers: [],
      lastShowdown: null,
      turnGraceTimer: null,
      turnGraceDeadline: null,
      inactivityTimer: null,
      lastActionAt: Date.now(),
    };

    this.rooms.set(roomId, room);
    this.onLobbyUpdated();
    return { room, player };
  }

  joinRoom({ roomId, nickname, playerId, ws }) {
    const room = this.getRoom(roomId);
    if (!room) {
      return { error: { code: "ROOM_NOT_FOUND", message: "Stanza non trovata" } };
    }

    // 1. Controllo riconnessione su players
    if (playerId) {
      const existing = room.players.find((p) => p.playerId === playerId);
      if (existing) {
        existing.ws = ws;
        existing.connected = true;
        this.clearInactivityTimer(room);

        // Se era il suo turno mentre era offline, annulla il timer di grazia
        const turnPlayer = room.players[room.turnIndex];
        if (turnPlayer && turnPlayer.playerId === existing.playerId) {
          this.clearTurnGraceTimer(room);
        }

        return { mode: "RECONNECTED", room, player: existing };
      }

      const existingWaiting = room.waitingPlayers.find(
        (p) => p.playerId === playerId
      );
      if (existingWaiting) {
        existingWaiting.ws = ws;
        existingWaiting.connected = true;
        this.clearInactivityTimer(room);
        return { mode: "RECONNECTED_WAITING", room, player: existingWaiting };
      }
    }

    // 2. Nuovo giocatore
    const cleanNick = this.sanitizeNickname(nickname);
    if (!cleanNick) {
      return { error: { code: "INVALID_NICKNAME", message: "Nickname non valido" } };
    }

    if (room.players.length + room.waitingPlayers.length >= MAX_PLAYERS) {
      return {
        error: {
          code: "ROOM_FULL",
          message: "Stanza piena (max 4 giocatori)",
        },
      };
    }

    if (room.phase === PHASES.MATCH_FINISHED) {
      return {
        error: {
          code: "MATCH_FINISHED",
          message: "Partita già terminata",
        },
      };
    }

    const newPlayerId = crypto.randomUUID();

    if (room.phase === PHASES.WAITING) {
      const freeSeat = this.findFirstFreeSeat(room);
      const newPlayer = {
        playerId: newPlayerId,
        nickname: cleanNick,
        seatIndex: freeSeat,
        chips: room.startingChips,
        currentRoundBet: 0,
        totalHandBet: 0,
        status: PLAYER_STATUS.ACTIVE,
        connected: true,
        hasActedInRound: false,
        hasDrawnInRound: false,
        hand: [],
        ws,
      };
      room.players.push(newPlayer);
      room.players.sort((a, b) => a.seatIndex - b.seatIndex);
      this.clearInactivityTimer(room);
      this.onLobbyUpdated();
      return { mode: "JOINED", room, player: newPlayer };
    }

    // Partita già iniziata -> Coda di attesa per la mano successiva (Metodo B)
    const waitingPlayer = {
      playerId: newPlayerId,
      nickname: cleanNick,
      seatIndex: null,
      chips: room.startingChips,
      currentRoundBet: 0,
      totalHandBet: 0,
      status: PLAYER_STATUS.WAITING_NEXT_HAND,
      connected: true,
      hasActedInRound: false,
      hasDrawnInRound: false,
      hand: [],
      ws,
    };
    room.waitingPlayers.push(waitingPlayer);
    this.clearInactivityTimer(room);
    return { mode: "JOINED_WAITING", room, player: waitingPlayer };
  }

  leaveRoom(roomId, playerId) {
    const room = this.getRoom(roomId);
    if (!room) return null;

    // Rimuovi da waitingPlayers se presente
    const waitIdx = room.waitingPlayers.findIndex((p) => p.playerId === playerId);
    if (waitIdx !== -1) {
      room.waitingPlayers.splice(waitIdx, 1);
      return { room, removed: true, wasWaiting: true };
    }

    const idx = room.players.findIndex((p) => p.playerId === playerId);
    if (idx === -1) return null;

    if (room.phase === PHASES.WAITING) {
      room.players.splice(idx, 1);
      if (room.players.length === 0) {
        this.deleteRoom(room.roomId);
        this.onLobbyUpdated();
        return { room: null, removed: true, roomDeleted: true };
      }
      if (room.hostId === playerId) {
        room.hostId = room.players[0].playerId;
      }
      this.onLobbyUpdated();
      return { room, removed: true };
    }

    // In partita attiva: tratta come abbandono definitivo (fold + offline)
    const player = room.players[idx];
    player.connected = false;
    player.ws = null;
    if (player.status === PLAYER_STATUS.ACTIVE) {
      player.status = PLAYER_STATUS.FOLDED;
    }

    if (room.hostId === playerId) {
      this.reassignHostToConnected(room);
    }

    // Se era il suo turno, avanza subito
    if (
      (room.phase === PHASES.BETTING_1 ||
        room.phase === PHASES.DRAW ||
        room.phase === PHASES.BETTING_2) &&
      room.players[room.turnIndex]?.playerId === playerId
    ) {
      this.clearTurnGraceTimer(room);
      this.advanceTurnOrPhaseAfterFoldOrSkip(room, player);
    }

    this.checkRoomAllOffline(room);
    return { room, removed: false, leftActiveGame: true };
  }

  handleDisconnect(ws) {
    for (const room of this.rooms.values()) {
      // Controlla waitingPlayers
      const waitIdx = room.waitingPlayers.findIndex((p) => p.ws === ws);
      if (waitIdx !== -1) {
        room.waitingPlayers[waitIdx].connected = false;
        room.waitingPlayers[waitIdx].ws = null;
        if (room.phase === PHASES.WAITING) {
          room.waitingPlayers.splice(waitIdx, 1);
        }
        this.checkRoomAllOffline(room);
        return { room, player: room.waitingPlayers[waitIdx] || null, wasWaiting: true };
      }

      const player = room.players.find((p) => p.ws === ws);
      if (!player) continue;

      if (room.phase === PHASES.WAITING) {
        room.players = room.players.filter((p) => p.playerId !== player.playerId);
        if (room.players.length === 0 && room.waitingPlayers.length === 0) {
          this.deleteRoom(room.roomId);
          this.onLobbyUpdated();
          return { room: null, player, roomDeleted: true };
        }
        if (room.hostId === player.playerId && room.players.length > 0) {
          room.hostId = room.players[0].playerId;
        }
        this.onLobbyUpdated();
        return { room, player, removedFromLobby: true };
      }

      player.connected = false;
      player.ws = null;

      // Se era l'host e siamo in HAND_END, passa l'host a un giocatore connesso per non bloccare NEXT_HAND
      if (room.phase === PHASES.HAND_END && room.hostId === player.playerId) {
        this.reassignHostToConnected(room);
      }

      // Se è il suo turno, avvia timer di grazia di 35s
      const turnPlayer = room.players[room.turnIndex];
      if (
        turnPlayer &&
        turnPlayer.playerId === player.playerId &&
        (room.phase === PHASES.BETTING_1 ||
          room.phase === PHASES.DRAW ||
          room.phase === PHASES.BETTING_2)
      ) {
        this.startTurnGraceTimer(room, player);
      }

      this.checkRoomAllOffline(room);
      return { room, player };
    }
    return null;
  }

  startGame(roomId, requesterId) {
    const room = this.getRoom(roomId);
    if (!room) {
      return { error: { code: "ROOM_NOT_FOUND", message: "Stanza non trovata" } };
    }
    if (room.hostId !== requesterId) {
      return {
        error: {
          code: "NOT_HOST",
          message: "Solo l'host può avviare la partita",
        },
      };
    }
    if (room.phase !== PHASES.WAITING) {
      return {
        error: {
          code: "INVALID_PHASE",
          message: "La partita è già iniziata",
        },
      };
    }

    const eligibleCount = room.players.filter((p) => p.chips > 0).length;
    if (eligibleCount < MIN_PLAYERS) {
      return {
        error: {
          code: "NOT_ENOUGH_PLAYERS",
          message: "Servono almeno 2 giocatori per iniziare",
        },
      };
    }

    this.startNewHand(room, { advanceDealer: false });
    this.onLobbyUpdated();
    return { room };
  }

  nextHand(roomId, requesterId) {
    const room = this.getRoom(roomId);
    if (!room) {
      return { error: { code: "ROOM_NOT_FOUND", message: "Stanza non trovata" } };
    }
    if (room.hostId !== requesterId) {
      return {
        error: {
          code: "NOT_HOST",
          message: "Solo l'host può avviare la mano successiva",
        },
      };
    }
    if (room.phase !== PHASES.HAND_END) {
      return {
        error: {
          code: "INVALID_PHASE",
          message: "Non è possibile avviare una nuova mano in questa fase",
        },
      };
    }

    // Sposta eventuali giocatori in coda (waitingPlayers) dentro room.players
    this.promoteWaitingPlayers(room);

    const eligibleCount = room.players.filter((p) => p.chips > 0).length;
    if (eligibleCount < MIN_PLAYERS) {
      room.phase = PHASES.MATCH_FINISHED;
      const winner = room.players.find((p) => p.chips > 0) || null;
      this.onMatchFinished(room, winner);
      return { room, matchFinished: true };
    }

    this.startNewHand(room, { advanceDealer: true });
    return { room };
  }

  promoteWaitingPlayers(room) {
    if (room.waitingPlayers.length === 0) return;

    const remainingWaiting = [];
    for (const wp of room.waitingPlayers) {
      if (room.players.length >= MAX_PLAYERS) {
        remainingWaiting.push(wp);
        continue;
      }
      if (!wp.connected) {
        // Se si è disconnesso in coda, non entra
        continue;
      }
      wp.seatIndex = this.findFirstFreeSeat(room);
      wp.status = PLAYER_STATUS.ACTIVE;
      room.players.push(wp);
    }
    room.waitingPlayers = remainingWaiting;
    room.players.sort((a, b) => a.seatIndex - b.seatIndex);
  }

  startNewHand(room, { advanceDealer }) {
    this.clearTurnGraceTimer(room);
    room.handNumber += 1;
    room.pot = 0;
    room.currentBet = 0;
    room.discards = [];
    room.lastShowdown = null;
    room.lastActionAt = Date.now();

    // Determina dealerIndex
    if (advanceDealer) {
      room.dealerIndex = this.findNextIndexWithChips(room, room.dealerIndex);
    } else {
      const firstWithChips = room.players.findIndex((p) => p.chips > 0);
      room.dealerIndex = firstWithChips !== -1 ? firstWithChips : 0;
    }

    let inHandCount = 0;
    for (const p of room.players) {
      p.hand = [];
      p.currentRoundBet = 0;
      p.totalHandBet = 0;
      p.hasActedInRound = false;
      p.hasDrawnInRound = false;

      if (p.chips <= 0) {
        p.status = PLAYER_STATUS.ELIMINATED;
      } else {
        inHandCount++;
        const antePaid = Math.min(p.chips, room.ante);
        p.chips -= antePaid;
        p.totalHandBet += antePaid;
        room.pot += antePaid;
        p.status = p.chips === 0 ? PLAYER_STATUS.ALL_IN : PLAYER_STATUS.ACTIVE;
      }
    }

    room.currentLowestRank = getLowestRank(inHandCount);
    room.deck = shuffleDeck(createStrippedDeck(inHandCount));

    // Distribuisci 5 carte in senso orario partendo da sinistra del dealer
    const n = room.players.length;
    for (let offset = 1; offset <= n; offset++) {
      const idx = (room.dealerIndex + offset) % n;
      const p = room.players[idx];
      if (p.status !== PLAYER_STATUS.ELIMINATED) {
        p.hand = drawCardsFromDeck(room.deck, room.discards, HAND_SIZE);
      }
    }

    // Invia le mani private a ciascun giocatore
    for (const p of room.players) {
      if (p.status !== PLAYER_STATUS.ELIMINATED) {
        this.onPrivateHand(room, p, "DEAL_HAND");
      }
    }

    // Controlla se almeno 2 giocatori possono agire (ACTIVE)
    const activePlayers = room.players.filter(
      (p) => p.status === PLAYER_STATUS.ACTIVE
    );

    if (activePlayers.length >= 2) {
      room.phase = PHASES.BETTING_1;
      room.turnIndex = this.findNextActiveIndex(room, room.dealerIndex);
      this.checkAndStartGraceIfOffline(room);
    } else if (activePlayers.length === 1) {
      // Un solo giocatore con fiches residue e gli altri all-in dall'ante: salta puntate, va a DRAW
      room.phase = PHASES.DRAW;
      room.turnIndex = this.findNextActiveIndex(room, room.dealerIndex);
      this.checkAndStartGraceIfOffline(room);
    } else {
      // Tutti all-in dall'ante: vai direttamente allo showdown
      this.resolveShowdown(room);
    }
  }

  handlePlayerAction(roomId, playerId, { action, amount }) {
    const room = this.getRoom(roomId);
    if (!room) {
      return { error: { code: "ROOM_NOT_FOUND", message: "Stanza non trovata" } };
    }
    if (
      room.phase !== PHASES.BETTING_1 &&
      room.phase !== PHASES.BETTING_2
    ) {
      return {
        error: {
          code: "INVALID_PHASE",
          message: "Non è il momento di fare puntate",
        },
      };
    }

    const turnPlayer = room.players[room.turnIndex];
    if (!turnPlayer || turnPlayer.playerId !== playerId) {
      return { error: { code: "NOT_YOUR_TURN", message: "Non è il tuo turno" } };
    }
    if (turnPlayer.status !== PLAYER_STATUS.ACTIVE) {
      return { error: { code: "INVALID_STATE", message: "Giocatore non attivo" } };
    }

    const act = typeof action === "string" ? action.toUpperCase() : "";

    if (act === ACTIONS.CHECK) {
      if (turnPlayer.currentRoundBet !== room.currentBet) {
        return {
          error: {
            code: "INVALID_ACTION",
            message: "Non puoi fare Parola, devi pareggiare la puntata corrente",
          },
        };
      }
    } else if (act === ACTIONS.BET) {
      if (room.currentBet !== 0) {
        return {
          error: {
            code: "INVALID_ACTION",
            message: "Qualcuno ha già puntato, usa Vedi o Rilancia",
          },
        };
      }
      if (!Number.isInteger(amount) || amount <= 0) {
        return { error: { code: "INVALID_AMOUNT", message: "Importo non valido" } };
      }
      const minRequired = Math.min(room.minBet, turnPlayer.chips);
      if (amount < minRequired || amount > turnPlayer.chips) {
        return {
          error: {
            code: "INVALID_AMOUNT",
            message: `Puntata non valida (min ${minRequired}, max ${turnPlayer.chips})`,
          },
        };
      }
      turnPlayer.chips -= amount;
      turnPlayer.currentRoundBet += amount;
      turnPlayer.totalHandBet += amount;
      room.pot += amount;
      room.currentBet = turnPlayer.currentRoundBet;
      if (turnPlayer.chips === 0) {
        turnPlayer.status = PLAYER_STATUS.ALL_IN;
      }
      this.resetOtherActiveHasActed(room, turnPlayer.playerId);
    } else if (act === ACTIONS.CALL) {
      if (room.currentBet <= turnPlayer.currentRoundBet) {
        return {
          error: {
            code: "INVALID_ACTION",
            message: "Nessuna puntata da pareggiare, usa Parola",
          },
        };
      }
      const toPay = Math.min(
        room.currentBet - turnPlayer.currentRoundBet,
        turnPlayer.chips
      );
      turnPlayer.chips -= toPay;
      turnPlayer.currentRoundBet += toPay;
      turnPlayer.totalHandBet += toPay;
      room.pot += toPay;
      if (turnPlayer.chips === 0) {
        turnPlayer.status = PLAYER_STATUS.ALL_IN;
      }
    } else if (act === ACTIONS.RAISE) {
      if (room.currentBet === 0) {
        return {
          error: {
            code: "INVALID_ACTION",
            message: "Nessuna puntata aperta, usa Punta/Apri",
          },
        };
      }
      // `amount` rappresenta il nuovo totale di puntata nel giro (targetBet)
      if (!Number.isInteger(amount) || amount <= room.currentBet) {
        return {
          error: {
            code: "INVALID_AMOUNT",
            message: "Il rilancio deve superare la puntata corrente",
          },
        };
      }
      const toPay = amount - turnPlayer.currentRoundBet;
      if (toPay <= 0 || toPay > turnPlayer.chips) {
        return {
          error: {
            code: "INVALID_AMOUNT",
            message: "Fiches insufficienti per questo rilancio",
          },
        };
      }
      turnPlayer.chips -= toPay;
      turnPlayer.currentRoundBet += toPay;
      turnPlayer.totalHandBet += toPay;
      room.pot += toPay;
      room.currentBet = turnPlayer.currentRoundBet;
      if (turnPlayer.chips === 0) {
        turnPlayer.status = PLAYER_STATUS.ALL_IN;
      }
      this.resetOtherActiveHasActed(room, turnPlayer.playerId);
    } else if (act === ACTIONS.FOLD) {
      turnPlayer.status = PLAYER_STATUS.FOLDED;
    } else {
      return { error: { code: "UNKNOWN_ACTION", message: "Azione non riconosciuta" } };
    }

    turnPlayer.hasActedInRound = true;
    room.lastActionAt = Date.now();
    this.clearTurnGraceTimer(room);

    this.onPlayerActionBroadcast(room, {
      playerId: turnPlayer.playerId,
      action: act,
      amount:
        act === ACTIONS.BET || act === ACTIONS.RAISE || act === ACTIONS.CALL
          ? turnPlayer.currentRoundBet
          : 0,
    });

    this.advanceAfterBettingAction(room);
    return { room };
  }

  handleDrawCards(roomId, playerId, discardIndices = []) {
    const room = this.getRoom(roomId);
    if (!room) {
      return { error: { code: "ROOM_NOT_FOUND", message: "Stanza non trovata" } };
    }
    if (room.phase !== PHASES.DRAW) {
      return {
        error: {
          code: "INVALID_PHASE",
          message: "Non è la fase di cambio carte",
        },
      };
    }

    const turnPlayer = room.players[room.turnIndex];
    if (!turnPlayer || turnPlayer.playerId !== playerId) {
      return { error: { code: "NOT_YOUR_TURN", message: "Non è il tuo turno" } };
    }

    if (!Array.isArray(discardIndices)) {
      return {
        error: { code: "INVALID_DISCARD", message: "Lista scarti non valida" },
      };
    }

    if (discardIndices.length > MAX_DRAW_CARDS) {
      return {
        error: {
          code: "TOO_MANY_DISCARDS",
          message: `Puoi cambiare al massimo ${MAX_DRAW_CARDS} carte`,
        },
      };
    }

    const uniqueIndices = new Set();
    for (const idx of discardIndices) {
      if (!Number.isInteger(idx) || idx < 0 || idx >= HAND_SIZE) {
        return {
          error: { code: "INVALID_DISCARD", message: "Indice carta non valido" },
        };
      }
      if (uniqueIndices.has(idx)) {
        return {
          error: {
            code: "INVALID_DISCARD",
            message: "Indici duplicati nello scarto",
          },
        };
      }
      uniqueIndices.add(idx);
    }

    const count = uniqueIndices.size;
    if (count > 0) {
      const kept = [];
      for (let i = 0; i < turnPlayer.hand.length; i++) {
        if (uniqueIndices.has(i)) {
          room.discards.push(turnPlayer.hand[i]);
        } else {
          kept.push(turnPlayer.hand[i]);
        }
      }
      const newCards = drawCardsFromDeck(room.deck, room.discards, count);
      turnPlayer.hand = [...kept, ...newCards];
    }

    turnPlayer.hasDrawnInRound = true;
    room.lastActionAt = Date.now();
    this.clearTurnGraceTimer(room);

    this.onPrivateHand(room, turnPlayer, "HAND_UPDATED");
    this.onPlayerDrewBroadcast(room, {
      playerId: turnPlayer.playerId,
      count,
    });

    this.advanceAfterDrawAction(room);
    return { room, count };
  }

  advanceAfterBettingAction(room) {
    const remainingContenders = room.players.filter(
      (p) =>
        p.status === PLAYER_STATUS.ACTIVE || p.status === PLAYER_STATUS.ALL_IN
    );

    if (remainingContenders.length === 1) {
      // Un solo giocatore rimasto -> vince il pot senza mostrare le carte
      const soleWinner = remainingContenders[0];
      soleWinner.chips += room.pot;
      room.lastShowdown = {
        wonByFold: true,
        pot: room.pot,
        winners: [
          {
            playerId: soleWinner.playerId,
            nickname: soleWinner.nickname,
            amountWon: room.pot,
          },
        ],
        hands: [],
      };
      this.finalizeHandEnd(room);
      return;
    }

    const activePlayers = room.players.filter(
      (p) => p.status === PLAYER_STATUS.ACTIVE
    );

    const roundComplete = activePlayers.every(
      (p) => p.hasActedInRound && p.currentRoundBet === room.currentBet
    );

    if (roundComplete) {
      // Fine giro di puntate
      room.currentBet = 0;
      for (const p of room.players) {
        p.currentRoundBet = 0;
        p.hasActedInRound = false;
      }

      if (room.phase === PHASES.BETTING_1) {
        if (activePlayers.length >= 1) {
          room.phase = PHASES.DRAW;
          room.turnIndex = this.findNextActiveIndex(room, room.dealerIndex);
          this.checkAndStartGraceIfOffline(room);
        } else {
          this.resolveShowdown(room);
        }
      } else {
        this.resolveShowdown(room);
      }
      return;
    }

    // Prossimo giocatore ACTIVE nel giro
    room.turnIndex = this.findNextActiveIndex(room, room.turnIndex);
    this.checkAndStartGraceIfOffline(room);
  }

  advanceAfterDrawAction(room) {
    const pendingDraw = room.players.filter(
      (p) => p.status === PLAYER_STATUS.ACTIVE && !p.hasDrawnInRound
    );

    if (pendingDraw.length > 0) {
      room.turnIndex = this.findNextPendingDrawIndex(room, room.turnIndex);
      this.checkAndStartGraceIfOffline(room);
      return;
    }

    // Tutti gli ACTIVE hanno completato il cambio
    const activePlayers = room.players.filter(
      (p) => p.status === PLAYER_STATUS.ACTIVE
    );

    if (activePlayers.length >= 2) {
      room.phase = PHASES.BETTING_2;
      room.currentBet = 0;
      for (const p of room.players) {
        p.currentRoundBet = 0;
        p.hasActedInRound = false;
      }
      room.turnIndex = this.findNextActiveIndex(room, room.dealerIndex);
      this.checkAndStartGraceIfOffline(room);
    } else {
      this.resolveShowdown(room);
    }
  }

  advanceTurnOrPhaseAfterFoldOrSkip(room, player) {
    if (
      room.phase === PHASES.BETTING_1 ||
      room.phase === PHASES.BETTING_2
    ) {
      this.advanceAfterBettingAction(room);
    } else if (room.phase === PHASES.DRAW) {
      player.hasDrawnInRound = true;
      this.advanceAfterDrawAction(room);
    }
  }

  resolveShowdown(room) {
    this.clearTurnGraceTimer(room);
    room.phase = PHASES.SHOWDOWN;

    const contenders = room.players.filter(
      (p) =>
        p.status === PLAYER_STATUS.ACTIVE || p.status === PLAYER_STATUS.ALL_IN
    );

    const evaluationsByPlayerId = new Map();
    const revealedHands = [];

    for (const p of contenders) {
      const evaluation = evaluateHand(p.hand, room.currentLowestRank);
      evaluationsByPlayerId.set(p.playerId, evaluation);
      revealedHands.push({
        playerId: p.playerId,
        nickname: p.nickname,
        hand: p.hand,
        handName: evaluation.name,
        category: evaluation.category,
      });
    }

    const { payouts, pots } = resolvePots(
      room.players,
      evaluationsByPlayerId,
      room.dealerIndex
    );

    const winners = [];
    for (const [winnerId, amountWon] of payouts.entries()) {
      const p = room.players.find((pl) => pl.playerId === winnerId);
      if (p) {
        p.chips += amountWon;
        winners.push({
          playerId: p.playerId,
          nickname: p.nickname,
          amountWon,
          handName: evaluationsByPlayerId.get(winnerId)?.name || "",
        });
      }
    }

    room.lastShowdown = {
      wonByFold: false,
      pot: room.pot,
      pots,
      winners,
      hands: revealedHands,
    };

    this.onShowdown(room, room.lastShowdown);
    this.finalizeHandEnd(room);
  }

  finalizeHandEnd(room) {
    this.clearTurnGraceTimer(room);

    for (const p of room.players) {
      if (p.chips <= 0) {
        p.status = PLAYER_STATUS.ELIMINATED;
      }
    }

    const playersWithChips = room.players.filter((p) => p.chips > 0);
    const connectedWaiting = room.waitingPlayers.filter((p) => p.connected);

    if (playersWithChips.length + connectedWaiting.length < MIN_PLAYERS) {
      room.phase = PHASES.MATCH_FINISHED;
      const champion = playersWithChips[0] || null;
      this.onMatchFinished(room, champion);
      return;
    }

    room.phase = PHASES.HAND_END;
    // Se l'host attuale è offline o eliminato e ci sono altri connessi, assicurati che un connesso abbia hostId
    const currentHost = room.players.find((p) => p.playerId === room.hostId);
    if (!currentHost || !currentHost.connected) {
      this.reassignHostToConnected(room);
    }
  }

  // ============================================================================
  // TIMER DI GRAZIA (35s SOLO SE OFFLINE) & PULIZIA STANZE
  // ============================================================================

  checkAndStartGraceIfOffline(room) {
    const turnPlayer = room.players[room.turnIndex];
    if (turnPlayer && !turnPlayer.connected) {
      this.startTurnGraceTimer(room, turnPlayer);
    }
  }

  startTurnGraceTimer(room, player) {
    this.clearTurnGraceTimer(room);
    room.turnGraceDeadline = Date.now() + DISCONNECT_GRACE_MS;
    room.turnGraceTimer = setTimeout(() => {
      room.turnGraceTimer = null;
      room.turnGraceDeadline = null;
      this.executeOfflineTimeoutAction(room, player.playerId);
    }, DISCONNECT_GRACE_MS);
  }

  clearTurnGraceTimer(room) {
    if (room.turnGraceTimer) {
      clearTimeout(room.turnGraceTimer);
      room.turnGraceTimer = null;
    }
    room.turnGraceDeadline = null;
  }

  executeOfflineTimeoutAction(room, playerId) {
    if (!this.rooms.has(room.roomId)) return;
    const turnPlayer = room.players[room.turnIndex];
    if (!turnPlayer || turnPlayer.playerId !== playerId || turnPlayer.connected) {
      return;
    }

    if (
      room.phase === PHASES.BETTING_1 ||
      room.phase === PHASES.BETTING_2
    ) {
      const canCheck = turnPlayer.currentRoundBet === room.currentBet;
      this.handlePlayerAction(room.roomId, playerId, {
        action: canCheck ? ACTIONS.CHECK : ACTIONS.FOLD,
      });
      this.onRoomUpdated(room);
    } else if (room.phase === PHASES.DRAW) {
      this.handleDrawCards(room.roomId, playerId, []);
      this.onRoomUpdated(room);
    }
  }

  checkRoomAllOffline(room) {
    const anyConnected =
      room.players.some((p) => p.connected) ||
      room.waitingPlayers.some((p) => p.connected);

    if (anyConnected) {
      this.clearInactivityTimer(room);
      return;
    }

    if (!room.inactivityTimer) {
      room.inactivityTimer = setTimeout(() => {
        this.deleteRoom(room.roomId);
        this.onRoomClosed(room.roomId);
        this.onLobbyUpdated();
      }, ROOM_INACTIVE_TTL_MS);
    }
  }

  clearInactivityTimer(room) {
    if (room.inactivityTimer) {
      clearTimeout(room.inactivityTimer);
      room.inactivityTimer = null;
    }
  }

  deleteRoom(roomId) {
    const room = this.rooms.get(roomId);
    if (!room) return;
    this.clearTurnGraceTimer(room);
    this.clearInactivityTimer(room);
    this.rooms.delete(roomId);
  }

  // ============================================================================
  // HELPERS
  // ============================================================================

  sanitizeNickname(nickname) {
    if (typeof nickname !== "string") return "";
    return nickname.trim().slice(0, 20);
  }

  findFirstFreeSeat(room) {
    const taken = new Set(room.players.map((p) => p.seatIndex));
    for (let i = 0; i < MAX_PLAYERS; i++) {
      if (!taken.has(i)) return i;
    }
    return room.players.length;
  }

  resetOtherActiveHasActed(room, actorId) {
    for (const p of room.players) {
      if (p.playerId !== actorId && p.status === PLAYER_STATUS.ACTIVE) {
        p.hasActedInRound = false;
      }
    }
  }

  findNextIndexWithChips(room, startIndex) {
    const n = room.players.length;
    for (let offset = 1; offset <= n; offset++) {
      const idx = (startIndex + offset) % n;
      if (room.players[idx].chips > 0) return idx;
    }
    return 0;
  }

  findNextActiveIndex(room, startIndex) {
    const n = room.players.length;
    for (let offset = 1; offset <= n; offset++) {
      const idx = (startIndex + offset) % n;
      if (room.players[idx].status === PLAYER_STATUS.ACTIVE) return idx;
    }
    return startIndex;
  }

  findNextPendingDrawIndex(room, startIndex) {
    const n = room.players.length;
    for (let offset = 1; offset <= n; offset++) {
      const idx = (startIndex + offset) % n;
      const p = room.players[idx];
      if (p.status === PLAYER_STATUS.ACTIVE && !p.hasDrawnInRound) return idx;
    }
    return startIndex;
  }

  reassignHostToConnected(room) {
    const nextConnected = room.players.find(
      (p) => p.connected && p.playerId !== room.hostId
    );
    if (nextConnected) {
      room.hostId = nextConnected.playerId;
    }
  }

  serializePublicRoom(room) {
    const turnPlayer = room.players[room.turnIndex];
    return {
      roomId: room.roomId,
      hostId: room.hostId,
      phase: room.phase,
      ante: room.ante,
      minBet: room.minBet,
      startingChips: room.startingChips,
      pot: room.pot,
      currentBet: room.currentBet,
      dealerIndex: room.dealerIndex,
      turnIndex: room.turnIndex,
      turnPlayerId: turnPlayer ? turnPlayer.playerId : null,
      handNumber: room.handNumber,
      currentLowestRank: room.currentLowestRank,
      turnGraceDeadline: room.turnGraceDeadline,
      players: room.players.map((p) => ({
        playerId: p.playerId,
        nickname: p.nickname,
        seatIndex: p.seatIndex,
        chips: p.chips,
        currentRoundBet: p.currentRoundBet,
        totalHandBet: p.totalHandBet,
        status: p.status,
        connected: p.connected,
        hasActedInRound: p.hasActedInRound,
        hasDrawnInRound: p.hasDrawnInRound,
        handCount: p.hand.length,
      })),
      waitingPlayers: room.waitingPlayers.map((wp) => ({
        playerId: wp.playerId,
        nickname: wp.nickname,
        chips: wp.chips,
        status: wp.status,
        connected: wp.connected,
      })),
      lastShowdown: room.lastShowdown,
    };
  }

  serializePrivateState(room, player) {
    return {
      room: this.serializePublicRoom(room),
      playerId: player.playerId,
      hand: player.hand,
    };
  }
}

module.exports = {
  RoomManager,
};
