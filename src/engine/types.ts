export type Discipline = 'transbiology' | 'group_dynamics' | 'computing' | 'assembly';

export type SphereId = 'first_world' | 'developing_world' | 'cloud' | 'space';

export type PlayerColor = 'blue' | 'black' | 'pink' | 'red';

export type RegimeId =
  | 'globalization'
  | 'transbiology'
  | 'group_dynamics'
  | 'computing'
  | 'assembly'
  | 'paradigm_shift';

export type WorkType = 'thinker' | 'maker';

export type FinanceLevel = 'capital' | 'wealth' | 'debt';

export type ProblemType =
  // First World (6 chits)
  | 'disenfranchisement'
  | 'collective_identity'
  | 'mental_health'
  | 'aging'
  | 'infirmity'
  // Developing World (8 chits)
  | 'global_warming'
  | 'hate_groups'
  | 'disease'
  | 'famine'
  | 'pollution'
  | 'social_immobility'
  | 'slums'
  // Cloud (3 chits)
  | 'interface'
  | 'artificial_consciousness'
  // Space (2 chits)
  | 'earthbound'
  | 'exoscience_gap';

export type BarrierId =
  // First World (3)
  | 'cynicism'
  | 'dark_money'
  | 'fiduciary_media'
  // Developing World (6)
  | 'fatalism'
  | 'protectionism'
  | 'womens_health'
  | 'corruption'
  | 'piracy'
  | 'education'
  // Cloud (5)
  | 'id_theft'
  | 'data_hackers'
  | 'adverse_jurisdictions'
  | 'big_brother'
  | 'bandwidth_bottlenecks'
  // Space (7)
  | 'radiation'
  | 'human_atrophy'
  | 'miniaturization'
  | 'energy_density'
  | 'space_debris'
  | 'rocket_eqn'
  | 'heat_rejection';

export type UtilityId =
  | 'western_universities'
  | 'defense_contractors'
  | 'india'
  | 'urban_china'
  | 'tech_giants'
  | 'cloud_providers'
  | 'iss'
  | 'nasa';

export type InfraNodeId = BarrierId | UtilityId;
export type InfraDestinationId = InfraNodeId | 'unemployment';

export type AbilityId =
  | 'hire_utility_free' // #001 Smart Laws
  | 'exocortex_quorum' // #004 Exocortex
  | 'viable_pair_computing' // #006 Artificial Neural Networks
  | 'reverse_cyborg' // #007 Reverse Cyborg
  | 'ignore_heat_on_syndicate' // #008 Graphene Applications
  | 'divest_to_capital' // #013 Cashless Economics
  | 'discard_heat_think_tank_action' // #014 Machine Ethics
  | 'place_anywhere_in_splay' // #015 Focused Savants
  | 'wild_patents_for_viability' // #016 Genetic Augmentation
  | 'flexible_work_type' // #017 Biomechatronic Implants
  | 'import_to_think_tank' // #018 Non-Invasive M.M.I.
  | 'syndicate_gold_free' // #025 Sangrecytes
  | 'double_company_vp' // #026 Electronic Textiles
  | 'return_other_syndications' // #033 Neurohacking
  | 'ignore_nuclear_exchange' // #041 Organic Rad-Hardness
  | 'viable_pair_transbiology' // #044 Statistical Logic Board
  | 'all_work_subsidized' // #045 Utility Fog
  | 'viable_pair_assembly' // #048 Holographic Symbolic AI
  | 'viable_pair_group_dynamics' // #052 Centralized Construct AI
  | 'install_from_any_finance_level' // #055 Josephson Computers
  | 'patents_from_utility_work' // #061 Full Transparency Governance
  | 'maker_work_any_sphere' // #067 Self-Configuring Mod-Bots
  | 'syndicate_opponent_card_free' // #076 Open Access Research
  | 'hire_cost_two' // #077 Avatar Teachers
  | 'double_problem_vp' // #078 Externalities Philosophy
  | 'steal_solved_problem' // #080 Cultural Autodidacticism
  | 'use_opponent_think_tank_abilities' // #081 Quantum Cryptography
  | 'block_opponent_tycoon' // #101 Separation of Business & State
  | 'rearrange_cutting_edge_action' // #104 Truth Machine
  | 'splay_shift_transbiology_action' // #105 Nanochondria
  | 'splay_shift_assembly_action' // #106 Programmable Matter
  | 'splay_shift_group_dynamics_action' // #107 Pragmatic Utopia
  | 'splay_shift_computing_action'; // #108 Enslaved God

export type AtomicImpact =
  | { type: 'growth' }
  | { type: 'defusal_growth' }
  | { type: 'recession' }
  | { type: 'social_resilience' }
  | { type: 'disruption' }
  | { type: 'solution'; problem: ProblemType }
  | { type: 'wild_problem' }
  | { type: 'company'; sphere: SphereId; side: WorkType; brashBarrier?: BarrierId }
  | { type: 'nuclear_exchange'; sphere: SphereId }
  | { type: 'game_end' };

