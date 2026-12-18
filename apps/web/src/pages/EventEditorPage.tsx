import type {
  CommentKind,LayoutActionInput,
  CopyEventInput,
  EventGraph,
  HeadProgress,
  Label,
  SetRelationInput,
  Task,
  TaskNodeKind,
  TaskStatus,
  UpdateEventInput
} from '@sagnex/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Background,
  Controls,
  Handle,
  MarkerType,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useEdgesState,
  useNodesState,
  useReactFlow,
  useViewport,useNodesInitialized,getViewportForBounds,
  type Connection,
  type Edge,
  type Node,
  type NodeProps
} from '@xyflow/react';
import {
  Archive,
  ArchiveRestore,
  ArrowLeft,
  Bookmark,
  CheckCircle2,
  ChevronDown,
  Circle,
  CirclePlay,
  Copy,
  Download,
  Eye,
  EyeOff,
  FileJson,
  GitBranch,
  ImageDown,
  LayoutTemplate,
  List,
  Maximize2,
  MoreHorizontal,
  MoveRight,
  PauseCircle,
  Pin,
  PinOff,
  Plus,
  X
} from 'lucide-react';
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type PointerEvent as ReactPointerEvent
} from 'react';
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  ApiError,
  api,
  downloadBlob,
  downloadJson,
  exportStamp,
  formatStatusDate,
  getEventStatusLabel,
  taskStatusText
} from '../api';
import { CopyEventDialog } from '../components/CopyEventDialog';
import { Dialog } from '../components/Dialog';
import { ArchiveEventDialog } from '../components/editor/ArchiveEventDialog';
import { EventInspector } from '../components/editor/EventInspector';
import { EventListView } from '../components/editor/EventListView';
import { MoveTasksDialog } from '../components/editor/MoveTasksDialog';
import { TaskInspector } from '../components/editor/TaskInspector';
import { graphPngBlob } from '../components/GraphSvg';
import { KindBadge } from '../components/KindBadge';
import { createMiniMapBounds, expandMiniMapBounds, type WorldBounds } from '../components/canvasMiniMapGeometry';
import { FLOW_NODE_HEIGHT, FLOW_NODE_WIDTH } from '../components/taskNodeGeometry';
import { CanvasTopics, canvasTopics } from '../components/editor/CanvasTopics';

type TaskNodeData = {
  title: string;
  description: string;
  nodeKind: TaskNodeKind;
  headProgress: HeadProgress | null;
  status: TaskStatus;
  statusChangedAt: string;
  archived: boolean;
  isFocused: boolean;
};
type TaskFlowNode = Node<TaskNodeData, 'task'>;
type EditorViewMode = 'canvas' | 'list';

function defaultViewModeFor(kind: EventGraph['kind']): EditorViewMode {
  return kind === 'practice' || kind === 'collection' ? 'list' : 'canvas';
}

function TaskNode({ data, selected }: NodeProps<TaskFlowNode>) {
  const StatusIcon = {
    not_started: Circle,
    in_progress: CirclePlay,
    paused: PauseCircle,
    completed: CheckCircle2
  }[data.status];
  const isHead = data.nodeKind === 'head';
  const hp = data.headProgress;
  const pct = hp && hp.total > 0 ? Math.round((hp.completed / hp.total) * 100) : 0;
  const statusLabel = isHead && hp?.isDerived && hp.isStalled
    ? `待续 · ${hp.completed}/${hp.total}`
    : isHead && hp?.isDerived
      ? `${taskStatusText[data.status]} · ${hp.completed}/${hp.total}`
      : taskStatusText[data.status];
  return (
    <div className={`task-node status-${data.status}${isHead ? ' is-head-node' : ''} ${selected ? 'selected' : ''}${data.isFocused ? ' focused' : ''}`}>
      {!data.archived && <Handle type="target" position={Position.Left} />}
      <strong className={isHead ? 'head-node-title' : undefined}>
        {isHead && <Bookmark className="head-title-icon" />}
        <span>{data.title}</span>
      </strong>
      {data.description && <p>{data.description}</p>}
      <span className="task-node-foot">
        <span><StatusIcon />{statusLabel}</span>
        {isHead && !hp?.isDerived ? (
          <time className="head-empty-tag">空分组</time>
        ) : (
          <time>{formatStatusDate(data.statusChangedAt)}</time>
        )}
      </span>
      {isHead && hp?.isDerived && (
        <span className="head-progress-track" aria-hidden="true">
          <span className="head-progress-fill" style={{ width: `${pct}%` }} />
        </span>
      )}
      {!data.archived && <Handle type="source" position={Position.Right} />}
    </div>
  );
}

const nodeTypes = { task: TaskNode };
const miniMapColors: Record<TaskStatus, string> = {
  not_started: '#dce4df',
  in_progress: '#78c7a4',
  paused: '#e8b46f',
  completed: '#83bdca'
};
const miniMapStrokes: Record<TaskStatus, string> = {
  not_started: '#68766e',
  in_progress: '#137a55',
  paused: '#a85e12',
  completed: '#28748f'
};
const MINI_MAP_WIDTH = 220;
const MINI_MAP_HEIGHT = 140;
const MINI_MAP_PADDING = 12;
const MINI_MAP_ASPECT_RATIO = (MINI_MAP_WIDTH - MINI_MAP_PADDING * 2) / (MINI_MAP_HEIGHT - MINI_MAP_PADDING * 2);

