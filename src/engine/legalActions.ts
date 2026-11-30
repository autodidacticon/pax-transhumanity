import { CARD_BY_ID } from '../data/cards';
import { INFRASTRUCTURES, SPHERE_ORDER } from '../data/infrastructures';
import { PROBLEM_BY_ID } from '../data/problems';
import {
  findDefaultPayment,
  getActingPlayer,
  getHireCost,
  getPlayer,
  getSyndicateCost,
  getUncoveredBarrierCount,
  getValidExpendituresInSphere,
  getViabilityOptions,
  hasAbility,
  totalFinanceAgents,
} from './helpers';
import { BarrierId, GameAction, GameState, InfraNodeId, SphereId } from './types';

function permutations(arr: number[]): number[][] {
  if (arr.length <= 1) return [arr];
  const out: number[][] = [];
  for (let i = 0; i < arr.length; i++) {
    const rest = [...arr.slice(0, i), ...arr.slice(i + 1)];
    for (const p of permutations(rest)) {
      out.push([arr[i], ...p]);
    }
  }
  return out;
}

/**
 * Generates legal GameActions for the currently acting player.
 * Used by both the interactive Browser UI (highlighting legal targets, buttons, and prompts)
 * and automated simulation / testing.
 */
export function getLegalActions(state: GameState): GameAction[] {
  if (state.phase === 'game_over') return [];

  if (state.phase === 'choose_hidden_sphere') {
    const player = getActingPlayer(state);
    if (!player) return [];
    const p = getPlayer(state, player);
    const out: GameAction[] = [];
    for (const cardId of p.hiddenSphereCandidateCards) {
      out.push({ type: 'choose_hidden_sphere', player, cardId, side: 'left' });
      out.push({ type: 'choose_hidden_sphere', player, cardId, side: 'right' });
    }
    return out;
  }

  if (state.pending.length > 0) {
    return getLegalPendingActions(state, state.pending[0]);
  }

  const player = getActingPlayer(state);
  if (!player) return [];
  const p = getPlayer(state, player);
  const actions: GameAction[] = [];

  // Always allowed during your turn: Free Company Hiring into your own unoccupied Company (F4c)
  for (const sphere of SPHERE_ORDER) {
    const inf = state.infrastructure[sphere];
    for (const n of INFRASTRUCTURES[sphere].nodes) {
      if (n.kind !== 'barrier') continue;
      const ns = inf.nodes[n.id];
      if (ns.company === player && ns.employees.length === 0) {
        const cost = getHireCost(state, player, sphere, n.id);
        if (inf.unemployment.includes(player)) {
          const pay = findDefaultPayment(state, player, cost, 0);
          if (pay) {
            actions.push({
              type: 'hire',
              player,
              sphere,
              targetNode: n.id,
              source: 'unemployment',
              isCompanyHire: true,
              payment: pay,
            });
          }
        }
        const payBoard = findDefaultPayment(state, player, cost, 1);
        if (payBoard) {
          actions.push({
            type: 'hire',
            player,
            sphere,
            targetNode: n.id,
            source: 'finance',
            isCompanyHire: true,
            payment: payBoard,
          });
        }
      }
    }
  }

  // Always allowed: End Turn
  actions.push({ type: 'end_turn', player });

  if (state.actionsRemaining <= 0) {
    return actions;
  }

  // 1. Fundraise (F1) - baseline (no divestment) + full divestment option
  actions.push({ type: 'fundraise', player });

  // 2. Syndicate (F2)
  const ignoreHeat = hasAbility(state, player, 'ignore_heat_on_syndicate');
  for (const sphere of SPHERE_ORDER) {
    for (let row = 0; row <= state.maxMarketRow; row++) {
      const slot = state.market[sphere][row];
      if (!slot || slot.syndications.includes(player)) continue;
      const def = CARD_BY_ID[slot.cardId];
      if (def.kind === 'plurality') continue;

      const cost = getSyndicateCost(state, player, sphere, row);
      const uncoveredWhite = Math.max(0, def.whiteHeat - slot.whiteHeat.length);
      const uncoveredBlack = Math.max(0, def.blackHeat - slot.blackHeat.length);
      const minWhite = ignoreHeat ? 0 : uncoveredWhite;

      for (let b = 0; b <= uncoveredBlack; b++) {
        const pay = findDefaultPayment(state, player, cost, 1 + minWhite + b);
        if (pay) {
          actions.push({
            type: 'syndicate',
            player,
            sphere,
            row,
            whiteHeatToPlace: minWhite,
            blackHeatToPlace: b,
            payment: pay,
          });
        }
      }
    }
  }

  // 3. Commercialize (F3)
  const hasQuorum = hasAbility(state, player, 'exocortex_quorum');
  const makerAnySphere = hasAbility(state, player, 'maker_work_any_sphere');

  for (const sphere of SPHERE_ORDER) {
    for (let row = 0; row <= state.maxMarketRow; row++) {
      const slot = state.market[sphere][row];
      if (!slot) continue;
      const def = CARD_BY_ID[slot.cardId];
      if (def.kind === 'plurality') continue;

      const isSyndicated =
        state.config.beginnerVariant ||
        slot.syndications.includes(player) ||
        (def.kind === 'idea' && hasQuorum);
      if (!isSyndicated) continue;

      const viabilities = getViabilityOptions(state, player, def);
      if (viabilities.length === 0) continue;

      const candidateWorkSpheres = makerAnySphere ? SPHERE_ORDER : [sphere];
      const baseBarrierCost = getUncoveredBarrierCount(state, sphere);

      for (const wSphere of candidateWorkSpheres) {
        const exps = getValidExpendituresInSphere(state, player, wSphere, 'maker');
        for (const exp of exps) {
          const isSubsidized =
            exp.isNodeSubsidized ||
            state.regime === 'assembly' ||
            (state.regime === 'globalization' && sphere === 'developing_world');
          const cost = isSubsidized ? baseBarrierCost : baseBarrierCost * 2;

          for (const v of viabilities) {
            // Check affordability on a state after reserving any patents needed for viability
            let stateForPay = state;
            if (v.type === 'patents') {
              stateForPay = structuredClone(state);
              for (const d of v.patents) {
                const idx = stateForPay.patents[d].indexOf(player);
                if (idx !== -1) stateForPay.patents[d].splice(idx, 1);
              }
            }
            const pay = findDefaultPayment(stateForPay, player, cost, 0);
            if (pay) {
              actions.push({
                type: 'commercialize',
                player,
                sphere,
                row,
                workSphere: wSphere,
                workFrom: exp.from,
                workTo: exp.to,
                viability: v,
                payment: pay,
              });
            }
          }
        }
      }
    }
  }

  // 4. Hire (F4) - regular action (into Barrier, Utility, or opponent's Company)
  for (const sphere of SPHERE_ORDER) {
    const inf = state.infrastructure[sphere];
    for (const n of INFRASTRUCTURES[sphere].nodes) {
      const ns = inf.nodes[n.id];
      if (n.kind === 'utility') {
        if (ns.employees.includes(player)) continue;
      } else {
        if (ns.employees.length > 0) continue;
        // Skip own company here since free Company Hire is already generated above
        if (ns.company === player) continue;
        if (ns.company && state.players[ns.company]?.isBot) continue;
      }

      const cost = getHireCost(state, player, sphere, n.id as InfraNodeId);
      if (inf.unemployment.includes(player)) {
        const pay = findDefaultPayment(state, player, cost, 0);
        if (pay) {
          actions.push({
            type: 'hire',
            player,
            sphere,
            targetNode: n.id,
            source: 'unemployment',
            payment: pay,
          });
        }
      }
      const payBoard = findDefaultPayment(state, player, cost, 1);
      if (payBoard) {
        actions.push({
          type: 'hire',
          player,
          sphere,
          targetNode: n.id,
          source: 'finance',
          payment: payBoard,
        });
      }
    }
  }

  // 5. Research (F5)
  for (const sphere of SPHERE_ORDER) {
    // Check Tipping Point precondition (F5d)
    let lowestSlot = null;
    for (let r = 0; r <= state.maxMarketRow; r++) {
      if (state.market[sphere][r]) {
        lowestSlot = state.market[sphere][r];
        break;
      }
    }
    if (
      lowestSlot &&
      CARD_BY_ID[lowestSlot.cardId].kind === 'tipping_point' &&
      !lowestSlot.syndications.includes(player)
    ) {
      continue;
    }

    const baseBarrierCost = getUncoveredBarrierCount(state, sphere);
    const exps = getValidExpendituresInSphere(state, player, sphere, 'thinker');
    for (const exp of exps) {
      const isSubsidized =
        exp.isNodeSubsidized ||
        (state.regime === 'globalization' && sphere === 'developing_world');
      const cost =
        state.regime === 'computing'
          ? 0
          : isSubsidized
            ? baseBarrierCost
            : baseBarrierCost * 2;
      const pay = findDefaultPayment(state, player, cost, 0);
      if (pay) {
        actions.push({
          type: 'research',
          player,
          sphere,
          workFrom: exp.from,
          workTo: exp.to,
          payment: pay,
        });
      }
    }
  }

  // 6. Placate Heat (F6)
  for (const sphere of SPHERE_ORDER) {
    for (let row = 0; row <= state.maxMarketRow; row++) {
      const slot = state.market[sphere][row];
      if (!slot) continue;
      if (slot.whiteHeat.includes(player)) {
        actions.push({ type: 'placate_heat', player, sphere, row, heatKind: 'white' });
      }
      if (slot.blackHeat.includes(player)) {
        actions.push({ type: 'placate_heat', player, sphere, row, heatKind: 'black' });
      }
    }
  }

  // 7. Import (F7 & #018 Non-Invasive M.M.I.)
  const gaps: { sphere: SphereId; row: number }[] = [];
  for (const s of SPHERE_ORDER) {
    for (let r = 0; r <= state.maxMarketRow; r++) {
      if (state.market[s][r] === null) gaps.push({ sphere: s, row: r });
    }
  }
  const canImportThinkTank = hasAbility(state, player, 'import_to_think_tank');

  for (const fromSphere of SPHERE_ORDER) {
    for (let fromRow = 0; fromRow <= state.maxMarketRow; fromRow++) {
      const slot = state.market[fromSphere][fromRow];
      if (!slot) continue;
      const hasOpp =
        slot.syndications.some((c) => c !== player) ||
        slot.whiteHeat.some((c) => c !== player) ||
        slot.blackHeat.some((c) => c !== player);
      if (hasOpp) continue;

      for (const g of gaps) {
        actions.push({
          type: 'import',
          player,
          fromSphere,
          fromRow,
          destination: { kind: 'gap', toSphere: g.sphere, toRow: g.row },
        });
      }

      if (canImportThinkTank && CARD_BY_ID[slot.cardId].kind !== 'plurality') {
        const pay = findDefaultPayment(state, player, fromRow, 0);
        if (pay) {
          actions.push({
            type: 'import',
            player,
            fromSphere,
            fromRow,
            destination: { kind: 'think_tank', payment: pay },
          });
        }
      }
    }
  }

  // 8. Special Action Abilities (#014, #104, #105-#108)
  if (hasAbility(state, player, 'discard_heat_think_tank_action')) {
    for (const c of state.turnOrder) {
      const tp = getPlayer(state, c);
      if (tp.thinkTank.length > 0) {
        const topDef = CARD_BY_ID[tp.thinkTank[tp.thinkTank.length - 1]];
        if (topDef.whiteHeat + topDef.blackHeat > 0) {
          actions.push({
            type: 'ability_discard_think_tank',
            player,
            targetPlayer: c,
          });
        }
      }
    }
  }

  if (hasAbility(state, player, 'rearrange_cutting_edge_action') && state.splay.length >= 2) {
    const edgeLen = Math.min(3, state.splay.length);
    const startIdx = state.splay.length - edgeLen;
    const orig = Array.from({ length: edgeLen }, (_, i) => startIdx + i);
    for (const perm of permutations(orig)) {
      if (perm.every((v, idx) => v === orig[idx])) continue;
      actions.push({
        type: 'ability_rearrange_cutting_edge',
        player,
        newOrderIndices: perm,
      });
    }
  }

  const epicShifts = [
    ['splay_shift_transbiology_action', 'transbiology'],
    ['splay_shift_assembly_action', 'assembly'],
    ['splay_shift_group_dynamics_action', 'group_dynamics'],
    ['splay_shift_computing_action', 'computing'],
  ] as const;

  for (const [abId, disc] of epicShifts) {
    if (hasAbility(state, player, abId)) {
      state.splay.forEach((sc, splayIndex) => {
        if (sc.visibleDiscipline === disc && splayIndex < state.splay.length - 1) {
          actions.push({
            type: 'ability_splay_shift',
            player,
            abilityId: abId,
            splayIndex,
          });
        }
      });
    }
  }

  void p;
  return actions;
}