export type ImpactStep =
  | { kind: 'single'; impact: AtomicImpact }
  | { kind: 'or'; options: [AtomicImpact, AtomicImpact] };

export interface CardAbilityDef {
  id: AbilityId;
  title: string;
  text: string;
  isAction?: boolean;
  deactivatedInThinkTank?: boolean;
}

export interface CardDef {
  id: number; // 1..116
  code: string; // TH.001 .. TH.116
  name: string;
  kind: 'idea' | 'tipping_point' | 'plurality';
  image: string;
  leftDiscipline?: Discipline;
  rightDiscipline?: Discipline;
  surge?: {
    discipline: Discipline;
    label: string;
  };
  whiteHeat: number;
  whiteHeatLabel?: string;
  blackHeat: number;
  blackHeatLabel?: string;
  impacts: ImpactStep[];
  ability?: CardAbilityDef;
}

export interface InfraNodeDef {
  id: InfraNodeId;
  name: string;
  sphere: SphereId;
  tier: 1 | 2;
  kind: 'barrier' | 'utility';
  /** Which company side(s) can be established on this barrier */
  companySides: WorkType[];
  /** Visual layout coordinates (0..100%) on the sphere placard */
  x: number;
  y: number;
}

export interface InfraEdgeDef {
  from: InfraNodeId;
  to: InfraDestinationId;
  workType: WorkType;
  noPatent?: boolean;
}

export interface InfrastructureDef {
  sphere: SphereId;
  name: string;
  associatedDiscipline: Discipline;
  thinkerHeader: string;
  makerHeader: string;
  image: string;
  nodes: InfraNodeDef[];
  edges: InfraEdgeDef[];
}

export interface ProblemChitDef {
  id: string; // e.g. 'aging_1', 'aging_2'
  type: ProblemType;
  name: string;
  sphere: SphereId;
  image: string;
}

export interface RegimeDef {
  id: RegimeId;
  name: string;
  dominantSphere: SphereId | null;
  doublePatentDiscipline: Discipline | 'all' | null;
  description: string;
  image: string;
}

export interface PlayerFactionDef {
  color: PlayerColor;
  name: string;
  orderIndex: number;
  startingFinance: {
    capital: number;
    wealth: number;
    debt: number;
  };
  startingPatent: Discipline;
  boardImage: string;
  aidImage: string;
}

// ============================================================================
// Live Mutable/Serializable Game State
// ============================================================================

export interface MarketCardState {
  cardId: number;
  syndications: PlayerColor[];
  whiteHeat: PlayerColor[];
  blackHeat: PlayerColor[];
}

export interface SplayCardState {
  cardId: number;
  visibleSide: 'left' | 'right';
  visibleDiscipline: Discipline;
  whiteFutureShock: PlayerColor[];
  blackFutureShock: PlayerColor[];
}

export interface InfraNodeState {
  company: PlayerColor | null;
  employees: PlayerColor[];
}

export interface SphereInfraState {
  nodes: Record<string, InfraNodeState>;
  unemployment: PlayerColor[];
}

export interface PlayerState {
  color: PlayerColor;
  name: string;
  isBot: boolean;
  finance: {
    capital: number;
    wealth: number;
    debt: number;
  };
  poolAgents: number;
  poolCompanies: number;
  thinkTank: number[]; // stack of cardIds; last element is top!
  victoryPile: string[]; // problem chit IDs (e.g. 'aging_1')
  hiddenSphere: SphereId | null;
  hiddenSphereCardId: number | null;
  hiddenSphereCandidateCards: number[]; // dealt 2 cards during C7 setup
}

export type ViabilityMethod =
  | { type: 'splay' }
  | { type: 'breakthrough' }
  | { type: 'patents'; patents: [Discipline, Discipline] }
  | { type: 'think_tank' };

export interface PaymentSpec {
  sellPatents?: Discipline[];
  installFrom?: FinanceLevel[];
}

export type HeatTargetRef =
  | { zone: 'market'; sphere: SphereId; row: number; heatKind: 'white' | 'black'; index?: number }
  | { zone: 'splay'; splayIndex: number; heatKind: 'white' | 'black'; index?: number };

