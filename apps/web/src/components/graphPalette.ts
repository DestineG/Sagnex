import type { TaskStatus } from '@sagnex/contracts';

export const GRAPH_EDGE_COLOR = '#7D9186';
export const GRAPH_CANVAS = '#F4F7F5';
export const GRAPH_DOT = '#CFE0D7';
export const HEAD_CROWN = '#5B7387';

interface GraphColors {
  accent: string;
  border: string;
  tint: string;
  chip: string;
  text: string;
  compact: string;
  stroke: string;
}

export const statusColors: Record<TaskStatus, GraphColors> = {
  not_started: {
    accent: '#536159', border: '#D7E0DA', tint: '#FFFFFF', chip: '#F1F5F3',
    text: '#4A5850', compact: '#FFFFFF', stroke: '#778C80'
  },
  in_progress: {
    accent: '#137A55', border: 'rgba(19,122,85,0.26)', tint: '#F3FBF7', chip: '#E5F5ED',
    text: '#0F6848', compact: '#E3F5EC', stroke: '#137A55'
  },
  paused: {
    accent: '#C2721B', border: 'rgba(194,114,27,0.26)', tint: '#FFFBF2', chip: '#FEF2DE',
    text: '#945014', compact: '#FEF1DC', stroke: '#C2721B'
  },
  completed: {
    accent: '#28748F', border: 'rgba(40,116,143,0.24)', tint: '#F2F9FB', chip: '#E6F4F7',
    text: '#23647A', compact: '#E3F3F7', stroke: '#28748F'
  }
};
