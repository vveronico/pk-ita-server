# Poker all'Italiana — Server WebSocket (Node.js)

Server autorevole per il gioco del Poker all'Italiana (5-Card Draw con mazzo ridotto), pronto per il deploy su Render (`pk-ita-server`).

## Struttura file

- `server.js` — Server HTTP (`/health`) + WebSocket (`ws`), heartbeat ogni 25s.
- `package.json` — Dipendenze (`ws`) e script `start` / `test`.
- `src/constants.js` — Costanti di gioco, fasi, semi e timer.
- `src/deck.js` — Generazione mazzo ridotto (`11 - giocatori`), shuffle `crypto.randomInt`, pescata con rimescolamento scarti.
- `src/handEvaluator.js` — Valutatore punti italiano (`Colore > Full`, `Scala Reale Massima > Media > Minima > Massima`, Scala Minima adattiva, spareggio semi `Cuori > Quadri > Fiori > Picche`).
- `src/potManager.js` — Calcolo piatto e side-pot multipli in caso di All-In.
- `src/roomManager.js` — Gestione stanze in RAM, coda di attesa (`waitingPlayers`), macchina a stati, riconnessione con `playerId`, timer di grazia 35s solo se offline.
- `test/` — Suite di test automatici (`node --test`).

## Avvio e test in locale

```bash
npm install
npm test
npm start
```

## Deploy su Render (`pk-ita-server`)

Il contenuto di questa cartella `server/` (escluso `node_modules/` e i file `.txt` di specifica se non necessari) va caricato sul repository GitHub `vveronico/pk-ita-server` (branch `main`).

- **Build Command**: `npm install`
- **Start Command**: `npm start`
- **Health Check Path**: `/health`
- **URL WebSocket per Android**: `wss://pk-ita-server.onrender.com`

## Protocollo Messaggi WebSocket (JSON)

### Client -> Server
- `PING` -> risponde `PONG`
- `GET_ROOMS` -> risponde `ROOMS_LIST`
- `CREATE_ROOM`: `{ type: "CREATE_ROOM", nickname, ante?, startingChips? }`
- `JOIN_ROOM`: `{ type: "JOIN_ROOM", roomId, nickname?, playerId? }`
- `LEAVE_ROOM`: `{ type: "LEAVE_ROOM" }`
- `START_GAME`: `{ type: "START_GAME" }` (solo host in `WAITING`, min 2 giocatori)
- `NEXT_HAND`: `{ type: "NEXT_HAND" }` (solo host in `HAND_END`)
- `PLAYER_ACTION`: `{ type: "PLAYER_ACTION", action: "CHECK"|"BET"|"CALL"|"RAISE"|"FOLD", amount? }`
- `DRAW_CARDS`: `{ type: "DRAW_CARDS", discardIndices: number[] }` (max 4 indici in `0..4`)

### Server -> Client
- `CONNECTED`, `PONG`, `ROOMS_LIST`, `ROOM_CREATED`, `JOINED_ROOM`, `RECONNECTED`, `LEFT_ROOM`, `ERROR`
- `DEAL_HAND` / `HAND_UPDATED` (privati, contengono `hand`)
- `ROOM_UPDATED` (broadcast pubblico, senza le carte dei giocatori)
- `PLAYER_ACTION_APPLIED`, `PLAYER_DREW` (`{ playerId, count }`)
- `PLAYER_DISCONNECTED`, `PLAYER_RECONNECTED`
- `SHOWDOWN_RESULT`, `MATCH_FINISHED`
