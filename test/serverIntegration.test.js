const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const WebSocket = require("ws");
const { createPokerServer } = require("../server");

function createTestClient(url) {
  const ws = new WebSocket(url);
  const queue = [];
  const waiters = [];

  ws.on("message", (raw) => {
    const msg = JSON.parse(raw.toString());
    if (waiters.length > 0) {
      const idx = waiters.findIndex((w) => w.predicate(msg));
      if (idx !== -1) {
        const [waiter] = waiters.splice(idx, 1);
        waiter.resolve(msg);
        return;
      }
    }
    queue.push(msg);
  });

  function waitFor(predicate, timeoutMs = 3000) {
    const qIdx = queue.findIndex(predicate);
    if (qIdx !== -1) {
      const [msg] = queue.splice(qIdx, 1);
      return Promise.resolve(msg);
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const wIdx = waiters.findIndex((w) => w.resolve === resolve);
        if (wIdx !== -1) waiters.splice(wIdx, 1);
        reject(new Error("Timeout in attesa del messaggio WebSocket"));
      }, timeoutMs);

      waiters.push({
        predicate,
        resolve: (msg) => {
          clearTimeout(timer);
          resolve(msg);
        },
      });
    });
  }

  function send(payload) {
    ws.send(JSON.stringify(payload));
  }

  async function ready() {
    if (ws.readyState !== WebSocket.OPEN) {
      await new Promise((res) => ws.once("open", res));
    }
    await waitFor((m) => m.type === "CONNECTED");
  }

  function close() {
    return new Promise((resolve) => {
      if (ws.readyState === WebSocket.CLOSED) return resolve();
      ws.once("close", resolve);
      ws.close();
    });
  }

  return { ws, ready, waitFor, send, close };
}