function CanvasMiniMap({ nodes, edges, canvasWidth, canvasHeight }: { nodes: TaskFlowNode[]; edges: Edge[]; canvasWidth: number; canvasHeight: number }) {
  const viewport = useViewport();
  const { setViewport } = useReactFlow();
  const [worldBounds, setWorldBounds] = useState<WorldBounds | null>(null);
  const [dragging, setDragging] = useState(false);
  const dragSnapshot = useRef<{
    pointerId: number;
    startClientX: number;
    startClientY: number;
    startViewport: typeof viewport;
    scale: number;
    mode: 'viewport' | 'recenter';
    moved: boolean;
  } | null>(null);
  const visible = useMemo(() => ({
    x: -viewport.x / viewport.zoom,
    y: -viewport.y / viewport.zoom,
    width: Math.max(1, canvasWidth / viewport.zoom),
    height: Math.max(1, canvasHeight / viewport.zoom)
  }), [canvasHeight, canvasWidth, viewport.x, viewport.y, viewport.zoom]);
  const visibleRef = useRef(visible);
  const graphBounds = useMemo<WorldBounds | null>(() => nodes.length > 0 ? {
    minX: Math.min(...nodes.map((node) => node.position.x)),
    minY: Math.min(...nodes.map((node) => node.position.y)),
    maxX: Math.max(...nodes.map((node) => node.position.x + FLOW_NODE_WIDTH)),
    maxY: Math.max(...nodes.map((node) => node.position.y + FLOW_NODE_HEIGHT))
  } : null, [nodes]);
  useEffect(() => {
    visibleRef.current = visible;
  }, [visible]);
  useEffect(() => {
    if (canvasWidth <= 1 || canvasHeight <= 1) return;
    const frame = window.requestAnimationFrame(() => {
      const latestVisible = visibleRef.current;
      setWorldBounds((current) => current
        ? expandMiniMapBounds(current, graphBounds, latestVisible.width, latestVisible.height, MINI_MAP_ASPECT_RATIO)
        : createMiniMapBounds(latestVisible, graphBounds, MINI_MAP_ASPECT_RATIO));
    });
    return () => window.cancelAnimationFrame(frame);
  }, [canvasHeight, canvasWidth, graphBounds, visible.height, visible.width]);

  const geometry = useMemo(() => {
    if (!worldBounds) return null;
    const worldWidth = Math.max(1, worldBounds.maxX - worldBounds.minX);
    const worldHeight = Math.max(1, worldBounds.maxY - worldBounds.minY);
    const innerWidth = MINI_MAP_WIDTH - MINI_MAP_PADDING * 2;
    const innerHeight = MINI_MAP_HEIGHT - MINI_MAP_PADDING * 2;
    const scale = Math.min(innerWidth / worldWidth, innerHeight / worldHeight);
    const offsetX = MINI_MAP_PADDING + (innerWidth - worldWidth * scale) / 2 - worldBounds.minX * scale;
    const offsetY = MINI_MAP_PADDING + (innerHeight - worldHeight * scale) / 2 - worldBounds.minY * scale;
    const mapX = (value: number) => value * scale + offsetX;
    const mapY = (value: number) => value * scale + offsetY;
    return {
      visible,
      scale,
      offsetX,
      offsetY,
      viewportRect: {
        x: mapX(visible.x),
        y: mapY(visible.y),
        width: visible.width * scale,
        height: visible.height * scale
      },
      mapX,
      mapY
    };
  }, [visible, worldBounds]);
  const nodesById = useMemo(() => new Map(nodes.map((node) => [node.id, node])), [nodes]);

  if (!geometry) return null;
  const activeGeometry = geometry;

  function pointerToSvg(event: ReactPointerEvent<SVGSVGElement>) {
    const bounds = event.currentTarget.getBoundingClientRect();
    return {
      x: (event.clientX - bounds.left) * MINI_MAP_WIDTH / bounds.width,
      y: (event.clientY - bounds.top) * MINI_MAP_HEIGHT / bounds.height
    };
  }

  function recenterViewport(event: ReactPointerEvent<SVGSVGElement>) {
    const point = pointerToSvg(event);
    const worldX = (point.x - activeGeometry.offsetX) / activeGeometry.scale;
    const worldY = (point.y - activeGeometry.offsetY) / activeGeometry.scale;
    void setViewport({
      x: canvasWidth / 2 - worldX * viewport.zoom,
      y: canvasHeight / 2 - worldY * viewport.zoom,
      zoom: viewport.zoom
    }, { duration: 180 });
  }

  function onPointerDown(event: ReactPointerEvent<SVGSVGElement>) {
    const point = pointerToSvg(event);
    const frame = activeGeometry.viewportRect;
    const insideFrame = point.x >= frame.x && point.x <= frame.x + frame.width && point.y >= frame.y && point.y <= frame.y + frame.height;
    dragSnapshot.current = {
      pointerId: event.pointerId,
      startClientX: event.clientX,
      startClientY: event.clientY,
      startViewport: { ...viewport },
      scale: activeGeometry.scale,
      mode: insideFrame ? 'viewport' : 'recenter',
      moved: false
    };
    event.currentTarget.setPointerCapture(event.pointerId);
    setDragging(insideFrame);
  }

  function onPointerMove(event: ReactPointerEvent<SVGSVGElement>) {
    const snapshot = dragSnapshot.current;
    if (!snapshot || snapshot.pointerId !== event.pointerId) return;
    const deltaClientX = event.clientX - snapshot.startClientX;
    const deltaClientY = event.clientY - snapshot.startClientY;
    if (Math.hypot(deltaClientX, deltaClientY) > 3) snapshot.moved = true;
    if (snapshot.mode !== 'viewport') return;
    const bounds = event.currentTarget.getBoundingClientRect();
    const worldDeltaX = deltaClientX * MINI_MAP_WIDTH / bounds.width / snapshot.scale;
    const worldDeltaY = deltaClientY * MINI_MAP_HEIGHT / bounds.height / snapshot.scale;
    void setViewport({
      x: snapshot.startViewport.x - worldDeltaX * snapshot.startViewport.zoom,
      y: snapshot.startViewport.y - worldDeltaY * snapshot.startViewport.zoom,
      zoom: snapshot.startViewport.zoom
    });
  }

  function finishPointer(event: ReactPointerEvent<SVGSVGElement>, cancelled = false) {
    const snapshot = dragSnapshot.current;
    if (!snapshot || snapshot.pointerId !== event.pointerId) return;
    if (!cancelled && snapshot.mode === 'recenter' && !snapshot.moved) recenterViewport(event);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    dragSnapshot.current = null;
    setDragging(false);
  }

  return <div className="canvas-minimap">
    <svg
      className={dragging ? 'canvas-minimap-svg dragging' : 'canvas-minimap-svg'}
      viewBox={`0 0 ${MINI_MAP_WIDTH} ${MINI_MAP_HEIGHT}`}
      role="img"
      aria-label="画布缩略图"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={(event) => finishPointer(event)}
      onPointerCancel={(event) => finishPointer(event, true)}
    >
      <g className="canvas-minimap-edges">
        {edges.map((edge) => {
          const source = nodesById.get(edge.source);
          const target = nodesById.get(edge.target);
          if (!source || !target) return null;
          const sourceX = geometry.mapX(source.position.x + FLOW_NODE_WIDTH / 2);
          const sourceY = geometry.mapY(source.position.y + FLOW_NODE_HEIGHT / 2);
          const targetX = geometry.mapX(target.position.x + FLOW_NODE_WIDTH / 2);
          const targetY = geometry.mapY(target.position.y + FLOW_NODE_HEIGHT / 2);
          const bend = Math.max(7, Math.abs(targetX - sourceX) * 0.42);
          return <path key={edge.id} d={`M ${sourceX} ${sourceY} C ${sourceX + bend} ${sourceY}, ${targetX - bend} ${targetY}, ${targetX} ${targetY}`} />;
        })}
      </g>
      <g className="canvas-minimap-nodes">
        {nodes.map((node) => {
          const mappedWidth = Math.max(9, FLOW_NODE_WIDTH * geometry.scale);
          const mappedHeight = Math.max(6, FLOW_NODE_HEIGHT * geometry.scale);
          const centerX = geometry.mapX(node.position.x + FLOW_NODE_WIDTH / 2);
          const centerY = geometry.mapY(node.position.y + FLOW_NODE_HEIGHT / 2);
          return <rect
            key={node.id}
            className="canvas-minimap-node"
            x={centerX - mappedWidth / 2}
            y={centerY - mappedHeight / 2}
            width={mappedWidth}
            height={mappedHeight}
            rx={2}
            fill={miniMapColors[node.data.status]}
            stroke={miniMapStrokes[node.data.status]}
          />;
        })}
      </g>
      <path
        className="canvas-minimap-mask"
        fillRule="evenodd"
        d={`M 0 0 H ${MINI_MAP_WIDTH} V ${MINI_MAP_HEIGHT} H 0 Z M ${geometry.viewportRect.x} ${geometry.viewportRect.y} H ${geometry.viewportRect.x + geometry.viewportRect.width} V ${geometry.viewportRect.y + geometry.viewportRect.height} H ${geometry.viewportRect.x} Z`}
      />
      <rect
        className="canvas-minimap-viewport"
        data-testid="minimap-viewport"
        data-world-x={geometry.visible.x}
        data-world-y={geometry.visible.y}
        data-world-width={geometry.visible.width}
        data-world-height={geometry.visible.height}
        x={geometry.viewportRect.x}
        y={geometry.viewportRect.y}
        width={geometry.viewportRect.width}
        height={geometry.viewportRect.height}
        rx={2}
      />
    </svg>
  </div>;
}

