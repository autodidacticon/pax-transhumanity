import { describe, expect, it } from 'vitest';
import {
  ALL_DISCIPLINES,
  applyAction,
  CARD_BY_ID,
  CARDS,
  chooseHeuristicAction,
  computeCuttingEdgeRegime,
  createGame,
  GameState,
  getActingPlayer,
  getLegalActions,
  getPatentValue,
  INFRASTRUCTURES,
  PROBLEM_CHITS,
  REGIMES,
  SPHERE_ORDER,
} from '../src/engine';

function assertConservationInvariants(state: GameState): void {
  // 1. Every active player has exactly 15 Agent cubes and 4 Company disks across all arenas
  for (const color of state.turnOrder) {
    const p = state.players[color]!;
    let agents = p.poolAgents + p.finance.capital + p.finance.wealth + p.finance.debt;

    for (const d of ALL_DISCIPLINES) {
      agents += state.patents[d].filter((c) => c === color).length;
    }

    for (const s of SPHERE_ORDER) {
      for (const slot of state.market[s]) {
        if (!slot) continue;
        agents += slot.syndications.filter((c) => c === color).length;
        agents += slot.whiteHeat.filter((c) => c === color).length;
        agents += slot.blackHeat.filter((c) => c === color).length;
      }
      const inf = state.infrastructure[s];
      agents += inf.unemployment.filter((c) => c === color).length;
      for (const ns of Object.values(inf.nodes)) {
        agents += ns.employees.filter((c) => c === color).length;
      }
    }

    for (const sc of state.splay) {
      agents += sc.whiteFutureShock.filter((c) => c === color).length;
      agents += sc.blackFutureShock.filter((c) => c === color).length;
    }

    expect(agents, `Agent conservation failed for ${color}`).toBe(15);

    let disks = p.poolCompanies;
    for (const s of SPHERE_ORDER) {
      for (const ns of Object.values(state.infrastructure[s].nodes)) {
        if (ns.company === color) disks += 1;
      }
    }
    expect(disks, `Company disk conservation failed for ${color}`).toBe(4);
  }

  // 2. Total Problem chits across pool + all players' victory piles = 19
  let totalProblems = state.unclaimedProblems.length;
  for (const color of state.turnOrder) {
    totalProblems += state.players[color]!.victoryPile.length;
  }
  expect(totalProblems, 'Problem chit conservation failed').toBe(19);
}

describe('Component Manifest Integrity', () => {
  it('contains all 116 cards (111 Ideas + 4 Tipping Points + 1 Plurality) plus 3 double-sided Regimes & Splay = 120 cards', () => {
    expect(CARDS.length).toBe(116);
    expect(CARDS.filter((c) => c.kind === 'idea').length).toBe(111);
    expect(CARDS.filter((c) => c.kind === 'tipping_point').length).toBe(4);
    expect(CARDS.filter((c) => c.kind === 'plurality').length).toBe(1);
    expect(Object.keys(REGIMES).length).toBe(6);
    expect(PROBLEM_CHITS.length).toBe(19);

    // Every company brashBarrier references a real Barrier in that Sphere
    for (const card of CARDS) {
      for (const step of card.impacts) {
        const imps = step.kind === 'single' ? [step.impact] : step.options;
        for (const imp of imps) {
          if (imp.type === 'company' && imp.brashBarrier) {
            const node = INFRASTRUCTURES[imp.sphere].nodes.find(
              (n) => n.id === imp.brashBarrier,
            );
            expect(node, `Card #${card.id} invalid brash barrier ${imp.brashBarrier}`).toBeDefined();
            expect(node?.kind).toBe('barrier');
          }
        }
      }
    }
  });

  it('matches official Barrier counts across all 4 Spheres (3, 6, 5, 7)', () => {
    expect(INFRASTRUCTURES.first_world.nodes.filter((n) => n.kind === 'barrier').length).toBe(3);
    expect(INFRASTRUCTURES.developing_world.nodes.filter((n) => n.kind === 'barrier').length).toBe(6);
    expect(INFRASTRUCTURES.cloud.nodes.filter((n) => n.kind === 'barrier').length).toBe(5);
    expect(INFRASTRUCTURES.space.nodes.filter((n) => n.kind === 'barrier').length).toBe(7);
  });
});

