import { CARD_BY_ID } from '../data/cards';
import { INFRASTRUCTURES, SPHERE_ORDER } from '../data/infrastructures';
import { PROBLEM_BY_ID, PROBLEM_CHITS } from '../data/problems';
import { REGIMES } from '../data/regimes';
import {
  ALL_DISCIPLINES,
  canPlayerUseSplayCardForPair,
  getActingPlayer,
  getActiveAbilities,
  getHireCost,
  getPatentValue,
  getPlayer,
  getSyndicateCost,
  getUncoveredBarrierCount,
} from './helpers';
import { AtomicImpact, GameAction, GameState, PlayerColor } from './types';

export function describeAtomicImpact(imp: AtomicImpact): string {
  switch (imp.type) {
    case 'growth':
      return 'Growth (+1 Agent to Wealth)';
    case 'defusal_growth':
      return 'Defusal Growth (+1 Pool Agent onto Black-Heat)';
    case 'recession':
      return 'Exoglobal Recession (-1 Employee)';
    case 'social_resilience':
      return 'Social Resilience (Divest 1 Heat/Future Shock)';
    case 'disruption':
      return 'Industry Disruption';
    case 'solution': {
      const sample = PROBLEM_CHITS.find((c) => c.type === imp.problem);
      return `Solve ${sample?.name ?? imp.problem}`;
    }
    case 'wild_problem':
      return 'Wild Problem (?)';
    case 'company':
      return `Startup ${imp.side} Company in ${INFRASTRUCTURES[imp.sphere].name}${
        imp.brashBarrier ? ` (${imp.brashBarrier}!)` : ''
      }`;
    case 'nuclear_exchange':
      return `Nuclear Exchange (${INFRASTRUCTURES[imp.sphere].name})`;
    case 'game_end':
      return 'Game End';
  }
}

/**
 * Generates a concise, self-contained human/LLM-readable description for any legal GameAction.
 */
