import { GRAPH_EDGE_COLOR, GRAPH_CANVAS, GRAPH_DOT, HEAD_CROWN, statusColors } from './graphPalette';
import type { Comment, Dependency, Task, TaskStatus } from '@sagnex/contracts';
import { ChevronLeft, ChevronRight, MessageCirclePlus, X } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { createPortal } from 'react-dom';
import { taskStatusText } from '../api';
import { truncateSvgText } from './GraphSvg';
import { getEditorEdgePath, GRAPH_EDGE_WIDTH } from './taskNodeGeometry';

const VIEW_WIDTH = 420;
const VIEW_HEIGHT = 238;
const FOCUS_WIDTH = 156;
const FOCUS_HEIGHT = 78;
const FOCUS_X = (VIEW_WIDTH - FOCUS_WIDTH) / 2;
const FOCUS_Y = (VIEW_HEIGHT - FOCUS_HEIGHT) / 2;
const FOCUS_TEXT_WIDTH = FOCUS_WIDTH - 52;
const SIDE_MARGIN = 44;
const SIDE_TOP = 18;
const SIDE_BOTTOM = 38;
const SIDE_GAP = 20;
const MAX_SIDE_ROWS = 7;
const COMMENT_POPUP_WIDTH = 220;
const COMMENT_POPUP_MIN_WIDTH = 180;
const COMMENT_POPUP_HEIGHT = 176;
const COMMENT_POPUP_GAP = 8;
const COMMENT_POPUP_INSET = 10;

interface CompactNode {
  task: Task;
  x: number;
  y: number;
  width: number;
  height: number;
}

type GraphTone = 'default' | 'paused';

const graphToneColors: Record<GraphTone, { canvas: string; dot: string }> = {
  default: { canvas: GRAPH_CANVAS, dot: GRAPH_DOT },
  paused: { canvas: '#F9F5EE', dot: '#DDD5C7' }
};

export type GraphPreviewComment = Pick<Comment, 'taskId' | 'content' | 'createdAt'> & { id?: string; kind?: Comment['kind'] };

interface ActiveFocusGraphProps {
  tasks: Task[];
  dependencies: Dependency[];
  focusTaskId: string | null;
  focusedTaskIds?: string[];
  latestComments?: GraphPreviewComment[];
  tone?: GraphTone;
  onTaskClick?: (taskId: string) => void;
  onAddComment?: (taskId: string) => void;
  onCanvasClick?: () => void;
}

type TransitionDirection = 'next' | 'previous';

interface RectLike {
  left: number;
  right: number;
  top: number;
  bottom: number;
  width: number;
  height: number;
}

export interface CommentPopupPosition {
  left: number;
  top: number;
  width: number;
  placement: 'right' | 'sheet';
}

export function calculateCommentPopupPosition(viewport: RectLike, focusNode: RectLike): CommentPopupPosition {
  const rightSpace = viewport.right - focusNode.right - COMMENT_POPUP_GAP - COMMENT_POPUP_INSET;
  if (rightSpace >= COMMENT_POPUP_MIN_WIDTH) {
    return {
      left: focusNode.right + COMMENT_POPUP_GAP,
      top: Math.min(
        Math.max(COMMENT_POPUP_INSET, focusNode.top),
        Math.max(COMMENT_POPUP_INSET, viewport.height - COMMENT_POPUP_HEIGHT - COMMENT_POPUP_INSET)
      ),
      width: Math.min(COMMENT_POPUP_WIDTH, rightSpace),
      placement: 'right'
    };
  }
  const width = Math.min(360, Math.max(0, viewport.width - COMMENT_POPUP_INSET * 2));
  return {
    left: Math.max(COMMENT_POPUP_INSET, (viewport.width - width) / 2),
    top: Math.max(COMMENT_POPUP_INSET, viewport.height - COMMENT_POPUP_HEIGHT - COMMENT_POPUP_INSET),
    width,
    placement: 'sheet'
  };
}

