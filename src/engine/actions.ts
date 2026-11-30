import { CARD_BY_ID } from '../data/cards';
import { DISCIPLINE_TO_SPHERE, INFRASTRUCTURES, SPHERE_ORDER } from '../data/infrastructures';
import { PROBLEM_BY_ID } from '../data/problems';
import {
  applyPaymentAndInstall,
  cloneState,
  countAllPlayerCompanies,
  countPlayerCompaniesInSphere,
  divestAgent,
  getActingPlayer,
  getHireCost,
  getPlayer,
  getSyndicateCost,
  getUncoveredBarrierCount,
  getValidExpendituresInSphere,
  getViabilityOptions,
  hasAbility,
  installAgentsFromBoard,
  sameDisciplinePair,
} from './helpers';
import { endGame, hasSingularityChain, updateRegimeFromSplay } from './scoring';
import { runExoglobalTurn } from './solo';
import {
  AtomicImpact,
  BarrierId,
  Discipline,
  GameAction,
  GameState,
  PlayerColor,
  SphereId,
  WorkType,
} from './types';

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) {
    throw new Error(msg);
  }
}

function getEligibleStartupBarriers(
  state: GameState,
  sphere: SphereId,
  side: WorkType,
  brashBarrier?: BarrierId,
): BarrierId[] {
  const infraDef = INFRASTRUCTURES[sphere];
  const infraState = state.infrastructure[sphere];
  const result: BarrierId[] = [];
  for (const n of infraDef.nodes) {
    if (n.kind !== 'barrier') continue;
    const bId = n.id as BarrierId;
    const occupied = infraState.nodes[bId].company !== null;
    if (bId === brashBarrier) {
      result.push(bId);
    } else if (!occupied && n.companySides.includes(side)) {
      result.push(bId);
    }
  }
  return result;
}

function hasUncoveredBlackHeatAnywhere(state: GameState): boolean {
  for (const s of SPHERE_ORDER) {
    for (const slot of state.market[s]) {
      if (!slot) continue;
      const def = CARD_BY_ID[slot.cardId];
      if (slot.blackHeat.length < def.blackHeat) return true;
    }
  }
  for (const sc of state.splay) {
    const def = CARD_BY_ID[sc.cardId];
    if (sc.blackFutureShock.length < def.blackHeat) return true;
  }
  return false;
}

function hasAnyDivestableHeatOrFutureShock(
  state: GameState,
  excludeCardId?: number,
): boolean {
  for (const s of SPHERE_ORDER) {
    for (const slot of state.market[s]) {
      if (!slot || slot.cardId === excludeCardId) continue;
      if (slot.whiteHeat.length > 0 || slot.blackHeat.length > 0) return true;
    }
  }
  for (const sc of state.splay) {
    if (sc.cardId === excludeCardId) continue;
    if (sc.whiteFutureShock.length > 0 || sc.blackFutureShock.length > 0) return true;
  }
  return false;
}

export function enqueueNuclearExchange(state: GameState, sphere: SphereId): void {
  // G8: Total black-heat squares visible in the Splay before the impact is enacted
  const totalBlackSquaresInSplay = state.splay.reduce(
    (sum, sc) => sum + CARD_BY_ID[sc.cardId].blackHeat,
    0,
  );
  if (totalBlackSquaresInSplay <= 0) return;

  for (const color of state.turnOrder) {
    if (hasAbility(state, color, 'ignore_nuclear_exchange')) continue;
    const p = getPlayer(state, color);
    const shielding = state.splay.reduce(
      (sum, sc) => sum + sc.blackFutureShock.filter((c) => c === color).length,
      0,
    );
    const losses = Math.max(0, totalBlackSquaresInSplay - shielding);
    if (losses <= 0) continue;

    const countEntities = (): number => {
      const comps = countPlayerCompaniesInSphere(state, color, sphere);
      const probs = p.victoryPile.filter((id) => PROBLEM_BY_ID[id]?.sphere === sphere).length;
      return comps + probs;
    };

    const actualLosses = Math.min(losses, countEntities());
    if (actualLosses <= 0) continue;

    if (p.isBot) {
      // Bots discard automatically (Problems first, then Companies)
      let rem = actualLosses;
      while (rem > 0) {
        const pIdx = p.victoryPile.findIndex((id) => PROBLEM_BY_ID[id]?.sphere === sphere);
        if (pIdx !== -1) {
          const [lostChit] = p.victoryPile.splice(pIdx, 1);
          state.unclaimedProblems.push(lostChit);
          rem -= 1;
          continue;
        }
        const bNode = INFRASTRUCTURES[sphere].nodes.find(
          (n) => state.infrastructure[sphere].nodes[n.id].company === color,
        );
        if (bNode) {
          state.infrastructure[sphere].nodes[bNode.id].company = null;
          p.poolCompanies += 1;
          rem -= 1;
          continue;
        }
        break;
      }
    } else {
      state.pending.push({
        type: 'nuclear_exchange_discard',
        player: color,
        sphere,
        remaining: actualLosses,
      });
    }
  }
}

function checkSurgeAfterSyndicate(
  state: GameState,
  player: PlayerColor,
  sphere: SphereId,
  fromRow: number,
  cardId: number,
): void {
  const def = CARD_BY_ID[cardId];
  const allowed: Discipline[] = [];
  if (state.regime === 'transbiology') {
    if (def.leftDiscipline) allowed.push(def.leftDiscipline);
    if (def.rightDiscipline && !allowed.includes(def.rightDiscipline)) {
      allowed.push(def.rightDiscipline);
    }
  } else if (def.surge) {
    allowed.push(def.surge.discipline);
  }
  if (allowed.length === 0) return;

  const p = getPlayer(state, player);
  const totalBoardCubes = p.finance.capital + p.finance.wealth + p.finance.debt;
  const ignoreHeat = hasAbility(state, player, 'ignore_heat_on_syndicate');

  // Check if at least one valid surge target exists above `fromRow`
  let hasTarget = false;
  for (let r = fromRow + 1; r <= state.maxMarketRow; r++) {
    const slot = state.market[sphere][r];
    if (!slot || slot.syndications.includes(player)) continue;
    const tDef = CARD_BY_ID[slot.cardId];
    if (!tDef.leftDiscipline || !tDef.rightDiscipline) continue;
    const matchesColor =
      allowed.includes(tDef.leftDiscipline) || allowed.includes(tDef.rightDiscipline);
    if (!matchesColor) continue;
    const mandatoryWhite = ignoreHeat ? 0 : Math.max(0, tDef.whiteHeat - slot.whiteHeat.length);
    if (totalBoardCubes >= 1 + mandatoryWhite) {
      hasTarget = true;
      break;
    }
  }

  if (hasTarget) {
    state.pending.unshift({
      type: 'surge_syndicate',
      player,
      sphere,
      fromRow,
      allowedDisciplines: allowed,
    });
  }
}

