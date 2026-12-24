const http = require("http");
const { WebSocketServer, WebSocket } = require("ws");
const { HEARTBEAT_INTERVAL_MS } = require("./src/constants");
const { RoomManager } = require("./src/roomManager");

function sendJson(ws, payload) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

function sendError(ws, code, message) {
  sendJson(ws, { type: "ERROR", code, message });
}

function createPokerServer(options = {}) {
  const heartbeatMs =
    options.heartbeatIntervalMs !== undefined
      ? options.heartbeatIntervalMs
      : HEARTBEAT_INTERVAL_MS;

  let roomManager;

  function broadcastToRoom(room, payload, excludePlayerId = null) {
    if (!room) return;
    const allTargets = [...room.players, ...room.waitingPlayers];
    for (const p of allTargets) {
      if (excludePlayerId && p.playerId === excludePlayerId) continue;
      if (p.connected && p.ws) {
        sendJson(p.ws, payload);
      }
    }
  }

  function broadcastToLobby(wss) {
    const rooms = roomManager.getPublicRoomsList();
    for (const client of wss.clients) {
      if (!client.roomId && client.readyState === WebSocket.OPEN) {
        sendJson(client, { type: "ROOMS_LIST", rooms });
      }
    }
  }

  const server = http.createServer((req, res) => {
    if (req.url === "/health") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          status: "ok",
          rooms: roomManager ? roomManager.rooms.size : 0,
        })
      );
      return;
    }
    res.writeHead(200, { "Content-Type": "text/plain" });
    res.end("Poker Italiano WebSocket Server is running");
  });

  const wss = new WebSocketServer({ server });

  roomManager = new RoomManager({
    onRoomUpdated: (room) => {
      broadcastToRoom(room, {
        type: "ROOM_UPDATED",
        room: roomManager.serializePublicRoom(room),
      });
    },
    onPrivateHand: (room, player, eventType) => {
      if (player.connected && player.ws) {
        sendJson(player.ws, {
          type: eventType,
          roomId: room.roomId,
          hand: player.hand,
        });
      }
    },
    onShowdown: (room, showdownData) => {
      broadcastToRoom(room, {
        type: "SHOWDOWN_RESULT",
        roomId: room.roomId,
        ...showdownData,
      });
    },
    onPlayerActionBroadcast: (room, actionInfo) => {
      broadcastToRoom(room, {
        type: "PLAYER_ACTION_APPLIED",
        roomId: room.roomId,
        ...actionInfo,
      });
    },
    onPlayerDrewBroadcast: (room, drawInfo) => {
      broadcastToRoom(room, {
        type: "PLAYER_DREW",
        roomId: room.roomId,
        ...drawInfo,
      });
    },
    onMatchFinished: (room, winner) => {
      broadcastToRoom(room, {
        type: "MATCH_FINISHED",
        roomId: room.roomId,
        winner: winner
          ? {
              playerId: winner.playerId,
              nickname: winner.nickname,
              chips: winner.chips,
            }
          : null,
      });
    },
    onLobbyUpdated: () => {
      broadcastToLobby(wss);
    },
    onRoomClosed: () => {},
  });

  wss.on("connection", (ws) => {
    ws.isAlive = true;
    ws.roomId = null;
    ws.playerId = null;

    ws.on("pong", () => {
      ws.isAlive = true;
    });

    sendJson(ws, {
      type: "CONNECTED",
      message: "Server pronto",
      rooms: roomManager.getPublicRoomsList(),
    });

    ws.on("message", (raw) => {
      let msg;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        sendError(ws, "INVALID_JSON", "Formato messaggio JSON non valido");
        return;
      }

      if (!msg || typeof msg.type !== "string") {
        sendError(ws, "MISSING_TYPE", "Campo type mancante");
        return;
      }

      switch (msg.type) {
        case "PING": {
          sendJson(ws, { type: "PONG", timestamp: Date.now() });
          break;
        }

        case "GET_ROOMS": {
          sendJson(ws, {
            type: "ROOMS_LIST",
            rooms: roomManager.getPublicRoomsList(),
          });
          break;
        }

        case "CREATE_ROOM": {
          const result = roomManager.createRoom({
            nickname: msg.nickname,
            ante: msg.ante,
            startingChips: msg.startingChips,
            ws,
          });
          if (result.error) {
            sendError(ws, result.error.code, result.error.message);
            return;
          }
          ws.roomId = result.room.roomId;
          ws.playerId = result.player.playerId;

          sendJson(ws, {
            type: "ROOM_CREATED",
            roomId: result.room.roomId,
            playerId: result.player.playerId,
            room: roomManager.serializePublicRoom(result.room),
          });
          break;
        }

        case "JOIN_ROOM": {
          const result = roomManager.joinRoom({
            roomId: msg.roomId,
            nickname: msg.nickname,
            playerId: msg.playerId || null,
            ws,
          });
          if (result.error) {
            sendError(ws, result.error.code, result.error.message);
            return;
          }

          ws.roomId = result.room.roomId;
          ws.playerId = result.player.playerId;

          if (
            result.mode === "RECONNECTED" ||
            result.mode === "RECONNECTED_WAITING"
          ) {
            sendJson(ws, {
              type: "RECONNECTED",
              roomId: result.room.roomId,
              playerId: result.player.playerId,
              hand: result.player.hand || [],
              room: roomManager.serializePublicRoom(result.room),
            });
            broadcastToRoom(
              result.room,
              {
                type: "PLAYER_RECONNECTED",
                playerId: result.player.playerId,
                nickname: result.player.nickname,
              },
              result.player.playerId
            );
            broadcastToRoom(result.room, {
              type: "ROOM_UPDATED",
              room: roomManager.serializePublicRoom(result.room),
            });
          } else {
            sendJson(ws, {
              type: "JOINED_ROOM",
              roomId: result.room.roomId,
              playerId: result.player.playerId,
              waiting: result.mode === "JOINED_WAITING",
              room: roomManager.serializePublicRoom(result.room),
            });
            broadcastToRoom(result.room, {
              type: "ROOM_UPDATED",
              room: roomManager.serializePublicRoom(result.room),
            });
          }
          break;
        }

        case "LEAVE_ROOM": {
          const targetRoomId = msg.roomId || ws.roomId;
          const targetPlayerId = msg.playerId || ws.playerId;
          const res = roomManager.leaveRoom(targetRoomId, targetPlayerId);
          ws.roomId = null;
          ws.playerId = null;
          sendJson(ws, { type: "LEFT_ROOM", roomId: targetRoomId });
          if (res && res.room) {
            broadcastToRoom(res.room, {
              type: "ROOM_UPDATED",
              room: roomManager.serializePublicRoom(res.room),
            });
          }
          break;
        }

        case "START_GAME": {
          const targetRoomId = msg.roomId || ws.roomId;
          const targetPlayerId = msg.playerId || ws.playerId;
          const result = roomManager.startGame(targetRoomId, targetPlayerId);
          if (result.error) {
            sendError(ws, result.error.code, result.error.message);
            return;
          }
          broadcastToRoom(result.room, {
            type: "ROOM_UPDATED",
            room: roomManager.serializePublicRoom(result.room),
          });
          break;
        }

        case "NEXT_HAND": {
          const targetRoomId = msg.roomId || ws.roomId;
          const targetPlayerId = msg.playerId || ws.playerId;
          const result = roomManager.nextHand(targetRoomId, targetPlayerId);
          if (result.error) {
            sendError(ws, result.error.code, result.error.message);
            return;
          }
          broadcastToRoom(result.room, {
            type: "ROOM_UPDATED",
            room: roomManager.serializePublicRoom(result.room),
          });
          break;
        }

        case "PLAYER_ACTION": {
          const targetRoomId = msg.roomId || ws.roomId;
          const targetPlayerId = msg.playerId || ws.playerId;
          const result = roomManager.handlePlayerAction(
            targetRoomId,
            targetPlayerId,
            {
              action: msg.action,
              amount: msg.amount,
            }
          );
          if (result.error) {
            sendError(ws, result.error.code, result.error.message);
            return;
          }
          broadcastToRoom(result.room, {
            type: "ROOM_UPDATED",
            room: roomManager.serializePublicRoom(result.room),
          });
          break;
        }

        case "DRAW_CARDS": {
          const targetRoomId = msg.roomId || ws.roomId;
          const targetPlayerId = msg.playerId || ws.playerId;
          const result = roomManager.handleDrawCards(
            targetRoomId,
            targetPlayerId,
            msg.discardIndices || []
          );
          if (result.error) {
            sendError(ws, result.error.code, result.error.message);
            return;
          }
          broadcastToRoom(result.room, {
            type: "ROOM_UPDATED",
            room: roomManager.serializePublicRoom(result.room),
          });
          break;
        }

        default:
          sendError(ws, "UNKNOWN_MESSAGE", `Tipo messaggio non supportato: ${msg.type}`);
      }
    });

    ws.on("close", () => {
      const res = roomManager.handleDisconnect(ws);
      if (res && res.room) {
        if (!res.removedFromLobby && !res.wasWaiting && res.player) {
          broadcastToRoom(res.room, {
            type: "PLAYER_DISCONNECTED",
            playerId: res.player.playerId,
            nickname: res.player.nickname,
          });
        }
        broadcastToRoom(res.room, {
          type: "ROOM_UPDATED",
          room: roomManager.serializePublicRoom(res.room),
        });
      }
    });
  });

  let heartbeatTimer = null;
  if (heartbeatMs > 0) {
    heartbeatTimer = setInterval(() => {
      wss.clients.forEach((ws) => {
        if (!ws.isAlive) return ws.terminate();
        ws.isAlive = false;
        ws.ping();
      });
    }, heartbeatMs);
  }

  function close() {
    if (heartbeatTimer) clearInterval(heartbeatTimer);
    for (const room of roomManager.rooms.values()) {
      roomManager.clearTurnGraceTimer(room);
      roomManager.clearInactivityTimer(room);
    }
    wss.close();
    server.close();
  }

  wss.on("close", () => {
    if (heartbeatTimer) clearInterval(heartbeatTimer);
  });

  return { server, wss, roomManager, close };
}

if (require.main === module) {
  const PORT = process.env.PORT || 3000;
  const { server } = createPokerServer();
  server.listen(PORT, () => {
    console.log(`Server Poker Italiano in ascolto sulla porta ${PORT}`);
  });
}

module.exports = { createPokerServer };
