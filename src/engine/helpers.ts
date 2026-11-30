import { CARD_BY_ID } from '../data/cards';
import { INFRASTRUCTURES, SPHERE_ORDER } from '../data/infrastructures';
import {
  AbilityId,
  CardDef,
  Discipline,
  FinanceLevel,
  GameState,
  InfraDestinationId,
  InfraNodeId,
  PaymentSpec,
  PlayerColor,
  PlayerState,
  SphereId,
  ViabilityMethod,
  WorkType,
} from './types';

export const ALL_DISCIPLINES: Discipline[] = [
  'transbiology',
  'group_dynamics',
  'computing',
  'assembly',
];

export function cloneState(state: GameState): GameState {
  return structuredClone(state);
}

export function getPlayer(state: GameState, color: PlayerColor): PlayerState {
  const p = state.players[color];
  if (!p) {
    throw new Error(`Player ${color} is not active in this game`);
  }
  return p;
}

export function getTurnPlayer(state: GameState): PlayerColor {
  return state.turnOrder[state.activePlayerIndex];
}

export function getActingPlayer(state: GameState): PlayerColor | null {
  if (state.phase === 'game_over') return null;
  if (state.phase === 'choose_hidden_sphere') {
    for (const c of state.turnOrder) {
      const p = getPlayer(state, c);
      if (!p.isBot && p.hiddenSphere === null) return c;
    }
    return null;
  }
  if (state.pending.length > 0) {
    return state.pending[0].player;
  }
  return getTurnPlayer(state);
}

/**
 * Computes all active AbilityIds for a player (from Market Syndications, own Think Tank,
 * and opponent Think Tanks if #081 Quantum Cryptography is active).
 * Disabled in Beginner Variant (C8) and for Exoglobal bots (K5e).
 */
export function getActiveAbilities(state: GameState, player: PlayerColor): Set<AbilityId> {
  const abilities = new Set<AbilityId>();
  if (state.config.beginnerVariant) return abilities;
  const p = state.players[player];
  if (!p || p.isBot) return abilities;

  // 1. Syndicated Market Ideas
  for (const sphere of SPHERE_ORDER) {
    for (const slot of state.market[sphere]) {
      if (!slot) continue;
      if (slot.syndications.includes(player)) {
        const def = CARD_BY_ID[slot.cardId];
        if (def?.ability) {
          abilities.add(def.ability.id);
        }
      }
    }
  }

  // 2. Top card of own Think Tank (unless deactivated in Think Tank, e.g. #004 Exocortex)
  if (p.thinkTank.length > 0) {
    const topId = p.thinkTank[p.thinkTank.length - 1];
    const def = CARD_BY_ID[topId];
    if (def?.ability && !def.ability.deactivatedInThinkTank) {
      abilities.add(def.ability.id);
    }
  }

  // 3. #081 Quantum Cryptography: gain abilities on any opponent's Think Tank
  if (abilities.has('use_opponent_think_tank_abilities')) {
    for (const otherColor of state.turnOrder) {
      if (otherColor === player) continue;
      const other = state.players[otherColor];
      if (!other || other.thinkTank.length === 0) continue;
      const topId = other.thinkTank[other.thinkTank.length - 1];
      const def = CARD_BY_ID[topId];
      if (def?.ability && !def.ability.deactivatedInThinkTank) {
        abilities.add(def.ability.id);
      }
    }
  }

  return abilities;
}

export function hasAbility(state: GameState, player: PlayerColor, ability: AbilityId): boolean {
  return getActiveAbilities(state, player).has(ability);
}

/**
 * Counts how many cubes an Exoglobal bot currently has in play (syndications, heat, future shock).
 */
export function getBotCubesInPlay(state: GameState, botColor: PlayerColor): number {
  let count = 0;
  for (const sphere of SPHERE_ORDER) {
    for (const slot of state.market[sphere]) {
      if (!slot) continue;
      count += slot.syndications.filter((c) => c === botColor).length;
      count += slot.whiteHeat.filter((c) => c === botColor).length;
      count += slot.blackHeat.filter((c) => c === botColor).length;
    }
  }
  for (const sc of state.splay) {
    count += sc.whiteFutureShock.filter((c) => c === botColor).length;
    count += sc.blackFutureShock.filter((c) => c === botColor).length;
  }
  return count;
}