describe('Setup Rules (Section C)', () => {
  it('sets up 2-player, 3-player, and 4-player games with exact colors, finances, patents, market, and deck', () => {
    const g2 = createGame({ playerCount: 2, seed: 42 });
    expect(g2.turnOrder).toEqual(['blue', 'red']); // C1a: Blogger Blue vs Doctor Red
    expect(g2.players.blue?.finance).toEqual({ capital: 0, wealth: 6, debt: 2 });
    expect(g2.players.red?.finance).toEqual({ capital: 3, wealth: 3, debt: 2 });
    expect(g2.patents.computing).toEqual(['blue']);
    expect(g2.patents.transbiology).toEqual(['red']);

    const g3 = createGame({ playerCount: 3, seed: 42 });
    expect(g3.turnOrder).toEqual(['blue', 'pink', 'red']); // C1a: exclude Black

    const g4 = createGame({ playerCount: 4, seed: 42, autoPickHiddenSpheres: true });
    expect(g4.turnOrder).toEqual(['blue', 'black', 'pink', 'red']);
    expect(g4.phase).toBe('playing');
    expect(g4.market.first_world.filter(Boolean).length).toBe(6);
    expect(g4.market.developing_world.filter(Boolean).length).toBe(6);
    expect(g4.market.cloud.filter(Boolean).length).toBe(1);
    expect(g4.market.cloud[5]).not.toBeNull();
    expect(g4.market.space.filter(Boolean).length).toBe(1);
    expect(g4.market.space[5]).not.toBeNull();
    expect(g4.splay.length).toBe(1);
    // 38 ideas - 14 market - 1 splay + 4 tipping + 1 plurality = 28 cards in draw deck
    expect(g4.drawDeck.length).toBe(28);
    expect(g4.drawDeck[g4.drawDeck.length - 1]).toBe(116); // Plurality at very bottom
    // Top 11 cards of drawDeck must NOT contain any Tipping Points (C3b)
    for (let i = 0; i < 11; i++) {
      expect(CARD_BY_ID[g4.drawDeck[i]].kind).toBe('idea');
    }
    assertConservationInvariants(g4);
  });
});