export type PendingChoice =
  | {
      type: 'surge_syndicate';
      player: PlayerColor;
      sphere: SphereId;
      fromRow: number;
      allowedDisciplines: Discipline[];
    }
  | {
      type: 'impact_or';
      player: PlayerColor;
      cardId: number;
      options: [AtomicImpact, AtomicImpact];
    }
  | {
      type: 'wild_problem';
      player: PlayerColor;
      cardId: number;
    }
  | {
      type: 'steal_problem';
      player: PlayerColor;
      problem: ProblemType;
      holders: { owner: PlayerColor; chitId: string }[];
    }
  | {
      type: 'company_startup';
      player: PlayerColor;
      sphere: SphereId;
      side: WorkType;
      brashBarrier?: BarrierId;
      eligibleBarriers: BarrierId[];
      mustRelocateFrom?: { sphere: SphereId; barrier: BarrierId }[];
    }
  | {
      type: 'social_resilience';
      player: PlayerColor;
      excludeMarketCardId?: number;
    }
  | {
      type: 'disruption_discipline';
      player: PlayerColor;
      cardId: number;
      options: [Discipline, Discipline];
    }
  | {
      type: 'disruption_splay_kill';
      player: PlayerColor;
      discipline: Discipline;
      eligibleSplayIndices: number[];
    }
  | {
      type: 'defusal_growth';
      player: PlayerColor;
    }
  | {
      type: 'recession_discard';
      player: PlayerColor;
    }
  | {
      type: 'nuclear_exchange_discard';
      player: PlayerColor;
      sphere: SphereId;
      remaining: number;
    }
  | {
      type: 'splay_orientation';
      player: PlayerColor;
      cardId: number;
      forcedSide?: 'left' | 'right';
      canPlaceAnywhere: boolean;
    }
  | {
      type: 'research_resolution';
      player: PlayerColor;
      cardId: number;
      canGainPatents: boolean;
      canClaimThinkTank: boolean;
    };

export type GameEndReason = 'tipping_point' | 'singularity' | 'plurality' | 'tycoon';

export interface PlayerScoreBreakdown {
  player: PlayerColor;
  totalVp: number;
  dominantSphereCompaniesVp: number;
  dominantSphereProblemsVp: number;
  hiddenSphereCompaniesVp: number;
  hiddenSphereProblemsVp: number;
  pluralityBaseProblemsVp: number;
  futureShockVp: number;
  isTycoonWinner: boolean;
  tiebreakerCapital: number;
  tiebreakerWealth: number;
}

export interface GameOutcome {
  reason: GameEndReason;
  scoringMode: 'dominant_sphere' | 'future_shock' | 'plurality' | 'tycoon';
  regimeAtEnd: RegimeId;
  dominantSphere: SphereId | null;
  winners: PlayerColor[];
  scores: PlayerScoreBreakdown[];
}

export interface GameConfig {
  playerCount: 1 | 2 | 3 | 4;
  humanColor?: PlayerColor; // for 1-player solo mode
  soloDifficulty?: 'easy' | 'hard';
  beginnerVariant?: boolean;
  shortGameVariant?: boolean;
  seed?: number;
  autoPickHiddenSpheres?: boolean;
}

export interface GameState {
  config: Required<Pick<GameConfig, 'playerCount' | 'beginnerVariant' | 'shortGameVariant' | 'seed'>> & {
    soloMode: boolean;
    soloDifficulty: 'easy' | 'hard';
  };
  rngState: number;
  phase: 'choose_hidden_sphere' | 'playing' | 'game_over';
  round: number;
  turnOrder: PlayerColor[]; // active colors in turn order
  activePlayerIndex: number;
  actionsRemaining: number; // starts at 2 each turn
  maxMarketRow: number; // 5 normally (rows 0..5); 4 for 3p short; 3 for 2p short
  regime: RegimeId;
  players: Record<PlayerColor, PlayerState | undefined>;
  patents: Record<Discipline, PlayerColor[]>;
  market: Record<SphereId, (MarketCardState | null)[]>; // length = maxMarketRow + 1, index 0 = cost 0 (bottom)
  infrastructure: Record<SphereId, SphereInfraState>;
  splay: SplayCardState[]; // index 0 = top (under Human Progress), last = bottommost (cutting edge)
  unclaimedProblems: string[]; // problem chit IDs
  drawDeck: number[]; // index 0 = top of deck, last = Plurality at bottom
  discardPile: number[];
  exoglobalDeck: number[]; // used in solo mode (index 0 = top)
  lastExoglobalCardId: number | null;
  pending: PendingChoice[];
  pendingCommercialize?: {
    player: PlayerColor;
    cardId: number;
    sphere: SphereId;
    row: number;
    fromUtility: boolean;
    syndications: PlayerColor[];
    whiteHeat: PlayerColor[];
    blackHeat: PlayerColor[];
    forcedSide?: 'left' | 'right';
    remainingSteps: ImpactStep[];
    establishedFifthCompany: boolean;
  };
  outcome: GameOutcome | null;
  log: string[];
}

// ============================================================================
// Game Actions
// ============================================================================