function executeAtomicImpact(state: GameState, imp: AtomicImpact): void {
  const ctx = state.pendingCommercialize!;
  const player = ctx.player;
  const p = getPlayer(state, player);
  const cardDef = CARD_BY_ID[ctx.cardId];

  switch (imp.type) {
    case 'growth': {
      if (p.poolAgents > 0) {
        p.poolAgents -= 1;
        p.finance.wealth += 1;
        state.log.push(`${p.name} gained 1 Growth Agent into Wealth.`);
      }
      break;
    }

    case 'solution': {
      const unclaimedIdx = state.unclaimedProblems.findIndex(
        (id) => PROBLEM_BY_ID[id]?.type === imp.problem,
      );
      if (unclaimedIdx !== -1) {
        const [chitId] = state.unclaimedProblems.splice(unclaimedIdx, 1);
        p.victoryPile.push(chitId);
        state.log.push(`${p.name} solved ${PROBLEM_BY_ID[chitId].name}.`);
      } else if (hasAbility(state, player, 'steal_solved_problem')) {
        // #080 Cultural Autodidacticism: gain solved problem from its current holder
        const holders: { owner: PlayerColor; chitId: string }[] = [];
        for (const c of state.turnOrder) {
          if (c === player) continue;
          const op = getPlayer(state, c);
          for (const cid of op.victoryPile) {
            if (PROBLEM_BY_ID[cid]?.type === imp.problem) {
              holders.push({ owner: c, chitId: cid });
            }
          }
        }
        if (holders.length === 1) {
          const h = holders[0];
          const op = getPlayer(state, h.owner);
          op.victoryPile = op.victoryPile.filter((x) => x !== h.chitId);
          p.victoryPile.push(h.chitId);
          state.log.push(`${p.name} claimed ${PROBLEM_BY_ID[h.chitId].name} from ${op.name}.`);
        } else if (holders.length > 1) {
          state.pending.push({
            type: 'steal_problem',
            player,
            problem: imp.problem,
            holders,
          });
        }
      }
      break;
    }

    case 'wild_problem': {
      if (state.unclaimedProblems.length === 1) {
        const chitId = state.unclaimedProblems.pop()!;
        p.victoryPile.push(chitId);
        state.log.push(`${p.name} solved ${PROBLEM_BY_ID[chitId].name} (Wild).`);
      } else if (state.unclaimedProblems.length > 1) {
        state.pending.push({
          type: 'wild_problem',
          player,
          cardId: ctx.cardId,
        });
      }
      break;
    }

    case 'company': {
      const eligible = getEligibleStartupBarriers(
        state,
        imp.sphere,
        imp.side,
        imp.brashBarrier,
      );
      // G3c Business Saturation: if all available barriers are occupied, no effect
      if (eligible.length === 0) break;

      const currentComps = countAllPlayerCompanies(state, player);
      if (currentComps >= 4) {
        // Check if any opponent has #101 Separation of Business & State
        const blockedByOpponent = state.turnOrder.some(
          (c) => c !== player && hasAbility(state, c, 'block_opponent_tycoon'),
        );
        if (!blockedByOpponent) {
          // I1d / F3j: Establish 5th company -> Tycoon victory!
          ctx.establishedFifthCompany = true;
          state.log.push(`${p.name} established a 5th Company!`);
          break;
        }
        // Glossary Token Management: if blocked from victory by an ability, remove an old company for the new company
        const ownedLocations: { sphere: SphereId; barrier: BarrierId }[] = [];
        for (const s of SPHERE_ORDER) {
          for (const n of INFRASTRUCTURES[s].nodes) {
            if (state.infrastructure[s].nodes[n.id].company === player) {
              ownedLocations.push({ sphere: s, barrier: n.id as BarrierId });
            }
          }
        }
        state.pending.push({
          type: 'company_startup',
          player,
          sphere: imp.sphere,
          side: imp.side,
          brashBarrier: imp.brashBarrier,
          eligibleBarriers: eligible,
          mustRelocateFrom: ownedLocations,
        });
        break;
      }

      if (eligible.length === 1) {
        placeCompanyOnBarrier(state, player, imp.sphere, eligible[0]);
      } else {
        state.pending.push({
          type: 'company_startup',
          player,
          sphere: imp.sphere,
          side: imp.side,
          brashBarrier: imp.brashBarrier,
          eligibleBarriers: eligible,
        });
      }
      break;
    }

    case 'social_resilience': {
      if (hasAnyDivestableHeatOrFutureShock(state, ctx.cardId)) {
        state.pending.push({
          type: 'social_resilience',
          player,
          excludeMarketCardId: ctx.cardId,
        });
      }
      break;
    }

    case 'disruption': {
      const d1 = cardDef.leftDiscipline!;
      const d2 = cardDef.rightDiscipline!;
      if (d1 === d2) {
        ctx.forcedSide = 'left';
        executeDisruptionForDiscipline(state, player, d1);
      } else {
        state.pending.push({
          type: 'disruption_discipline',
          player,
          cardId: ctx.cardId,
          options: [d1, d2],
        });
      }
      break;
    }

    case 'recession': {
      // G6: Only occurs if the Idea being commercialized has NO Heat on its black-heat square
      if (cardDef.blackHeat > 0 && ctx.blackHeat.length === 0) {
        state.log.push(`Exoglobal Recession triggered!`);
        for (const c of state.turnOrder) {
          const cp = getPlayer(state, c);
          if (cp.isBot) {
            // K5 Note: Exoglobals lose a Company instead of an Employee
            for (const s of SPHERE_ORDER) {
              const bNode = INFRASTRUCTURES[s].nodes.find(
                (n) => state.infrastructure[s].nodes[n.id].company === c,
              );
              if (bNode) {
                state.infrastructure[s].nodes[bNode.id].company = null;
                cp.poolCompanies += 1;
                break;
              }
            }
          } else {
            const hasEmp = SPHERE_ORDER.some((s) => {
              const inf = state.infrastructure[s];
              return (
                inf.unemployment.includes(c) ||
                Object.values(inf.nodes).some((n) => n.employees.includes(c))
              );
            });
            if (hasEmp) {
              state.pending.push({ type: 'recession_discard', player: c });
            }
          }
        }
      }
      break;
    }

    case 'defusal_growth': {
      if (p.poolAgents > 0 && hasUncoveredBlackHeatAnywhere(state)) {
        state.pending.push({
          type: 'defusal_growth',
          player,
        });
      }
      break;
    }

    case 'nuclear_exchange': {
      enqueueNuclearExchange(state, imp.sphere);
      break;
    }

    case 'game_end': {
      // G9: Game ends immediately with Tipping Point Scoring (without placing card in Splay)
      endGame(state, 'tipping_point');
      break;
    }
  }
}

function placeCompanyOnBarrier(
  state: GameState,
  player: PlayerColor,
  sphere: SphereId,
  barrier: BarrierId,
): void {
  const ns = state.infrastructure[sphere].nodes[barrier];
  if (ns.company) {
    getPlayer(state, ns.company).poolCompanies += 1;
  }
  const p = getPlayer(state, player);
  p.poolCompanies -= 1;
  ns.company = player;
  const bDef = INFRASTRUCTURES[sphere].nodes.find((n) => n.id === barrier)!;
  state.log.push(`${p.name} established a Company on ${bDef.name} (${INFRASTRUCTURES[sphere].name}).`);
}

function executeDisruptionForDiscipline(
  state: GameState,
  player: PlayerColor,
  discipline: Discipline,
): void {
  // G5a: Patent Kill - divest all Patents in the disruptive discipline
  for (const owner of state.patents[discipline]) {
    divestAgent(state, owner);
  }
  state.patents[discipline] = [];
  state.log.push(`Disruption (${discipline}): all ${discipline} Patents divested.`);

  // G5b: Splay Kill - choose 1 Splay card with `discipline` visible and discard it
  const matchingIndices: number[] = [];
  state.splay.forEach((sc, idx) => {
    if (sc.visibleDiscipline === discipline) matchingIndices.push(idx);
  });

  if (matchingIndices.length === 1) {
    killSplayCardAtIndex(state, matchingIndices[0]);
  } else if (matchingIndices.length > 1) {
    state.pending.push({
      type: 'disruption_splay_kill',
      player,
      discipline,
      eligibleSplayIndices: matchingIndices,
    });
  }
}