function TaskDialog({
  successor,
  initialNodeKind = 'task',
  onClose,
  onCreate
}: {
  successor?: boolean;
  initialNodeKind?: TaskNodeKind;
  onClose: () => void;
  onCreate: (value: { title: string; description: string; nodeKind: TaskNodeKind }) => Promise<void>;
}) {
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [nodeKind, setNodeKind] = useState<TaskNodeKind>(initialNodeKind);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!title.trim()) return;
    setBusy(true);
    try { await onCreate({ title: title.trim(), description: description.trim(), nodeKind }); } catch (cause) { setError(cause instanceof Error ? cause.message : '创建失败'); setBusy(false); }
  }
  return <Dialog title={successor ? '新建后继任务' : nodeKind === 'head' ? '新建头节点' : '新建任务'} onClose={onClose} onSubmit={submit} submitLabel={successor ? '创建后继任务' : nodeKind === 'head' ? '添加头节点' : '添加任务'} busy={busy}>
    <div className="field">
      <span>节点类型</span>
      <div className="segmented compact" role="group" aria-label="节点类型">
        <button type="button" className={nodeKind === 'task' ? 'selected' : ''} onClick={() => setNodeKind('task')}>普通任务</button>
        <button type="button" className={nodeKind === 'head' ? 'selected' : ''} onClick={() => setNodeKind('head')}><Bookmark />头节点（专题入口）</button>
      </div>
    </div>
    <label className="field"><span>标题</span><input autoFocus value={title} onChange={(event) => setTitle(event.target.value)} maxLength={160} placeholder={nodeKind === 'head' ? '专题或阶段名称' : '任务名称'} /></label>
    <label className="field"><span>简介</span><textarea value={description} onChange={(event) => setDescription(event.target.value)} rows={3} maxLength={2000} placeholder="可选" /></label>
    {error && <p className="error-banner">{error}</p>}
  </Dialog>;
}