export function takeBotCube(state: GameState, botColor: PlayerColor): boolean {
  const bot = getPlayer(state, botColor);
  if (bot.poolAgents > 0) {
    bot.poolAgents -= 1;
    return true;
  }
  if (bot.finance.wealth > 0) {
    bot.finance.wealth -= 1;
    return true;
  }
  if (bot.finance.capital > 0) {
    bot.finance.capital -= 1;
    return true;
  }
  if (bot.finance.debt > 0) {
    bot.finance.debt -= 1;
    return true;
  }
  return false;
}

/**
 * Divest returns an Agent to its owner's wealth box (or capital if #013 Cashless Economics is active).
 */
export function divestAgent(state: GameState, owner: PlayerColor): void {
  const p = getPlayer(state, owner);
  if (p.isBot) {
    p.poolAgents += 1;
    return;
  }
  if (hasAbility(state, owner, 'divest_to_capital')) {
    p.finance.capital += 1;
  } else {
    p.finance.wealth += 1;
  }
}

/**
 * Computes current Patent sale value (E2a, E2b).
 */
export function getPatentValue(state: GameState, discipline: Discipline): number {
  let visibleCount = 0;
  for (const sc of state.splay) {
    if (sc.visibleDiscipline === discipline) visibleCount += 1;
  }
  const doubled = state.regime === discipline || state.regime === 'paradigm_shift';
  return doubled ? visibleCount * 2 : visibleCount;
}

export function totalFinanceAgents(p: PlayerState): number {
  return p.finance.capital + p.finance.wealth + p.finance.debt;
}

/**
 * Simulates and applies Money Generation (Patent Sales E2 + Financial Shifts E1) and Agent Installation (E3).
 * Mutates `simState` in place if valid; returns false if illegal/insufficient.
 */
export function applyPaymentAndInstall(
  state: GameState,
  player: PlayerColor,
  moneyCost: number,
  agentsToInstall: number,
  payment?: PaymentSpec,
): boolean {
  const p = getPlayer(state, player);
  const sellList = payment?.sellPatents ?? [];

  // Verify patent ownership and sell patents first (E2: sold patent moves to wealth)
  let patentMoney = 0;
  for (const disc of sellList) {
    const idx = state.patents[disc].indexOf(player);
    if (idx === -1) return false;
    state.patents[disc].splice(idx, 1);
    p.finance.wealth += 1;
    patentMoney += getPatentValue(state, disc);
  }

  const remainingMoney = Math.max(0, moneyCost - patentMoney);
  const maxBoardMoney = p.finance.capital * 2 + p.finance.wealth;
  if (maxBoardMoney < remainingMoney) {
    return false;
  }

  // Shift uppermost agents down (Glossary: Money Generation - must always shift uppermost agent)
  for (let i = 0; i < remainingMoney; i++) {
    if (p.finance.capital > 0) {
      p.finance.capital -= 1;
      p.finance.wealth += 1;
    } else if (p.finance.wealth > 0) {
      p.finance.wealth -= 1;
      p.finance.debt += 1;
    } else {
      return false;
    }
  }

  // Install required agents (E3a: top-down unless #055 Josephson Computers allows custom levels)
  if (totalFinanceAgents(p) < agentsToInstall) {
    return false;
  }

  const canPickAnyLevel = hasAbility(state, player, 'install_from_any_finance_level');
  const requestedLevels = canPickAnyLevel ? (payment?.installFrom ?? []) : [];

  for (let i = 0; i < agentsToInstall; i++) {
    const preferred: FinanceLevel | undefined = requestedLevels[i];
    if (preferred && p.finance[preferred] > 0) {
      p.finance[preferred] -= 1;
    } else if (canPickAnyLevel) {
      // #055 Josephson Computers: default bottom-up (Debt -> Wealth -> Capital) when not overridden
      if (p.finance.debt > 0) {
        p.finance.debt -= 1;
      } else if (p.finance.wealth > 0) {
        p.finance.wealth -= 1;
      } else if (p.finance.capital > 0) {
        p.finance.capital -= 1;
      } else {
        return false;
      }
    } else if (p.finance.capital > 0) {
      p.finance.capital -= 1;
    } else if (p.finance.wealth > 0) {
      p.finance.wealth -= 1;
    } else if (p.finance.debt > 0) {
      p.finance.debt -= 1;
    } else {
      return false;
    }
  }

  return true;
}

