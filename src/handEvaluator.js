const { SUIT_POWER, SUIT_NAMES_IT } = require("./constants");

const HAND_CATEGORIES = {
  HIGH_CARD: 1,
  ONE_PAIR: 2,
  TWO_PAIR: 3,
  THREE_OF_A_KIND: 4,
  STRAIGHT: 5,
  FULL_HOUSE: 6,
  FLUSH: 7,
  FOUR_OF_A_KIND: 8,
  STRAIGHT_FLUSH: 9,
};

const CATEGORY_NAMES_IT = {
  1: "Carta più alta",
  2: "Coppia",
  3: "Doppia Coppia",
  4: "Tris",
  5: "Scala",
  6: "Full",
  7: "Colore",
  8: "Poker",
  9: "Scala Reale",
};

function compareArraysLex(a, b) {
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return 0;
}

/**
 * Valuta una mano di 5 carte secondo le regole del Poker all'Italiana.
 * @param {Array<{suit: string, rank: number}>} cards
 * @param {number} lowestRank - Carta più bassa dello stripped deck (7, 8 o 9)
 */
function evaluateHand(cards, lowestRank = 7) {
  if (!Array.isArray(cards) || cards.length !== 5) {
    throw new Error("La mano deve contenere esattamente 5 carte");
  }

  const sortedDesc = [...cards].sort((a, b) => {
    if (b.rank !== a.rank) return b.rank - a.rank;
    return SUIT_POWER[b.suit] - SUIT_POWER[a.suit];
  });

  const sortedAsc = [...sortedDesc].reverse();
  const ranksAsc = sortedAsc.map((c) => c.rank);
  const ranksDesc = sortedDesc.map((c) => c.rank);

  const isFlush = cards.every((c) => c.suit === cards[0].suit);
  const flushSuit = cards[0].suit;
  const flushSuitPower = SUIT_POWER[flushSuit];

  // Raggruppamento per rango
  const countByRank = new Map();
  for (const c of sortedDesc) {
    if (!countByRank.has(c.rank)) {
      countByRank.set(c.rank, []);
    }
    countByRank.get(c.rank).push(c);
  }

  // Ordina i gruppi per frequenza decrescente, poi per rango decrescente
  const groups = Array.from(countByRank.entries())
    .map(([rank, groupCards]) => ({
      rank,
      count: groupCards.length,
      cards: groupCards,
    }))
    .sort((a, b) => {
      if (b.count !== a.count) return b.count - a.count;
      return b.rank - a.rank;
    });

  // Verifica Scala (solo se 5 ranghi distinti)
  let isStraight = false;
  let straightTier = 0; // 3 = Massima, 2 = Media, 1 = Minima
  let straightHighRank = 0;
  let straightHighSuitPower = 0;

  if (groups.length === 5) {
    const isConsecutive = ranksAsc[4] - ranksAsc[0] === 4;
    const isMinimalWheel =
      ranksAsc[0] === lowestRank &&
      ranksAsc[1] === lowestRank + 1 &&
      ranksAsc[2] === lowestRank + 2 &&
      ranksAsc[3] === lowestRank + 3 &&
      ranksAsc[4] === 14;

    if (isConsecutive) {
      isStraight = true;
      straightHighRank = ranksAsc[4];
      straightHighSuitPower = SUIT_POWER[sortedAsc[4].suit];
      straightTier = ranksAsc[0] === 10 && ranksAsc[4] === 14 ? 3 : 2;
    } else if (isMinimalWheel) {
      isStraight = true;
      straightHighRank = lowestRank + 3;
      straightHighSuitPower = SUIT_POWER[sortedAsc[3].suit];
      straightTier = 1;
    }
  }

  // 1. Scala Reale (Straight Flush)
  if (isFlush && isStraight) {
    const tierLabel =
      straightTier === 3 ? "Massima" : straightTier === 2 ? "Media" : "Minima";
    return {
      category: HAND_CATEGORIES.STRAIGHT_FLUSH,
      name: `Scala Reale ${tierLabel} di ${SUIT_NAMES_IT[flushSuit]}`,
      straightTier,
      tiebreakers: [straightHighRank, flushSuitPower],
    };
  }

  // 2. Poker (Four of a Kind)
  if (groups[0].count === 4) {
    return {
      category: HAND_CATEGORIES.FOUR_OF_A_KIND,
      name: "Poker",
      straightTier: 0,
      tiebreakers: [
        groups[0].rank,
        groups[1].rank,
        SUIT_POWER[groups[1].cards[0].suit],
      ],
    };
  }

  // 3. Colore (Flush) - Nel Poker all'italiana batte il Full!
  if (isFlush) {
    return {
      category: HAND_CATEGORIES.FLUSH,
      name: `Colore di ${SUIT_NAMES_IT[flushSuit]}`,
      straightTier: 0,
      tiebreakers: [...ranksDesc, flushSuitPower],
    };
  }

  // 4. Full (Full House)
  if (groups[0].count === 3 && groups[1].count === 2) {
    return {
      category: HAND_CATEGORIES.FULL_HOUSE,
      name: "Full",
      straightTier: 0,
      tiebreakers: [groups[0].rank, groups[1].rank],
    };
  }

  // 5. Scala (Straight)
  if (isStraight) {
    return {
      category: HAND_CATEGORIES.STRAIGHT,
      name: "Scala",
      straightTier,
      tiebreakers: [straightHighRank, straightHighSuitPower],
    };
  }

  // 6. Tris (Three of a Kind)
  if (groups[0].count === 3) {
    const kickers = groups.slice(1).map((g) => g.rank);
    const topKickerSuit = SUIT_POWER[groups[1].cards[0].suit];
    return {
      category: HAND_CATEGORIES.THREE_OF_A_KIND,
      name: "Tris",
      straightTier: 0,
      tiebreakers: [groups[0].rank, ...kickers, topKickerSuit],
    };
  }

  // 7. Doppia Coppia (Two Pair)
  if (groups[0].count === 2 && groups[1].count === 2) {
    const kickerSuit = SUIT_POWER[groups[2].cards[0].suit];
    return {
      category: HAND_CATEGORIES.TWO_PAIR,
      name: "Doppia Coppia",
      straightTier: 0,
      tiebreakers: [groups[0].rank, groups[1].rank, groups[2].rank, kickerSuit],
    };
  }

  // 8. Coppia (One Pair)
  if (groups[0].count === 2) {
    const kickers = groups.slice(1).map((g) => g.rank);
    const topKickerSuit = SUIT_POWER[groups[1].cards[0].suit];
    return {
      category: HAND_CATEGORIES.ONE_PAIR,
      name: "Coppia",
      straightTier: 0,
      tiebreakers: [groups[0].rank, ...kickers, topKickerSuit],
    };
  }

  // 9. Carta più alta (High Card)
  return {
    category: HAND_CATEGORIES.HIGH_CARD,
    name: "Carta più alta",
    straightTier: 0,
    tiebreakers: [...ranksDesc, SUIT_POWER[sortedDesc[0].suit]],
  };
}