function layoutSide(tasks: Task[], minX: number, maxX: number, nearestFirst: boolean): CompactNode[] {
  if (tasks.length === 0) return [];
  const ordered = [...tasks].sort((a, b) => a.positionY - b.positionY || a.positionX - b.positionX);
  const columns = Math.ceil(ordered.length / MAX_SIDE_ROWS);
  const rows = Math.min(MAX_SIDE_ROWS, ordered.length);
  const availableWidth = maxX - minX;
  const availableHeight = VIEW_HEIGHT - SIDE_TOP - SIDE_BOTTOM;
  const cellWidth = availableWidth / columns;
  const cellHeight = availableHeight / rows;
  const width = Math.max(6, Math.min(36, cellWidth - 6));
  const height = Math.max(5, Math.min(22, cellHeight - 6));
  return ordered.map((task, index) => {
    const column = Math.floor(index / MAX_SIDE_ROWS);
    const row = index % MAX_SIDE_ROWS;
    const visualColumn = nearestFirst ? columns - column - 1 : column;
    return {
      task,
      x: minX + visualColumn * cellWidth + (cellWidth - width) / 2,
      y: SIDE_TOP + row * cellHeight + (cellHeight - height) / 2,
      width,
      height
    };
  });
}

function FocusStatusGlyph({ status, x, y }: { status: TaskStatus; x: number; y: number }) {
  const color = statusColors[status].accent;
  if (status === 'in_progress') return <path d={`M ${x} ${y - 4} L ${x + 7} ${y} L ${x} ${y + 4} Z`} fill={color} />;
  if (status === 'paused') return <><rect x={x} y={y - 4} width="2.5" height="8" rx="1" fill={color} /><rect x={x + 5} y={y - 4} width="2.5" height="8" rx="1" fill={color} /></>;
  if (status === 'completed') return <path d={`M ${x} ${y} l 3 3 l 7 -8`} fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />;
  return <circle cx={x + 4} cy={y} r="4" fill="none" stroke={color} strokeWidth="1.6" />;
}

interface ActiveGraphLayerProps {
  className: string;
  focus: Task;
  tasks: Task[];
  dependencies: Dependency[];
  markerId: string;
  latestComments: GraphPreviewComment[];
  onTaskClick?: (taskId: string) => void;
  onCommentMarkerEnter?: (marker: SVGGElement, taskId: string) => void;
  onCommentMarkerLeave?: () => void;
  onCommentMarkerClick?: (marker: SVGGElement, taskId: string) => void;
  onAnimationEnd?: () => void;
}