/**
 * Installs `count` agents directly from a player's finance board (for free actions / research patents / surges).
 */
export function installAgentsFromBoard(
  state: GameState,
  player: PlayerColor,
  count: number,
  installFrom?: FinanceLevel[],
): boolean {
  return applyPaymentAndInstall(state, player, 0, count, { installFrom });
}

/**
 * Finds a minimal valid PaymentSpec (selling as few patents as needed) if the player can afford `(moneyCost, agentsToInstall)`.
 */
export function findDefaultPayment(
  state: GameState,
  player: PlayerColor,
  moneyCost: number,
  agentsToInstall: number,
): PaymentSpec | null {
  // 1. Try without selling any patents
  {
    const sim = cloneState(state);
    if (applyPaymentAndInstall(sim, player, moneyCost, agentsToInstall, {})) {
      return {};
    }
  }

  // 2. Collect owned patents
  const owned: Discipline[] = [];
  for (const d of ALL_DISCIPLINES) {
    for (const owner of state.patents[d]) {
      if (owner === player) owned.push(d);
    }
  }
  if (owned.length === 0) return null;

  // Sort owned patents by highest Patent Value first so minimal count covers cost
  owned.sort((a, b) => getPatentValue(state, b) - getPatentValue(state, a));

  // Try selling k = 1 .. owned.length patents (check combinations up to small sizes or greedy)
  const n = Math.min(owned.length, 8);
  for (let k = 1; k <= n; k++) {
    // Generate combinations of size k from first n owned patents
    const combo: Discipline[] = [];
    const search = (start: number): PaymentSpec | null => {
      if (combo.length === k) {
        const sim = cloneState(state);
        const spec: PaymentSpec = { sellPatents: [...combo] };
        if (applyPaymentAndInstall(sim, player, moneyCost, agentsToInstall, spec)) {
          return spec;
        }
        return null;
      }
      for (let i = start; i < n; i++) {
        if (i > start && owned[i] === owned[i - 1]) continue;
        combo.push(owned[i]);
        const res = search(i + 1);
        if (res) return res;
        combo.pop();
      }
      return null;
    };
    const found = search(0);
    if (found) return found;
  }

  // Fallback: sell all owned patents
  const sim = cloneState(state);
  const allSpec: PaymentSpec = { sellPatents: owned };
  if (applyPaymentAndInstall(sim, player, moneyCost, agentsToInstall, allSpec)) {
    return allSpec;
  }

  return null;
}

/**
 * Counts uncovered Barriers in a Sphere (Barriers with neither a Company disk nor an Employee cube).
 */
export function getUncoveredBarrierCount(state: GameState, sphere: SphereId): number {
  const infraDef = INFRASTRUCTURES[sphere];
  const infraState = state.infrastructure[sphere];
  let uncovered = 0;
  for (const node of infraDef.nodes) {
    if (node.kind !== 'barrier') continue;
    const ns = infraState.nodes[node.id];
    if (ns.company === null && ns.employees.length === 0) {
      uncovered += 1;
    }
  }
  return uncovered;
}

export interface ValidExpenditure {
  sphere: SphereId;
  from: InfraNodeId;
  to: InfraDestinationId;
  movingEmployeeColor: PlayerColor;
  fromUtility: boolean;
  isNodeSubsidized: boolean;
}

/**
 * Enumerates all legal Work Production expenditures in `sphere` for `player` producing `requiredWork`.
 */