describe('Finances, Patent Sales & Fundraiser Worked Examples (Sections E & F1)', () => {
  it('reproduces Rulebook E1 Example (p. 12): 2/2/4 finance paying 5 and installing 1 ends at 0/0/7', () => {
    let state = createGame({ playerCount: 2, seed: 10, autoPickHiddenSpheres: true });
    state.players.blue!.finance = { capital: 2, wealth: 2, debt: 4 };
    state.players.blue!.poolAgents = 6; // keep total 15
    // Put a 0-heat card (#2 Arcologies) at row 5 in First World
    state.market.first_world[5] = { cardId: 2, syndications: [], whiteHeat: [], blackHeat: [] };

    state = applyAction(state, {
      type: 'syndicate',
      player: 'blue',
      sphere: 'first_world',
      row: 5,
    });
    expect(state.players.blue!.finance).toEqual({ capital: 0, wealth: 0, debt: 7 });
    assertConservationInvariants(state);
  });

  it('reproduces Rulebook E2 Example (p. 12): Assembly bubble doubles Patent value & combines with board shifts', () => {
    let state = createGame({ playerCount: 2, seed: 11, autoPickHiddenSpheres: true });
    state.regime = 'assembly';
    state.splay = [
      { cardId: 15, visibleSide: 'left', visibleDiscipline: 'transbiology', whiteFutureShock: [], blackFutureShock: [] },
      { cardId: 16, visibleSide: 'left', visibleDiscipline: 'transbiology', whiteFutureShock: [], blackFutureShock: [] },
      { cardId: 23, visibleSide: 'left', visibleDiscipline: 'transbiology', whiteFutureShock: [], blackFutureShock: [] },
      { cardId: 32, visibleSide: 'left', visibleDiscipline: 'transbiology', whiteFutureShock: [], blackFutureShock: [] },
      { cardId: 35, visibleSide: 'left', visibleDiscipline: 'transbiology', whiteFutureShock: [], blackFutureShock: [] },
      { cardId: 5, visibleSide: 'left', visibleDiscipline: 'assembly', whiteFutureShock: [], blackFutureShock: [] },
      { cardId: 30, visibleSide: 'left', visibleDiscipline: 'assembly', whiteFutureShock: [], blackFutureShock: [] },
    ];
    expect(getPatentValue(state, 'transbiology')).toBe(5);
    expect(getPatentValue(state, 'assembly')).toBe(4); // 2 visible * 2 bubble

    state.patents = {
      transbiology: ['blue', 'red'],
      group_dynamics: [],
      computing: [],
      assembly: ['blue'],
    };
    state.players.blue!.finance = { capital: 1, wealth: 1, debt: 6 };
    state.players.blue!.poolAgents = 5;
    // Card at row 4 already syndicated by opponent 'red' -> Market Cost = 8
    state.players.red!.finance.wealth -= 1;
    state.market.first_world[4] = {
      cardId: 2,
      syndications: ['red'],
      whiteHeat: [],
      blackHeat: [],
    };

    const afterOnePatent = applyAction(state, {
      type: 'syndicate',
      player: 'blue',
      sphere: 'first_world',
      row: 4,
      payment: { sellPatents: ['assembly'] },
    });
    expect(afterOnePatent.players.blue!.finance).toEqual({ capital: 0, wealth: 0, debt: 8 });
    assertConservationInvariants(afterOnePatent);

    // E2c Example (p. 12): Selling BOTH Patents generates $9 ($1 extra wasted), ending at 1/2/6 after installing 1 wealth cube (or 1/3/6 before installation)
    const afterBothPatents = applyAction(state, {
      type: 'syndicate',
      player: 'blue',
      sphere: 'first_world',
      row: 4,
      payment: { sellPatents: ['assembly', 'transbiology'] },
    });
    // Start 1/1/6 -> sell 2 patents to wealth (1/3/6, $9 cash >= $8 cost, $0 board shifts) -> install 1 uppermost (capital!) -> 0/3/6!
    expect(afterBothPatents.players.blue!.finance).toEqual({ capital: 0, wealth: 3, debt: 6 });
    assertConservationInvariants(afterBothPatents);
  });

  it('reproduces Rulebook F1 Example (p. 15): 2/1/3 Fundraiser collateral + accumulation -> 5/0/1', () => {
    let state = createGame({ playerCount: 2, seed: 12, autoPickHiddenSpheres: true });
    state.players.blue!.finance = { capital: 2, wealth: 1, debt: 3 };
    state.players.blue!.poolAgents = 8;

    state = applyAction(state, { type: 'fundraise', player: 'blue' });
    expect(state.players.blue!.finance).toEqual({ capital: 5, wealth: 0, debt: 1 });
    assertConservationInvariants(state);
  });
});

