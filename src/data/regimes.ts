import { PlayerColor, PlayerFactionDef, RegimeDef, RegimeId } from '../engine/types';

export const PLAYER_ORDER: PlayerColor[] = ['blue', 'black', 'pink', 'red'];

export const PLAYER_FACTIONS: Record<PlayerColor, PlayerFactionDef> = {
  blue: {
    color: 'blue',
    name: 'Blogger',
    orderIndex: 0,
    startingFinance: { capital: 0, wealth: 6, debt: 2 },
    startingPatent: 'computing',
    boardImage: '/assets/Blogger_plain.jpg',
    aidImage: '/assets/Blogger_aid.jpg',
  },
  black: {
    color: 'black',
    name: 'Colonel',
    orderIndex: 1,
    startingFinance: { capital: 1, wealth: 5, debt: 2 },
    startingPatent: 'assembly',
    boardImage: '/assets/Colonel_plain.jpg',
    aidImage: '/assets/Colonel_aid.jpg',
  },
  pink: {
    color: 'pink',
    name: 'Citizen',
    orderIndex: 2,
    startingFinance: { capital: 2, wealth: 4, debt: 2 },
    startingPatent: 'group_dynamics',
    boardImage: '/assets/Citizen_plain.jpg',
    aidImage: '/assets/Citizen_aid.jpg',
  },
  red: {
    color: 'red',
    name: 'Doctor',
    orderIndex: 3,
    startingFinance: { capital: 3, wealth: 3, debt: 2 },
    startingPatent: 'transbiology',
    boardImage: '/assets/Doctor_plain.jpg',
    aidImage: '/assets/Doctor_aid.jpg',
  },
};

export const REGIMES: Record<RegimeId, RegimeDef> = {
  globalization: {
    id: 'globalization',
    name: 'Globalization',
    dominantSphere: null,
    doublePatentDiscipline: null,
    description:
      'All work in Developing World is subsidized. No Dominant Sphere (Tipping Point: Hidden Sphere Companies & Problems = 1 VP).',
    image: '/assets/Regime-Globalization.jpg',
  },
  transbiology: {
    id: 'transbiology',
    name: 'Transbiology',
    dominantSphere: 'first_world',
    doublePatentDiscipline: 'transbiology',
    description:
      'Every Market Idea has Surge arrows for both of its Disciplines. Transbiology (Gold) Patents are worth double. Dominant Sphere: First World.',
    image: '/assets/Regime-Transbiology.jpg',
  },
  group_dynamics: {
    id: 'group_dynamics',
    name: 'Group Dynamics',
    dominantSphere: 'developing_world',
    doublePatentDiscipline: 'group_dynamics',
    description:
      'Hiring costs zero. Group Dynamics (Green) Patents are worth double. Dominant Sphere: Developing World.',
    image: '/assets/Regime-Group_Dynamics.jpg',
  },
  computing: {
    id: 'computing',
    name: 'Computing',
    dominantSphere: 'cloud',
    doublePatentDiscipline: 'computing',
    description:
      'Research actions cost zero money. Computing (Blue) Patents are worth double. Dominant Sphere: The Cloud.',
    image: '/assets/Regime-Computing.jpg',
  },
  assembly: {
    id: 'assembly',
    name: 'Assembly',
    dominantSphere: 'space',
    doublePatentDiscipline: 'assembly',
    description:
      'Commercialization is subsidized. Assembly (Orange) Patents are worth double. Dominant Sphere: Space.',
    image: '/assets/Regime-Assembly.jpg',
  },
  paradigm_shift: {
    id: 'paradigm_shift',
    name: 'Paradigm Shift',
    dominantSphere: null,
    doublePatentDiscipline: 'all',
    description:
      'Syndication costs zero. All Patents are worth double. No Dominant Sphere (Tipping Point uses Future Shock scoring).',
    image: '/assets/Regime-Paradigm_Shift.jpg',
  },
};