export function getValidExpendituresInSphere(
  state: GameState,
  player: PlayerColor,
  sphere: SphereId,
  requiredWork: WorkType,
): ValidExpenditure[] {
  const infraDef = INFRASTRUCTURES[sphere];
  const infraState = state.infrastructure[sphere];
  const flexibleWork = hasAbility(state, player, 'flexible_work_type');
  const allSubsidized = hasAbility(state, player, 'all_work_subsidized');

  const results: ValidExpenditure[] = [];
  const seen = new Set<string>();

  for (const edge of infraDef.edges) {
    if (!flexibleWork && edge.workType !== requiredWork) continue;

    const fromDef = infraDef.nodes.find((n) => n.id === edge.from)!;
    const fromState = infraState.nodes[edge.from];
    if (!fromState || fromState.employees.length === 0) continue;

    // Can `player` expend an employee at `edge.from`?
    let movingColor: PlayerColor | null = null;
    if (fromState.employees.includes(player)) {
      movingColor = player;
    } else if (fromState.company === player && fromState.employees.length > 0) {
      // E5d: Foreign Employee in your Company
      movingColor = fromState.employees[0];
    }
    if (!movingColor) continue;

    // Check destination capacity
    if (edge.to !== 'unemployment') {
      const toDef = infraDef.nodes.find((n) => n.id === edge.to)!;
      const toState = infraState.nodes[edge.to];
      if (toDef.kind === 'utility') {
        if (toState.employees.includes(movingColor)) continue;
      } else {
        if (toState.employees.length > 0) continue;
        // K4b: Cannot hire into or enter an Exoglobal bot company
        if (toState.company !== null && state.players[toState.company]?.isBot) {
          continue;
        }
      }
    }

    const key = `${sphere}:${edge.from}->${edge.to}`;
    if (seen.has(key)) continue;
    seen.add(key);

    const fromUtility = fromDef.kind === 'utility';
    const isNodeSubsidized = fromUtility || fromState.company !== null || allSubsidized;

    results.push({
      sphere,
      from: edge.from,
      to: edge.to,
      movingEmployeeColor: movingColor,
      fromUtility,
      isNodeSubsidized,
    });
  }

  return results;
}

/**
 * Checks whether Splay card `sc` can be used by `player` in a Discipline Pair (F3b1).
 */
export function canPlayerUseSplayCardForPair(
  sc: { whiteFutureShock: PlayerColor[]; blackFutureShock: PlayerColor[] },
  player: PlayerColor,
): boolean {
  const totalFs = sc.whiteFutureShock.length + sc.blackFutureShock.length;
  if (totalFs === 0) return true;
  return sc.whiteFutureShock.includes(player) || sc.blackFutureShock.includes(player);
}

export function sameDisciplinePair(
  a1: Discipline,
  a2: Discipline,
  b1: Discipline,
  b2: Discipline,
): boolean {
  return (a1 === b1 && a2 === b2) || (a1 === b2 && a2 === b1);
}

/**
 * Returns all valid ViabilityMethods for `player` to commercialize `cardDef`.
 */