function ActiveGraphLayer({ className, focus, tasks, dependencies, markerId, latestComments, onTaskClick, onCommentMarkerEnter, onCommentMarkerLeave, onCommentMarkerClick, onAnimationEnd }: ActiveGraphLayerProps) {
  const taskMap = new Map(tasks.map((task) => [task.id, task]));
  const incomingDependencies = dependencies.filter((edge) => edge.retiredAt == null && edge.targetTaskId === focus.id && taskMap.has(edge.sourceTaskId));
  const outgoingDependencies = dependencies.filter((edge) => edge.retiredAt == null && edge.sourceTaskId === focus.id && taskMap.has(edge.targetTaskId));
  const incoming = layoutSide(incomingDependencies.map((edge) => taskMap.get(edge.sourceTaskId)!), SIDE_MARGIN, FOCUS_X - SIDE_GAP, true);
  const outgoing = layoutSide(outgoingDependencies.map((edge) => taskMap.get(edge.targetTaskId)!), FOCUS_X + FOCUS_WIDTH + SIDE_GAP, VIEW_WIDTH - SIDE_MARGIN, false);
  const incomingById = new Map(incoming.map((node) => [node.task.id, node]));
  const outgoingById = new Map(outgoing.map((node) => [node.task.id, node]));
  const palette = statusColors[focus.status];
  const gradientId = useId().replaceAll(':', '') + '-focus-card';
  const activate = (taskId: string) => onTaskClick?.(taskId);
  const keyActivate = (event: KeyboardEvent<SVGGElement>, taskId: string) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    event.stopPropagation();
    activate(taskId);
  };

  return <g className={`active-focus-layer ${className}`} onAnimationEnd={onAnimationEnd}>
    <g className="active-focus-edges">
      {incomingDependencies.map((edge) => {
        const source = incomingById.get(edge.sourceTaskId);
        if (!source) return null;
        const path = getEditorEdgePath(
          { x: source.x + source.width, y: source.y + source.height / 2 },
          { x: FOCUS_X, y: FOCUS_Y + FOCUS_HEIGHT / 2 }
        );
        return <path key={edge.id} d={path} fill="none" stroke={GRAPH_EDGE_COLOR} strokeWidth={GRAPH_EDGE_WIDTH} strokeLinecap="round" markerEnd={`url(#${markerId})`} />;
      })}
      {outgoingDependencies.map((edge) => {
        const target = outgoingById.get(edge.targetTaskId);
        if (!target) return null;
        const path = getEditorEdgePath(
          { x: FOCUS_X + FOCUS_WIDTH, y: FOCUS_Y + FOCUS_HEIGHT / 2 },
          { x: target.x, y: target.y + target.height / 2 }
        );
        return <path key={edge.id} d={path} fill="none" stroke={GRAPH_EDGE_COLOR} strokeWidth={GRAPH_EDGE_WIDTH} strokeLinecap="round" markerEnd={`url(#${markerId})`} />;
      })}
    </g>
    <g className="active-focus-neighbors">
      {[...incoming, ...outgoing].map((node) => {
        const colors = statusColors[node.task.status];
        return <g
          key={node.task.id}
          className="active-compact-node"
          role="button"
          tabIndex={0}
          aria-label={`${node.task.title}，${taskStatusText[node.task.status]}`}
          onClick={(event) => { event.stopPropagation(); activate(node.task.id); }}
          onKeyDown={(event) => keyActivate(event, node.task.id)}
        >
          <title>{node.task.title} · {taskStatusText[node.task.status]}</title>
          <rect x={node.x} y={node.y} width={node.width} height={node.height} rx="5" fill={colors.compact} stroke={colors.stroke} strokeWidth="1.2" />
          {node.task.nodeKind === 'head' && <line x1={node.x + 3} x2={node.x + node.width - 3} y1={node.y + 1} y2={node.y + 1}
            stroke={node.task.status === 'not_started' ? HEAD_CROWN : colors.accent} strokeWidth="2" strokeLinecap="round" pointerEvents="none" />}
        </g>;
      })}
    </g>
    <g
      className="active-focus-node"
      role="button"
      tabIndex={0}
      aria-label={`${focus.title}，${taskStatusText[focus.status]}`}
      onClick={(event) => { event.stopPropagation(); activate(focus.id); }}
      onKeyDown={(event) => keyActivate(event, focus.id)}
    >
      <defs>
        <linearGradient id={gradientId} x2="100%" y2="100%">
          <stop stopColor={palette.tint} />
          <stop offset="58%" stopColor="#FFFFFF" />
        </linearGradient>
      </defs>
      <rect x={FOCUS_X} y={FOCUS_Y} width={FOCUS_WIDTH} height={FOCUS_HEIGHT} rx="9"
        fill={focus.status === 'not_started' ? '#FFFFFF' : 'url(#' + gradientId + ')'} stroke={palette.border} strokeWidth="1" />
      {focus.nodeKind === 'head' ? (
        <rect x={FOCUS_X + 5} y={FOCUS_Y + 1} width={FOCUS_WIDTH - 10} height="3.5" rx="1.75"
          fill={focus.status === 'not_started' ? HEAD_CROWN : palette.accent} pointerEvents="none" />
      ) : focus.status !== 'not_started' && (
        <rect x={FOCUS_X + 5} y={FOCUS_Y + 8} width="3" height={FOCUS_HEIGHT - 16} rx="1.5" fill={palette.accent} pointerEvents="none" />
      )}
      <text x={FOCUS_X + 16} y={FOCUS_Y + 22} fill="#1f2923" fontFamily="Segoe UI, Microsoft YaHei, sans-serif" fontSize="14" fontWeight="600">{truncateSvgText(focus.title, FOCUS_TEXT_WIDTH, 14)}</text>
      {focus.description && <text x={FOCUS_X + 16} y={FOCUS_Y + 41} fill="#536159" fontFamily="Segoe UI, Microsoft YaHei, sans-serif" fontSize="10.5">{truncateSvgText(focus.description, FOCUS_TEXT_WIDTH, 10.5)}</text>}
      <g
        className={latestComments.length ? 'active-comment-marker has-comments' : 'active-comment-marker'}
        role="button"
        tabIndex={0}
        aria-label={latestComments.length ? `查看${focus.title}的最近评论` : `查看${focus.title}的评论`}
        transform={`translate(${FOCUS_X + FOCUS_WIDTH - 28} ${FOCUS_Y + 3})`}
        onMouseEnter={(event) => onCommentMarkerEnter?.(event.currentTarget, focus.id)}
        onMouseLeave={onCommentMarkerLeave}
        onFocus={(event) => onCommentMarkerEnter?.(event.currentTarget, focus.id)}
        onBlur={onCommentMarkerLeave}
        onClick={(event) => { event.preventDefault(); event.stopPropagation(); onCommentMarkerClick?.(event.currentTarget, focus.id); }}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' && event.key !== ' ') return;
          event.preventDefault();
          event.stopPropagation();
          onCommentMarkerClick?.(event.currentTarget, focus.id);
        }}
      >
        <rect className="active-comment-hit" x="-2" y="-2" width="28" height="28" rx="6" />
        <rect className="active-comment-focus-ring" x="1" y="1" width="22" height="22" rx="5" />
        <g className="active-comment-icon" transform="translate(4 4) scale(.6666667)" aria-hidden="true">
          <path d="M21 15a4 4 0 0 1-4 4H8l-5 3V7a4 4 0 0 1 4-4h10a4 4 0 0 1 4 4z" />
          {latestComments.length > 0 && <g className="active-comment-icon-dots">
            <circle cx="8" cy="11" r=".8" />
            <circle cx="12" cy="11" r=".8" />
            <circle cx="16" cy="11" r=".8" />
          </g>}
        </g>
      </g>
      <rect x={FOCUS_X + 10} y={FOCUS_Y + FOCUS_HEIGHT - 25} width="61" height="19" rx="9.5" fill={palette.chip} pointerEvents="none" />
      <FocusStatusGlyph status={focus.status} x={FOCUS_X + 16} y={FOCUS_Y + FOCUS_HEIGHT - 15} />
      <text x={FOCUS_X + 31} y={FOCUS_Y + FOCUS_HEIGHT - 11} fill={palette.text} fontFamily="Segoe UI, Microsoft YaHei, sans-serif" fontSize="11">{taskStatusText[focus.status]}</text>
    </g>
  </g>;
}