function getLegalPendingActions(
  state: GameState,
  pending: GameState['pending'][number],
): GameAction[] {
  const player = pending.player;
  const p = getPlayer(state, player);
  const out: GameAction[] = [];

  switch (pending.type) {
    case 'surge_syndicate': {
      out.push({ type: 'resolve_surge', player, choice: { kind: 'skip' } });
      const ignoreHeat = hasAbility(state, player, 'ignore_heat_on_syndicate');
      const avail = totalFinanceAgents(p);
      for (let r = pending.fromRow + 1; r <= state.maxMarketRow; r++) {
        const slot = state.market[pending.sphere][r];
        if (!slot || slot.syndications.includes(player)) continue;
        const def = CARD_BY_ID[slot.cardId];
        if (
          !def.leftDiscipline ||
          !def.rightDiscipline ||
          (!pending.allowedDisciplines.includes(def.leftDiscipline) &&
            !pending.allowedDisciplines.includes(def.rightDiscipline))
        ) {
          continue;
        }
        const minW = ignoreHeat ? 0 : Math.max(0, def.whiteHeat - slot.whiteHeat.length);
        const maxB = Math.max(0, def.blackHeat - slot.blackHeat.length);
        for (let b = 0; b <= maxB; b++) {
          if (avail >= 1 + minW + b) {
            out.push({
              type: 'resolve_surge',
              player,
              choice: {
                kind: 'syndicate',
                row: r,
                whiteHeatToPlace: minW,
                blackHeatToPlace: b,
              },
            });
          }
        }
      }
      break;
    }

    case 'impact_or': {
      out.push({ type: 'resolve_impact_or', player, optionIndex: 0 });
      out.push({ type: 'resolve_impact_or', player, optionIndex: 1 });
      break;
    }

    case 'wild_problem': {
      const seenTypes = new Set<string>();
      for (const chitId of state.unclaimedProblems) {
        const pt = PROBLEM_BY_ID[chitId].type;
        if (seenTypes.has(pt)) continue;
        seenTypes.add(pt);
        out.push({ type: 'resolve_wild_problem', player, chitId });
      }
      break;
    }

    case 'steal_problem': {
      for (const h of pending.holders) {
        out.push({ type: 'resolve_steal_problem', player, chitId: h.chitId });
      }
      break;
    }

    case 'company_startup': {
      if (pending.mustRelocateFrom) {
        for (const b of pending.eligibleBarriers) {
          for (const rel of pending.mustRelocateFrom) {
            out.push({
              type: 'resolve_company_startup',
              player,
              barrier: b,
              relocateFrom: rel,
            });
          }
        }
      } else {
        for (const b of pending.eligibleBarriers) {
          out.push({ type: 'resolve_company_startup', player, barrier: b });
        }
      }
      break;
    }

    case 'social_resilience': {
      out.push({ type: 'resolve_social_resilience', player, target: null });
      for (const s of SPHERE_ORDER) {
        for (let r = 0; r <= state.maxMarketRow; r++) {
          const slot = state.market[s][r];
          if (!slot || slot.cardId === pending.excludeMarketCardId) continue;
          slot.whiteHeat.forEach((_, idx) => {
            out.push({
              type: 'resolve_social_resilience',
              player,
              target: { zone: 'market', sphere: s, row: r, heatKind: 'white', index: idx },
            });
          });
          slot.blackHeat.forEach((_, idx) => {
            out.push({
              type: 'resolve_social_resilience',
              player,
              target: { zone: 'market', sphere: s, row: r, heatKind: 'black', index: idx },
            });
          });
        }
      }
      state.splay.forEach((sc, splayIndex) => {
        if (sc.cardId === pending.excludeMarketCardId) return;
        sc.whiteFutureShock.forEach((_, idx) => {
          out.push({
            type: 'resolve_social_resilience',
            player,
            target: { zone: 'splay', splayIndex, heatKind: 'white', index: idx },
          });
        });
        sc.blackFutureShock.forEach((_, idx) => {
          out.push({
            type: 'resolve_social_resilience',
            player,
            target: { zone: 'splay', splayIndex, heatKind: 'black', index: idx },
          });
        });
      });
      break;
    }

    case 'disruption_discipline': {
      out.push({
        type: 'resolve_disruption_discipline',
        player,
        discipline: pending.options[0],
      });
      out.push({
        type: 'resolve_disruption_discipline',
        player,
        discipline: pending.options[1],
      });
      break;
    }

    case 'disruption_splay_kill': {
      for (const idx of pending.eligibleSplayIndices) {
        out.push({ type: 'resolve_disruption_splay_kill', player, splayIndex: idx });
      }
      break;
    }

    case 'defusal_growth': {
      for (const s of SPHERE_ORDER) {
        for (let r = 0; r <= state.maxMarketRow; r++) {
          const slot = state.market[s][r];
          if (!slot) continue;
          if (slot.blackHeat.length < CARD_BY_ID[slot.cardId].blackHeat) {
            out.push({
              type: 'resolve_defusal_growth',
              player,
              target: { zone: 'market', sphere: s, row: r },
            });
          }
        }
      }
      state.splay.forEach((sc, splayIndex) => {
        if (sc.blackFutureShock.length < CARD_BY_ID[sc.cardId].blackHeat) {
          out.push({
            type: 'resolve_defusal_growth',
            player,
            target: { zone: 'splay', splayIndex },
          });
        }
      });
      break;
    }

    case 'recession_discard': {
      for (const s of SPHERE_ORDER) {
        const inf = state.infrastructure[s];
        if (inf.unemployment.includes(player)) {
          out.push({
            type: 'resolve_recession_discard',
            player,
            sphere: s,
            location: 'unemployment',
          });
        }
        for (const n of INFRASTRUCTURES[s].nodes) {
          if (inf.nodes[n.id].employees.includes(player)) {
            out.push({
              type: 'resolve_recession_discard',
              player,
              sphere: s,
              location: n.id,
            });
          }
        }
      }
      break;
    }

    case 'nuclear_exchange_discard': {
      for (const n of INFRASTRUCTURES[pending.sphere].nodes) {
        if (state.infrastructure[pending.sphere].nodes[n.id].company === player) {
          out.push({
            type: 'resolve_nuclear_exchange_discard',
            player,
            discard: { kind: 'company', barrier: n.id as BarrierId },
          });
        }
      }
      for (const chitId of p.victoryPile) {
        if (PROBLEM_BY_ID[chitId]?.sphere === pending.sphere) {
          out.push({
            type: 'resolve_nuclear_exchange_discard',
            player,
            discard: { kind: 'problem', chitId },
          });
        }
      }
      break;
    }

    case 'splay_orientation': {
      const sides: ('left' | 'right')[] = pending.forcedSide
        ? [pending.forcedSide]
        : ['left', 'right'];
      const indices = pending.canPlaceAnywhere
        ? Array.from({ length: state.splay.length + 1 }, (_, i) => i)
        : [state.splay.length];
      for (const side of sides) {
        for (const insertIndex of indices) {
          out.push({ type: 'resolve_splay_orientation', player, side, insertIndex });
        }
      }
      break;
    }

    case 'research_resolution': {
      const def = CARD_BY_ID[pending.cardId];
      if (pending.canClaimThinkTank) {
        out.push({ type: 'resolve_research', player, choice: { kind: 'think_tank' } });
      }
      // 0 patents (just discard)
      out.push({
        type: 'resolve_research',
        player,
        choice: { kind: 'patents', disciplines: [] },
      });
      if (pending.canGainPatents) {
        const avail = totalFinanceAgents(p);
        const d1 = def.leftDiscipline!;
        const d2 = def.rightDiscipline!;
        if (avail >= 1) {
          out.push({
            type: 'resolve_research',
            player,
            choice: { kind: 'patents', disciplines: [d1] },
          });
          if (d2 !== d1) {
            out.push({
              type: 'resolve_research',
              player,
              choice: { kind: 'patents', disciplines: [d2] },
            });
          }
        }
        if (avail >= 2) {
          out.push({
            type: 'resolve_research',
            player,
            choice: { kind: 'patents', disciplines: [d1, d2] },
          });
        }
      }
      break;
    }
  }

  return out;
}

