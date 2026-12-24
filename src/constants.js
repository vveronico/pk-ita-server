/**
 * Costanti di gioco e configurazione del server Poker all'Italiana.
 */

const SUITS = ["H", "D", "C", "S"];

// Ordine decrescente dei semi ("Come Quando Fuori Piove"):
// Cuori (H) > Quadri (D) > Fiori (C) > Picche (S)
const SUIT_POWER = {
  H: 4,
  D: 3,
  C: 2,
  S: 1,
};

const SUIT_NAMES_IT = {
  H: "Cuori",
  D: "Quadri",
  C: "Fiori",
  S: "Picche",
};

const PHASES = {
  WAITING: "WAITING",
  BETTING_1: "BETTING_1",
  DRAW: "DRAW",
  BETTING_2: "BETTING_2",
  SHOWDOWN: "SHOWDOWN",
  HAND_END: "HAND_END",
  MATCH_FINISHED: "MATCH_FINISHED",
};

const PLAYER_STATUS = {
  ACTIVE: "ACTIVE",
  FOLDED: "FOLDED",
  ALL_IN: "ALL_IN",
  ELIMINATED: "ELIMINATED",
  WAITING_NEXT_HAND: "WAITING_NEXT_HAND",
};

const ACTIONS = {
  CHECK: "CHECK",
  BET: "BET",
  CALL: "CALL",
  RAISE: "RAISE",
  FOLD: "FOLD",
};

const MIN_PLAYERS = 2;
const MAX_PLAYERS = 4;
const HAND_SIZE = 5;
const MAX_DRAW_CARDS = 4;

const DEFAULT_ANTE = 10;
const DEFAULT_STARTING_CHIPS = 1000;

const HEARTBEAT_INTERVAL_MS = 25000;
const DISCONNECT_GRACE_MS = 35000;
const ROOM_INACTIVE_TTL_MS = 5 * 60 * 1000;

const ROOM_CODE_LENGTH = 4;
const ROOM_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

module.exports = {
  SUITS,
  SUIT_POWER,
  SUIT_NAMES_IT,
  PHASES,
  PLAYER_STATUS,
  ACTIONS,
  MIN_PLAYERS,
  MAX_PLAYERS,
  HAND_SIZE,
  MAX_DRAW_CARDS,
  DEFAULT_ANTE,
  DEFAULT_STARTING_CHIPS,
  HEARTBEAT_INTERVAL_MS,
  DISCONNECT_GRACE_MS,
  ROOM_INACTIVE_TTL_MS,
  ROOM_CODE_LENGTH,
  ROOM_CODE_ALPHABET,
};