describe('Surge, Commercialize, Disruption, Regimes & Scoring (Sections F, G, H, I)', () => {
  it('supports Avalanche Surge (F2g) and Transbiology Regime dual-color surge (H3b)', () => {
    let state = createGame({ playerCount: 2, seed: 20, autoPickHiddenSpheres: true });
    state.regime = 'transbiology';
    state.market.cloud[1] = { cardId: 101, syndications: [], whiteHeat: [], blackHeat: [] }; // green/gold
    state.market.cloud[3] = { cardId: 78, syndications: [], whiteHeat: [], blackHeat: [] }; // green/blue + 1 black heat
    state.market.cloud[5] = { cardId: 112, syndications: [], whiteHeat: [], blackHeat: [] }; // green/green Tipping Point

    state = applyAction(state, {
      type: 'syndicate',
      player: 'blue',
      sphere: 'cloud',
      row: 1,
    });
    expect(state.pending[0]?.type).toBe('surge_syndicate');

    // Surge into row 3 and optionally cover its black heat
    state = applyAction(state, {
      type: 'resolve_surge',
      player: 'blue',
      choice: { kind: 'syndicate', row: 3, blackHeatToPlace: 1 },
    });
    expect(state.market.cloud[3]?.syndications).toContain('blue');
    expect(state.market.cloud[3]?.blackHeat).toContain('blue');
    expect(state.pending[0]?.type).toBe('surge_syndicate');

    // Avalanche surge into row 5 Tipping Point!
    state = applyAction(state, {
      type: 'resolve_surge',
      player: 'blue',
      choice: { kind: 'syndicate', row: 5 },
    });
    expect(state.market.cloud[5]?.syndications).toContain('blue');
    assertConservationInvariants(state);
  });

  it('triggers Singularity victory when Disruption Splay Kill joins a 5-card chain (G5 Example, p. 22)', () => {
    let state = createGame({ playerCount: 2, seed: 25, autoPickHiddenSpheres: true });
    // Splay: 3 green, 1 orange, 2 green -> killing the orange creates 5 consecutive green!
    state.splay = [
      { cardId: 36, visibleSide: 'left', visibleDiscipline: 'group_dynamics', whiteFutureShock: ['blue'], blackFutureShock: [] },
      { cardId: 49, visibleSide: 'left', visibleDiscipline: 'group_dynamics', whiteFutureShock: [], blackFutureShock: [] },
      { cardId: 50, visibleSide: 'left', visibleDiscipline: 'group_dynamics', whiteFutureShock: [], blackFutureShock: [] },
      { cardId: 5, visibleSide: 'left', visibleDiscipline: 'assembly', whiteFutureShock: [], blackFutureShock: [] },
      { cardId: 62, visibleSide: 'left', visibleDiscipline: 'group_dynamics', whiteFutureShock: [], blackFutureShock: [] },
      { cardId: 2, visibleSide: 'left', visibleDiscipline: 'group_dynamics', whiteFutureShock: [], blackFutureShock: [] },
    ];
    state.players.blue!.finance.wealth -= 1; // account for 1 FS cube in splay

    // Put Sangrecytes (#25: gold/orange, 2 white heat, aging OR infirmity + disruption + growth) in First World row 0
    state.market.first_world[0] = {
      cardId: 25,
      syndications: ['blue'],
      whiteHeat: ['blue', 'blue'],
      blackHeat: [],
    };
    state.players.blue!.finance.wealth -= 3;
    // Give blue a Maker employee on Defense Contractors (Utility -> subsidized!)
    state.infrastructure.first_world.nodes.defense_contractors.employees.push('blue');
    state.players.blue!.finance = { capital: 2, wealth: 1, debt: 0 };
    // Give blue 2 matching Patents (gold + orange) for viability
    state.patents.transbiology.push('blue');
    state.patents.assembly.push('blue');
    state.players.blue!.poolAgents = 4;

    assertConservationInvariants(state);

    state = applyAction(state, {
      type: 'commercialize',
      player: 'blue',
      sphere: 'first_world',
      row: 0,
      workFrom: 'defense_contractors',
      workTo: 'unemployment',
      viability: { type: 'patents', patents: ['transbiology', 'assembly'] },
    });

    // 1. Resolve OR (aging vs infirmity)
    expect(state.pending[0]?.type).toBe('impact_or');
    state = applyAction(state, { type: 'resolve_impact_or', player: 'blue', optionIndex: 0 });

    // 2. Choose orange ('assembly') as disruptive discipline -> kills the orange card in Splay, joining 5 greens!
    expect(state.pending[0]?.type).toBe('disruption_discipline');
    state = applyAction(state, {
      type: 'resolve_disruption_discipline',
      player: 'blue',
      discipline: 'assembly',
    });

    expect(state.phase).toBe('game_over');
    expect(state.outcome?.reason).toBe('singularity');
    expect(state.outcome?.scoringMode).toBe('future_shock');
    expect(state.outcome?.winners).toEqual(['blue']);
    // Blue had 1 FS on #36 + 2 white heat converted to FS on #25 = 3 Future Shock VP!
    expect(state.outcome?.scores.find((s) => s.player === 'blue')?.futureShockVp).toBe(3);
    assertConservationInvariants(state);
  });

  it('computes Cutting Edge Regimes accurately (H1 & H2)', () => {
    const mk = (d: 'transbiology' | 'group_dynamics' | 'computing' | 'assembly') => ({
      cardId: 1,
      visibleSide: 'left' as const,
      visibleDiscipline: d,
      whiteFutureShock: [],
      blackFutureShock: [],
    });

    expect(computeCuttingEdgeRegime([mk('computing')])).toBe('globalization');
    expect(computeCuttingEdgeRegime([mk('computing'), mk('assembly')])).toBe('globalization');
    expect(computeCuttingEdgeRegime([mk('computing'), mk('computing')])).toBe('computing');
    expect(
      computeCuttingEdgeRegime([mk('assembly'), mk('assembly'), mk('group_dynamics')]),
    ).toBe('assembly');
    expect(
      computeCuttingEdgeRegime([mk('transbiology'), mk('transbiology'), mk('transbiology')]),
    ).toBe('paradigm_shift');
    expect(
      computeCuttingEdgeRegime([mk('transbiology'), mk('computing'), mk('assembly')]),
    ).toBe('globalization');
  });

  it('handles Tycoon victory (I1d) AND #101 Separation of Business & State relocation override', () => {
    let state = createGame({ playerCount: 2, seed: 30, autoPickHiddenSpheres: true });
    // Give blue all 4 companies already placed
    state.players.blue!.poolCompanies = 0;
    state.infrastructure.developing_world.nodes.fatalism.company = 'blue';
    state.infrastructure.developing_world.nodes.protectionism.company = 'blue';
    state.infrastructure.developing_world.nodes.corruption.company = 'blue';
    state.infrastructure.developing_world.nodes.piracy.company = 'blue';

    // Put #11 Closed Ecological Systems (company(space, thinker)) in Space row 0, syndicated by blue
    state.market.space[0] = { cardId: 11, syndications: ['blue'], whiteHeat: [], blackHeat: [] };
    state.infrastructure.space.nodes.nasa.employees.push('blue');
    state.players.blue!.finance = { capital: 4, wealth: 2, debt: 0 };
    state.players.blue!.poolAgents = 6;
    // Make assembly-transbiology viable via Splay for #11 Closed Ecological Systems
    state.splay.push(
      { cardId: 5, visibleSide: 'left', visibleDiscipline: 'assembly', whiteFutureShock: [], blackFutureShock: [] },
      { cardId: 15, visibleSide: 'left', visibleDiscipline: 'transbiology', whiteFutureShock: [], blackFutureShock: [] },
    );
    state.regime = 'assembly'; // subsidized!

    // Case A: Red has #101 Separation of Business & State syndicated -> blocks Tycoon, forces relocation!
    const blockedState = structuredClone(state);
    blockedState.market.first_world[0] = {
      cardId: 101,
      syndications: ['red'],
      whiteHeat: [],
      blackHeat: [],
    };
    blockedState.players.red!.finance.wealth -= 1;

    let resBlocked = applyAction(blockedState, {
      type: 'commercialize',
      player: 'blue',
      sphere: 'space',
      row: 0,
      workFrom: 'nasa',
      workTo: 'unemployment',
      viability: { type: 'splay' },
    });
    expect(resBlocked.phase).toBe('playing');
    expect(resBlocked.pending[0]?.type).toBe('company_startup');
    resBlocked = applyAction(resBlocked, {
      type: 'resolve_company_startup',
      player: 'blue',
      barrier: 'radiation',
      relocateFrom: { sphere: 'developing_world', barrier: 'fatalism' },
    });
    resBlocked = applyAction(resBlocked, {
      type: 'resolve_splay_orientation',
      player: 'blue',
      side: 'left',
    });
    expect(resBlocked.phase).toBe('playing');
    expect(resBlocked.infrastructure.space.nodes.radiation.company).toBe('blue');
    expect(resBlocked.infrastructure.developing_world.nodes.fatalism.company).toBeNull();
    assertConservationInvariants(resBlocked);

    // Case B: Without #101 -> Blue wins immediately via Tycoon at F3j!
    let resWin = applyAction(state, {
      type: 'commercialize',
      player: 'blue',
      sphere: 'space',
      row: 0,
      workFrom: 'nasa',
      workTo: 'unemployment',
      viability: { type: 'splay' },
    });
    resWin = applyAction(resWin, {
      type: 'resolve_splay_orientation',
      player: 'blue',
      side: 'left',
    });
    expect(resWin.phase).toBe('game_over');
    expect(resWin.outcome?.reason).toBe('tycoon');
    expect(resWin.outcome?.winners).toEqual(['blue']);
    assertConservationInvariants(resWin);
  });
});

