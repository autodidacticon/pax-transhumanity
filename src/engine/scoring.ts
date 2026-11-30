import { PROBLEM_BY_ID } from '../data/problems';
import { REGIMES } from '../data/regimes';
import { countPlayerCompaniesInSphere, getPlayer, hasAbility } from './helpers';
import {
  Discipline,
  GameEndReason,
  GameOutcome,
  GameState,
  PlayerColor,
  PlayerScoreBreakdown,
  RegimeId,
  SplayCardState,
} from './types';

/**
 * Determines the Regime from the Cutting Edge (bottom 2 or 3 cards of the Splay) per H1 & H2.
 */
export function computeCuttingEdgeRegime(splay: SplayCardState[]): RegimeId {
  if (splay.length < 2) {
    return 'globalization';
  }
  const edgeSize = Math.min(3, splay.length);
  const edge = splay.slice(splay.length - edgeSize).map((c) => c.visibleDiscipline);

  const counts: Record<Discipline, number> = {
    transbiology: 0,
    group_dynamics: 0,
    computing: 0,
    assembly: 0,
  };
  for (const d of edge) {
    counts[d] += 1;
  }

  // H2f: Paradigm Shift - if all 3 of the cutting edge are the same Discipline
  if (edge.length === 3) {
    for (const d of Object.keys(counts) as Discipline[]) {
      if (counts[d] === 3) return 'paradigm_shift';
    }
  }

  // H2b-e: If exactly 2 of the cutting edge are the same Discipline
  for (const d of Object.keys(counts) as Discipline[]) {
    if (counts[d] === 2) return d;
  }

  // H2a: Globalization - all cards in cutting edge are different disciplines
  return 'globalization';
}

/**
 * Updates `state.regime` based on `state.splay` and logs if changed.
 */
export function updateRegimeFromSplay(state: GameState): boolean {
  const nextRegime = computeCuttingEdgeRegime(state.splay);
  if (nextRegime !== state.regime) {
    state.regime = nextRegime;
    state.log.push(`Regime changed to ${REGIMES[nextRegime].name}.`);
    return true;
  }
  return false;
}

/**
 * Checks if the Splay contains 5+ consecutive cards with the same visible Discipline (I1b).
 */
export function hasSingularityChain(splay: SplayCardState[]): boolean {
  if (splay.length < 5) return false;
  let run = 1;
  for (let i = 1; i < splay.length; i++) {
    if (splay[i].visibleDiscipline === splay[i - 1].visibleDiscipline) {
      run += 1;
      if (run >= 5) return true;
    } else {
      run = 1;
    }
  }
  return false;
}

export function countPlayerFutureShock(state: GameState, player: PlayerColor): number {
  let count = 0;
  for (const sc of state.splay) {
    count += sc.whiteFutureShock.filter((c) => c === player).length;
    count += sc.blackFutureShock.filter((c) => c === player).length;
  }
  return count;
}

/**
 * Computes final scores and winners per Section I (I1-I5) and Solo Mode (K7).
 */