const CAROUSEL_STATUS_WEIGHT: Record<TaskStatus, number> = {
  in_progress: 0,
  paused: 1,
  not_started: 2,
  completed: 3
};

export function ActiveFocusGraph({ tasks, dependencies, focusTaskId, focusedTaskIds = [], latestComments = [], tone = 'default', onTaskClick, onAddComment, onCanvasClick }: ActiveFocusGraphProps) {
  const tonePalette = graphToneColors[tone];
  const instanceId = useId().replaceAll(':', '');
  const markerId = `${instanceId}-active-arrow`;
  const gridId = `${instanceId}-active-grid`;
  const liveTasks = useMemo(() => tasks.filter((task) => task.archivedAt == null), [tasks]);
  const liveDependencies = useMemo(() => dependencies.filter((edge) => edge.retiredAt == null), [dependencies]);
  const carouselTasks = useMemo(() => {
    const focusedSet = new Set(focusedTaskIds);
    const explicitlyFocused = liveTasks.filter((task) => focusedSet.has(task.id));
    const base = explicitlyFocused.length > 0
      ? explicitlyFocused
      : liveTasks.filter((task) => task.status === 'in_progress' || task.status === 'paused');
    return [...base].sort((a, b) => {
      if (a.status !== b.status) return CAROUSEL_STATUS_WEIGHT[a.status] - CAROUSEL_STATUS_WEIGHT[b.status];
      return b.statusChangedAt.localeCompare(a.statusChangedAt) || b.updatedAt.localeCompare(a.updatedAt);
    });
  }, [focusedTaskIds, liveTasks]);
  const [currentFocusId, setCurrentFocusId] = useState(focusTaskId);
  const [outgoingFocusId, setOutgoingFocusId] = useState<string | null>(null);
  const [transitionDirection, setTransitionDirection] = useState<TransitionDirection>('next');
  const transitionTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const graphRef = useRef<HTMLDivElement>(null);
  const popupRef = useRef<HTMLElement>(null);
  const popupCloseTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [commentPopup, setCommentPopup] = useState<{ taskId: string; comments: GraphPreviewComment[]; left: number; top: number; width: number; placement: 'right' | 'sheet'; pinned: boolean } | null>(null);
  const commentsByTask = useMemo(() => {
    const map = new Map<string, GraphPreviewComment[]>();
    for (const comment of latestComments) {
      if (!comment.taskId) continue;
      map.set(comment.taskId, [...(map.get(comment.taskId) ?? []), comment]);
    }
    return map;
  }, [latestComments]);
  useEffect(() => () => {
    if (transitionTimer.current) clearTimeout(transitionTimer.current);
    if (popupCloseTimer.current) clearTimeout(popupCloseTimer.current);
  }, []);
  useEffect(() => {
    if (!commentPopup?.pinned) return;
    const close = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!popupRef.current?.contains(target) && !(target instanceof Element && target.closest('.active-comment-marker'))) setCommentPopup(null);
    };
    const closeOnEscape = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') setCommentPopup(null);
    };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.removeEventListener('pointerdown', close);
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, [commentPopup?.pinned]);
  const selectedFocusId = carouselTasks.some((task) => task.id === currentFocusId)
    ? currentFocusId
    : carouselTasks.some((task) => task.id === focusTaskId)
      ? focusTaskId
      : carouselTasks[0]?.id ?? focusTaskId ?? liveTasks[0]?.id ?? null;
  const focus = liveTasks.find((task) => task.id === selectedFocusId);
  if (!focus) return <div className={`mini-graph empty-mini tone-${tone}`}>尚未添加任务</div>;
  const outgoingFocus = outgoingFocusId ? liveTasks.find((task) => task.id === outgoingFocusId) : undefined;
  const isTransitioning = outgoingFocusId !== null;
  const currentIndex = Math.max(0, carouselTasks.findIndex((task) => task.id === focus.id));
  const showCarousel = carouselTasks.length > 1;
  const finishTransition = () => {
    if (transitionTimer.current) clearTimeout(transitionTimer.current);
    transitionTimer.current = null;
    setOutgoingFocusId(null);
  };
  const beginTransition = (task: Task, direction: TransitionDirection) => {
    if (isTransitioning || task.id === focus.id) return;
    setCommentPopup(null);
    setTransitionDirection(direction);
    setOutgoingFocusId(focus.id);
    setCurrentFocusId(task.id);
    transitionTimer.current = setTimeout(() => {
      transitionTimer.current = null;
      setOutgoingFocusId(null);
    }, 360);
  };
  const changeFocus = (event: MouseEvent<HTMLButtonElement>, offset: number) => {
    event.preventDefault();
    event.stopPropagation();
    const nextIndex = (currentIndex + offset + carouselTasks.length) % carouselTasks.length;
    const nextTask = carouselTasks[nextIndex];
    if (nextTask) beginTransition(nextTask, offset > 0 ? 'next' : 'previous');
  };
  const selectFocus = (event: MouseEvent<HTMLButtonElement>, index: number) => {
    event.preventDefault();
    event.stopPropagation();
    const selectedTask = carouselTasks[index];
    if (selectedTask) beginTransition(selectedTask, index > currentIndex ? 'next' : 'previous');
  };
  const clearPopupClose = () => {
    if (popupCloseTimer.current) clearTimeout(popupCloseTimer.current);
    popupCloseTimer.current = null;
  };
  const schedulePopupClose = () => {
    clearPopupClose();
    popupCloseTimer.current = setTimeout(() => setCommentPopup((current) => current?.pinned ? current : null), 150);
  };
  const openCommentPopup = (marker: SVGGElement, taskId: string, pinned = false) => {
    const container = graphRef.current;
    if (!container) return;
    clearPopupClose();
    const focusNode = marker.closest('.active-focus-node');
    const focusRect = focusNode?.getBoundingClientRect() ?? marker.getBoundingClientRect();
    const position = calculateCommentPopupPosition(
      { left: 0, right: window.innerWidth, top: 0, bottom: window.innerHeight, width: window.innerWidth, height: window.innerHeight },
      focusRect
    );
    setCommentPopup({ taskId, comments: commentsByTask.get(taskId) ?? [], ...position, pinned });
  };
  const toggleCommentPopup = (marker: SVGGElement, taskId: string) => {
    if (commentPopup?.taskId === taskId && commentPopup.pinned) {
      setCommentPopup(null);
      return;
    }
    openCommentPopup(marker, taskId, true);
  };
  const openCommentEditor = (taskId: string) => {
    setCommentPopup(null);
    (onAddComment ?? onTaskClick)?.(taskId);
  };
  const markerStart = carouselTasks.length <= 7 ? 0 : Math.min(Math.max(currentIndex - 2, 0), carouselTasks.length - 5);
  const markerIndices = carouselTasks.length <= 7
    ? carouselTasks.map((_, index) => index)
    : Array.from({ length: 5 }, (_, index) => markerStart + index);

  return <div ref={graphRef} className={`mini-graph active-focus-graph tone-${tone}`} onClick={onCanvasClick}>
    <svg className="active-focus-graph-svg" viewBox={`0 0 ${VIEW_WIDTH} ${VIEW_HEIGHT}`} preserveAspectRatio="xMidYMid meet" role="img" aria-label="当前任务及直接依赖">
      <defs>
        <pattern id={gridId} width="20" height="20" patternUnits="userSpaceOnUse"><circle cx="1" cy="1" r="1" fill={tonePalette.dot} /></pattern>
        <marker id={markerId} markerWidth="9" markerHeight="9" refX="8" refY="4.5" orient="auto" markerUnits="userSpaceOnUse"><path d="M 0 0 L 9 4.5 L 0 9 Z" fill={GRAPH_EDGE_COLOR} /></marker>
      </defs>
      <rect width={VIEW_WIDTH} height={VIEW_HEIGHT} fill={tonePalette.canvas} />
      <rect width={VIEW_WIDTH} height={VIEW_HEIGHT} fill={`url(#${gridId})`} />
      <ActiveGraphLayer key={focus.id} className={isTransitioning ? `active-focus-layer-current active-focus-enter-${transitionDirection}` : 'active-focus-layer-current'} focus={focus} tasks={liveTasks} dependencies={liveDependencies} markerId={markerId} latestComments={commentsByTask.get(focus.id) ?? []} onTaskClick={onTaskClick} onCommentMarkerEnter={(marker, taskId) => openCommentPopup(marker, taskId)} onCommentMarkerLeave={schedulePopupClose} onCommentMarkerClick={toggleCommentPopup} />
      {outgoingFocus && <ActiveGraphLayer className={`active-focus-layer-outgoing active-focus-exit-${transitionDirection}`} focus={outgoingFocus} tasks={liveTasks} dependencies={liveDependencies} markerId={markerId} latestComments={commentsByTask.get(outgoingFocus.id) ?? []} onTaskClick={onTaskClick} onCommentMarkerEnter={(marker, taskId) => openCommentPopup(marker, taskId)} onCommentMarkerLeave={schedulePopupClose} onCommentMarkerClick={toggleCommentPopup} onAnimationEnd={finishTransition} />}
    </svg>
    {commentPopup && createPortal(<aside
      ref={popupRef}
      className={`active-comment-popup placement-${commentPopup.placement}`}
      role="dialog"
      aria-label="最近评论"
      style={{ left: commentPopup.left, top: commentPopup.top, width: commentPopup.width }}
      onMouseEnter={clearPopupClose}
      onMouseLeave={() => { if (!commentPopup.pinned) schedulePopupClose(); }}
      onClick={(event) => event.stopPropagation()}
    >
      <header><strong>最近评论</strong><span className="active-comment-popup-actions"><button className="active-comment-add" type="button" aria-label="添加评论" data-tooltip="添加评论" onClick={() => openCommentEditor(commentPopup.taskId)}><MessageCirclePlus /></button><button type="button" aria-label="关闭评论" onClick={() => setCommentPopup(null)}><X /></button></span></header>
      {commentPopup.comments.length ? <div className="active-comment-list">{commentPopup.comments.map((comment, idx) => <article key={comment.id ?? `${comment.taskId}-${comment.createdAt}-${idx}`}><time>{new Intl.DateTimeFormat('zh-CN', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(comment.createdAt))}</time><p>{comment.content}</p></article>)}</div> : <div className="active-comment-empty"><p>暂无评论</p></div>}
    </aside>, document.body)}
    {showCarousel && <div className="active-focus-carousel" aria-label={`活跃任务 ${currentIndex + 1} / ${carouselTasks.length}`} aria-busy={isTransitioning}>
      <button className="active-carousel-arrow previous" type="button" aria-label="上一个活跃任务" title="上一个活跃任务" disabled={isTransitioning} onClick={(event) => changeFocus(event, -1)}><ChevronLeft /></button>
      <button className="active-carousel-arrow next" type="button" aria-label="下一个活跃任务" title="下一个活跃任务" disabled={isTransitioning} onClick={(event) => changeFocus(event, 1)}><ChevronRight /></button>
      <div className="active-carousel-dots">
        {markerStart > 0 && <span className="active-carousel-more" aria-hidden="true" />}
        {markerIndices.map((index) => {
          const task = carouselTasks[index];
          return task ? <button
            className={index === currentIndex ? 'active-carousel-dot selected' : 'active-carousel-dot'}
            type="button"
            key={task.id}
            aria-label={`查看活跃任务 ${index + 1}：${task.title}`}
            aria-current={index === currentIndex ? 'true' : undefined}
            disabled={isTransitioning}
            onClick={(event) => selectFocus(event, index)}
          /> : null;
        })}
        {markerStart + markerIndices.length < carouselTasks.length && <span className="active-carousel-more" aria-hidden="true" />}
      </div>
    </div>}
  </div>;
}