/**
 * Simple heuristic bot/auto-player for AI opponents or automated fuzzing tests.
 */
export function chooseHeuristicAction(state: GameState): GameAction | null {
  const legal = getLegalActions(state);
  if (legal.length === 0) return null;

  // Prefer resolving pending prompts productively
  if (state.pending.length > 0) {
    // Prefer claiming 2 patents or think tank on research
    const twoPat = legal.find(
      (a) =>
        a.type === 'resolve_research' &&
        a.choice.kind === 'patents' &&
        a.choice.disciplines.length === 2,
    );
    if (twoPat) return twoPat;
    const surgeSyn = legal.find(
      (a) => a.type === 'resolve_surge' && a.choice.kind === 'syndicate',
    );
    if (surgeSyn) return surgeSyn;
    return legal[0];
  }

  // Priority: Commercialize -> Research (if column depleted) -> Syndicate -> Hire -> Fundraise -> End Turn
  const comm = legal.find((a) => a.type === 'commercialize');
  if (comm) return comm;

  const compHire = legal.find((a) => a.type === 'hire' && a.isCompanyHire);
  if (compHire) return compHire;

  const p = getPlayer(state, getActingPlayer(state)!);
  if (p.finance.capital === 0 && p.finance.wealth <= 1 && p.finance.debt >= 4) {
    const fund = legal.find((a) => a.type === 'fundraise');
    if (fund) return fund;
  }

  const syn = legal.filter((a) => a.type === 'syndicate');
  if (syn.length > 0) return syn[0];

  const hire = legal.filter((a) => a.type === 'hire');
  if (hire.length > 0) return hire[0];

  const res = legal.filter((a) => a.type === 'research');
  if (res.length > 0) return res[0];

  const fund = legal.find((a) => a.type === 'fundraise');
  if (fund && p.finance.wealth > 0) return fund;

  return legal.find((a) => a.type === 'end_turn') ?? legal[0];
}
