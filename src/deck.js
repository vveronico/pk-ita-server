const crypto = require("crypto");
const { SUITS } = require("./constants");

/**
 * Calcola il rango minimo del mazzo ridotto (stripped deck) in base al numero di giocatori attivi.
 * Formula: 11 - activePlayersCount (4 -> 7, 3 -> 8, 2 -> 9).
 */
function getLowestRank(activePlayersCount) {
  const clamped = Math.max(2, Math.min(4, activePlayersCount));
  return 11 - clamped;
}

/**
 * Crea un mazzo ridotto ordinato per il numero di giocatori attivi.
 * Ogni carta ha { suit: "H"|"D"|"C"|"S", rank: lowestRank..14 }.
 */
function createStrippedDeck(activePlayersCount) {
  const lowestRank = getLowestRank(activePlayersCount);
  const deck = [];
  for (const suit of SUITS) {
    for (let rank = lowestRank; rank <= 14; rank++) {
      deck.push({ suit, rank });
    }
  }
  return deck;
}

/**
 * Mescola un array in place usando Fisher-Yates con crypto.randomInt.
 */
function shuffleDeck(deck) {
  for (let i = deck.length - 1; i > 0; i--) {
    const j = crypto.randomInt(0, i + 1);
    const tmp = deck[i];
    deck[i] = deck[j];
    deck[j] = tmp;
  }
  return deck;
}

/**
 * Pesca `count` carte dal mazzo. Se il mazzo si svuota, rimescola `discards`
 * e li reinserisce nel mazzo.
 */
function drawCardsFromDeck(deck, discards, count) {
  const drawn = [];
  for (let i = 0; i < count; i++) {
    if (deck.length === 0) {
      if (discards.length === 0) {
        throw new Error("Mazzo e scarti esauriti");
      }
      deck.push(...discards.splice(0, discards.length));
      shuffleDeck(deck);
    }
    drawn.push(deck.pop());
  }
  return drawn;
}

module.exports = {
  getLowestRank,
  createStrippedDeck,
  shuffleDeck,
  drawCardsFromDeck,
};
