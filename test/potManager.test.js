const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { PLAYER_STATUS } = require("../src/constants");
const { evaluateHand } = require("../src/handEvaluator");
const { resolvePots } = require("../src/potManager");

function c(rank, suit) {
  return { rank, suit };
}

describe("Gestione Side-Pot", () => {
  it("Calcola correttamente main pot e side pot con due livelli di all-in", () => {
    const p1 = {
      playerId: "p1",
      seatIndex: 0,
      status: PLAYER_STATUS.ALL_IN,
      totalHandBet: 100,
    };
    const p2 = {
      playerId: "p2",
      seatIndex: 1,
      status: PLAYER_STATUS.ALL_IN,
      totalHandBet: 300,
    };
    const p3 = {
      playerId: "p3",
      seatIndex: 2,
      status: PLAYER_STATUS.ACTIVE,
      totalHandBet: 300,
    };

    const evals = new Map();
    // p1 ha Poker di Assi (vince il main pot da 300)
    evals.set(
      "p1",
      evaluateHand([c(14, "H"), c(14, "D"), c(14, "C"), c(14, "S"), c(7, "H")], 7)
    );
    // p2 ha Colore (batte p3 e vince il side pot da 400)
    evals.set(
      "p2",
      evaluateHand([c(7, "D"), c(9, "D"), c(10, "D"), c(12, "D"), c(13, "D")], 7)
    );
    // p3 ha Tris di Re
    evals.set(
      "p3",
      evaluateHand([c(13, "H"), c(13, "C"), c(13, "S"), c(8, "H"), c(9, "C")], 7)
    );

    const { payouts, pots } = resolvePots([p1, p2, p3], evals, 0);
    assert.equal(pots.length, 2);
    assert.equal(payouts.get("p1"), 300);
    assert.equal(payouts.get("p2"), 400);
    assert.equal(payouts.get("p3") || 0, 0);
  });
});
