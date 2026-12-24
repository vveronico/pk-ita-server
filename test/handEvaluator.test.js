const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const {
  HAND_CATEGORIES,
  evaluateHand,
  compareEvaluatedHands,
  findWinners,
} = require("../src/handEvaluator");

function c(rank, suit) {
  return { rank, suit };
}

describe("Valutatore Poker all'Italiana", () => {
  it("Colore batte Full", () => {
    const flush = evaluateHand(
      [c(7, "H"), c(9, "H"), c(10, "H"), c(12, "H"), c(14, "H")],
      7
    );
    const fullHouse = evaluateHand(
      [c(14, "S"), c(14, "C"), c(14, "D"), c(13, "S"), c(13, "H")],
      7
    );
    assert.equal(flush.category, HAND_CATEGORIES.FLUSH);
    assert.equal(fullHouse.category, HAND_CATEGORIES.FULL_HOUSE);
    assert.ok(compareEvaluatedHands(flush, fullHouse) > 0);
  });

  it("Scala Reale: Massima > Media > Minima > Massima", () => {
    const massima = evaluateHand(
      [c(10, "S"), c(11, "S"), c(12, "S"), c(13, "S"), c(14, "S")],
      7
    );
    const media = evaluateHand(
      [c(8, "H"), c(9, "H"), c(10, "H"), c(11, "H"), c(12, "H")],
      7
    );
    const minima = evaluateHand(
      [c(14, "C"), c(7, "C"), c(8, "C"), c(9, "C"), c(10, "C")],
      7
    );

    assert.equal(massima.straightTier, 3);
    assert.equal(media.straightTier, 2);
    assert.equal(minima.straightTier, 1);

    assert.ok(compareEvaluatedHands(massima, media) > 0);
    assert.ok(compareEvaluatedHands(media, minima) > 0);
    // Regola speciale: Minima batte Massima!
    assert.ok(compareEvaluatedHands(minima, massima) > 0);
  });

  it("Scala Minima adattiva per mazzo ridotto (4, 3, 2 giocatori)", () => {
    // 4 giocatori: lowestRank = 7 -> A-7-8-9-10
    const wheel4 = evaluateHand(
      [c(14, "H"), c(7, "D"), c(8, "C"), c(9, "S"), c(10, "H")],
      7
    );
    assert.equal(wheel4.category, HAND_CATEGORIES.STRAIGHT);
    assert.equal(wheel4.straightTier, 1);

    // 3 giocatori: lowestRank = 8 -> A-8-9-10-J
    const wheel3 = evaluateHand(
      [c(14, "H"), c(8, "D"), c(9, "C"), c(10, "S"), c(11, "H")],
      8
    );
    assert.equal(wheel3.category, HAND_CATEGORIES.STRAIGHT);
    assert.equal(wheel3.straightTier, 1);

    // 2 giocatori: lowestRank = 9 -> A-9-10-J-Q
    const wheel2 = evaluateHand(
      [c(14, "H"), c(9, "D"), c(10, "C"), c(11, "S"), c(12, "H")],
      9
    );
    assert.equal(wheel2.category, HAND_CATEGORIES.STRAIGHT);
    assert.equal(wheel2.straightTier, 1);
  });

  it("Spareggio semi: Cuori > Quadri > Fiori > Picche", () => {
    const flushHearts = evaluateHand(
      [c(7, "H"), c(9, "H"), c(10, "H"), c(12, "H"), c(14, "H")],
      7
    );
    const flushDiamonds = evaluateHand(
      [c(7, "D"), c(9, "D"), c(10, "D"), c(12, "D"), c(14, "D")],
      7
    );
    const flushClubs = evaluateHand(
      [c(7, "C"), c(9, "C"), c(10, "C"), c(12, "C"), c(14, "C")],
      7
    );
    const flushSpades = evaluateHand(
      [c(7, "S"), c(9, "S"), c(10, "S"), c(12, "S"), c(14, "S")],
      7
    );

    assert.ok(compareEvaluatedHands(flushHearts, flushDiamonds) > 0);
    assert.ok(compareEvaluatedHands(flushDiamonds, flushClubs) > 0);
    assert.ok(compareEvaluatedHands(flushClubs, flushSpades) > 0);
  });

  it("Doppia Coppia: spareggio totale deciso dal seme del kicker", () => {
    const dpHeartsKicker = evaluateHand(
      [c(14, "S"), c(14, "C"), c(10, "S"), c(10, "D"), c(9, "H")],
      7
    );
    const dpSpadesKicker = evaluateHand(
      [c(14, "H"), c(14, "D"), c(10, "H"), c(10, "C"), c(9, "S")],
      7
    );
    assert.ok(compareEvaluatedHands(dpHeartsKicker, dpSpadesKicker) > 0);
  });

  it("findWinners gestisce ciclo a 3 di Scala Reale (split pot)", () => {
    const massima = evaluateHand(
      [c(10, "S"), c(11, "S"), c(12, "S"), c(13, "S"), c(14, "S")],
      7
    );
    const media = evaluateHand(
      [c(8, "H"), c(9, "H"), c(10, "H"), c(11, "H"), c(12, "H")],
      7
    );
    const minima = evaluateHand(
      [c(14, "C"), c(7, "C"), c(8, "C"), c(9, "C"), c(10, "C")],
      7
    );

    const winners = findWinners([
      { playerId: "p1", evaluation: massima },
      { playerId: "p2", evaluation: media },
      { playerId: "p3", evaluation: minima },
    ]);
    assert.equal(winners.length, 3);
  });
});