function killSplayCardAtIndex(state: GameState, splayIndex: number): void {
  const [removed] = state.splay.splice(splayIndex, 1);
  for (const owner of [...removed.whiteFutureShock, ...removed.blackFutureShock]) {
    divestAgent(state, owner);
  }
  state.discardPile.push(removed.cardId);
  state.log.push(`Disruption discarded ${CARD_BY_ID[removed.cardId].name} from the Splay.`);
}

/**
 * Advances the active Commercialize impact pipeline until either a PendingChoice is needed
 * or commercialization finishes (F3f - F3j).
 */
export function advanceCommercializePipeline(state: GameState): void {
  while (state.pendingCommercialize && state.pending.length === 0 && state.phase === 'playing') {
    const ctx = state.pendingCommercialize;
    if (ctx.remainingSteps.length > 0) {
      const nextStep = ctx.remainingSteps.shift()!;
      if (nextStep.kind === 'or') {
        state.pending.push({
          type: 'impact_or',
          player: ctx.player,
          cardId: ctx.cardId,
          options: nextStep.options,
        });
        return;
      } else {
        executeAtomicImpact(state, nextStep.impact);
        if ((state.phase as string) === 'game_over' || state.pending.length > 0) {
          return;
        }
      }
      continue;
    }

    // All impacts complete! Proceed to F3f Orientation -> F3g Future Shock -> F3h Patents -> F3i Regime -> F3j Endgame
    const cardDef = CARD_BY_ID[ctx.cardId];
    const canPlaceAnywhere =
      ctx.cardId === 15
        ? !state.config.beginnerVariant
        : hasAbility(state, ctx.player, 'place_anywhere_in_splay');

    const sameColor = cardDef.leftDiscipline === cardDef.rightDiscipline;
    const determinedSide: 'left' | 'right' | undefined =
      ctx.forcedSide ?? (sameColor ? 'left' : undefined);

    if (determinedSide && !canPlaceAnywhere) {
      finalizeCommercializeIntoSplay(state, determinedSide, state.splay.length);
      return;
    }

    state.pending.push({
      type: 'splay_orientation',
      player: ctx.player,
      cardId: ctx.cardId,
      forcedSide: determinedSide,
      canPlaceAnywhere,
    });
    return;
  }
}

function finalizeCommercializeIntoSplay(
  state: GameState,
  side: 'left' | 'right',
  insertIndex: number,
): void {
  const ctx = state.pendingCommercialize!;
  state.pendingCommercialize = undefined;
  const cardDef = CARD_BY_ID[ctx.cardId];
  const visibleDiscipline = side === 'left' ? cardDef.leftDiscipline! : cardDef.rightDiscipline!;

  const clampedIndex = Math.max(0, Math.min(state.splay.length, insertIndex));
  state.splay.splice(clampedIndex, 0, {
    cardId: ctx.cardId,
    visibleSide: side,
    visibleDiscipline,
    whiteFutureShock: [...ctx.whiteHeat],
    blackFutureShock: [...ctx.blackHeat],
  });

  // F3h: Patent Generation
  const canGainUtilityPatents = hasAbility(state, ctx.player, 'patents_from_utility_work');
  if (!ctx.fromUtility || canGainUtilityPatents) {
    // Note: if #061 is active for ctx.player and work was from Utility, ctx.player gains Patent;
    // any other players on the card still follow F3h (or gain patents per F3h).
    for (const owner of ctx.syndications) {
      if (ctx.fromUtility && owner !== ctx.player && !hasAbility(state, owner, 'patents_from_utility_work')) {
        divestAgent(state, owner);
      } else {
        const ownerState = getPlayer(state, owner);
        if (ownerState.isBot) {
          divestAgent(state, owner);
        } else {
          state.patents[visibleDiscipline].push(owner);
        }
      }
    }
  } else {
    for (const owner of ctx.syndications) {
      divestAgent(state, owner);
    }
  }

  state.log.push(
    `${getPlayer(state, ctx.player).name} commercialized ${cardDef.name} (${visibleDiscipline} visible).`,
  );

  // F3i: Regime Change
  updateRegimeFromSplay(state);

  // F3j: Endgame Check (Tycoon & Singularity)
  if (ctx.establishedFifthCompany) {
    endGame(state, 'tycoon', ctx.player);
    return;
  }
  if (hasSingularityChain(state.splay)) {
    endGame(state, 'singularity');
  }
}

function advanceTurnToNextPlayer(state: GameState): void {
  if (state.phase !== 'playing') return;

  if (state.config.soloMode) {
    // K5: Human turn -> one Exoglobal turn -> Human turn
    state.round += 1;
    runExoglobalTurn(state, enqueueNuclearExchange);
    if ((state.phase as string) === 'game_over') return;
    state.actionsRemaining = 2;
    return;
  }

  const nextIdx = (state.activePlayerIndex + 1) % state.turnOrder.length;
  if (nextIdx === 0) {
    state.round += 1;
  }
  state.activePlayerIndex = nextIdx;
  state.actionsRemaining = 2;
}

/**
 * Pure, immutable state transition: applies `action` to a clone of `prevState` and returns the new `GameState`.
 * Throws a descriptive Error if the action is illegal.
 */