/**
 * Confronta due mani valutate.
 * Ritorna > 0 se `a` batte `b`, < 0 se `b` batte `a`, 0 se pari.
 */
function compareEvaluatedHands(a, b) {
  if (a.category !== b.category) {
    return a.category - b.category;
  }

  // Regola speciale Scala Reale: Massima (3) > Media (2) > Minima (1) > Massima (3)
  if (a.category === HAND_CATEGORIES.STRAIGHT_FLUSH) {
    if (a.straightTier !== b.straightTier) {
      if (a.straightTier === 3 && b.straightTier === 2) return 1;
      if (a.straightTier === 2 && b.straightTier === 1) return 1;
      if (a.straightTier === 1 && b.straightTier === 3) return 1;
      return -1;
    }
  }

  return compareArraysLex(a.tiebreakers, b.tiebreakers);
}

/**
 * Determina i vincitori tra una lista di { playerId, evaluation }.
 * Gestisce anche il caso limite di ciclo a 3 nella Scala Reale (Massima, Media, Minima).
 * @returns {Array<{playerId: string, evaluation: object}>}
 */
function findWinners(entries) {
  if (!entries || entries.length === 0) return [];
  if (entries.length === 1) return [entries[0]];

  let maxCat = 0;
  for (const entry of entries) {
    if (entry.evaluation.category > maxCat) {
      maxCat = entry.evaluation.category;
    }
  }

  const topCatEntries = entries.filter((e) => e.evaluation.category === maxCat);

  // Controllo ciclo perfetto a 3 tier nella Scala Reale
  if (maxCat === HAND_CATEGORIES.STRAIGHT_FLUSH) {
    const tiers = new Set(topCatEntries.map((e) => e.evaluation.straightTier));
    if (tiers.size === 3) {
      return topCatEntries;
    }
  }

  let winners = [topCatEntries[0]];
  for (let i = 1; i < topCatEntries.length; i++) {
    const cmp = compareEvaluatedHands(
      topCatEntries[i].evaluation,
      winners[0].evaluation
    );
    if (cmp > 0) {
      winners = [topCatEntries[i]];
    } else if (cmp === 0) {
      winners.push(topCatEntries[i]);
    }
  }

  return winners;
}

module.exports = {
  HAND_CATEGORIES,
  CATEGORY_NAMES_IT,
  evaluateHand,
  compareEvaluatedHands,
  findWinners,
};