export function describeAction(state: GameState, action: GameAction): string {
  switch (action.type) {
    case 'choose_hidden_sphere': {
      const def = CARD_BY_ID[action.cardId];
      const disc = action.side === 'left' ? def.leftDiscipline : def.rightDiscipline;
      return `Choose Hidden Sphere via ${def.name} (${action.side}: ${disc})`;
    }
    case 'fundraise': {
      const divCount =
        (action.divestMarket?.length ?? 0) +
        (action.divestEmployees?.length ?? 0) +
        (action.divestPatents?.length ?? 0);
      return `Fundraise${divCount > 0 ? ` (divesting ${divCount} cube(s))` : ''}`;
    }
    case 'syndicate': {
      const slot = state.market[action.sphere][action.row];
      const name = slot ? CARD_BY_ID[slot.cardId].name : `Row ${action.row}`;
      const cost = getSyndicateCost(state, action.player, action.sphere, action.row);
      const extraBlack = action.blackHeatToPlace ? `, +${action.blackHeatToPlace} Black-Heat` : '';
      const sold = action.payment?.sellPatents?.length
        ? ` [sell: ${action.payment.sellPatents.join(', ')}]`
        : '';
      return `Syndicate ${name} in ${INFRASTRUCTURES[action.sphere].name} (row ${action.row}, cost $${cost}${extraBlack})${sold}`;
    }
    case 'commercialize': {
      const slot = state.market[action.sphere][action.row];
      const name = slot ? CARD_BY_ID[slot.cardId].name : `Row ${action.row}`;
      const vStr =
        action.viability.type === 'patents'
          ? `patents(${action.viability.patents.join('+')})`
          : action.viability.type;
      return `Commercialize ${name} in ${INFRASTRUCTURES[action.sphere].name} via ${vStr}, work ${action.workFrom} -> ${action.workTo}`;
    }
    case 'hire': {
      const cost = getHireCost(state, action.player, action.sphere, action.targetNode);
      const node = INFRASTRUCTURES[action.sphere].nodes.find((n) => n.id === action.targetNode);
      return `${action.isCompanyHire ? '[Free Company Hire] ' : ''}Hire into ${node?.name ?? action.targetNode} (${INFRASTRUCTURES[action.sphere].name}) from ${action.source} ($${cost})`;
    }
    case 'research': {
      return `Research ${INFRASTRUCTURES[action.sphere].name} using Thinker work ${action.workFrom} -> ${action.workTo}`;
    }
    case 'placate_heat': {
      const slot = state.market[action.sphere][action.row];
      const name = slot ? CARD_BY_ID[slot.cardId].name : `Row ${action.row}`;
      return `Placate 1 ${action.heatKind} Heat on ${name} (${INFRASTRUCTURES[action.sphere].name})`;
    }
    case 'import': {
      const slot = state.market[action.fromSphere][action.fromRow];
      const name = slot ? CARD_BY_ID[slot.cardId].name : `Row ${action.fromRow}`;
      if (action.destination.kind === 'think_tank') {
        return `Import ${name} into Think Tank ($${action.fromRow})`;
      }
      return `Import ${name} from ${INFRASTRUCTURES[action.fromSphere].name} row ${action.fromRow} to ${INFRASTRUCTURES[action.destination.toSphere].name} row ${action.destination.toRow}`;
    }
    case 'ability_discard_think_tank':
      return `Machine Ethics: Discard ${getPlayer(state, action.targetPlayer).name}'s Think Tank`;
    case 'ability_rearrange_cutting_edge':
      return `Truth Machine: Rearrange Cutting Edge to [${action.newOrderIndices.join(', ')}]`;
    case 'ability_splay_shift': {
      const sc = state.splay[action.splayIndex];
      return `Epic Shift: Move #${action.splayIndex + 1} ${CARD_BY_ID[sc.cardId].name} to bottom of Splay`;
    }
    case 'end_turn':
      return 'End Turn';
    case 'resolve_surge':
      if (action.choice.kind === 'skip') return 'Skip Surge Syndication';
      return `Surge Syndicate row ${action.choice.row}${action.choice.blackHeatToPlace ? ` (+${action.choice.blackHeatToPlace} Black-Heat)` : ''}`;
    case 'resolve_impact_or': {
      const pending = state.pending[0];
      if (pending?.type === 'impact_or') {
        return `Choose OR Impact: ${describeAtomicImpact(pending.options[action.optionIndex])}`;
      }
      return `Choose OR option ${action.optionIndex}`;
    }
    case 'resolve_wild_problem':
      return `Claim Wild Problem: ${PROBLEM_BY_ID[action.chitId]?.name ?? action.chitId}`;
    case 'resolve_steal_problem':
      return `Steal Problem: ${PROBLEM_BY_ID[action.chitId]?.name ?? action.chitId}`;
    case 'resolve_company_startup':
      return `Place Startup Company on ${action.barrier}${
        action.relocateFrom ? ` (relocate from ${action.relocateFrom.barrier})` : ''
      }`;
    case 'resolve_social_resilience':
      if (!action.target) return 'Decline Social Resilience';
      return action.target.zone === 'market'
        ? `Divest ${action.target.heatKind} Heat at ${action.target.sphere} row ${action.target.row}`
        : `Divest ${action.target.heatKind} Future Shock at Splay #${action.target.splayIndex + 1}`;
    case 'resolve_disruption_discipline':
      return `Choose Disruptive Discipline: ${action.discipline}`;
    case 'resolve_disruption_splay_kill':
      return `Disruption Kill Splay #${action.splayIndex + 1} (${CARD_BY_ID[state.splay[action.splayIndex].cardId].name})`;
    case 'resolve_defusal_growth':
      return action.target.zone === 'market'
        ? `Defusal Growth onto Market ${action.target.sphere} row ${action.target.row}`
        : `Defusal Growth onto Splay #${action.target.splayIndex + 1}`;
    case 'resolve_recession_discard':
      return `Recession: Discard Employee at ${action.sphere} / ${action.location}`;
    case 'resolve_nuclear_exchange_discard':
      return action.discard.kind === 'company'
        ? `Nuclear Exchange: Discard Company on ${action.discard.barrier}`
        : `Nuclear Exchange: Discard Problem ${PROBLEM_BY_ID[action.discard.chitId]?.name ?? action.discard.chitId}`;
    case 'resolve_splay_orientation':
      return `Orient Splay card ${action.side} side visible at index ${action.insertIndex ?? state.splay.length}`;
    case 'resolve_research':
      if (action.choice.kind === 'think_tank') return 'Claim researched card to Think Tank';
      if (action.choice.disciplines.length === 0) return 'Discard researched card (0 Patents)';
      return `Gain Research Patent(s): ${action.choice.disciplines.join(' + ')}`;
  }
}

