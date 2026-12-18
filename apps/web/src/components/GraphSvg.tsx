import { GRAPH_EDGE_COLOR, GRAPH_CANVAS, GRAPH_DOT, HEAD_CROWN, statusColors } from './graphPalette';
import type { Dependency, Task, TaskStatus } from '@sagnex/contracts';
import { useId } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { taskStatusText } from '../api';
import { FLOW_NODE_HEIGHT as NODE_HEIGHT, FLOW_NODE_WIDTH as NODE_WIDTH, getEditorEdgePath, GRAPH_EDGE_WIDTH } from './taskNodeGeometry';

const PADDING = 44;

interface GraphSvgProps {
  tasks: Task[];
  dependencies: Dependency[];
  className?: string;
  width?: number;
  height?: number;
  interactive?: boolean;
  showGrid?: boolean;
  onTaskClick?: (taskId: string) => void;
}

function boundsFor(tasks: Task[]) {
  const minX = Math.min(...tasks.map((task) => task.positionX)) - PADDING;
  const minY = Math.min(...tasks.map((task) => task.positionY)) - PADDING;
  const maxX = Math.max(...tasks.map((task) => task.positionX + NODE_WIDTH)) + PADDING;
  const maxY = Math.max(...tasks.map((task) => task.positionY + NODE_HEIGHT)) + PADDING;
  return { minX, minY, width: Math.max(maxX - minX, 360), height: Math.max(maxY - minY, 176) };
}

function edgeGeometry(source: Task, target: Task) {
  return getEditorEdgePath(
    { x: source.positionX + NODE_WIDTH, y: source.positionY + NODE_HEIGHT / 2 },
    { x: target.positionX, y: target.positionY + NODE_HEIGHT / 2 }
  );
}

function StatusGlyph({ status, x, y }: { status: TaskStatus; x: number; y: number }) {
  const color = statusColors[status].accent;
  if (status === 'in_progress') return <path d={`M ${x} ${y - 5} L ${x + 9} ${y} L ${x} ${y + 5} Z`} fill={color} />;
  if (status === 'paused') return <><rect x={x} y={y - 5} width="3" height="10" rx="1" fill={color} /><rect x={x + 6} y={y - 5} width="3" height="10" rx="1" fill={color} /></>;
  if (status === 'completed') return <path d={`M ${x} ${y} l 4 4 l 8 -9`} fill="none" stroke={color} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />;
  return <circle cx={x + 5} cy={y} r="5" fill="none" stroke={color} strokeWidth="1.8" />;
}

function estimatedGlyphWidth(character: string, fontSize: number): number {
  if (/\s/.test(character)) return fontSize * 0.32;
  if ((character.codePointAt(0) ?? 0) <= 0x7f) {
    if (/[A-Z0-9]/.test(character)) return fontSize * 0.62;
    if (/[a-z]/.test(character)) return fontSize * 0.54;
    return fontSize * 0.42;
  }
  return fontSize;
}

export function truncateSvgText(value: string, maxWidth: number, fontSize: number): string {
  const characters = Array.from(value);
  const totalWidth = characters.reduce((width, character) => width + estimatedGlyphWidth(character, fontSize), 0);
  if (totalWidth <= maxWidth) return value;
  const ellipsisWidth = estimatedGlyphWidth('…', fontSize);
  let width = 0;
  let result = '';
  for (const character of characters) {
    const characterWidth = estimatedGlyphWidth(character, fontSize);
    if (width + characterWidth + ellipsisWidth > maxWidth) break;
    result += character;
    width += characterWidth;
  }
  return `${result}…`;
}

