import { CARD_BY_ID } from '../data/cards';
import { INFRASTRUCTURES, SPHERE_ORDER } from '../data/infrastructures';
import { PROBLEM_BY_ID } from '../data/problems';
import {
  countAllPlayerCompanies,
  countPlayerCompaniesInSphere,
  divestAgent,
  getBotCubesInPlay,
  getPlayer,
  sameDisciplinePair,
  takeBotCube,
} from './helpers';
import { randomInt } from './rng';
import { endGame, hasSingularityChain, updateRegimeFromSplay } from './scoring';
import {
  AtomicImpact,
  BarrierId,
  Discipline,
  GameState,
  ImpactStep,
  PlayerColor,
  SphereId,
  WorkType,
} from './types';

/**
 * Selects the phasing Exoglobal bot per K5a: fewest cubes in play, ties broken in player order.
 */
export function selectPhasingExoglobalBot(state: GameState): PlayerColor {
  const bots = state.turnOrder.filter((c) => getPlayer(state, c).isBot);
  let best = bots[0];
  let bestCount = getBotCubesInPlay(state, best);
  for (let i = 1; i < bots.length; i++) {
    const c = getBotCubesInPlay(state, bots[i]);
    if (c < bestCount) {
      best = bots[i];
      bestCount = c;
    }
  }
  return best;
}

/**
 * Finds the priority Market card matching `predicate` per K3:
 * 1. Tipping Points first (in K3b sphere/row order)
 * 2. Regular cards in First World -> Developing World -> Cloud -> Space, cheapest (row 0) to most expensive.
 */
function findK3MarketCard(
  state: GameState,
  predicate: (sphere: SphereId, row: number, cardId: number) => boolean,
): { sphere: SphereId; row: number } | null {
  // K3a: Preferentially target Tipping Points first
  for (const sphere of SPHERE_ORDER) {
    for (let row = 0; row <= state.maxMarketRow; row++) {
      const slot = state.market[sphere][row];
      if (!slot) continue;
      const def = CARD_BY_ID[slot.cardId];
      if (def.kind === 'tipping_point' && predicate(sphere, row, slot.cardId)) {
        return { sphere, row };
      }
    }
  }
  // K3b: Standard Idea cards
  for (const sphere of SPHERE_ORDER) {
    for (let row = 0; row <= state.maxMarketRow; row++) {
      const slot = state.market[sphere][row];
      if (!slot) continue;
      if (predicate(sphere, row, slot.cardId)) {
        return { sphere, row };
      }
    }
  }
  return null;
}

function findK3Gap(state: GameState): { sphere: SphereId; row: number } | null {
  for (const sphere of SPHERE_ORDER) {
    for (let row = 0; row <= state.maxMarketRow; row++) {
      if (state.market[sphere][row] === null) {
        return { sphere, row };
      }
    }
  }
  return null;
}

function placeBotSyndicationAndSurge(
  state: GameState,
  bot: PlayerColor,
  sphere: SphereId,
  row: number,
): void {
  const slot = state.market[sphere][row];
  if (!slot || slot.syndications.includes(bot)) return;
  const def = CARD_BY_ID[slot.cardId];
  if (def.kind === 'plurality') return;

  const uncoveredWhite = Math.max(0, def.whiteHeat - slot.whiteHeat.length);
  const neededCubes = 1 + uncoveredWhite;
  const botPlayer = getPlayer(state, bot);
  if (botPlayer.poolAgents < neededCubes) return;

  takeBotCube(state, bot);
  slot.syndications.push(bot);
  for (let i = 0; i < uncoveredWhite; i++) {
    takeBotCube(state, bot);
    slot.whiteHeat.push(bot);
  }
  state.log.push(`${botPlayer.name} syndicated ${def.name} in ${INFRASTRUCTURES[sphere].name}.`);

  // K5d: Surge on ALL cards possible above `row`, including chain surge
  const surgeColors = new Set<Discipline>();
  if (state.regime === 'transbiology') {
    if (def.leftDiscipline) surgeColors.add(def.leftDiscipline);
    if (def.rightDiscipline) surgeColors.add(def.rightDiscipline);
  } else if (def.surge) {
    surgeColors.add(def.surge.discipline);
  }

  if (surgeColors.size === 0) return;

  for (let upperRow = row + 1; upperRow <= state.maxMarketRow; upperRow++) {
    const upperSlot = state.market[sphere][upperRow];
    if (!upperSlot || upperSlot.syndications.includes(bot)) continue;
    const uDef = CARD_BY_ID[upperSlot.cardId];
    if (!uDef.leftDiscipline || !uDef.rightDiscipline) continue;
    if (surgeColors.has(uDef.leftDiscipline) || surgeColors.has(uDef.rightDiscipline)) {
      placeBotSyndicationAndSurge(state, bot, sphere, upperRow);
    }
  }
}