export function applyAction(prevState: GameState, action: GameAction): GameState {
  const state = cloneState(prevState);

  assert(state.phase !== 'game_over', 'Game is already over.');

  // Phase 1: Hidden Sphere selection (C7)
  if (state.phase === 'choose_hidden_sphere') {
    assert(
      action.type === 'choose_hidden_sphere',
      'Must choose Hidden Sphere before starting play.',
    );
    const p = getPlayer(state, action.player);
    assert(p.hiddenSphere === null, `Player ${action.player} already chose a Hidden Sphere.`);
    assert(
      p.hiddenSphereCandidateCards.includes(action.cardId),
      'Chosen card is not in your dealt Hidden Sphere candidates.',
    );
    const def = CARD_BY_ID[action.cardId];
    const disc = action.side === 'left' ? def.leftDiscipline! : def.rightDiscipline!;
    p.hiddenSphereCardId = action.cardId;
    p.hiddenSphere = DISCIPLINE_TO_SPHERE[disc];
    p.hiddenSphereCandidateCards = [];

    if (state.turnOrder.every((c) => getPlayer(state, c).hiddenSphere !== null)) {
      state.phase = 'playing';
      state.log.push('All players selected their Hidden Spheres. Round 1 begins!');
    }
    return state;
  }

  const acting = getActingPlayer(state);
  assert(acting === action.player, `Expected action from ${acting}, got ${action.player}.`);

  // Pending choice resolution
  if (state.pending.length > 0) {
    const pending = state.pending[0];
    applyPendingChoice(state, pending, action);
    if (state.pendingCommercialize && state.pending.length === 0 && state.phase === 'playing') {
      advanceCommercializePipeline(state);
    }
    return state;
  }

  // Regular Turn Actions
  const player = action.player;
  const p = getPlayer(state, player);

  if (action.type === 'end_turn') {
    state.log.push(`${p.name} ended their turn.`);
    advanceTurnToNextPlayer(state);
    return state;
  }

  // Free action check: Company Hiring into own Company (F4c) does not expend an action!
  const isFreeAction = action.type === 'hire' && Boolean(action.isCompanyHire);
  if (!isFreeAction) {
    assert(state.actionsRemaining > 0, 'No actions remaining this turn (you may End Turn or Company Hire).');
  }

  switch (action.type) {
    case 'fundraise': {
      // F1a: Voluntary Divestments (Market Syndications, Employees, Patents; NOT Heat or Future Shock)
      for (const dm of action.divestMarket ?? []) {
        const slot = state.market[dm.sphere]?.[dm.row];
        assert(slot, 'Invalid market slot for divestment.');
        const idx = slot.syndications.indexOf(player);
        assert(idx !== -1, 'No syndication of yours on that market card.');
        slot.syndications.splice(idx, 1);
        divestAgent(state, player);
      }
      for (const de of action.divestEmployees ?? []) {
        const inf = state.infrastructure[de.sphere];
        if (de.location === 'unemployment') {
          const idx = inf.unemployment.indexOf(player);
          assert(idx !== -1, 'No unemployed agent of yours in that sphere.');
          inf.unemployment.splice(idx, 1);
          divestAgent(state, player);
        } else {
          const ns = inf.nodes[de.location];
          assert(ns, 'Invalid infrastructure node.');
          const idx = ns.employees.indexOf(player);
          assert(idx !== -1, 'No employee of yours at that node.');
          ns.employees.splice(idx, 1);
          divestAgent(state, player);
        }
      }
      for (const dp of action.divestPatents ?? []) {
        const idx = state.patents[dp].indexOf(player);
        assert(idx !== -1, `No ${dp} Patent of yours to divest.`);
        state.patents[dp].splice(idx, 1);
        divestAgent(state, player);
      }

      // F1b: Collateral - pair up Capital and Debt into Wealth
      const pairs = Math.min(p.finance.capital, p.finance.debt);
      p.finance.capital -= pairs;
      p.finance.debt -= pairs;
      p.finance.wealth += pairs * 2;

      // F1c: Capital Accumulation - move all Wealth into Capital
      p.finance.capital += p.finance.wealth;
      p.finance.wealth = 0;

      state.actionsRemaining -= 1;
      state.log.push(
        `${p.name} performed Fundraiser (${p.finance.capital}/${p.finance.wealth}/${p.finance.debt}).`,
      );
      break;
    }

    case 'syndicate': {
      assert(
        action.row >= 0 && action.row <= state.maxMarketRow,
        'Market row out of range.',
      );
      const slot = state.market[action.sphere][action.row];
      assert(slot, 'Cannot syndicate an empty Market Gap.');
      const def = CARD_BY_ID[slot.cardId];
      assert(def.kind !== 'plurality', 'Cannot syndicate the Plurality card.');
      assert(!slot.syndications.includes(player), 'You already have a Syndication on this Idea.');

      const cost = getSyndicateCost(state, player, action.sphere, action.row);
      const uncoveredWhite = Math.max(0, def.whiteHeat - slot.whiteHeat.length);
      const uncoveredBlack = Math.max(0, def.blackHeat - slot.blackHeat.length);
      const ignoreHeat = hasAbility(state, player, 'ignore_heat_on_syndicate');

      const whiteToPlace = ignoreHeat
        ? Math.min(uncoveredWhite, Math.max(0, action.whiteHeatToPlace ?? 0))
        : uncoveredWhite;
      assert(
        ignoreHeat || whiteToPlace === uncoveredWhite,
        'Must cover all uncovered White-Heat icons.',
      );

      const blackToPlace = Math.min(uncoveredBlack, Math.max(0, action.blackHeatToPlace ?? 0));
      const totalCubesToInstall = 1 + whiteToPlace + blackToPlace;

      // Check #033 Neurohacking BEFORE adding our syndication
      const hadNeurohacking = hasAbility(state, player, 'return_other_syndications');

      const paid = applyPaymentAndInstall(
        state,
        player,
        cost,
        totalCubesToInstall,
        action.payment,
      );
      assert(paid, 'Insufficient funds or Agents to Syndicate.');

      if (hadNeurohacking && slot.syndications.length > 0) {
        for (const other of slot.syndications) {
          divestAgent(state, other);
        }
        slot.syndications = [];
      }

      slot.syndications.push(player);
      for (let i = 0; i < whiteToPlace; i++) slot.whiteHeat.push(player);
      for (let i = 0; i < blackToPlace; i++) slot.blackHeat.push(player);

      // If card #033 itself was just syndicated, check if its ability triggers on itself?
      // "When you syndicate a card, return any other syndication cubes on it." (Only active once syndicated)
      state.actionsRemaining -= 1;
      state.log.push(`${p.name} syndicated ${def.name} for $${cost}.`);

      checkSurgeAfterSyndicate(state, player, action.sphere, action.row, def.id);
      break;
    }

    case 'commercialize': {
      const slot = state.market[action.sphere]?.[action.row];
      assert(slot, 'No card at that Market slot to commercialize.');
      const def = CARD_BY_ID[slot.cardId];
      assert(def.kind !== 'plurality', 'The Plurality card cannot be commercialized.');

      const hasQuorum =
        def.kind === 'idea' && hasAbility(state, player, 'exocortex_quorum');
      const isSyndicated =
        state.config.beginnerVariant || slot.syndications.includes(player) || hasQuorum;
      assert(isSyndicated, 'You must syndicate this Idea before commercializing it.');

      // Validate Viability (F3b)
      const viableOptions = getViabilityOptions(state, player, def);
      const matchingViability = viableOptions.find((v) => {
        if (v.type !== action.viability.type) return false;
        if (v.type === 'patents' && action.viability.type === 'patents') {
          return sameDisciplinePair(
            v.patents[0],
            v.patents[1],
            action.viability.patents[0],
            action.viability.patents[1],
          );
        }
        return true;
      });
      assert(matchingViability, 'Selected Viability method is not valid for this Idea.');

      // Validate Work Production (F3d & #067 Self-Configuring Mod-Bots)
      const workSphere = action.workSphere ?? action.sphere;
      if (workSphere !== action.sphere) {
        assert(
          hasAbility(state, player, 'maker_work_any_sphere'),
          'Maker Work must be in the Idea’s Sphere unless #067 Self-Configuring Mod-Bots is active.',
        );
      }

      const validExps = getValidExpendituresInSphere(state, player, workSphere, 'maker');
      const exp = validExps.find((e) => e.from === action.workFrom && e.to === action.workTo);
      assert(exp, 'Invalid Maker Work expenditure.');

      // Reckon Barrier Cost BEFORE Work Production (Glossary: Barrier Cost)
      const baseBarrierCost = getUncoveredBarrierCount(state, action.sphere);
      const isSubsidized =
        exp.isNodeSubsidized ||
        state.regime === 'assembly' ||
        (state.regime === 'globalization' && action.sphere === 'developing_world');
      const moneyCost = isSubsidized ? baseBarrierCost : baseBarrierCost * 2;

      // Note: Do not allow selling the exact Patents needed for Patent Viability!
      if (action.viability.type === 'patents' && action.payment?.sellPatents?.length) {
        const needed: Record<Discipline, number> = {
          transbiology: 0,
          group_dynamics: 0,
          computing: 0,
          assembly: 0,
        };
        for (const d of action.viability.patents) needed[d] += 1;
        for (const d of action.payment.sellPatents) needed[d] += 1;
        for (const d of Object.keys(needed) as Discipline[]) {
          const owned = state.patents[d].filter((c) => c === player).length;
          assert(owned >= needed[d], `Cannot both sell and divest the same ${d} Patent.`);
        }
      }

      const paid = applyPaymentAndInstall(state, player, moneyCost, 0, action.payment);
      assert(paid, `Insufficient funds to pay Commercialize Barrier Cost ($${moneyCost}).`);

      // Execute Viability cost (divest 2 Patents OR move Think Tank into vacated Market slot)
      if (action.viability.type === 'patents') {
        for (const d of action.viability.patents) {
          const idx = state.patents[d].indexOf(player);
          assert(idx !== -1, `Missing ${d} Patent for viability.`);
          state.patents[d].splice(idx, 1);
          divestAgent(state, player);
        }
      }

      // Execute Maker Work Expenditure
      const wInfra = state.infrastructure[workSphere];
      const fromNs = wInfra.nodes[exp.from];
      const empIdx = fromNs.employees.indexOf(exp.movingEmployeeColor);
      fromNs.employees.splice(empIdx, 1);
      if (exp.to === 'unemployment') {
        wInfra.unemployment.push(exp.movingEmployeeColor);
      } else {
        wInfra.nodes[exp.to].employees.push(exp.movingEmployeeColor);
      }

      // Vacate Market slot (or replace with Think Tank card per F3b3!)
      if (action.viability.type === 'think_tank') {
        const ttCardId = p.thinkTank.pop()!;
        state.market[action.sphere][action.row] = {
          cardId: ttCardId,
          syndications: [],
          whiteHeat: [],
          blackHeat: [],
        };
      } else {
        state.market[action.sphere][action.row] = null;
      }

      state.actionsRemaining -= 1;

      state.pendingCommercialize = {
        player,
        cardId: def.id,
        sphere: action.sphere,
        row: action.row,
        fromUtility: exp.fromUtility,
        syndications: [...slot.syndications],
        whiteHeat: [...slot.whiteHeat],
        blackHeat: [...slot.blackHeat],
        remainingSteps: structuredClone(def.impacts),
        establishedFifthCompany: false,
      };

      advanceCommercializePipeline(state);
      break;
    }

    case 'hire': {
      const nodeDef = INFRASTRUCTURES[action.sphere].nodes.find(
        (n) => n.id === action.targetNode,
      );
      assert(nodeDef, 'Invalid Infrastructure space.');
      const inf = state.infrastructure[action.sphere];
      const ns = inf.nodes[action.targetNode];

      if (action.isCompanyHire) {
        assert(
          nodeDef.kind === 'barrier' && ns.company === player,
          'Free Company Hiring is only allowed into your own Company.',
        );
      }

      if (nodeDef.kind === 'utility') {
        assert(!ns.employees.includes(player), 'You already have an Employee in this Utility.');
      } else {
        assert(ns.employees.length === 0, 'This Barrier/Company already holds an Employee.');
        // K4b: Cannot hire into an Exoglobal bot company
        assert(
          !(ns.company && state.players[ns.company]?.isBot),
          'Cannot hire into an Exoglobal Company.',
        );
      }

      const cost = getHireCost(state, player, action.sphere, action.targetNode);
      if (action.source === 'unemployment') {
        const uIdx = inf.unemployment.indexOf(player);
        assert(uIdx !== -1, 'You have no unemployed Agent in this Sphere.');
        const paid = applyPaymentAndInstall(state, player, cost, 0, action.payment);
        assert(paid, `Insufficient funds to Hire ($${cost}).`);
        inf.unemployment.splice(uIdx, 1);
      } else {
        const paid = applyPaymentAndInstall(state, player, cost, 1, action.payment);
        assert(paid, `Insufficient funds or Agents to Hire ($${cost}).`);
      }

      ns.employees.push(player);
      if (!action.isCompanyHire) {
        state.actionsRemaining -= 1;
      }
      state.log.push(
        `${p.name} hired an Employee into ${nodeDef.name} (${INFRASTRUCTURES[action.sphere].name})${action.isCompanyHire ? ' [Company Hire]' : ''}.`,
      );
      break;
    }

    case 'research': {
      const validExps = getValidExpendituresInSphere(state, player, action.sphere, 'thinker');
      const exp = validExps.find((e) => e.from === action.workFrom && e.to === action.workTo);
      assert(exp, 'Invalid Thinker Work expenditure.');

      // Find lowermost card in `action.sphere` (if any)
      let lowestRow = -1;
      for (let r = 0; r <= state.maxMarketRow; r++) {
        if (state.market[action.sphere][r] !== null) {
          lowestRow = r;
          break;
        }
      }

      const lowestSlot = lowestRow >= 0 ? state.market[action.sphere][lowestRow]! : null;
      const lowestDef = lowestSlot ? CARD_BY_ID[lowestSlot.cardId] : null;

      // F5d: Tipping Point requires your Syndication to research
      if (lowestDef?.kind === 'tipping_point') {
        assert(
          lowestSlot!.syndications.includes(player),
          'To research a Tipping Point out of the Market, you must first have it syndicated.',
        );
      }

      // Reckon Barrier Cost BEFORE Work Production (H3d: Computing Regime makes Research cost $0)
      const baseBarrierCost = getUncoveredBarrierCount(state, action.sphere);
      const isSubsidized =
        exp.isNodeSubsidized ||
        (state.regime === 'globalization' && action.sphere === 'developing_world');
      const moneyCost =
        state.regime === 'computing'
          ? 0
          : isSubsidized
            ? baseBarrierCost
            : baseBarrierCost * 2;

      const paid = applyPaymentAndInstall(state, player, moneyCost, 0, action.payment);
      assert(paid, `Insufficient funds to Research ($${moneyCost}).`);

      // Check #007 Reverse Cyborg BEFORE divesting syndications on researched Tipping Point
      const reverseCyborgActive = hasAbility(state, player, 'reverse_cyborg');

      // Expend Thinker Employee
      const inf = state.infrastructure[action.sphere];
      const fromNs = inf.nodes[exp.from];
      fromNs.employees.splice(fromNs.employees.indexOf(exp.movingEmployeeColor), 1);
      if (exp.to === 'unemployment') {
        inf.unemployment.push(exp.movingEmployeeColor);
      } else {
        inf.nodes[exp.to].employees.push(exp.movingEmployeeColor);
      }

      state.actionsRemaining -= 1;

      let hadOpponentCubes = false;
      if (lowestSlot && lowestDef) {
        hadOpponentCubes =
          lowestSlot.syndications.some((c) => c !== player) ||
          lowestSlot.whiteHeat.some((c) => c !== player) ||
          lowestSlot.blackHeat.some((c) => c !== player);

        state.market[action.sphere][lowestRow] = null;
        for (const owner of [
          ...lowestSlot.syndications,
          ...lowestSlot.whiteHeat,
          ...lowestSlot.blackHeat,
        ]) {
          divestAgent(state, owner);
        }

        // I4: Plurality researched!
        if (lowestDef.kind === 'plurality') {
          state.log.push(`${p.name} researched PLURALITY!`);
          for (const s of SPHERE_ORDER) {
            enqueueNuclearExchange(state, s);
          }
          if (state.pending.length === 0) {
            endGame(state, 'plurality');
          } else {
            // Mark that game ends in Plurality once Nuclear Exchange discards finish
            state.discardPile.push(lowestDef.id);
          }
          return state;
        }

        // #007 Reverse Cyborg + Tipping Point researched!
        if (lowestDef.kind === 'tipping_point' && reverseCyborgActive) {
          state.log.push(
            `${p.name} researched ${lowestDef.name} with Reverse Cyborg — Game Ends!`,
          );
          endGame(state, 'tipping_point');
          return state;
        }
      }

      // F5f: Slide all cards in column down to fill Gaps
      const remainingCards = state.market[action.sphere].filter(
        (x): x is NonNullable<typeof x> => x !== null,
      );
      for (let r = 0; r <= state.maxMarketRow; r++) {
        state.market[action.sphere][r] = r < remainingCards.length ? remainingCards[r] : null;
      }

      // F5g: Refresh Gaps from bottom to top from drawDeck
      for (let r = 0; r <= state.maxMarketRow; r++) {
        if (state.market[action.sphere][r] === null && state.drawDeck.length > 0) {
          const drawnId = state.drawDeck.shift()!;
          state.market[action.sphere][r] = {
            cardId: drawnId,
            syndications: [],
            whiteHeat: [],
            blackHeat: [],
          };
        }
      }

      state.log.push(
        `${p.name} researched ${INFRASTRUCTURES[action.sphere].name}${lowestDef ? ` (${lowestDef.name})` : ''}.`,
      );

      if (lowestDef) {
        const canGainPatents =
          (!exp.fromUtility || hasAbility(state, player, 'patents_from_utility_work')) &&
          p.finance.capital + p.finance.wealth + p.finance.debt > 0;
        const canClaimThinkTank = !hadOpponentCubes;

        if (!canGainPatents && !canClaimThinkTank) {
          state.discardPile.push(lowestDef.id);
        } else {
          state.pending.push({
            type: 'research_resolution',
            player,
            cardId: lowestDef.id,
            canGainPatents,
            canClaimThinkTank,
          });
        }
      }
      break;
    }

    case 'placate_heat': {
      const slot = state.market[action.sphere]?.[action.row];
      assert(slot, 'No Market card at that slot.');
      const arr = action.heatKind === 'white' ? slot.whiteHeat : slot.blackHeat;
      const idx = arr.indexOf(player);
      assert(idx !== -1, `You have no ${action.heatKind} Heat on that card.`);
      arr.splice(idx, 1);
      divestAgent(state, player);
      state.actionsRemaining -= 1;
      state.log.push(`${p.name} placated 1 Heat on ${CARD_BY_ID[slot.cardId].name}.`);
      break;
    }

    case 'import': {
      const slot = state.market[action.fromSphere]?.[action.fromRow];
      assert(slot, 'No Market card at source slot to Import.');
      const def = CARD_BY_ID[slot.cardId];
      const hasOpponentCube =
        slot.syndications.some((c) => c !== player) ||
        slot.whiteHeat.some((c) => c !== player) ||
        slot.blackHeat.some((c) => c !== player);
      assert(!hasOpponentCube, 'Cannot Import a card that has opponent cubes on it.');

      if (action.destination.kind === 'gap') {
        assert(
          action.destination.toRow >= 0 && action.destination.toRow <= state.maxMarketRow,
          'Destination row out of range.',
        );
        assert(
          state.market[action.destination.toSphere][action.destination.toRow] === null,
          'Import destination must be an empty Market Gap.',
        );
        state.market[action.fromSphere][action.fromRow] = null;
        state.market[action.destination.toSphere][action.destination.toRow] = slot;
        state.actionsRemaining -= 1;
        state.log.push(
          `${p.name} imported ${def.name} to ${INFRASTRUCTURES[action.destination.toSphere].name} (row ${action.destination.toRow}).`,
        );
      } else {
        // #018 Non-Invasive M.M.I.: pay Market Cost to move targeted card into your Think Tank
        assert(def.kind !== 'plurality', 'Cannot move Plurality into Think Tank.');
        assert(
          hasAbility(state, player, 'import_to_think_tank'),
          'Requires Non-Invasive M.M.I. ability to import into Think Tank.',
        );
        const cost = action.fromRow;
        const paid = applyPaymentAndInstall(
          state,
          player,
          cost,
          0,
          action.destination.payment,
        );
        assert(paid, `Insufficient funds to pay Market Cost ($${cost}) for Think Tank Import.`);

        state.market[action.fromSphere][action.fromRow] = null;
        for (const c of [...slot.syndications, ...slot.whiteHeat, ...slot.blackHeat]) {
          divestAgent(state, c);
        }
        p.thinkTank.push(slot.cardId);
        state.actionsRemaining -= 1;
        state.log.push(`${p.name} imported ${def.name} into their Think Tank for $${cost}.`);
      }
      break;
    }

    case 'ability_discard_think_tank': {
      // #014 Machine Ethics: As an action, discard any Think Tank with heat icons
      assert(
        hasAbility(state, player, 'discard_heat_think_tank_action'),
        'Requires Machine Ethics ability.',
      );
      const targetP = getPlayer(state, action.targetPlayer);
      assert(targetP.thinkTank.length > 0, 'Target player has no Think Tank card.');
      const topId = targetP.thinkTank[targetP.thinkTank.length - 1];
      const topDef = CARD_BY_ID[topId];
      assert(
        topDef.whiteHeat + topDef.blackHeat > 0,
        'Target Think Tank card has no heat icons.',
      );
      targetP.thinkTank.pop();
      state.discardPile.push(topId);
      state.actionsRemaining -= 1;
      state.log.push(`${p.name} discarded ${targetP.name}'s Think Tank (${topDef.name}).`);
      break;
    }

    case 'ability_rearrange_cutting_edge': {
      // #104 Truth Machine: As an action, rearrange the cards in the cutting edge
      assert(
        hasAbility(state, player, 'rearrange_cutting_edge_action'),
        'Requires Truth Machine ability.',
      );
      const edgeLen = Math.min(3, state.splay.length);
      assert(edgeLen >= 2, 'Cutting edge has fewer than 2 cards.');
      const startIdx = state.splay.length - edgeLen;
      const expectedIndices = Array.from({ length: edgeLen }, (_, i) => startIdx + i);
      assert(
        action.newOrderIndices.length === edgeLen &&
          expectedIndices.every((idx) => action.newOrderIndices.includes(idx)),
        'Invalid permutation of cutting edge indices.',
      );

      const reordered = action.newOrderIndices.map((idx) => state.splay[idx]);
      state.splay.splice(startIdx, edgeLen, ...reordered);
      state.actionsRemaining -= 1;
      state.log.push(`${p.name} rearranged the Cutting Edge using Truth Machine.`);
      updateRegimeFromSplay(state);
      if (hasSingularityChain(state.splay)) {
        endGame(state, 'singularity');
      }
      break;
    }

    case 'ability_splay_shift': {
      // #105, #106, #107, #108 Epic cards: move matching visible discipline in Splay to bottom
      assert(
        hasAbility(state, player, action.abilityId),
        `Requires ${action.abilityId} ability.`,
      );
      const discMap: Record<typeof action.abilityId, Discipline> = {
        splay_shift_transbiology_action: 'transbiology',
        splay_shift_assembly_action: 'assembly',
        splay_shift_group_dynamics_action: 'group_dynamics',
        splay_shift_computing_action: 'computing',
      };
      const targetDisc = discMap[action.abilityId];
      assert(
        action.splayIndex >= 0 && action.splayIndex < state.splay.length,
        'Invalid Splay index.',
      );
      const chosen = state.splay[action.splayIndex];
      assert(
        chosen.visibleDiscipline === targetDisc,
        `Chosen Splay card does not have ${targetDisc} visible.`,
      );

      state.splay.splice(action.splayIndex, 1);
      state.splay.push(chosen);
      state.actionsRemaining -= 1;
      state.log.push(
        `${p.name} shifted ${CARD_BY_ID[chosen.cardId].name} (${targetDisc}) to the bottom of the Splay.`,
      );
      updateRegimeFromSplay(state);
      if (hasSingularityChain(state.splay)) {
        endGame(state, 'singularity');
      }
      break;
    }

    default:
      throw new Error(`Unexpected action ${action.type} during turn phase.`);
  }

  return state;
}

