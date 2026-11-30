import { ProblemChitDef, ProblemType, SphereId } from '../engine/types';

export const PROBLEM_CHITS: ProblemChitDef[] = [
  // First World (6 chits)
  {
    id: 'disenfranchisement_1',
    type: 'disenfranchisement',
    name: 'Disenfranchisement',
    sphere: 'first_world',
    image: '/assets/Problem-Disenfranchisement.png',
  },
  {
    id: 'collective_identity_1',
    type: 'collective_identity',
    name: 'Collective Identity',
    sphere: 'first_world',
    image: '/assets/Problem-Collective_Identity.png',
  },
  {
    id: 'mental_health_1',
    type: 'mental_health',
    name: 'Mental Health',
    sphere: 'first_world',
    image: '/assets/Problem-Mental_Health.png',
  },
  {
    id: 'aging_1',
    type: 'aging',
    name: 'Aging',
    sphere: 'first_world',
    image: '/assets/Problem-Aging.png',
  },
  {
    id: 'aging_2',
    type: 'aging',
    name: 'Aging',
    sphere: 'first_world',
    image: '/assets/Problem-Aging.png',
  },
  {
    id: 'infirmity_1',
    type: 'infirmity',
    name: 'Infirmity',
    sphere: 'first_world',
    image: '/assets/Problem-Infirmity.png',
  },

  // Developing World (8 chits)
  {
    id: 'global_warming_1',
    type: 'global_warming',
    name: 'Global Warming',
    sphere: 'developing_world',
    image: '/assets/Problem-Global_Warming.png',
  },
  {
    id: 'hate_groups_1',
    type: 'hate_groups',
    name: 'Hate Groups',
    sphere: 'developing_world',
    image: '/assets/Problem-Hate_Groups.png',
  },
  {
    id: 'disease_1',
    type: 'disease',
    name: 'Disease',
    sphere: 'developing_world',
    image: '/assets/Problem-Disease.png',
  },
  {
    id: 'famine_1',
    type: 'famine',
    name: 'Famine',
    sphere: 'developing_world',
    image: '/assets/Problem-Famine.png',
  },
  {
    id: 'pollution_1',
    type: 'pollution',
    name: 'Pollution',
    sphere: 'developing_world',
    image: '/assets/Problem-Pollution.png',
  },
  {
    id: 'pollution_2',
    type: 'pollution',
    name: 'Pollution',
    sphere: 'developing_world',
    image: '/assets/Problem-Pollution.png',
  },
  {
    id: 'social_immobility_1',
    type: 'social_immobility',
    name: 'Social Immobility',
    sphere: 'developing_world',
    image: '/assets/Problem-Social_Immobility.png',
  },
  {
    id: 'slums_1',
    type: 'slums',
    name: 'Slums',
    sphere: 'developing_world',
    image: '/assets/Problem-Slums.png',
  },

  // Cloud (3 chits)
  {
    id: 'interface_1',
    type: 'interface',
    name: 'Interface',
    sphere: 'cloud',
    image: '/assets/Problem-Interface.png',
  },
  {
    id: 'artificial_consciousness_1',
    type: 'artificial_consciousness',
    name: 'Artificial Consciousness',
    sphere: 'cloud',
    image: '/assets/Problem-Artificial_Consciousness.png',
  },
  {
    id: 'artificial_consciousness_2',
    type: 'artificial_consciousness',
    name: 'Artificial Consciousness',
    sphere: 'cloud',
    image: '/assets/Problem-Artificial_Consciousness.png',
  },

  // Space (2 chits)
  {
    id: 'earthbound_1',
    type: 'earthbound',
    name: 'Earthbound',
    sphere: 'space',
    image: '/assets/Problem-Earthbound.png',
  },
  {
    id: 'exoscience_gap_1',
    type: 'exoscience_gap',
    name: 'Exoscience Gap',
    sphere: 'space',
    image: '/assets/Problem-Exoscience_Gap.png',
  },
];

export const PROBLEM_BY_ID: Record<string, ProblemChitDef> = Object.fromEntries(
  PROBLEM_CHITS.map((p) => [p.id, p]),
);

export const PROBLEM_SPHERE: Record<ProblemType, SphereId> = {
  disenfranchisement: 'first_world',
  collective_identity: 'first_world',
  mental_health: 'first_world',
  aging: 'first_world',
  infirmity: 'first_world',
  global_warming: 'developing_world',
  hate_groups: 'developing_world',
  disease: 'developing_world',
  famine: 'developing_world',
  pollution: 'developing_world',
  social_immobility: 'developing_world',
  slums: 'developing_world',
  interface: 'cloud',
  artificial_consciousness: 'cloud',
  earthbound: 'space',
  exoscience_gap: 'space',
};