function Editor({
  graph,
  labels,
  onExportJson,
  onOpenArchiveDialog,
  onRestoreEvent,
  onCopy
}: {
  graph: EventGraph;
  labels: Label[];
  onExportJson: () => void;
  onOpenArchiveDialog: () => void;
  onRestoreEvent: () => void;
  onCopy: (input: CopyEventInput) => Promise<void>;
}) {
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const selectedTaskId = searchParams.get('task');
  const autoFocusComment = searchParams.get('comment') === '1';

  const [viewMode, setViewMode] = useState<EditorViewMode>(() => defaultViewModeFor(graph.kind));
  const [showArchived, setShowArchived] = useState(false);
  const [selectedMoveIds, setSelectedMoveIds] = useState<string[]>([]);
  const [moveDialogTaskIds, setMoveDialogTaskIds] = useState<string[] | null>(null);
  const [suggestedNextTasks, setSuggestedNextTasks] = useState<Task[]>([]);
  const [exportOpen, setExportOpen] = useState(false);
  const [eventActionsOpen, setEventActionsOpen] = useState(false);
  const [copyOpen, setCopyOpen] = useState(false);
  const [taskDialog, setTaskDialog] = useState<{ sourceTaskId: string | null; nodeKind?: TaskNodeKind } | null>(null);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState('');

  const flowCanvasRef = useRef<HTMLDivElement>(null);
  const [canvasSize, setCanvasSize] = useState({ width: 1, height: 1 });
  const { fitView, setCenter } = useReactFlow();
  const viewport = useViewport();
  const centeredTaskId = useRef<string | null>(null);

  const refresh = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['event', graph.id] }),
      queryClient.invalidateQueries({ queryKey: ['events'] }),
      queryClient.invalidateQueries({ queryKey: ['focus'] }),
      queryClient.invalidateQueries({ queryKey: ['review'] }),
      queryClient.invalidateQueries({ queryKey: ['timeline'] })
    ]);
  };

  const focusedTaskSet = useMemo(() => new Set(graph.focusedTaskIds), [graph.focusedTaskIds]);
  const archivedTaskCount = useMemo(() => graph.tasks.filter((t) => t.archivedAt != null).length, [graph.tasks]);
  const visibleTasks = useMemo(
    () => graph.tasks.filter((task) => showArchived || task.archivedAt == null),
    [graph.tasks, showArchived]
  );
  const visibleDependencies = useMemo(() => {
    const visibleIds = new Set(visibleTasks.map((t) => t.id));
    return graph.dependencies.filter((edge) => edge.retiredAt == null && visibleIds.has(edge.sourceTaskId) && visibleIds.has(edge.targetTaskId));
  }, [graph.dependencies, visibleTasks]);

  const topics = useMemo(
    () => canvasTopics(visibleTasks, visibleDependencies, selectedTaskId),
    [visibleTasks, visibleDependencies, selectedTaskId]
  );
  const mappedNodes = useMemo<TaskFlowNode[]>(
    () =>
      visibleTasks.map((task) => ({
        id: task.id,
        type: 'task',
        draggable: graph.archivedAt || task.archivedAt ? false : undefined,
        style: { opacity: topics.focus.size && !topics.focus.has(task.id) ? 0.25 : 1 },
        position: { x: task.positionX, y: task.positionY },
        data: {
          title: task.title,
          description: task.description,
          nodeKind: task.nodeKind ?? 'task',
          headProgress: task.headProgress ?? null,
          status: task.status,
          statusChangedAt: task.statusChangedAt,
          archived: Boolean(graph.archivedAt || task.archivedAt),
          isFocused: focusedTaskSet.has(task.id)
        }
      })),
    [focusedTaskSet, graph.archivedAt, visibleTasks, topics]
  );

  const mappedEdges = useMemo<Edge[]>(() => {
    const byId = new Map(visibleTasks.map((t) => [t.id, t]));
    return visibleDependencies.map((edge) => {
      const highlighted = topics.links.has(edge.id);
      const opacity = topics.focus.size
        ? highlighted
          ? 1
          : 0.25
        : byId.get(edge.sourceTaskId)?.status === 'completed'
          ? 0.42
          : 1;
      const fromHead = byId.get(edge.sourceTaskId)?.nodeKind === 'head';
      return {
        id: edge.id,
        source: edge.sourceTaskId,
        target: edge.targetTaskId,
        markerEnd: fromHead
          ? 'topic-dot-' + (highlighted ? 'green' : 'muted')
          : { type: MarkerType.ArrowClosed, color: highlighted ? 'var(--green)' : '#829087' },
        style: {
          opacity,
          strokeDasharray: fromHead ? '5 4' : undefined,
          stroke: highlighted ? 'var(--green)' : fromHead ? '#8494a0' : '#829087',
          strokeWidth: highlighted ? 2.3 : fromHead ? 1.5 : 1.8
        },
        className: fromHead ? 'edge-head-expand' : undefined,
        animated: false
      };
    });
  }, [visibleDependencies, visibleTasks, topics]);

  const [nodes, setNodes, onNodesChange] = useNodesState<TaskFlowNode>(mappedNodes);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>(mappedEdges);

  useEffect(() => setNodes(mappedNodes), [mappedNodes, setNodes]);
  useEffect(
    () => setNodes((current) => current.map((node) => ({ ...node, selected: node.id === selectedTaskId }))),
    [mappedNodes, selectedTaskId, setNodes]
  );
  useEffect(() => setEdges(mappedEdges), [mappedEdges, setEdges]);

  const ready = useNodesInitialized();
  const entered = useRef(false);
  useEffect(() => {
    if (viewMode !== 'canvas') {
      entered.current = false;
      return;
    }
    if (!ready || canvasSize.width <= 1 || canvasSize.height <= 1 || entered.current) return;
    entered.current = true;
    if (selectedTaskId && visibleTasks.some((t) => t.id === selectedTaskId)) return;
    const live = visibleTasks.filter((t) => !t.archivedAt);
    const xs = live.map((t) => t.positionX),
      ys = live.map((t) => t.positionY);
    if (!live.length) return;
    const x = Math.min(...xs),
      y = Math.min(...ys);
    const { zoom: scale } = getViewportForBounds(
      { x, y, width: Math.max(...xs) - x + FLOW_NODE_WIDTH, height: Math.max(...ys) - y + FLOW_NODE_HEIGHT },
      canvasSize.width,
      canvasSize.height,
      0.01,
      1.2,
      0.22
    );
    const target = live.find((t) => focusedTaskSet.has(t.id)) ?? live.find((t) => t.status === 'in_progress');
    if (target && scale < 0.65)
      void setCenter(target.positionX + FLOW_NODE_WIDTH / 2, target.positionY + FLOW_NODE_HEIGHT / 2, { zoom: 0.88 });
    else void fitView({ padding: 0.22, maxZoom: 1.2 });
  }, [ready, viewMode, canvasSize, selectedTaskId, visibleTasks, focusedTaskSet, setCenter, fitView]);
  useEffect(() => {
    if (!ready || viewMode !== 'canvas' || !selectedTaskId) {
      centeredTaskId.current = null;
      return;
    }
    const task = visibleTasks.find((item) => item.id === selectedTaskId);
    if (!task || centeredTaskId.current === task.id) return;
    centeredTaskId.current = task.id;
    void setCenter(task.positionX + FLOW_NODE_WIDTH / 2, task.positionY + FLOW_NODE_HEIGHT / 2, {
      zoom: Math.min(1.2, Math.max(0.9, viewport.zoom)),
      duration: 250
    });
  }, [ready, selectedTaskId, setCenter, viewMode, viewport.zoom, visibleTasks]);

  useLayoutEffect(() => {
    const element = flowCanvasRef.current;
    if (!element) return;
    const update = () => setCanvasSize({ width: element.clientWidth, height: element.clientHeight });
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, [viewMode]);

  const selectedTask = graph.tasks.find((task) => task.id === selectedTaskId);
  const { data: history = [] } = useQuery({
    queryKey: ['task-history', selectedTaskId],
    queryFn: () => api.getTaskHistory(selectedTaskId!),
    enabled: Boolean(selectedTaskId)
  });
  const { data: comments = [] } = useQuery({
    queryKey: ['task-comments', selectedTaskId],
    queryFn: () => api.listTaskComments(selectedTaskId!),
    enabled: Boolean(selectedTaskId)
  });

  const createTask = useMutation({
    mutationFn: ({ value, sourceTaskId }: { value: { title: string; description: string; nodeKind?: TaskNodeKind }; sourceTaskId: string | null }) => {
      const input = { ...value, expectedRevision: graph.revision };
      return sourceTaskId
        ? api.createSuccessorTask(sourceTaskId, input).then((result) => result.task)
        : api.createTask(graph.id, input);
    },
    onSuccess: async (task) => {
      setTaskDialog(null);
      await refresh();
      centeredTaskId.current = null;
      setSearchParams({ task: task.id });
    },
    onError: (cause) => setError(cause instanceof Error ? cause.message : '创建任务失败')
  });

  useEffect(() => {
    function handleCanvasShortcut(event: KeyboardEvent) {
      if (viewMode !== 'canvas' || event.defaultPrevented || event.repeat || taskDialog || graph.archivedAt) return;
      const target = event.target;
      const canvas = flowCanvasRef.current;
      if (!(target instanceof HTMLElement) || !canvas?.contains(target)) return;
      if (event.key === 'Escape' && selectedTaskId) {
        event.preventDefault();
        setSearchParams({});
        target.blur();
        return;
      }
      if (event.key !== 'Tab' || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey || !selectedTaskId || createTask.isPending) return;
      if (target.closest('input, textarea, select, button, [contenteditable="true"]')) return;
      event.preventDefault();
      setTaskDialog({ sourceTaskId: selectedTaskId });
    }
    window.addEventListener('keydown', handleCanvasShortcut, true);
    return () => window.removeEventListener('keydown', handleCanvasShortcut, true);
  }, [createTask.isPending, graph.archivedAt, selectedTaskId, setSearchParams, taskDialog, viewMode]);

  const updateEvent = useMutation({
    mutationFn: (value: UpdateEventInput) => api.updateEvent(graph.id, value),
    onSuccess: refresh,
    onError: (cause) => {
      if (cause instanceof ApiError && cause.code === 'REVISION_CONFLICT') {
        void queryClient.invalidateQueries({ queryKey: ['event', graph.id] });
        return;
      }
      setError(cause instanceof Error ? cause.message : '更新事件失败');
    }
  });
  const updateTask = useMutation({
    mutationFn: ({ id, value }: { id: string; value: { title?: string; description?: string; expectedRevision?: number } }) => api.updateTask(id, value),
    onSuccess: refresh,
    onError: (cause) => {
      if (cause instanceof ApiError && cause.code === 'REVISION_CONFLICT') {
        void queryClient.invalidateQueries({ queryKey: ['event', graph.id] });
        return;
      }
      setError(cause instanceof Error ? cause.message : '更新任务失败');
    }
  });

  const transition = useMutation({
    mutationFn: ({ id, status, confirmed = false, comment, revision }: { id: string; status: TaskStatus; confirmed?: boolean; comment: string; revision?: number; afterSuccess: () => void }) =>
      api.transitionTask(id, { toStatus: status, confirmSoftDependencies: confirmed, comment, expectedRevision: revision }),
    onSuccess: async (result, variables) => {
      variables.afterSuccess();
      if (result.focusRemoved && result.suggestedNextTasks.length > 0) {
        setSuggestedNextTasks(result.suggestedNextTasks);
      }
      await refresh();
      if (selectedTaskId) await queryClient.invalidateQueries({ queryKey: ['task-history', selectedTaskId] });
    },
    onError: async (cause, variables) => {
      if (cause instanceof ApiError && (cause.code === 'SOFT_DEPENDENCY_CONFIRMATION' || cause.details?.code === 'SOFT_DEPENDENCY_CONFIRMATION')) {
        const blockingIds = Array.isArray(cause.details?.blockingTaskIds) ? (cause.details.blockingTaskIds as string[]) : [];
        const blockingTasks = Array.isArray(cause.details?.tasks) ? (cause.details.tasks as Task[]) : [];
        const names = blockingTasks.length > 0
          ? blockingTasks.map((t) => t.title).join('、')
          : blockingIds.map((id) => graph.tasks.find((t) => t.id === id)?.title ?? id.slice(0, 8)).join('、');
        if (window.confirm(`前置任务“${names || '未完成前置'}”尚未完成，仍要继续切换状态吗？`)) {
          transition.mutate({ ...variables, confirmed: true });
        }
      } else {
        setError(cause instanceof Error ? cause.message : '状态切换失败');
      }
    }
  });

  const createComment = useMutation({
    mutationFn: ({ target, content, kind }: { target: { taskId: string } | { eventId: string }; content: string; kind: CommentKind; afterSuccess: () => void }) =>
      api.createComment({ ...target, content, kind }),
    onSuccess: async (_result, variables) => {
      variables.afterSuccess();
      if ('taskId' in variables.target) {
        await queryClient.invalidateQueries({ queryKey: ['task-comments', variables.target.taskId] });
      }
      await refresh();
    },
    onError: (cause) => setError(cause instanceof Error ? cause.message : '添加记录失败')
  });

  const toggleEventFocus = useMutation({
    mutationFn: async () => {
      if (graph.isEventFocused) {
        await api.removeFocus({ target: { type: 'event', eventId: graph.id } });
      } else {
        await api.setFocus({ target: { type: 'event', eventId: graph.id }, focused: true });
      }
    },
    onSuccess: refresh,
    onError: (cause) => setError(cause instanceof Error ? cause.message : '切换关注失败')
  });

  const setTaskFocus = useMutation({
    mutationFn: async ({ taskId, focused }: { taskId: string; focused: boolean }) => {
      if (focused) {
        await api.setFocus({ target: { type: 'task', taskId }, focused: true });
      } else {
        await api.removeFocus({ target: { type: 'task', taskId } });
      }
    },
    onSuccess: async (_result, variables) => {
      if (variables.focused) {
        setSuggestedNextTasks((prev) => prev.filter((item) => item.id !== variables.taskId));
      }
      await refresh();
    },
    onError: (cause) => setError(cause instanceof Error ? cause.message : '切换任务关注失败')
  });

  const createRelation = useMutation({
    mutationFn: ({ input }: { input: SetRelationInput; afterSuccess: () => void }) => api.setRelation(input),
    onSuccess: async (_result, variables) => {
      variables.afterSuccess();
      await refresh();
    },
    onError: (cause) => setError(cause instanceof Error ? cause.message : '添加关联失败')
  });

  const deleteRelation = useMutation({
    mutationFn: api.deleteRelation,
    onSuccess: refresh,
    onError: (cause) => setError(cause instanceof Error ? cause.message : '移除关联失败')
  });

  const archiveTask = useMutation({
    mutationFn: ({ taskId, archived, revision }: { taskId: string; archived: boolean; revision?: number }) =>
      api.archiveTask(taskId, { archived, expectedRevision: revision }),
    onSuccess: async (_task, variables) => {
      if (variables.archived && selectedTaskId === variables.taskId) {
        setSearchParams({});
      }
      setSelectedMoveIds((prev) => prev.filter((id) => id !== variables.taskId));
      await refresh();
    },
    onError: (cause) => setError(cause instanceof Error ? cause.message : '任务归档操作失败')
  });

  const createDependency = useMutation({
    mutationFn: (connection: Connection) => api.createDependency(graph.id, {
      sourceTaskId: connection.source!,
      targetTaskId: connection.target!,
      expectedRevision: graph.revision
    }),
    onSuccess: refresh,
    onError: (cause) => setError(cause instanceof Error ? cause.message : '添加依赖失败')
  });

  const retireDependency = useMutation({
    mutationFn: (edgeId: string) => api.deleteDependency(edgeId, { retirementReason: '画布移除依赖', expectedRevision: graph.revision }),
    onSuccess: refresh,
    onError: (cause) => setError(cause instanceof Error ? cause.message : '移除依赖失败')
  });

  function requestTaskArchive(task: Task) {
    if (archiveTask.isPending) return;
    if (window.confirm(`软归档任务“${task.title}”？任务历史和评论会完整保留，随时可恢复。`)) {
      archiveTask.mutate({ taskId: task.id, archived: true, revision: task.revision });
    }
  }

  const [undo, setUndo] = useState<LayoutActionInput | null>(null);
  const [savingLayout, setSavingLayout] = useState(false);
  const locked = useRef(false);
  useEffect(() => {
    if (!undo) return;
    const timeout = window.setTimeout(() => setUndo(null), 5000);
    return () => window.clearTimeout(timeout);
  }, [undo]);

  async function applyLayout(input: LayoutActionInput) {
    if (locked.current) return;
    locked.current = true;
    setSavingLayout(true);
    setError('');
    setUndo(null);
    const key = ['event', graph.id];
    const before = graph.tasks
      .filter((t) => !t.archivedAt)
      .map((t) => ({ taskId: t.id, x: t.positionX, y: t.positionY }));
    try {
      await queryClient.cancelQueries({ queryKey: key });
      const result = await api.layoutAction(graph.id, input);
      const byId = new Map(result.positions.map((p) => [p.taskId, p]));
      queryClient.setQueryData<EventGraph>(key, (current) => {
        if (!current || current.epoch !== result.epoch || (current.layoutRevision ?? 0) > result.layoutRevision)
          return current;
        return {
          ...current,
          layoutRevision: result.layoutRevision,
          layoutMode: result.layoutMode,
          tasks: current.tasks.map((task) => {
            const p = byId.get(task.id);
            return p ? { ...task, positionX: p.x, positionY: p.y } : task;
          })
        };
      });
      const applied = queryClient.getQueryData<EventGraph>(key);
      if (applied?.epoch !== result.epoch || applied?.layoutRevision !== result.layoutRevision) return;
      if (input.intent === 'reflow' && !result.skipped) {
        setUndo({
          intent: 'restore',
          positions: before,
          expectedLayoutRevision: result.layoutRevision,
          epoch: result.epoch
        });
      }
      if (input.intent !== 'drag')
        requestAnimationFrame(() => void fitView({ padding: 0.22, maxZoom: 1.2, duration: 250 }));
      void queryClient.invalidateQueries({ queryKey: ['events'] });
    } catch (cause) {
      if (queryClient.getQueryData(key) === graph) setNodes(mappedNodes);
      setError(
        cause instanceof ApiError && cause.status === 409
          ? '布局已被其他操作更新，已刷新画布，请重新确认。'
          : cause instanceof Error
            ? cause.message
            : '布局保存失败'
      );
      await queryClient.invalidateQueries({ queryKey: key });
    } finally {
      locked.current = false;
      setSavingLayout(false);
    }
  }
  const layoutVersion = { expectedLayoutRevision: graph.layoutRevision!, epoch: graph.epoch! };
  const dragStart = useRef<{
    version: typeof layoutVersion;
    zoom: number;
    positions: Map<string, { x: number; y: number }>;
  } | null>(null);

  async function exportCanvas() {
    setExporting(true);
    setError('');
    try {
      const blob = await graphPngBlob(visibleTasks, visibleDependencies);
      downloadBlob(`sagnex-${graph.title}-${exportStamp()}.png`, blob);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '导出失败');
    } finally {
      setExporting(false);
    }
  }

  function toggleMoveId(taskId: string) {
    setSelectedMoveIds((prev) => prev.includes(taskId) ? prev.filter((id) => id !== taskId) : [...prev, taskId]);
  }

  return (
    <div className="editor-shell">
      <div className="editor-commandbar">
        <div className="commandbar-group">
          <div className="segmented compact" role="tablist" aria-label="编辑视图切换">
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === 'canvas'}
              className={viewMode === 'canvas' ? 'selected' : ''}
              onClick={() => setViewMode('canvas')}
            >
              <GitBranch />画布
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === 'list'}
              className={viewMode === 'list' ? 'selected' : ''}
              onClick={() => setViewMode('list')}
            >
              <List />清单
            </button>
          </div>
          {!graph.archivedAt && (
            <>
              <button className="button primary" type="button" onClick={() => setTaskDialog({ sourceTaskId: null, nodeKind: 'task' })}>
                <Plus />任务
              </button>
              <button className="button" type="button" onClick={() => setTaskDialog({ sourceTaskId: null, nodeKind: 'head' })}>
                <Bookmark />头节点
              </button>
            </>
          )}
          {viewMode === 'canvas' && !graph.archivedAt && (
            graph.layoutMode==='manual'?<div className="layout-status manual">已固定手工位置 ·
              <button type="button" className="button" disabled={savingLayout} onClick={()=>void applyLayout({...layoutVersion,intent:'reflow',force:true})}><LayoutTemplate />重新排版</button>
            </div>:<span className="layout-status" title="结构变化自动整理；拖动卡片可固定手工位置">自动排版中</span>
          )}
          {viewMode === 'canvas' && (
            <button className="button" type="button" onClick={() => void fitView({ padding: 0.25, duration: 250, maxZoom: 1.2 })}>
              <Maximize2 />查看全图
            </button>
          )}
        </div>

        <span className="commandbar-divider" />

        <div className="commandbar-group">
          {!graph.archivedAt && (
            <button
              className={graph.isEventFocused ? 'button active' : 'button'}
              type="button"
              disabled={toggleEventFocus.isPending}
              onClick={() => toggleEventFocus.mutate()}
            >
              {graph.isEventFocused ? <><PinOff />已关注事件</> : <><Pin />关注事件</>}
            </button>
          )}
          {!graph.archivedAt && selectedTask && !selectedTask.archivedAt && (
            <button
              className="button"
              type="button"
              onClick={() => setMoveDialogTaskIds([selectedTask.id])}
            >
              <MoveRight />迁移任务
            </button>
          )}
          {archivedTaskCount > 0 && (
            <button
              className={showArchived ? 'button active' : 'button'}
              type="button"
              onClick={() => setShowArchived((v) => !v)}
            >
              {showArchived ? <><EyeOff />隐藏归档任务 ({archivedTaskCount})</> : <><Eye />显示归档任务 ({archivedTaskCount})</>}
            </button>
          )}
        </div>

        <div className="commandbar-spacer" />

        <div className="command-menu-wrap">
          <button className={exportOpen ? 'button active' : 'button'} type="button" onClick={() => setExportOpen((value) => !value)} aria-expanded={exportOpen}>
            <Download />导出<ChevronDown />
          </button>
          {exportOpen && (
            <div className="command-menu">
              <button type="button" disabled={exporting} onClick={() => { void exportCanvas(); setExportOpen(false); }}>
                <ImageDown />画布 PNG
              </button>
              <button type="button" onClick={() => { onExportJson(); setExportOpen(false); }}>
                <FileJson />事件分享包 JSON
              </button>
            </div>
          )}
        </div>

        <div className="command-menu-wrap align-right">
          <button className={eventActionsOpen ? 'button active' : 'button'} type="button" onClick={() => setEventActionsOpen((value) => !value)} aria-expanded={eventActionsOpen}>
            <MoreHorizontal />事件操作<ChevronDown />
          </button>
          {eventActionsOpen && (
            <div className="command-menu">
              <button type="button" onClick={() => { setEventActionsOpen(false); setCopyOpen(true); }}>
                <Copy />复制事件
              </button>
              {graph.archivedAt ? (
                <button type="button" onClick={() => { setEventActionsOpen(false); onRestoreEvent(); }}>
                  <ArchiveRestore />恢复事件
                </button>
              ) : (
                <button type="button" onClick={() => { setEventActionsOpen(false); onOpenArchiveDialog(); }}>
                  <Archive />归档事件
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      <div className="editor-body">
        <div className="flow-column">
          {undo && undo.epoch===graph.epoch && undo.expectedLayoutRevision===graph.layoutRevision && <div className="layout-undo" role="status">已恢复自动排版 · <button type="button" onClick={()=>void applyLayout(undo)}>撤销</button></div>}
          {error && (
            <div className="canvas-error">
              <span>{error}</span>
              <button type="button" onClick={() => setError('')} aria-label="关闭">×</button>
            </div>
          )}

          {viewMode === 'canvas' ? (
            <div className="flow-canvas" ref={flowCanvasRef}>
              <ReactFlow
                nodes={nodes}
                edges={edges}
                nodeTypes={nodeTypes}
                onNodesChange={onNodesChange}
                onEdgesChange={onEdgesChange}
                onNodeClick={(event, node) => { (event.currentTarget as HTMLElement).focus(); setSearchParams({ task: node.id }); }}
                onPaneClick={() => setSearchParams({})}
                nodeDragThreshold={4}
                onNodeDragStart={()=>{dragStart.current={version:layoutVersion,zoom:viewport.zoom,positions:new Map(nodes.map(n=>[n.id,n.position]))}}}
                onNodeDragStop={(_event,node,moved)=>{
                  const start=dragStart.current;
                  dragStart.current=null;
                  const origin=start?.positions.get(node.id);
                  if(!origin||!start||Math.hypot(node.position.x-origin.x,node.position.y-origin.y)*start.zoom<=4){
                    setNodes(mappedNodes);return;
                  }
                  const positions=(moved.length?moved:[node]).map(n=>({taskId:n.id,x:n.position.x,y:n.position.y}));
                  void applyLayout({...start.version,intent:'drag',positions});
                }}
                onConnect={(connection) => createDependency.mutate(connection)}
                onEdgesDelete={(removed) => removed.forEach((edge) => retireDependency.mutate(edge.id))}
                onBeforeDelete={async ({ nodes: pendingNodes }) => {
                  if (pendingNodes.length === 0) return true;
                  if (pendingNodes.length > 1) {
                    setError('请一次只归档一个任务');
                    return false;
                  }
                  const target = graph.tasks.find((t) => t.id === pendingNodes[0]!.id);
                  if (target && !target.archivedAt) requestTaskArchive(target);
                  return false;
                }}
                nodesDraggable={!graph.archivedAt&&!savingLayout}
                nodesConnectable={!graph.archivedAt}
                edgesFocusable={!graph.archivedAt}
                deleteKeyCode={graph.archivedAt ? null : ['Backspace', 'Delete']}
                minZoom={0.15}
                maxZoom={1.6}
                proOptions={{ hideAttribution: true }}
              >
                <CanvasTopics model={topics} nodes={nodes} viewport={viewport} />
                <Background gap={20} size={1} />
                <Controls showInteractive={false} />
                <CanvasMiniMap key={graph.id} nodes={nodes} edges={edges} canvasWidth={canvasSize.width} canvasHeight={canvasSize.height} />
              </ReactFlow>
            </div>
          ) : (
            <EventListView
              graph={graph}
              selectedTaskId={selectedTaskId}
              selectedMoveIds={selectedMoveIds}
              showArchived={showArchived}
              onSelectTask={(taskId) => setSearchParams({ task: taskId })}
              onToggleMoveId={toggleMoveId}
              onOpenMoveDialog={() => setMoveDialogTaskIds([...selectedMoveIds])}
              onClearMoveSelection={() => setSelectedMoveIds([])}
              onQuickCreateTask={async (title) => {
                await createTask.mutateAsync({ value: { title, description: '' }, sourceTaskId: null });
              }}
              onQuickTransition={(taskId, toStatus) => {
                const targetTask = graph.tasks.find((t) => t.id === taskId);
                transition.mutate({
                  id: taskId,
                  status: toStatus,
                  comment: '',
                  revision: targetTask?.revision,
                  afterSuccess: () => undefined
                });
              }}
              onRestoreTask={(taskId) => {
                const targetTask = graph.tasks.find((t) => t.id === taskId);
                archiveTask.mutate({ taskId, archived: false, revision: targetTask?.revision });
              }}
              creatingTask={createTask.isPending}
              transitioning={transition.isPending}
            />
          )}

          {suggestedNextTasks.length > 0 && (
            <div className="successor-focus-banner" role="status" aria-label="后继任务关注推荐">
              <div className="successor-focus-content">
                <strong>已完成并移出关注</strong>
                <span>是否将未完成的直接后继任务加入 Focus？</span>
                <div className="successor-focus-list">
                  {suggestedNextTasks.map((nextTask) => (
                    <button
                      key={nextTask.id}
                      type="button"
                      className="button small primary"
                      disabled={setTaskFocus.isPending}
                      onClick={() => setTaskFocus.mutate({ taskId: nextTask.id, focused: true })}
                    >
                      <Pin />加入关注：{nextTask.title}
                    </button>
                  ))}
                </div>
              </div>
              <button
                type="button"
                className="button small"
                onClick={() => setSuggestedNextTasks([])}
              >
                <X />忽略
              </button>
            </div>
          )}
        </div>

        <aside className="inspector">
          {selectedTask ? (
            <TaskInspector
              key={selectedTask.id}
              graph={graph}
              task={selectedTask}
              isTaskFocused={focusedTaskSet.has(selectedTask.id)}
              history={history}
              comments={comments}
              autoFocusComment={autoFocusComment}
              onUpdate={(value) => updateTask.mutateAsync({ id: selectedTask.id, value })}
              onTransition={(status, comment, afterSuccess) => transition.mutate({
                id: selectedTask.id,
                status,
                comment,
                revision: selectedTask.revision,
                afterSuccess
              })}
              onToggleTaskFocus={() => setTaskFocus.mutate({
                taskId: selectedTask.id,
                focused: !focusedTaskSet.has(selectedTask.id)
              })}
              onCreateComment={(content, kind, afterSuccess) => createComment.mutate({
                target: { taskId: selectedTask.id },
                content,
                kind,
                afterSuccess
              })}
              onSelectTask={(id) => setSearchParams({ task: id })}
              onArchiveTask={(archived) => {
                if (archived) {
                  requestTaskArchive(selectedTask);
                } else {
                  archiveTask.mutate({ taskId: selectedTask.id, archived: false, revision: selectedTask.revision });
                }
              }}
              onOpenMoveSingle={() => setMoveDialogTaskIds([selectedTask.id])}
              transitionPending={transition.isPending}
              focusPending={setTaskFocus.isPending}
              commentPending={createComment.isPending}
              archivePending={archiveTask.isPending}
            />
          ) : (
            <EventInspector
              key={graph.id}
              graph={graph}
              labels={labels}
              onUpdate={(value) => updateEvent.mutateAsync(value)}
              onToggleEventFocus={() => toggleEventFocus.mutate()}
              onCreateEventComment={(content, kind, afterSuccess) => createComment.mutate({
                target: { eventId: graph.id },
                content,
                kind,
                afterSuccess
              })}
              onCreateRelation={(input, afterSuccess) => createRelation.mutate({ input, afterSuccess })}
              onDeleteRelation={(relationId) => deleteRelation.mutate(relationId)}
              focusPending={toggleEventFocus.isPending}
              commentPending={createComment.isPending}
              relationPending={createRelation.isPending || deleteRelation.isPending}
            />
          )}
        </aside>

        {taskDialog && (
          <TaskDialog
            successor={Boolean(taskDialog.sourceTaskId)}
            initialNodeKind={taskDialog.nodeKind ?? 'task'}
            onClose={() => setTaskDialog(null)}
            onCreate={(value) => createTask.mutateAsync({ value, sourceTaskId: taskDialog.sourceTaskId }).then(() => undefined)}
          />
        )}
        {copyOpen && <CopyEventDialog sourceTitle={graph.title} onClose={() => setCopyOpen(false)} onCopy={onCopy} />}
        {moveDialogTaskIds && moveDialogTaskIds.length > 0 && (
          <MoveTasksDialog
            sourceGraph={graph}
            taskIds={moveDialogTaskIds}
            onClose={() => setMoveDialogTaskIds(null)}
            onMoved={async (_result, targetEventId) => {
              setMoveDialogTaskIds(null);
              setSelectedMoveIds([]);
              if (selectedTaskId && moveDialogTaskIds.includes(selectedTaskId)) {
                setSearchParams({});
              }
              await Promise.all([
                refresh(),
                queryClient.invalidateQueries({ queryKey: ['event', targetEventId] }),
                queryClient.invalidateQueries({ queryKey: ['task-redirect'] })
              ]);
            }}
          />
        )}
        <div className="sr-only" aria-live="polite">{updateEvent.isPending || updateTask.isPending ? '正在保存' : '已保存'}</div>
      </div>
    </div>
  );
}

export function EventEditorPage() {
  const { eventId = '' } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const [returnTo] = useState<'/' | '/memory' | '/timeline'>(() => {
    const raw = location.state && typeof location.state === 'object' && 'returnTo' in location.state ? location.state.returnTo : null;
    if (raw === '/' || raw === '/timeline') return raw;
    return '/memory';
  });
  const returnLabel = returnTo === '/' ? '返回聚焦工作台' : returnTo === '/timeline' ? '返回演进复盘' : '返回主存全景';
  const queryClient = useQueryClient();
  const [archiveDialogOpen, setArchiveDialogOpen] = useState(false);

  const { data: graph, isLoading, error } = useQuery({
    queryKey: ['event', eventId],
    queryFn: () => api.getEvent(eventId),
    enabled: Boolean(eventId)
  });
  const { data: labels = [] } = useQuery({ queryKey: ['labels'], queryFn: api.listLabels });

  const refresh = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['event', eventId] }),
      queryClient.invalidateQueries({ queryKey: ['events'] }),
      queryClient.invalidateQueries({ queryKey: ['focus'] }),
      queryClient.invalidateQueries({ queryKey: ['review'] }),
      queryClient.invalidateQueries({ queryKey: ['timeline'] })
    ]);
  };

  const archive = useMutation({
    mutationFn: (summary: string | null) => api.archiveEvent(eventId, { summary, expectedRevision: graph?.revision }),
    onSuccess: async () => {
      setArchiveDialogOpen(false);
      await refresh();
    }
  });
  const restore = useMutation({
    mutationFn: () => api.restoreEvent(eventId, { expectedRevision: graph?.revision }),
    onSuccess: refresh
  });
  const copyEvent = useMutation({
    mutationFn: (input: CopyEventInput) => api.copyEvent(eventId, input),
    onSuccess: async (copied) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['events'] }),
        queryClient.invalidateQueries({ queryKey: ['focus'] }),
        queryClient.invalidateQueries({ queryKey: ['review'] }),
        queryClient.invalidateQueries({ queryKey: ['timeline'] })
      ]);
      navigate(`/events/${copied.id}`, { state: { returnTo } });
    }
  });

  async function exportEventJson() {
    if (graph) downloadJson(`sagnex-${graph.title}-${exportStamp()}.json`, await api.exportEvent(graph.id));
  }

  if (isLoading) return <div className="empty-state">正在加载事件...</div>;
  if (error || !graph) {
    return (
      <div className="empty-state">
        <h2>无法打开事件</h2>
        <p>{error?.message}</p>
        <button className="button" onClick={() => navigate('/memory')}>返回主存全景</button>
      </div>
    );
  }

  const statusInfo = getEventStatusLabel(graph);

  return (
    <section className="editor-page">
      <header className="editor-head">
        <button className="icon-button" onClick={() => navigate(returnTo)} aria-label={returnLabel} data-tooltip={returnLabel}>
          <ArrowLeft />
        </button>
        <div className="editor-heading">
          <div className="editor-heading-title-row">
            <h1>{graph.title}</h1>
            <KindBadge kind={graph.kind} showProject />
          </div>
          <p>{graph.labels.map((label) => label.name).join(' · ') || '未分类'}</p>
        </div>
        <span className={`status-badge ${statusInfo.toneClass}`}>{statusInfo.label}</span>
        <span className="save-state">自动保存</span>
      </header>

      <div className={graph.archivedAt ? 'editor-workspace archived' : 'editor-workspace'}>
        {graph.archivedAt && <div className="archive-banner">该事件已归档，恢复后才能编辑。</div>}
        <ReactFlowProvider>
          <Editor
            key={graph.id}
            graph={graph}
            labels={labels}
            onExportJson={() => void exportEventJson()}
            onOpenArchiveDialog={() => setArchiveDialogOpen(true)}
            onRestoreEvent={() => restore.mutate()}
            onCopy={(input) => copyEvent.mutateAsync(input).then(() => undefined)}
          />
        </ReactFlowProvider>
      </div>

      {archiveDialogOpen && (
        <ArchiveEventDialog
          eventTitle={graph.title}
          initialSummary={graph.summary}
          busy={archive.isPending}
          onClose={() => setArchiveDialogOpen(false)}
          onConfirm={(summary) => archive.mutateAsync(summary).then(() => undefined)}
        />
      )}
    </section>
  );
}