export function computeGameOutcome(
  state: GameState,
  reason: GameEndReason,
  tycoonWinner?: PlayerColor,
): GameOutcome {
  const regimeAtEnd = state.regime;
  const dominantSphere = REGIMES[regimeAtEnd].dominantSphere;

  let scoringMode: GameOutcome['scoringMode'];
  if (reason === 'tycoon') {
    scoringMode = 'tycoon';
  } else if (reason === 'singularity') {
    scoringMode = 'future_shock';
  } else if (reason === 'plurality') {
    scoringMode = 'plurality';
  } else {
    // Tipping Point (I2): Paradigm Shift uses Singularity/Future Shock scoring (I2b)
    scoringMode = regimeAtEnd === 'paradigm_shift' ? 'future_shock' : 'dominant_sphere';
  }

  const scores: PlayerScoreBreakdown[] = state.turnOrder.map((color) => {
    const p = getPlayer(state, color);
    const companyMultiplier = hasAbility(state, color, 'double_company_vp') ? 2 : 1;
    const problemMultiplier = hasAbility(state, color, 'double_problem_vp') ? 2 : 1;

    let dominantSphereCompaniesVp = 0;
    let dominantSphereProblemsVp = 0;
    let hiddenSphereCompaniesVp = 0;
    let hiddenSphereProblemsVp = 0;
    let pluralityBaseProblemsVp = 0;
    let futureShockVp = 0;
    const isTycoonWinner = reason === 'tycoon' && color === tycoonWinner;

    if (scoringMode === 'dominant_sphere') {
      if (dominantSphere) {
        const domCompanies = countPlayerCompaniesInSphere(state, color, dominantSphere);
        const domProblems = p.victoryPile.filter(
          (id) => PROBLEM_BY_ID[id]?.sphere === dominantSphere,
        ).length;
        dominantSphereCompaniesVp = domCompanies * 2 * companyMultiplier;
        dominantSphereProblemsVp = domProblems * 2 * problemMultiplier;
      }
      if (p.hiddenSphere) {
        const hidCompanies = countPlayerCompaniesInSphere(state, color, p.hiddenSphere);
        const hidProblems = p.victoryPile.filter(
          (id) => PROBLEM_BY_ID[id]?.sphere === p.hiddenSphere,
        ).length;
        hiddenSphereCompaniesVp = hidCompanies * 1 * companyMultiplier;
        hiddenSphereProblemsVp = hidProblems * 1 * problemMultiplier;
      }
    } else if (scoringMode === 'future_shock') {
      futureShockVp = countPlayerFutureShock(state, color);
    } else if (scoringMode === 'plurality') {
      // I4: 1 VP per Problem in any Sphere + 1 VP per Problem in Hidden Sphere
      const allProblems = p.victoryPile.length;
      const hidProblems = p.hiddenSphere
        ? p.victoryPile.filter((id) => PROBLEM_BY_ID[id]?.sphere === p.hiddenSphere).length
        : 0;
      pluralityBaseProblemsVp = allProblems * 1 * problemMultiplier;
      hiddenSphereProblemsVp = hidProblems * 1 * problemMultiplier;
    }

    const totalVp =
      dominantSphereCompaniesVp +
      dominantSphereProblemsVp +
      hiddenSphereCompaniesVp +
      hiddenSphereProblemsVp +
      pluralityBaseProblemsVp +
      futureShockVp;

    return {
      player: color,
      totalVp,
      dominantSphereCompaniesVp,
      dominantSphereProblemsVp,
      hiddenSphereCompaniesVp,
      hiddenSphereProblemsVp,
      pluralityBaseProblemsVp,
      futureShockVp,
      isTycoonWinner,
      tiebreakerCapital: p.isBot ? 0 : p.finance.capital,
      tiebreakerWealth: p.isBot ? 0 : p.finance.wealth,
    };
  });

  let winners: PlayerColor[] = [];
  if (scoringMode === 'tycoon' && tycoonWinner) {
    winners = [tycoonWinner];
  } else {
    const sorted = [...scores].sort((a, b) => {
      if (b.totalVp !== a.totalVp) return b.totalVp - a.totalVp;
      if (b.tiebreakerCapital !== a.tiebreakerCapital)
        return b.tiebreakerCapital - a.tiebreakerCapital;
      return b.tiebreakerWealth - a.tiebreakerWealth;
    });
    const best = sorted[0];
    winners = sorted
      .filter(
        (s) =>
          s.totalVp === best.totalVp &&
          s.tiebreakerCapital === best.tiebreakerCapital &&
          s.tiebreakerWealth === best.tiebreakerWealth,
      )
      .map((s) => s.player);
  }

  return {
    reason,
    scoringMode,
    regimeAtEnd,
    dominantSphere,
    winners,
    scores,
  };
}

export function endGame(
  state: GameState,
  reason: GameEndReason,
  tycoonWinner?: PlayerColor,
): void {
  state.pending = [];
  state.pendingCommercialize = undefined;
  state.phase = 'game_over';
  state.outcome = computeGameOutcome(state, reason, tycoonWinner);
  const winnerNames = state.outcome.winners.map((c) => getPlayer(state, c).name).join(' & ');
  state.log.push(`Game Over (${reason.replace('_', ' ')})! Winner: ${winnerNames}.`);
}