export type GameAction =
  | {
      type: 'choose_hidden_sphere';
      player: PlayerColor;
      cardId: number;
      side: 'left' | 'right';
    }
  | {
      type: 'fundraise';
      player: PlayerColor;
      divestMarket?: { sphere: SphereId; row: number }[];
      divestEmployees?: { sphere: SphereId; location: InfraDestinationId }[];
      divestPatents?: Discipline[];
    }
  | {
      type: 'syndicate';
      player: PlayerColor;
      sphere: SphereId;
      row: number;
      whiteHeatToPlace?: number; // only if ignore_heat_on_syndicate ability is active
      blackHeatToPlace?: number; // 0 .. uncovered black heat
      payment?: PaymentSpec;
    }
  | {
      type: 'commercialize';
      player: PlayerColor;
      sphere: SphereId;
      row: number;
      workSphere?: SphereId; // defaults to sphere (or any sphere with #067)
      workFrom: InfraNodeId;
      workTo: InfraDestinationId;
      viability: ViabilityMethod;
      payment?: PaymentSpec;
    }
  | {
      type: 'hire';
      player: PlayerColor;
      sphere: SphereId;
      targetNode: InfraNodeId;
      source: 'finance' | 'unemployment';
      isCompanyHire?: boolean; // true = free action into own company
      payment?: PaymentSpec;
    }
  | {
      type: 'research';
      player: PlayerColor;
      sphere: SphereId;
      workFrom: InfraNodeId;
      workTo: InfraDestinationId;
      payment?: PaymentSpec;
    }
  | {
      type: 'placate_heat';
      player: PlayerColor;
      sphere: SphereId;
      row: number;
      heatKind: 'white' | 'black';
    }
  | {
      type: 'import';
      player: PlayerColor;
      fromSphere: SphereId;
      fromRow: number;
      destination:
        | { kind: 'gap'; toSphere: SphereId; toRow: number }
        | { kind: 'think_tank'; payment?: PaymentSpec }; // via #018 Non-Invasive M.M.I.
    }
  | {
      type: 'ability_discard_think_tank'; // #014 Machine Ethics
      player: PlayerColor;
      targetPlayer: PlayerColor;
    }
  | {
      type: 'ability_rearrange_cutting_edge'; // #104 Truth Machine
      player: PlayerColor;
      newOrderIndices: number[]; // permutation of the cutting edge indices
    }
  | {
      type: 'ability_splay_shift'; // #105, #106, #107, #108 Epics
      player: PlayerColor;
      abilityId:
        | 'splay_shift_transbiology_action'
        | 'splay_shift_assembly_action'
        | 'splay_shift_group_dynamics_action'
        | 'splay_shift_computing_action';
      splayIndex: number;
    }
  | {
      type: 'end_turn';
      player: PlayerColor;
    }
  // Pending choice resolutions
  | {
      type: 'resolve_surge';
      player: PlayerColor;
      choice:
        | { kind: 'skip' }
        | {
            kind: 'syndicate';
            row: number;
            whiteHeatToPlace?: number;
            blackHeatToPlace?: number;
            installFrom?: FinanceLevel[];
          };
    }
  | {
      type: 'resolve_impact_or';
      player: PlayerColor;
      optionIndex: 0 | 1;
    }
  | {
      type: 'resolve_wild_problem';
      player: PlayerColor;
      chitId: string;
    }
  | {
      type: 'resolve_steal_problem';
      player: PlayerColor;
      chitId: string;
    }
  | {
      type: 'resolve_company_startup';
      player: PlayerColor;
      barrier: BarrierId;
      relocateFrom?: { sphere: SphereId; barrier: BarrierId };
    }
  | {
      type: 'resolve_social_resilience';
      player: PlayerColor;
      target: HeatTargetRef | null;
    }
  | {
      type: 'resolve_disruption_discipline';
      player: PlayerColor;
      discipline: Discipline;
    }
  | {
      type: 'resolve_disruption_splay_kill';
      player: PlayerColor;
      splayIndex: number;
    }
  | {
      type: 'resolve_defusal_growth';
      player: PlayerColor;
      target:
        | { zone: 'market'; sphere: SphereId; row: number }
        | { zone: 'splay'; splayIndex: number };
    }
  | {
      type: 'resolve_recession_discard';
      player: PlayerColor;
      sphere: SphereId;
      location: InfraDestinationId;
    }
  | {
      type: 'resolve_nuclear_exchange_discard';
      player: PlayerColor;
      discard:
        | { kind: 'company'; barrier: BarrierId }
        | { kind: 'problem'; chitId: string };
    }
  | {
      type: 'resolve_splay_orientation';
      player: PlayerColor;
      side: 'left' | 'right';
      insertIndex?: number; // 0 .. splay.length; defaults to splay.length (bottom)
    }
  | {
      type: 'resolve_research';
      player: PlayerColor;
      choice:
        | { kind: 'think_tank' }
        | { kind: 'patents'; disciplines: Discipline[]; installFrom?: FinanceLevel[] };
    };