describe("Integrazione Server WebSocket Poker Italiano", () => {
  let srv;
  let baseUrl;
  let httpUrl;

  before(async () => {
    srv = createPokerServer({ heartbeatIntervalMs: 0 });
    await new Promise((resolve) => {
      srv.server.listen(0, "127.0.0.1", resolve);
    });
    const addr = srv.server.address();
    baseUrl = `ws://127.0.0.1:${addr.port}`;
    httpUrl = `http://127.0.0.1:${addr.port}`;
  });

  after(() => {
    srv.close();
  });

  it("Endpoint /health risponde 200 OK", async () => {
    const res = await fetch(`${httpUrl}/health`);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.status, "ok");
  });

  it("Flusso completo partita 2 giocatori + ingresso tardivo in coda + riconnessione", async () => {
    const c1 = createTestClient(baseUrl);
    const c2 = createTestClient(baseUrl);
    await Promise.all([c1.ready(), c2.ready()]);

    // 1. Crea stanza
    c1.send({ type: "CREATE_ROOM", nickname: "Marco", ante: 10, startingChips: 500 });
    const created = await c1.waitFor((m) => m.type === "ROOM_CREATED");
    const roomId = created.roomId;
    const p1Id = created.playerId;
    assert.equal(created.room.players.length, 1);

    // 2. Lista stanze visibile al client 2
    c2.send({ type: "GET_ROOMS" });
    const roomsList = await c2.waitFor((m) => m.type === "ROOMS_LIST");
    assert.ok(roomsList.rooms.some((r) => r.roomId === roomId));

    // 3. Ingresso giocatore 2
    c2.send({ type: "JOIN_ROOM", roomId, nickname: "Luca" });
    const joined = await c2.waitFor((m) => m.type === "JOINED_ROOM");
    const p2Id = joined.playerId;
    assert.equal(joined.waiting, false);

    // 4. Avvio partita (host = Marco)
    c1.send({ type: "START_GAME" });
    const [hand1, hand2, state1] = await Promise.all([
      c1.waitFor((m) => m.type === "DEAL_HAND"),
      c2.waitFor((m) => m.type === "DEAL_HAND"),
      c1.waitFor((m) => m.type === "ROOM_UPDATED" && m.room.phase === "BETTING_1"),
    ]);

    assert.equal(hand1.hand.length, 5);
    assert.equal(hand2.hand.length, 5);
    assert.equal(state1.room.currentLowestRank, 9); // 2 giocatori -> 9..A
    assert.equal(state1.room.pot, 20);
    // Verifica sicurezza: nessuna carta avversaria esposta in ROOM_UPDATED
    for (const p of state1.room.players) {
      assert.equal(p.hand, undefined);
      assert.equal(p.handCount, 5);
    }

    // 5. Ingresso tardivo giocatore 3 -> va in coda waitingPlayers
    const c3 = createTestClient(baseUrl);
    await c3.ready();
    c3.send({ type: "JOIN_ROOM", roomId, nickname: "Giulia" });
    const joined3 = await c3.waitFor((m) => m.type === "JOINED_ROOM");
    assert.equal(joined3.waiting, true);

    // 6. BETTING_1: Turno a sinistra del dealer (seat 1 = Luca) -> BET 20, Marco -> CALL
    c2.send({ type: "PLAYER_ACTION", action: "BET", amount: 20 });
    await c1.waitFor(
      (m) => m.type === "ROOM_UPDATED" && m.room.turnPlayerId === p1Id
    );
    c1.send({ type: "PLAYER_ACTION", action: "CALL" });
    const drawPhase = await c2.waitFor(
      (m) => m.type === "ROOM_UPDATED" && m.room.phase === "DRAW"
    );
    assert.equal(drawPhase.room.pot, 60);

    // 7. DRAW: rifiuto di 5 carte, poi cambio valido di 2 carte per Luca e 0 per Marco
    c2.send({ type: "DRAW_CARDS", discardIndices: [0, 1, 2, 3, 4] });
    const err5 = await c2.waitFor((m) => m.type === "ERROR");
    assert.equal(err5.code, "TOO_MANY_DISCARDS");

    c2.send({ type: "DRAW_CARDS", discardIndices: [0, 1] });
    const [updatedHand2, drewBroadcast] = await Promise.all([
      c2.waitFor((m) => m.type === "HAND_UPDATED"),
      c1.waitFor((m) => m.type === "PLAYER_DREW"),
    ]);
    assert.equal(updatedHand2.hand.length, 5);
    assert.equal(drewBroadcast.count, 2);

    // Test riconnessione di Marco durante il suo turno in DRAW
    await c1.close();
    const c1Reconn = createTestClient(baseUrl);
    await c1Reconn.ready();
    c1Reconn.send({ type: "JOIN_ROOM", roomId, playerId: p1Id });
    const reconnMsg = await c1Reconn.waitFor((m) => m.type === "RECONNECTED");
    assert.equal(reconnMsg.hand.length, 5);

    c1Reconn.send({ type: "DRAW_CARDS", discardIndices: [] });
    await c2.waitFor(
      (m) => m.type === "ROOM_UPDATED" && m.room.phase === "BETTING_2"
    );

    // 8. BETTING_2: entrambi CHECK -> SHOWDOWN -> HAND_END
    c2.send({ type: "PLAYER_ACTION", action: "CHECK" });
    await c1Reconn.waitFor(
      (m) => m.type === "ROOM_UPDATED" && m.room.turnPlayerId === p1Id
    );
    c1Reconn.send({ type: "PLAYER_ACTION", action: "CHECK" });

    const [showdown, handEnd] = await Promise.all([
      c1Reconn.waitFor((m) => m.type === "SHOWDOWN_RESULT"),
      c2.waitFor((m) => m.type === "ROOM_UPDATED" && m.room.phase === "HAND_END"),
    ]);
    assert.equal(showdown.hands.length, 2);
    assert.equal(showdown.pot, 60);
    assert.equal(handEnd.room.phase, "HAND_END");

    // 9. NEXT_HAND: Giulia entra dalla coda di attesa, stripped deck diventa 8..A (3 giocatori)!
    c1Reconn.send({ type: "NEXT_HAND" });
    const [hand3, nextState] = await Promise.all([
      c3.waitFor((m) => m.type === "DEAL_HAND"),
      c3.waitFor((m) => m.type === "ROOM_UPDATED" && m.room.handNumber === 2),
    ]);
    assert.equal(hand3.hand.length, 5);
    assert.equal(nextState.room.players.length, 3);
    assert.equal(nextState.room.currentLowestRank, 8);

    await Promise.all([c1Reconn.close(), c2.close(), c3.close()]);
  });
});