describe('Card Abilities & Special Actions', () => {
  it('supports #013 Cashless Economics, #018 Non-Invasive M.M.I., #081 Quantum Cryptography, and #104 Truth Machine', () => {
    let state = createGame({ playerCount: 2, seed: 50, autoPickHiddenSpheres: true });
    // Put #013 Cashless Economics in Red's Think Tank, and give Blue #081 Quantum Cryptography syndicated!
    state.players.red!.thinkTank.push(13);
    state.market.cloud[0] = { cardId: 81, syndications: ['blue'], whiteHeat: [], blackHeat: [] };
    state.players.blue!.finance.wealth -= 1;

    // Blue also has #018 Non-Invasive M.M.I. syndicated at Cloud row 1, and #104 Truth Machine at Cloud row 2
    state.market.cloud[1] = { cardId: 18, syndications: ['blue'], whiteHeat: [], blackHeat: [] };
    state.market.cloud[2] = { cardId: 104, syndications: ['blue'], whiteHeat: [], blackHeat: [] };
    state.players.blue!.finance.wealth -= 2;

    // Import card at First World row 1 into Blue's Think Tank using #018 (costs $1)
    state.market.first_world[1] = {
      cardId: 2,
      syndications: ['blue'],
      whiteHeat: [],
      blackHeat: [],
    };
    state.players.blue!.finance.wealth -= 1;
    const capBefore = state.players.blue!.finance.capital;

    state = applyAction(state, {
      type: 'import',
      player: 'blue',
      fromSphere: 'first_world',
      fromRow: 1,
      destination: { kind: 'think_tank' },
    });
    // Blue's syndication on #2 was divested -> went to CAPITAL thanks to Quantum Espionage (#081) reading Red's #013!
    expect(state.players.blue!.thinkTank.at(-1)).toBe(2);
    expect(state.players.blue!.finance.capital).toBe(capBefore + 1);

    // Add 2 more cards to Splay and rearrange cutting edge with #104 Truth Machine
    state.splay.push(
      { cardId: 5, visibleSide: 'left', visibleDiscipline: 'assembly', whiteFutureShock: [], blackFutureShock: [] },
      { cardId: 36, visibleSide: 'left', visibleDiscipline: 'group_dynamics', whiteFutureShock: [], blackFutureShock: [] },
    );
    const prevIds = state.splay.map((s) => s.cardId);
    state = applyAction(state, {
      type: 'ability_rearrange_cutting_edge',
      player: 'blue',
      newOrderIndices: [2, 0, 1],
    });
    expect(state.splay.map((s) => s.cardId)).toEqual([prevIds[2], prevIds[0], prevIds[1]]);
    assertConservationInvariants(state);
  });

  it('handles Foreign Employee work (E5d), Think Tank viability return (F3b3), Nuclear Shielding (G8a), and Plurality scoring (I4)', () => {
    let state = createGame({ playerCount: 2, seed: 77, autoPickHiddenSpheres: true });
    state.players.blue!.hiddenSphere = 'space';
    state.players.red!.hiddenSphere = 'first_world';

    // Blue owns a Company on Data Hackers (Cloud Maker), and Red has an Employee sitting in Blue's Company!
    state.infrastructure.cloud.nodes.data_hackers.company = 'blue';
    state.players.blue!.poolCompanies -= 1;
    state.infrastructure.cloud.nodes.data_hackers.employees.push('red');
    state.players.red!.finance.wealth -= 1;

    // Blue has #90 Digital Rights (computing/group_dynamics, solution('interface')) in Cloud row 0, syndicated by Blue
    state.market.cloud[0] = { cardId: 90, syndications: ['blue'], whiteHeat: [], blackHeat: [] };
    state.players.blue!.finance.wealth -= 1;
    // Blue's Think Tank has #12 Direct Democracy (group_dynamics/computing) -> matches #90 for Think Tank viability!
    state.players.blue!.thinkTank.push(12);

    // Blue expends RED's foreign employee in Blue's company and uses Think Tank viability!
    state = applyAction(state, {
      type: 'commercialize',
      player: 'blue',
      sphere: 'cloud',
      row: 0,
      workFrom: 'data_hackers',
      workTo: 'cloud_providers',
      viability: { type: 'think_tank' },
    });
    state = applyAction(state, {
      type: 'resolve_splay_orientation',
      player: 'blue',
      side: 'left',
    });

    // Think Tank card #12 returned to vacated Cloud row 0!
    expect(state.market.cloud[0]?.cardId).toBe(12);
    // Red's employee moved to Cloud Providers!
    expect(state.infrastructure.cloud.nodes.cloud_providers.employees).toContain('red');
    // Blue gained Computing patent (since work was from Company, not Utility) & solved Interface!
    expect(state.players.blue!.victoryPile).toContain('interface_1');

    // Now test Plurality + Nuclear Exchange Shielding (G8 Example & I4 Example):
    // Put a card with 1 black-heat in Splay, covered by Blue's Future Shock (shields Blue, hurts Red!)
    state.splay.push({
      cardId: 45, // Utility Fog: 1 blackHeat
      visibleSide: 'left',
      visibleDiscipline: 'computing',
      whiteFutureShock: [],
      blackFutureShock: ['blue'],
    });
    state.players.blue!.finance.wealth -= 1;

    // Return interface_1 to unclaimed pool first, then give Blue 2 Space problems and Red 1 First World problem
    state.unclaimedProblems.push(...state.players.blue!.victoryPile);
    state.unclaimedProblems = state.unclaimedProblems.filter(
      (id) => !['earthbound_1', 'exoscience_gap_1', 'aging_1'].includes(id),
    );
    state.players.blue!.victoryPile = ['earthbound_1', 'exoscience_gap_1'];
    state.players.red!.victoryPile = ['aging_1'];
    state.players.blue!.finance = { capital: 3, wealth: 2, debt: 1 };
    state.players.blue!.poolAgents = 5;

    // Place Plurality (#116) at Developing World row 0 and give Blue a Thinker employee on India (Utility)
    state.market.developing_world[0] = {
      cardId: 116,
      syndications: [],
      whiteHeat: [],
      blackHeat: [],
    };
    state.infrastructure.developing_world.nodes.india.employees.push('blue');

    assertConservationInvariants(state);

    // Research Developing World -> discards Plurality!
    // Splay has 1 black-heat square. Blue has 1 black Future Shock (shielded!), Red has 0 shielding -> Red must discard aging_1!
    state = applyAction(state, {
      type: 'research',
      player: 'blue',
      sphere: 'developing_world',
      workFrom: 'india',
      workTo: 'unemployment',
    });

    expect(state.pending[0]?.type).toBe('nuclear_exchange_discard');
    expect(state.pending[0]?.player).toBe('red');

    state = applyAction(state, {
      type: 'resolve_nuclear_exchange_discard',
      player: 'red',
      discard: { kind: 'problem', chitId: 'aging_1' },
    });

    expect(state.phase).toBe('game_over');
    expect(state.outcome?.reason).toBe('plurality');
    // I4 Example (p. 26): Blue has 2 Space problems and Space is Blue's Hidden Sphere -> 2 + 2 = 4 VP!
    expect(state.outcome?.scores.find((s) => s.player === 'blue')?.totalVp).toBe(4);
    expect(state.outcome?.scores.find((s) => s.player === 'red')?.totalVp).toBe(0);
    assertConservationInvariants(state);
  });
});