export function GraphSvg({ tasks, dependencies, className, width, height, interactive = false, showGrid = true, onTaskClick }: GraphSvgProps) {
  const prefix = useId().replaceAll(':', '') + '-graph-';
  const markerId = prefix + 'arrow';
  const liveTasks = tasks.filter((task) => task.archivedAt == null);
  const liveDependencies = dependencies.filter((edge) => edge.retiredAt == null);
  if (liveTasks.length === 0) return null;
  const bounds = boundsFor(liveTasks);
  const taskMap = new Map(liveTasks.map((task) => [task.id, task]));
  return <svg
    xmlns="http://www.w3.org/2000/svg"
    className={className}
    viewBox={`${bounds.minX} ${bounds.minY} ${bounds.width} ${bounds.height}`}
    width={width}
    height={height}
    preserveAspectRatio="xMidYMid meet"
    role="img"
    aria-label="任务关系图"
  >
    <defs>
      {Object.entries(statusColors).map(([status, colors]) => (
        <linearGradient key={status} id={prefix + status} x2="100%" y2="100%">
          <stop stopColor={colors.tint} />
          <stop offset="58%" stopColor="#FFFFFF" />
        </linearGradient>
      ))}
      <pattern id={prefix + 'grid'} width="20" height="20" patternUnits="userSpaceOnUse"><circle cx="1" cy="1" r="1" fill={GRAPH_DOT} /></pattern>
      <marker id={markerId} markerWidth="9" markerHeight="9" refX="8" refY="4.5" orient="auto" markerUnits="userSpaceOnUse"><path d="M 0 0 L 9 4.5 L 0 9 Z" fill={GRAPH_EDGE_COLOR} /></marker>
      {liveTasks.map((task) => <clipPath id={`${prefix}task-text-${task.id}`} key={task.id}>
        <rect x={task.positionX + 18} y={task.positionY + 9} width={NODE_WIDTH - 34} height="49" />
      </clipPath>)}
    </defs>
    <rect x={bounds.minX} y={bounds.minY} width={bounds.width} height={bounds.height} fill={GRAPH_CANVAS} />
    {showGrid && <rect x={bounds.minX} y={bounds.minY} width={bounds.width} height={bounds.height} fill={'url(#' + prefix + 'grid)'} />}
    <g className="graph-edges">
      {liveDependencies.map((dependency) => {
        const source = taskMap.get(dependency.sourceTaskId);
        const target = taskMap.get(dependency.targetTaskId);
        if (!source || !target) return null;
        return <path key={dependency.id} d={edgeGeometry(source, target)} fill="none" stroke={GRAPH_EDGE_COLOR} strokeWidth={GRAPH_EDGE_WIDTH} strokeLinecap="round" markerEnd={`url(#${markerId})`} />;
      })}
    </g>
    <g className="graph-nodes">
      {liveTasks.map((task) => {
        const palette = statusColors[task.status];
        const first=truncateSvgText(task.title,NODE_WIDTH-36,15);
        const split=first===task.title?task.title.length:first.slice(0,-1).length;
        const node = <g>
          <rect x={task.positionX} y={task.positionY} width={NODE_WIDTH} height={NODE_HEIGHT} rx="9"
            fill={task.status === 'not_started' ? '#FFFFFF' : 'url(#' + prefix + task.status + ')'} stroke={palette.border} strokeWidth="1" />
          {task.nodeKind === 'head' ? (
            <rect x={task.positionX + 5} y={task.positionY + 1} width={NODE_WIDTH - 10} height="3.5" rx="1.75"
              fill={task.status === 'not_started' ? HEAD_CROWN : palette.accent} pointerEvents="none" />
          ) : task.status !== 'not_started' && (
            <rect x={task.positionX + 5} y={task.positionY + 8} width="3" height={NODE_HEIGHT - 16} rx="1.5" fill={palette.accent} pointerEvents="none" />
          )}
          <text clipPath={`url(#${prefix}task-text-${task.id})`} x={task.positionX + 18} y={task.positionY + 21} fill="#1f2923" fontFamily="Segoe UI, Microsoft YaHei, sans-serif" fontSize="15" fontWeight="600">{task.title.slice(0,split)}<tspan x={task.positionX+18} dy={17}>{truncateSvgText(task.title.slice(split),NODE_WIDTH-36,15)}</tspan></text>
          {task.description && <text clipPath={`url(#${prefix}task-text-${task.id})`} x={task.positionX + 18} y={task.positionY + 54} fill="#536159" fontFamily="Segoe UI, Microsoft YaHei, sans-serif" fontSize="11">{truncateSvgText(task.description, NODE_WIDTH - 36, 11)}</text>}
          <rect x={task.positionX + 12} y={task.positionY + NODE_HEIGHT - 31} width="69" height="22" rx="11" fill={palette.chip} pointerEvents="none" />
          <StatusGlyph status={task.status} x={task.positionX + 19} y={task.positionY + NODE_HEIGHT - 20} />
          <text x={task.positionX + 37} y={task.positionY + NODE_HEIGHT - 15} fill={palette.text} fontFamily="Segoe UI, Microsoft YaHei, sans-serif" fontSize="12">{taskStatusText[task.status]}</text>
        </g>;
        if (!interactive) return <g key={task.id}>{node}</g>;
        return <g
          key={task.id}
          className="graph-node-action"
          role="button"
          tabIndex={0}
          aria-label={`${task.title}，${taskStatusText[task.status]}`}
          onClick={(event) => { event.stopPropagation(); onTaskClick?.(task.id); }}
          onKeyDown={(event) => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault();
              event.stopPropagation();
              onTaskClick?.(task.id);
            }
          }}
        >{node}</g>;
      })}
    </g>
  </svg>;
}

export async function graphPngBlob(tasks: Task[], dependencies: Dependency[]): Promise<Blob> {
  const liveTasks = tasks.filter((task) => task.archivedAt == null);
  const liveDependencies = dependencies.filter((edge) => edge.retiredAt == null);
  if (liveTasks.length === 0) throw new Error('画布中没有可导出的任务');
  const bounds = boundsFor(liveTasks);
  const scale = Math.min(2, 2400 / Math.max(bounds.width, bounds.height));
  const width = Math.max(800, Math.round(bounds.width * scale));
  const height = Math.max(420, Math.round(bounds.height * scale));
  const markup = renderToStaticMarkup(<GraphSvg tasks={liveTasks} dependencies={liveDependencies} width={width} height={height} />);
  const source = new Blob([markup], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(source);
  try {
    const image = new Image();
    image.decoding = 'sync';
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new Error('无法渲染画布图像'));
      image.src = url;
    });
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('浏览器不支持图像导出');
    context.drawImage(image, 0, 0, width, height);
    return await new Promise<Blob>((resolve, reject) => canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error('无法生成 PNG')), 'image/png'));
  } finally {
    URL.revokeObjectURL(url);
  }
}