export function getViabilityOptions(
  state: GameState,
  player: PlayerColor,
  cardDef: CardDef,
): ViabilityMethod[] {
  if (!cardDef.leftDiscipline || !cardDef.rightDiscipline) return [];
  const d1 = cardDef.leftDiscipline;
  const d2 = cardDef.rightDiscipline;
  const methods: ViabilityMethod[] = [];

  // 1. Splay Viability (F3b1)
  for (let i = 0; i + 1 < state.splay.length; i++) {
    const cA = state.splay[i];
    const cB = state.splay[i + 1];
    if (
      sameDisciplinePair(cA.visibleDiscipline, cB.visibleDiscipline, d1, d2) &&
      canPlayerUseSplayCardForPair(cA, player) &&
      canPlayerUseSplayCardForPair(cB, player)
    ) {
      methods.push({ type: 'splay' });
      break;
    }
  }

  // 2. Breakthrough Ability Viability (#006, #044, #048, #052)
  if (d1 === d2) {
    const btMap: Record<Discipline, AbilityId> = {
      computing: 'viable_pair_computing',
      transbiology: 'viable_pair_transbiology',
      assembly: 'viable_pair_assembly',
      group_dynamics: 'viable_pair_group_dynamics',
    };
    if (hasAbility(state, player, btMap[d1])) {
      methods.push({ type: 'breakthrough' });
    }
  }

  // 3. Think Tank Viability (F3b3)
  const p = getPlayer(state, player);
  if (p.thinkTank.length > 0) {
    const topCard = CARD_BY_ID[p.thinkTank[p.thinkTank.length - 1]];
    if (
      topCard?.leftDiscipline &&
      topCard?.rightDiscipline &&
      sameDisciplinePair(topCard.leftDiscipline, topCard.rightDiscipline, d1, d2)
    ) {
      methods.push({ type: 'think_tank' });
    }
  }

  // 4. Patent Viability (F3b2; #016 Genetic Augmentation makes Patents wild for viability)
  const wildPatents = hasAbility(state, player, 'wild_patents_for_viability');
  const ownedCounts: Record<Discipline, number> = {
    transbiology: state.patents.transbiology.filter((c) => c === player).length,
    group_dynamics: state.patents.group_dynamics.filter((c) => c === player).length,
    computing: state.patents.computing.filter((c) => c === player).length,
    assembly: state.patents.assembly.filter((c) => c === player).length,
  };

  if (!wildPatents) {
    if (d1 === d2) {
      if (ownedCounts[d1] >= 2) {
        methods.push({ type: 'patents', patents: [d1, d1] });
      }
    } else if (ownedCounts[d1] >= 1 && ownedCounts[d2] >= 1) {
      methods.push({ type: 'patents', patents: [d1, d2] });
    }
  } else {
    // Any pair of 2 owned patents!
    for (let i = 0; i < ALL_DISCIPLINES.length; i++) {
      for (let j = i; j < ALL_DISCIPLINES.length; j++) {
        const a = ALL_DISCIPLINES[i];
        const b = ALL_DISCIPLINES[j];
        if (a === b) {
          if (ownedCounts[a] >= 2) methods.push({ type: 'patents', patents: [a, a] });
        } else if (ownedCounts[a] >= 1 && ownedCounts[b] >= 1) {
          methods.push({ type: 'patents', patents: [a, b] });
        }
      }
    }
  }

  return methods;
}

/**
 * Computes Syndicate money cost (F2a, H3f, #025, #076).
 */
export function getSyndicateCost(
  state: GameState,
  player: PlayerColor,
  sphere: SphereId,
  row: number,
): number {
  if (state.regime === 'paradigm_shift') return 0;
  const slot = state.market[sphere][row];
  if (!slot) return 0;
  const def = CARD_BY_ID[slot.cardId];

  // #025 Sangrecytes: Syndicate ideas with a gold discipline for cost 0
  if (
    hasAbility(state, player, 'syndicate_gold_free') &&
    (def.leftDiscipline === 'transbiology' || def.rightDiscipline === 'transbiology')
  ) {
    return 0;
  }

  const hasOpponentSyndication = slot.syndications.some((c) => c !== player);
  const hasOpponentCube =
    hasOpponentSyndication ||
    slot.whiteHeat.some((c) => c !== player) ||
    slot.blackHeat.some((c) => c !== player);

  // #076 Open Access Research: Syndicate ideas with one or more opponent's cubes at cost 0
  if (hasAbility(state, player, 'syndicate_opponent_card_free') && hasOpponentCube) {
    return 0;
  }

  return hasOpponentSyndication ? row * 2 : row;
}

/**
 * Computes Hire money cost (F4a, H3c, #001, #077).
 */
export function getHireCost(
  state: GameState,
  player: PlayerColor,
  sphere: SphereId,
  targetNode: InfraNodeId,
): number {
  if (state.regime === 'group_dynamics') return 0;
  const nodeDef = INFRASTRUCTURES[sphere].nodes.find((n) => n.id === targetNode);
  if (nodeDef?.kind === 'utility' && hasAbility(state, player, 'hire_utility_free')) {
    return 0;
  }
  if (hasAbility(state, player, 'hire_cost_two')) {
    return 2;
  }
  return 3;
}

/**
 * Counts how many Companies `player` currently has on all Infrastructure boards.
 */
export function countPlayerCompaniesInSphere(
  state: GameState,
  player: PlayerColor,
  sphere: SphereId,
): number {
  let count = 0;
  for (const node of INFRASTRUCTURES[sphere].nodes) {
    if (state.infrastructure[sphere].nodes[node.id]?.company === player) {
      count += 1;
    }
  }
  return count;
}

export function countAllPlayerCompanies(state: GameState, player: PlayerColor): number {
  return SPHERE_ORDER.reduce((acc, s) => acc + countPlayerCompaniesInSphere(state, player, s), 0);
}