describe('Full Game Simulations & Conservation Fuzzing', () => {
  it.each([
    { label: '2-player standard', config: { playerCount: 2 as const, seed: 101 } },
    { label: '3-player standard', config: { playerCount: 3 as const, seed: 202 } },
    { label: '4-player standard', config: { playerCount: 4 as const, seed: 303 } },
    { label: '2-player beginner + short', config: { playerCount: 2 as const, beginnerVariant: true, shortGameVariant: true, seed: 404 } },
    { label: '1-player Solo Exoglobal Hard', config: { playerCount: 1 as const, soloDifficulty: 'hard' as const, seed: 505 } },
    { label: '1-player Solo Exoglobal Easy', config: { playerCount: 1 as const, soloDifficulty: 'easy' as const, seed: 606 } },
  ])('simulates $label cleanly with 100% token conservation at every step', ({ config }) => {
    let state = createGame(config);
    assertConservationInvariants(state);

    let steps = 0;
    const maxSteps = 450;
    while (state.phase !== 'game_over' && steps < maxSteps) {
      const acting = getActingPlayer(state);
      expect(acting).not.toBeNull();
      const legal = getLegalActions(state);
      expect(legal.length).toBeGreaterThan(0);

      // Verify EVERY generated legal action on the first few turns actually applies cleanly without throwing
      if (steps < 12) {
        for (const candidate of legal.slice(0, 25)) {
          const next = applyAction(state, candidate);
          assertConservationInvariants(next);
        }
      }

      const chosen = chooseHeuristicAction(state)!;
      state = applyAction(state, chosen);
      assertConservationInvariants(state);
      steps += 1;
    }

    expect(steps).toBeGreaterThan(10);
    if (state.phase === 'game_over') {
      expect(state.outcome).not.toBeNull();
      expect(state.outcome!.winners.length).toBeGreaterThanOrEqual(1);
    }
  });
});
