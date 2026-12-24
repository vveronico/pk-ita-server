const { PLAYER_STATUS } = require("./constants");
const { findWinners } = require("./handEvaluator");

/**
 * Calcola la distribuzione del piatto (inclusi eventuali side-pot da All-In)
 * tra tutti i giocatori che hanno contribuito alla mano.
 *
 * @param {Array<object>} players - Giocatori della mano (ordinati per seatIndex)
 * @param {Map<string, object>} evaluationsByPlayerId - Valutazione mano per i giocatori non FOLDED
 * @param {number} dealerIndex - Indice del mazziere per assegnare l'eventuale chip dispari
 * @returns {{ payouts: Map<string, number>, pots: Array<{amount: number, winnerIds: string[]}> }}
 */
function resolvePots(players, evaluationsByPlayerId, dealerIndex) {
  const payouts = new Map();
  const pots = [];

  const contributors = players.filter((p) => p.totalHandBet > 0);
  if (contributors.length === 0) {
    return { payouts, pots };
  }

  const levels = Array.from(
    new Set(contributors.map((p) => p.totalHandBet))
  ).sort((a, b) => a - b);

  let prevLevel = 0;
  for (const level of levels) {
    const slice = level - prevLevel;
    if (slice <= 0) continue;

    let potAmount = 0;
    const eligible = [];

    for (const p of contributors) {
      if (p.totalHandBet >= level) {
        potAmount += slice;
        if (
          p.status !== PLAYER_STATUS.FOLDED &&
          evaluationsByPlayerId.has(p.playerId)
        ) {
          eligible.push({
            player: p,
            playerId: p.playerId,
            evaluation: evaluationsByPlayerId.get(p.playerId),
          });
        }
      }
    }

    if (potAmount > 0 && eligible.length > 0) {
      const winners = findWinners(eligible);
      const winnerIds = winners.map((w) => w.playerId);

      // Ordina i vincitori in senso orario a partire dalla sinistra del dealer per l'eventuale resto
      const n = players.length;
      const orderedWinners = [...winners].sort((a, b) => {
        const idxA = players.findIndex((p) => p.playerId === a.playerId);
        const idxB = players.findIndex((p) => p.playerId === b.playerId);
        const distA = (idxA - dealerIndex - 1 + n) % n;
        const distB = (idxB - dealerIndex - 1 + n) % n;
        return distA - distB;
      });

      const baseShare = Math.floor(potAmount / orderedWinners.length);
      let remainder = potAmount % orderedWinners.length;

      for (const w of orderedWinners) {
        const extra = remainder > 0 ? 1 : 0;
        if (remainder > 0) remainder--;
        const winAmount = baseShare + extra;
        payouts.set(w.playerId, (payouts.get(w.playerId) || 0) + winAmount);
      }

      pots.push({ amount: potAmount, winnerIds });
    }

    prevLevel = level;
  }

  return { payouts, pots };
}

module.exports = {
  resolvePots,
};