function getEligibleCompanyBarriers(
  state: GameState,
  sphere: SphereId,
  side: WorkType,
  brashBarrier?: BarrierId,
): BarrierId[] {
  const infraDef = INFRASTRUCTURES[sphere];
  const infraState = state.infrastructure[sphere];
  const barriers: BarrierId[] = [];
  for (const n of infraDef.nodes) {
    if (n.kind !== 'barrier') continue;
    const bId = n.id as BarrierId;
    const occupied = infraState.nodes[bId].company !== null;
    if (bId === brashBarrier) {
      barriers.push(bId);
    } else if (!occupied && n.companySides.includes(side)) {
      barriers.push(bId);
    }
  }
  return barriers;
}

/**
 * Executes a full Exoglobal Bot turn per K5 & K6.
 */
export function runExoglobalTurn(
  state: GameState,
  enqueueNuclearExchange: (s: GameState, sphere: SphereId) => void,
): void {
  if (state.phase !== 'playing') return;
  const bot = selectPhasingExoglobalBot(state);
  const botState = getPlayer(state, bot);

  if (state.exoglobalDeck.length === 0) {
    state.log.push(`${botState.name} turn: Exoglobal deck is empty.`);
    return;
  }

  const cardId = state.exoglobalDeck.shift()!;
  state.lastExoglobalCardId = cardId;
  const exoCard = CARD_BY_ID[cardId];
  state.log.push(`${botState.name} drew Exoglobal card: ${exoCard.name}.`);

  // K5c: Place Exoglobal Syndication on matching Discipline Pair
  if (exoCard.leftDiscipline && exoCard.rightDiscipline) {
    const target = findK3MarketCard(state, (sphere, row, mCardId) => {
      const slot = state.market[sphere][row]!;
      if (slot.syndications.includes(bot)) return false;
      const mDef = CARD_BY_ID[mCardId];
      if (!mDef.leftDiscipline || !mDef.rightDiscipline) return false;
      return sameDisciplinePair(
        mDef.leftDiscipline,
        mDef.rightDiscipline,
        exoCard.leftDiscipline!,
        exoCard.rightDiscipline!,
      );
    });
    if (target) {
      placeBotSyndicationAndSurge(state, bot, target.sphere, target.row);
    }
  }

  // K5e: Flatten all impacts (ignore "- OR -" statements -> all icons take effect!)
  const flattened: AtomicImpact[] = [];
  for (const step of exoCard.impacts as ImpactStep[]) {
    if (step.kind === 'single') {
      flattened.push(step.impact);
    } else {
      flattened.push(step.options[0], step.options[1]);
    }
  }

  for (const imp of flattened) {
    if ((state.phase as string) === 'game_over') return;

    switch (imp.type) {
      case 'company': {
        // K6a: Brash company is always placed on its named barrier; otherwise human chooses if >1
        const eligible = getEligibleCompanyBarriers(state, imp.sphere, imp.side, imp.brashBarrier);
        if (eligible.length === 0) break;

        // Check Tycoon for bot (unless human has #101 block_opponent_tycoon)
        const humanColor = state.turnOrder.find((c) => !getPlayer(state, c).isBot)!;
        const tycoonBlocked = state.turnOrder.some(
          (c) => c !== bot && !getPlayer(state, c).isBot && state.players[humanColor] !== undefined &&
            // Check #101 via market/thinkTank
            false,
        );
        void tycoonBlocked;

        if (countAllPlayerCompanies(state, bot) >= 4) {
          // Check if human has #101 Separation of Business & State
          const humanBlocked = state.market.first_world
            .concat(state.market.developing_world, state.market.cloud, state.market.space)
            .some((s) => s && s.cardId === 101 && s.syndications.includes(humanColor)) ||
            (getPlayer(state, humanColor).thinkTank.at(-1) === 101);
          if (!humanBlocked) {
            endGame(state, 'tycoon', bot);
            return;
          }
          break;
        }

        const chosenBarrier: BarrierId =
          imp.brashBarrier && eligible.includes(imp.brashBarrier)
            ? imp.brashBarrier
            : eligible[0];

        const ns = state.infrastructure[imp.sphere].nodes[chosenBarrier];
        if (ns.company) {
          getPlayer(state, ns.company).poolCompanies += 1;
        }
        botState.poolCompanies -= 1;
        ns.company = bot;
        state.log.push(
          `${botState.name} established a Company on ${chosenBarrier.replace(/_/g, ' ')}.`,
        );
        break;
      }

      case 'growth':
      case 'defusal_growth': {
        // K6b: Commercialize a card in the market syndicated by the phasing bot (K3 priority)
        const target = findK3MarketCard(state, (sphere, row) => {
          const slot = state.market[sphere][row];
          return Boolean(slot && slot.syndications.includes(bot));
        });
        if (!target) break;
        const slot = state.market[target.sphere][target.row]!;
        const cDef = CARD_BY_ID[slot.cardId];
        state.market[target.sphere][target.row] = null;

        // Divest all syndications (no patents awarded per K6b)
        for (const synOwner of slot.syndications) {
          divestAgent(state, synOwner);
        }

        if (cDef.kind === 'tipping_point') {
          // Tipping Point commercialized -> execute its impacts (Nuclear Exchange + Game End)
          state.log.push(`${botState.name} commercialized ${cDef.name}!`);
          for (const tpStep of cDef.impacts) {
            if (tpStep.kind === 'single' && tpStep.impact.type === 'nuclear_exchange') {
              enqueueNuclearExchange(state, tpStep.impact.sphere);
            }
          }
          endGame(state, 'tipping_point');
          return;
        }

        // Orient left Discipline visible in the Splay
        state.splay.push({
          cardId: cDef.id,
          visibleSide: 'left',
          visibleDiscipline: cDef.leftDiscipline!,
          whiteFutureShock: [...slot.whiteHeat],
          blackFutureShock: [...slot.blackHeat],
        });
        state.log.push(
          `${botState.name} commercialized ${cDef.name} (${cDef.leftDiscipline} visible).`,
        );
        updateRegimeFromSplay(state);
        if (hasSingularityChain(state.splay)) {
          endGame(state, 'singularity');
          return;
        }
        break;
      }

      case 'recession': {
        // K6c: Human discards 1 of their Employees to the pool
        const human = state.turnOrder.find((c) => !getPlayer(state, c).isBot)!;
        const hasEmp = SPHERE_ORDER.some((s) => {
          const inf = state.infrastructure[s];
          return (
            inf.unemployment.includes(human) ||
            Object.values(inf.nodes).some((n) => n.employees.includes(human))
          );
        });
        if (hasEmp) {
          state.pending.push({ type: 'recession_discard', player: human });
        }
        break;
      }

      case 'disruption': {
        // K6d: Perform normally choosing one of the two colors of the exoglobal card
        if (!exoCard.leftDiscipline || !exoCard.rightDiscipline) break;
        const pickRight = randomInt(state, 2) === 1;
        const disc = pickRight ? exoCard.rightDiscipline : exoCard.leftDiscipline;
        // Patent kill
        for (const owner of state.patents[disc]) {
          divestAgent(state, owner);
        }
        state.patents[disc] = [];
        // Splay kill (first matching visible card)
        const killIdx = state.splay.findIndex((sc) => sc.visibleDiscipline === disc);
        if (killIdx !== -1) {
          const [removed] = state.splay.splice(killIdx, 1);
          for (const fs of [...removed.whiteFutureShock, ...removed.blackFutureShock]) {
            divestAgent(state, fs);
          }
          state.discardPile.push(removed.cardId);
          updateRegimeFromSplay(state);
          if (hasSingularityChain(state.splay)) {
            endGame(state, 'singularity');
            return;
          }
        }
        break;
      }

      case 'social_resilience': {
        // K6e: Remove lowermost card of Sphere with most Companies + Employees (ties -> leftmost)
        let bestSphere: SphereId = 'first_world';
        let bestTotal = -1;
        for (const s of SPHERE_ORDER) {
          const inf = state.infrastructure[s];
          let total = inf.unemployment.length;
          for (const ns of Object.values(inf.nodes)) {
            if (ns.company) total += 1;
            total += ns.employees.length;
          }
          if (total > bestTotal) {
            bestTotal = total;
            bestSphere = s;
          }
        }
        for (let r = 0; r <= state.maxMarketRow; r++) {
          const slot = state.market[bestSphere][r];
          if (slot) {
            state.market[bestSphere][r] = null;
            for (const c of [...slot.syndications, ...slot.whiteHeat, ...slot.blackHeat]) {
              divestAgent(state, c);
            }
            state.discardPile.push(slot.cardId);
            state.log.push(
              `Exoglobal Social Resilience removed ${CARD_BY_ID[slot.cardId].name} from ${INFRASTRUCTURES[bestSphere].name}.`,
            );
            break;
          }
        }
        break;
      }

      case 'solution': {
        // K6f: Take the solution shown on the card if still available
        const chitIdx = state.unclaimedProblems.findIndex(
          (id) => PROBLEM_BY_ID[id]?.type === imp.problem,
        );
        if (chitIdx !== -1) {
          const [chitId] = state.unclaimedProblems.splice(chitIdx, 1);
          botState.victoryPile.push(chitId);
          state.log.push(`${botState.name} solved ${PROBLEM_BY_ID[chitId].name}.`);
        }
        break;
      }

      case 'wild_problem': {
        // K6g: Draw 1 card from bottom of global deck of ideas and place in a Gap (K3 priority)
        const gap = findK3Gap(state);
        if (gap && state.drawDeck.length > 1) {
          // Bottom idea card just above Plurality (or bottom if Plurality already drawn)
          const lastIdx =
            CARD_BY_ID[state.drawDeck[state.drawDeck.length - 1]].kind === 'plurality'
              ? state.drawDeck.length - 2
              : state.drawDeck.length - 1;
          if (lastIdx >= 0) {
            const [drawnId] = state.drawDeck.splice(lastIdx, 1);
            state.market[gap.sphere][gap.row] = {
              cardId: drawnId,
              syndications: [],
              whiteHeat: [],
              blackHeat: [],
            };
          }
        }
        break;
      }

      case 'nuclear_exchange': {
        enqueueNuclearExchange(state, imp.sphere);
        break;
      }

      case 'game_end': {
        endGame(state, 'tipping_point');
        return;
      }
    }
  }
  void countPlayerCompaniesInSphere;
}