function applyPendingChoice(
  state: GameState,
  pending: GameState['pending'][number],
  action: GameAction,
): void {
  switch (pending.type) {
    case 'surge_syndicate': {
      assert(action.type === 'resolve_surge', 'Must resolve Surge Syndication choice.');
      state.pending.shift();
      if (action.choice.kind === 'skip') return;

      const targetRow = action.choice.row;
      assert(
        targetRow > pending.fromRow && targetRow <= state.maxMarketRow,
        'Surge target must be above the surging card in the same column.',
      );
      const slot = state.market[pending.sphere][targetRow];
      assert(slot && !slot.syndications.includes(pending.player), 'Invalid Surge target card.');
      const def = CARD_BY_ID[slot.cardId];
      assert(
        def.leftDiscipline &&
          def.rightDiscipline &&
          (pending.allowedDisciplines.includes(def.leftDiscipline) ||
            pending.allowedDisciplines.includes(def.rightDiscipline)),
        'Surge target does not share the surge Discipline.',
      );

      const uncoveredWhite = Math.max(0, def.whiteHeat - slot.whiteHeat.length);
      const uncoveredBlack = Math.max(0, def.blackHeat - slot.blackHeat.length);
      const ignoreHeat = hasAbility(state, pending.player, 'ignore_heat_on_syndicate');
      const whiteToPlace = ignoreHeat
        ? Math.min(uncoveredWhite, Math.max(0, action.choice.whiteHeatToPlace ?? 0))
        : uncoveredWhite;
      assert(
        ignoreHeat || whiteToPlace === uncoveredWhite,
        'Must cover uncovered White-Heat on Surge target.',
      );
      const blackToPlace = Math.min(
        uncoveredBlack,
        Math.max(0, action.choice.blackHeatToPlace ?? 0),
      );
      const hadNeuro = hasAbility(state, pending.player, 'return_other_syndications');

      const ok = installAgentsFromBoard(
        state,
        pending.player,
        1 + whiteToPlace + blackToPlace,
        action.choice.installFrom,
      );
      assert(ok, 'Insufficient Agents on Finance Board for Surge Syndication.');

      if (hadNeuro && slot.syndications.length > 0) {
        for (const other of slot.syndications) divestAgent(state, other);
        slot.syndications = [];
      }

      slot.syndications.push(pending.player);
      for (let i = 0; i < whiteToPlace; i++) slot.whiteHeat.push(pending.player);
      for (let i = 0; i < blackToPlace; i++) slot.blackHeat.push(pending.player);
      state.log.push(
        `${getPlayer(state, pending.player).name} surge-syndicated ${def.name}!`,
      );

      // F2g Avalanche Surge
      checkSurgeAfterSyndicate(state, pending.player, pending.sphere, targetRow, def.id);
      break;
    }

    case 'impact_or': {
      assert(action.type === 'resolve_impact_or', 'Must choose between OR impacts.');
      state.pending.shift();
      const chosen = pending.options[action.optionIndex];
      assert(chosen, 'Invalid OR option index.');
      executeAtomicImpact(state, chosen);
      break;
    }

    case 'wild_problem': {
      assert(action.type === 'resolve_wild_problem', 'Must select a Wild Problem chit.');
      const idx = state.unclaimedProblems.indexOf(action.chitId);
      assert(idx !== -1, 'Selected Problem chit is not available.');
      state.pending.shift();
      state.unclaimedProblems.splice(idx, 1);
      const p = getPlayer(state, pending.player);
      p.victoryPile.push(action.chitId);
      state.log.push(`${p.name} solved ${PROBLEM_BY_ID[action.chitId].name} (Wild).`);
      break;
    }

    case 'steal_problem': {
      assert(action.type === 'resolve_steal_problem', 'Must select which Problem chit to claim.');
      const h = pending.holders.find((x) => x.chitId === action.chitId);
      assert(h, 'Invalid Problem holder selection.');
      state.pending.shift();
      const victim = getPlayer(state, h.owner);
      victim.victoryPile = victim.victoryPile.filter((id) => id !== h.chitId);
      const p = getPlayer(state, pending.player);
      p.victoryPile.push(h.chitId);
      state.log.push(`${p.name} claimed ${PROBLEM_BY_ID[h.chitId].name} from ${victim.name}.`);
      break;
    }

    case 'company_startup': {
      assert(action.type === 'resolve_company_startup', 'Must choose a Barrier for Company Startup.');
      assert(
        pending.eligibleBarriers.includes(action.barrier),
        'Barrier is not eligible for this Company Startup.',
      );
      if (pending.mustRelocateFrom) {
        assert(action.relocateFrom, 'Must specify an existing Company of yours to relocate.');
        const match = pending.mustRelocateFrom.some(
          (loc) =>
            loc.sphere === action.relocateFrom!.sphere &&
            loc.barrier === action.relocateFrom!.barrier,
        );
        assert(match, 'Invalid old Company location.');
        state.infrastructure[action.relocateFrom.sphere].nodes[action.relocateFrom.barrier].company =
          null;
        getPlayer(state, pending.player).poolCompanies += 1;
      }
      state.pending.shift();
      placeCompanyOnBarrier(state, pending.player, pending.sphere, action.barrier);
      break;
    }

    case 'social_resilience': {
      assert(action.type === 'resolve_social_resilience', 'Must resolve Social Resilience.');
      state.pending.shift();
      // "You may Divest one Heat or Future Shock." (null = decline)
      if (action.target === null) return;
      if (action.target.zone === 'market') {
        const slot = state.market[action.target.sphere]?.[action.target.row];
        assert(
          slot && slot.cardId !== pending.excludeMarketCardId,
          'Invalid Market Heat target for Social Resilience.',
        );
        const arr = action.target.heatKind === 'white' ? slot.whiteHeat : slot.blackHeat;
        assert(arr.length > 0, 'No Heat on that square.');
        const idx = action.target.index ?? 0;
        const [owner] = arr.splice(Math.min(idx, arr.length - 1), 1);
        divestAgent(state, owner);
        state.log.push(
          `${getPlayer(state, pending.player).name} divested ${getPlayer(state, owner).name}'s Heat via Social Resilience.`,
        );
      } else {
        const sc = state.splay[action.target.splayIndex];
        assert(sc, 'Invalid Splay Future Shock target.');
        const arr =
          action.target.heatKind === 'white' ? sc.whiteFutureShock : sc.blackFutureShock;
        assert(arr.length > 0, 'No Future Shock on that square.');
        const idx = action.target.index ?? 0;
        const [owner] = arr.splice(Math.min(idx, arr.length - 1), 1);
        divestAgent(state, owner);
        state.log.push(
          `${getPlayer(state, pending.player).name} divested ${getPlayer(state, owner).name}'s Future Shock via Social Resilience.`,
        );
      }
      break;
    }

    case 'disruption_discipline': {
      assert(
        action.type === 'resolve_disruption_discipline',
        'Must choose the Disruptive Discipline.',
      );
      assert(
        pending.options.includes(action.discipline),
        'Chosen discipline is not on this card.',
      );
      state.pending.shift();
      const cardDef = CARD_BY_ID[pending.cardId];
      if (state.pendingCommercialize) {
        state.pendingCommercialize.forcedSide =
          cardDef.leftDiscipline === action.discipline ? 'left' : 'right';
      }
      executeDisruptionForDiscipline(state, pending.player, action.discipline);
      break;
    }

    case 'disruption_splay_kill': {
      assert(
        action.type === 'resolve_disruption_splay_kill',
        'Must choose a Splay card to discard for Disruption.',
      );
      assert(
        pending.eligibleSplayIndices.includes(action.splayIndex),
        'Selected Splay card does not match the Disruptive Discipline.',
      );
      state.pending.shift();
      killSplayCardAtIndex(state, action.splayIndex);
      break;
    }

    case 'defusal_growth': {
      assert(action.type === 'resolve_defusal_growth', 'Must choose a Black-Heat square to cover.');
      const p = getPlayer(state, pending.player);
      if (action.target.zone === 'market') {
        const slot = state.market[action.target.sphere]?.[action.target.row];
        assert(slot, 'Invalid Market card for Defusal Growth.');
        const def = CARD_BY_ID[slot.cardId];
        assert(
          slot.blackHeat.length < def.blackHeat,
          'No uncovered Black-Heat square on that Market card.',
        );
        state.pending.shift();
        p.poolAgents -= 1;
        slot.blackHeat.push(pending.player);
        state.log.push(`${p.name} placed Defusal Growth on ${def.name} (Market).`);
      } else {
        const sc = state.splay[action.target.splayIndex];
        assert(sc, 'Invalid Splay card for Defusal Growth.');
        const def = CARD_BY_ID[sc.cardId];
        assert(
          sc.blackFutureShock.length < def.blackHeat,
          'No uncovered Black-Heat square on that Splay card.',
        );
        state.pending.shift();
        p.poolAgents -= 1;
        sc.blackFutureShock.push(pending.player);
        state.log.push(`${p.name} placed Defusal Growth on ${def.name} (Splay).`);
      }
      break;
    }

    case 'recession_discard': {
      assert(
        action.type === 'resolve_recession_discard',
        'Must select an Employee to discard for Recession.',
      );
      const inf = state.infrastructure[action.sphere];
      const p = getPlayer(state, pending.player);
      if (action.location === 'unemployment') {
        const idx = inf.unemployment.indexOf(pending.player);
        assert(idx !== -1, 'No unemployed Agent of yours in that Sphere.');
        inf.unemployment.splice(idx, 1);
      } else {
        const ns = inf.nodes[action.location];
        assert(ns, 'Invalid Infrastructure node.');
        const idx = ns.employees.indexOf(pending.player);
        assert(idx !== -1, 'No Employee of yours at that node.');
        ns.employees.splice(idx, 1);
      }
      p.poolAgents += 1;
      state.pending.shift();
      state.log.push(`${p.name} discarded an Employee to the pool (Recession).`);
      break;
    }

    case 'nuclear_exchange_discard': {
      assert(
        action.type === 'resolve_nuclear_exchange_discard',
        'Must discard a Company or Problem for Nuclear Exchange.',
      );
      const p = getPlayer(state, pending.player);
      if (action.discard.kind === 'company') {
        const ns = state.infrastructure[pending.sphere].nodes[action.discard.barrier];
        assert(
          ns && ns.company === pending.player,
          'You do not own a Company on that Barrier.',
        );
        ns.company = null;
        p.poolCompanies += 1;
        state.log.push(
          `${p.name} lost a Company in ${INFRASTRUCTURES[pending.sphere].name} (Nuclear Exchange).`,
        );
      } else {
        const idx = p.victoryPile.indexOf(action.discard.chitId);
        assert(
          idx !== -1 && PROBLEM_BY_ID[action.discard.chitId]?.sphere === pending.sphere,
          'You do not hold that Problem in the affected Sphere.',
        );
        p.victoryPile.splice(idx, 1);
        state.unclaimedProblems.push(action.discard.chitId);
        state.log.push(
          `${p.name} lost ${PROBLEM_BY_ID[action.discard.chitId].name} (Nuclear Exchange).`,
        );
      }

      pending.remaining -= 1;
      const stillHasEntities =
        countPlayerCompaniesInSphere(state, pending.player, pending.sphere) +
          p.victoryPile.filter((id) => PROBLEM_BY_ID[id]?.sphere === pending.sphere).length >
        0;

      if (pending.remaining <= 0 || !stillHasEntities) {
        state.pending.shift();
      }

      // If Plurality triggered Nuclear Exchange and all discards are now resolved, end game in Plurality!
      if (
        state.pending.length === 0 &&
        state.discardPile.includes(116) &&
        state.phase === 'playing'
      ) {
        endGame(state, 'plurality');
      }
      break;
    }

    case 'splay_orientation': {
      assert(
        action.type === 'resolve_splay_orientation',
        'Must choose Splay card orientation.',
      );
      if (pending.forcedSide) {
        assert(
          action.side === pending.forcedSide,
          `Must orient ${pending.forcedSide} side due to Industry Disruption.`,
        );
      }
      const insertIdx = pending.canPlaceAnywhere
        ? (action.insertIndex ?? state.splay.length)
        : state.splay.length;
      state.pending.shift();
      finalizeCommercializeIntoSplay(state, action.side, insertIdx);
      break;
    }

    case 'research_resolution': {
      assert(action.type === 'resolve_research', 'Must resolve Research reward choice.');
      const def = CARD_BY_ID[pending.cardId];
      const p = getPlayer(state, pending.player);
      if (action.choice.kind === 'think_tank') {
        assert(
          pending.canClaimThinkTank,
          'Cannot claim card to Think Tank because an opponent had cubes on it.',
        );
        state.pending.shift();
        p.thinkTank.push(def.id);
        state.log.push(`${p.name} claimed ${def.name} into their Think Tank.`);
      } else {
        const discs = action.choice.disciplines;
        assert(discs.length <= 2, 'May obtain at most 2 Patents from Research.');
        if (discs.length > 0) {
          assert(pending.canGainPatents, 'Cannot obtain Patents from Utility Work.');
          const cardDiscs = [def.leftDiscipline!, def.rightDiscipline!];
          if (discs.length === 1) {
            assert(cardDiscs.includes(discs[0]), 'Patent must match a Discipline on the card.');
          } else {
            assert(
              sameDisciplinePair(discs[0], discs[1], cardDiscs[0], cardDiscs[1]),
              'Two Patents must match both Disciplines on the researched card.',
            );
          }
          const ok = installAgentsFromBoard(
            state,
            pending.player,
            discs.length,
            action.choice.installFrom,
          );
          assert(ok, 'Insufficient Finance Board Agents to install Patents.');
          for (const d of discs) {
            state.patents[d].push(pending.player);
          }
        }
        state.pending.shift();
        state.discardPile.push(def.id);
        if (discs.length > 0) {
          state.log.push(`${p.name} gained ${discs.join(' + ')} Patent(s) from Research.`);
        }
      }
      break;
    }
  }
}