/**
 * Formats a comprehensive, LLM-friendly Markdown snapshot of `GameState`.
 * Optionally redacts opponent Hidden Spheres (and facedown Hard-mode Exoglobal deck) when `viewerPlayer` is specified.
 */
export function formatGameStateMarkdown(
  state: GameState,
  options?: { viewerPlayer?: PlayerColor; hideSecrets?: boolean },
): string {
  const lines: string[] = [];
  const acting = getActingPlayer(state);
  const regime = REGIMES[state.regime];

  lines.push(
    `# Pax Transhumanity — Round ${state.round} (${
      state.config.soloMode
        ? `Solo Exoglobal ${state.config.soloDifficulty}`
        : `${state.config.playerCount}P`
    })`,
  );
  lines.push(
    `- **Phase**: ${state.phase} | **Acting Player**: ${acting ? `${getPlayer(state, acting).name} (${acting})` : 'None'} | **Actions Left**: ${state.actionsRemaining}/2`,
  );
  lines.push(
    `- **Regime**: ${regime.name} (Dominant Sphere: ${
      regime.dominantSphere ? INFRASTRUCTURES[regime.dominantSphere].name : 'None'
    })`,
  );
  lines.push(
    `- **Draw Deck**: ${state.drawDeck.length} cards | **Unclaimed Problems (${state.unclaimedProblems.length})**: ${state.unclaimedProblems
      .map((id) => PROBLEM_BY_ID[id].name)
      .join(', ')}`,
  );

  if (state.pending.length > 0) {
    lines.push(`- **Pending Choice**: \`${state.pending[0].type}\` for ${state.pending[0].player}`);
  }

  if (state.outcome) {
    lines.push(
      `\n## Game Over — ${state.outcome.reason} (${state.outcome.scoringMode})\nWinners: ${state.outcome.winners.join(', ')}`,
    );
    for (const sc of state.outcome.scores) {
      lines.push(
        `- **${sc.player}**: ${sc.isTycoonWinner ? 'TYCOON' : `${sc.totalVp} VP`} (Dom: ${
          sc.dominantSphereCompaniesVp + sc.dominantSphereProblemsVp
        }, Hidden: ${sc.hiddenSphereCompaniesVp + sc.hiddenSphereProblemsVp}, Plurality: ${
          sc.pluralityBaseProblemsVp
        }, FS: ${sc.futureShockVp}, Tie Cap/W: ${sc.tiebreakerCapital}/${sc.tiebreakerWealth})`,
      );
    }
  }

  lines.push(`\n## Players`);
  for (const color of state.turnOrder) {
    const p = getPlayer(state, color);
    const canSeeHidden =
      !options?.hideSecrets || options.viewerPlayer === color || state.phase === 'game_over';
    const hiddenStr = p.hiddenSphere
      ? canSeeHidden
        ? INFRASTRUCTURES[p.hiddenSphere].name
        : '[Secret]'
      : '[Unchosen]';
    const abilities = Array.from(getActiveAbilities(state, color));
    const tt =
      p.thinkTank.length > 0 ? CARD_BY_ID[p.thinkTank[p.thinkTank.length - 1]].name : 'None';
    const probs = p.victoryPile.map((id) => PROBLEM_BY_ID[id].name).join(', ') || 'None';

    if (p.isBot) {
      lines.push(
        `- **${p.name} (${color})**: Pool ${p.poolAgents} Agents / ${p.poolCompanies} Companies | Hidden: ${hiddenStr} | Problems: ${probs}`,
      );
    } else {
      lines.push(
        `- **${p.name} (${color})**: Capital=${p.finance.capital}, Wealth=${p.finance.wealth}, Debt=${p.finance.debt} | Pool=${p.poolAgents}■/${p.poolCompanies}● | Hidden=${hiddenStr} | ThinkTank=${tt} | Abilities=[${abilities.join(', ')}] | Problems=[${probs}]`,
      );
    }
  }

  lines.push(`\n## Patents & Splay (${state.splay.length} cards)`);
  lines.push(
    `- **Patents**: ` +
      ALL_DISCIPLINES.map(
        (d) => `${d} ($${getPatentValue(state, d)}): [${state.patents[d].join(', ')}]`,
      ).join(' | '),
  );
  state.splay.forEach((sc, i) => {
    const def = CARD_BY_ID[sc.cardId];
    const fs = [
      ...sc.whiteFutureShock.map((c) => `W:${c}`),
      ...sc.blackFutureShock.map((c) => `B:${c}`),
    ].join(', ');
    const next = state.splay[i + 1];
    const pairNote =
      next && acting
        ? canPlayerUseSplayCardForPair(sc, acting) && canPlayerUseSplayCardForPair(next, acting)
          ? ` -> Pair(${sc.visibleDiscipline}+${next.visibleDiscipline}: VIABLE)`
          : ` -> Pair(${sc.visibleDiscipline}+${next.visibleDiscipline}: BLOCKED)`
        : '';
    lines.push(
      `  ${i + 1}. **${def.name}** [${sc.visibleDiscipline}]${fs ? ` FS(${fs})` : ''}${pairNote}`,
    );
  });

  lines.push(`\n## Spheres (Infrastructure & Market)`);
  for (const sphere of SPHERE_ORDER) {
    const infDef = INFRASTRUCTURES[sphere];
    const infState = state.infrastructure[sphere];
    const uncov = getUncoveredBarrierCount(state, sphere);
    lines.push(`### ${infDef.name} (${sphere}) — Uncovered Barriers: ${uncov}`);
    const occupiedNodes = infDef.nodes
      .filter((n) => infState.nodes[n.id].company || infState.nodes[n.id].employees.length > 0)
      .map((n) => {
        const ns = infState.nodes[n.id];
        return `${n.name}(${ns.company ? `Comp:${ns.company}` : ''}${
          ns.company && ns.employees.length ? ',' : ''
        }${ns.employees.length ? `Emp:[${ns.employees.join(',')}]` : ''})`;
      });
    lines.push(
      `- **Infrastructure**: ${occupiedNodes.join('; ') || 'All empty'} | Unemployed: [${infState.unemployment.join(', ')}]`,
    );
    for (let r = state.maxMarketRow; r >= 0; r--) {
      const slot = state.market[sphere][r];
      if (!slot) {
        lines.push(`  - Row $${r}: [GAP]`);
      } else {
        const def = CARD_BY_ID[slot.cardId];
        const syn = slot.syndications.length ? ` Syn:[${slot.syndications.join(',')}]` : '';
        const wh = def.whiteHeat
          ? ` WHeat(${slot.whiteHeat.length}/${def.whiteHeat}:[${slot.whiteHeat.join(',')}])`
          : '';
        const bh = def.blackHeat
          ? ` BHeat(${slot.blackHeat.length}/${def.blackHeat}:[${slot.blackHeat.join(',')}])`
          : '';
        lines.push(
          `  - Row $${r}: **#${def.id} ${def.name}** (${def.leftDiscipline ?? '—'}/${def.rightDiscipline ?? '—'})${syn}${wh}${bh}${
            def.ability ? ` — Ability: ${def.ability.text}` : ''
          }`,
        );
      }
    }
  }

  lines.push(`\n## Recent Log`);
  for (const entry of state.log.slice(-8)) {
    lines.push(`- ${entry}`);
  }

  return lines.join('\n');
}
