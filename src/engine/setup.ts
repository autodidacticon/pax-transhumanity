import { CARD_BY_ID, CARDS } from '../data/cards';
import { DISCIPLINE_TO_SPHERE, INFRASTRUCTURES } from '../data/infrastructures';
import { PROBLEM_CHITS } from '../data/problems';
import { PLAYER_FACTIONS, PLAYER_ORDER } from '../data/regimes';
import { randomInt, shuffleInPlace } from './rng';
import {
  Discipline,
  GameConfig,
  GameState,
  MarketCardState,
  PlayerColor,
  PlayerState,
  SphereId,
  SphereInfraState,
} from './types';

function createEmptyInfraState(sphere: SphereId): SphereInfraState {
  const def = INFRASTRUCTURES[sphere];
  const nodes: SphereInfraState['nodes'] = {};
  for (const n of def.nodes) {
    nodes[n.id] = {
      company: null,
      employees: [],
    };
  }
  return {
    nodes,
    unemployment: [],
  };
}

/**
 * Creates a fresh, deterministic Pax Transhumanity GameState per Section C (and Section K for 1-player solo).
 */
export function createGame(config: GameConfig): GameState {
  const playerCount = config.playerCount;
  if (![1, 2, 3, 4].includes(playerCount)) {
    throw new Error(`Invalid playerCount ${playerCount}; expected 1, 2, 3, or 4.`);
  }

  const soloMode = playerCount === 1;
  const soloDifficulty = config.soloDifficulty ?? 'hard';
  const beginnerVariant = config.beginnerVariant ?? false;
  const shortGameVariant = config.shortGameVariant ?? false;
  const seed = (config.seed ?? 20190621) >>> 0;
  const rngHolder = { rngState: seed || 1 };

  // Determine active colors per C1a / K1a / K2
  let turnOrder: PlayerColor[];
  const botColors = new Set<PlayerColor>();

  if (soloMode) {
    const humanColor: PlayerColor = config.humanColor ?? 'blue';
    const remaining = PLAYER_ORDER.filter((c) => c !== humanColor);
    // K2a Easy: 3 exoglobal bots; K2b Hard: 2 exoglobal bots
    const numBots = soloDifficulty === 'easy' ? 3 : 2;
    const chosenBots = remaining.slice(0, numBots);
    for (const bc of chosenBots) botColors.add(bc);
    turnOrder = PLAYER_ORDER.filter((c) => c === humanColor || botColors.has(c));
  } else if (playerCount === 2) {
    // C1a: In a 2-player game, do not use Col. Black and Citizen Pink (Blogger Blue vs Doctor Red)
    turnOrder = ['blue', 'red'];
  } else if (playerCount === 3) {
    // C1a: In a 3-player game, do not use Col. Black
    turnOrder = ['blue', 'pink', 'red'];
  } else {
    turnOrder = ['blue', 'black', 'pink', 'red'];
  }

  // Short Game Variant (C9) market height & top-half deck size
  let maxMarketRow = 5; // 6 slots: 0..5
  let topIdeaCount = 26; // 26 + 12 = 38 ideas (C3)
  const bottomIdeaCount = 12;

  if (shortGameVariant && !soloMode) {
    if (playerCount === 3) {
      maxMarketRow = 4; // 5 slots: 0..4
      topIdeaCount = 21; // 21 + 12 = 33 ideas
    } else if (playerCount === 2) {
      maxMarketRow = 3; // 4 slots: 0..3
      topIdeaCount = 16; // 16 + 12 = 28 ideas
    }
  }

  const patents: Record<Discipline, PlayerColor[]> = {
    transbiology: [],
    group_dynamics: [],
    computing: [],
    assembly: [],
  };

  const players: Record<PlayerColor, PlayerState | undefined> = {
    blue: undefined,
    black: undefined,
    pink: undefined,
    red: undefined,
  };

  for (const color of turnOrder) {
    const faction = PLAYER_FACTIONS[color];
    const isBot = botColors.has(color);
    if (isBot) {
      // K1a: Place all 15 of their cubes on their respective boards; 4 company disks in pool
      players[color] = {
        color,
        name: `${faction.name} (Exoglobal)`,
        isBot: true,
        finance: { capital: 0, wealth: 0, debt: 0 },
        poolAgents: 15,
        poolCompanies: 4,
        thinkTank: [],
        victoryPile: [],
        hiddenSphere: null,
        hiddenSphereCardId: null,
        hiddenSphereCandidateCards: [],
      };
    } else {
      // C1d & C1e: 9 starting agents (8 on Finance Board + 1 Starting Patent), 6 agents + 4 disks in pool
      players[color] = {
        color,
        name: faction.name,
        isBot: false,
        finance: { ...faction.startingFinance },
        poolAgents: 6,
        poolCompanies: 4,
        thinkTank: [],
        victoryPile: [],
        hiddenSphere: null,
        hiddenSphereCardId: null,
        hiddenSphereCandidateCards: [],
      };
      patents[faction.startingPatent].push(color);
    }
  }

  // Separate cards by kind (C3)
  const allIdeaIds = CARDS.filter((c) => c.kind === 'idea').map((c) => c.id);
  const tippingIds = CARDS.filter((c) => c.kind === 'tipping_point').map((c) => c.id);
  const pluralityCard = CARDS.find((c) => c.kind === 'plurality')!;

  shuffleInPlace(allIdeaIds, rngHolder);

  const topHalfIdeas = allIdeaIds.slice(0, topIdeaCount);
  const bottomHalfIdeas = allIdeaIds.slice(topIdeaCount, topIdeaCount + bottomIdeaCount);
  const unusedIdeas = allIdeaIds.slice(topIdeaCount + bottomIdeaCount);

  // C3a: Populate Starting Market from topHalfIdeas BEFORE adding Tipping Points (C3 Note!)
  const marketCols = maxMarketRow + 1;
  const market: Record<SphereId, (MarketCardState | null)[]> = {
    first_world: Array.from({ length: marketCols }, () => null),
    developing_world: Array.from({ length: marketCols }, () => null),
    cloud: Array.from({ length: marketCols }, () => null),
    space: Array.from({ length: marketCols }, () => null),
  };

  const makeMarketCard = (cardId: number): MarketCardState => ({
    cardId,
    syndications: [],
    whiteHeat: [],
    blackHeat: [],
  });

  let cursor = 0;
  for (let r = 0; r <= maxMarketRow; r++) {
    market.first_world[r] = makeMarketCard(topHalfIdeas[cursor++]);
  }
  for (let r = 0; r <= maxMarketRow; r++) {
    market.developing_world[r] = makeMarketCard(topHalfIdeas[cursor++]);
  }
  // Place 1 card into Cloud and Space in the uppermost (most expensive) slot
  market.cloud[maxMarketRow] = makeMarketCard(topHalfIdeas[cursor++]);
  market.space[maxMarketRow] = makeMarketCard(topHalfIdeas[cursor++]);

  const remainingTopDeck = topHalfIdeas.slice(cursor);

  // C3b: Shuffle 4 Tipping Point cards into the bottom half
  const bottomHalfWithTippers = [...bottomHalfIdeas, ...tippingIds];
  shuffleInPlace(bottomHalfWithTippers, rngHolder);

  // C3c: Place Plurality faceup at the bottom of the draw deck
  const drawDeck = [...remainingTopDeck, ...bottomHalfWithTippers, pluralityCard.id];

  // C4: Starting Splay - draw 1 card from top of drawDeck, tuck so left Discipline is visible
  const seedSplayId = drawDeck.shift()!;
  const seedDef = CARD_BY_ID[seedSplayId];
  const splay = [
    {
      cardId: seedSplayId,
      visibleSide: 'left' as const,
      visibleDiscipline: seedDef.leftDiscipline!,
      whiteFutureShock: [],
      blackFutureShock: [],
    },
  ];

  // C7 & K1d: Deal Hidden Sphere candidate cards from unusedIdeas
  let unusedCursor = 0;
  for (const color of turnOrder) {
    const p = players[color]!;
    if (p.isBot) {
      const cid = unusedIdeas[unusedCursor++];
      const cdef = CARD_BY_ID[cid];
      const pickRight = randomInt(rngHolder, 2) === 1;
      const chosenDisc = pickRight ? cdef.rightDiscipline! : cdef.leftDiscipline!;
      p.hiddenSphereCardId = cid;
      p.hiddenSphere = DISCIPLINE_TO_SPHERE[chosenDisc];
    } else {
      const c1 = unusedIdeas[unusedCursor++];
      const c2 = unusedIdeas[unusedCursor++];
      p.hiddenSphereCandidateCards = [c1, c2];
      if (config.autoPickHiddenSpheres) {
        const cdef = CARD_BY_ID[c1];
        p.hiddenSphereCardId = c1;
        p.hiddenSphere = DISCIPLINE_TO_SPHERE[cdef.leftDiscipline!];
        // Return unchosen card c2 back to unused pool
        unusedIdeas.push(c2);
      }
    }
  }

  const exoglobalDeck = soloMode ? unusedIdeas.slice(unusedCursor) : [];
  if (soloMode) {
    shuffleInPlace(exoglobalDeck, rngHolder);
  }

  // If solo human starts after a bot in player order (e.g. human chose red), start activePlayerIndex on human per K5 ("You play your turn as normal, then one of the exoglobal players takes its turn.")
  let initialActiveIndex = 0;
  if (soloMode) {
    const humanIdx = turnOrder.findIndex((c) => !players[c]!.isBot);
    if (humanIdx >= 0) initialActiveIndex = humanIdx;
  }

  const allChosen = turnOrder.every((c) => players[c]!.hiddenSphere !== null);

  return {
    config: {
      playerCount,
      beginnerVariant,
      shortGameVariant,
      seed,
      soloMode,
      soloDifficulty,
    },
    rngState: rngHolder.rngState,
    phase: allChosen ? 'playing' : 'choose_hidden_sphere',
    round: 1,
    turnOrder,
    activePlayerIndex: initialActiveIndex,
    actionsRemaining: 2,
    maxMarketRow,
    regime: 'globalization',
    players,
    patents,
    market,
    infrastructure: {
      first_world: createEmptyInfraState('first_world'),
      developing_world: createEmptyInfraState('developing_world'),
      cloud: createEmptyInfraState('cloud'),
      space: createEmptyInfraState('space'),
    },
    splay,
    unclaimedProblems: PROBLEM_CHITS.map((p) => p.id),
    drawDeck,
    discardPile: [],
    exoglobalDeck,
    lastExoglobalCardId: null,
    pending: [],
    outcome: null,
    log: [
      `Game initialized (${soloMode ? `Solo ${soloDifficulty}` : `${playerCount} players`}). Starting Splay: ${seedDef.name} (${seedDef.leftDiscipline}).`,
    ],
  };
}
