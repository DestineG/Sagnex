import type {
  CommentKind,
  LayoutActionInput,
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
import { useIsMutating, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Background,
  Controls,
  ViewportPortal,
  Handle,
  MarkerType,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useEdgesState,
  useNodesState,
  useReactFlow,
  useViewport,
  useNodesInitialized,
  getViewportForBounds,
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
  Eye,
  EyeOff,
  FileJson,
  GitBranch,
  ImageDown,
  LayoutTemplate,
  List,
  Maximize2,
  MessageCircle,
  MoreHorizontal,
  PauseCircle,
  Pin,
  PinOff,
  Plus,
  X
} from 'lucide-react';
import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type PointerEvent as ReactPointerEvent
} from 'react';
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { ApiError, api, downloadBlob, downloadJson, exportStamp, getEventStatusLabel, taskStatusText } from '../api';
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

import { runBatch, type BatchAction, type BatchResult } from '../components/editor/batch';
type RenameDraft = { id: string; kind: 'event' | 'task'; baseRevision: number; value: string; original: string };
const Actions = createContext<{
  grow: (id: string) => void;
  rename: (id: string) => void;
  save: () => void;
  change: (value: string) => void;
  editing: RenameDraft | null;
  saving: boolean;
}>({ grow: () => {}, rename: () => {}, save: () => {}, change: () => {}, editing: null, saving: false });
type TaskNodeData = {
  title: string;
  description: string;
  nodeKind: TaskNodeKind;
  headProgress: HeadProgress | null;
  status: TaskStatus;
  statusChangedAt: string;
  archived: boolean;
  isFocused: boolean;
  previewCount: number;
};
type TaskFlowNode = Node<TaskNodeData, 'task'>;
type EditorViewMode = 'canvas' | 'list';

function defaultViewModeFor(kind: EventGraph['kind']): EditorViewMode {
  return kind === 'practice' || kind === 'collection' ? 'list' : 'canvas';
}

function TaskNode({ id, data, selected }: NodeProps<TaskFlowNode>) {
  const actions = useContext(Actions);
  const StatusIcon = {
    not_started: Circle,
    in_progress: CirclePlay,
    paused: PauseCircle,
    completed: CheckCircle2
  }[data.status];
  const isHead = data.nodeKind === 'head';
  const hp = data.headProgress;
  const pct = hp && hp.total > 0 ? Math.round((hp.completed / hp.total) * 100) : 0;
  const statusLabel =
    isHead && hp?.isDerived && hp.isStalled
      ? `待续 · ${hp.completed}/${hp.total}`
      : isHead && hp?.isDerived
        ? `${taskStatusText[data.status]} · ${hp.completed}/${hp.total}`
        : taskStatusText[data.status];
  return (
    <div
      className={`task-node status-${data.status}${isHead ? ' is-head-node' : ''} ${selected ? 'selected' : ''}${data.isFocused ? ' focused' : ''}`}
    >
      <Handle
        type="target"
        position={Position.Left}
        isConnectable={!data.archived}
        className={data.archived ? 'readonly-port' : undefined}
      />
      {actions.editing?.kind === 'task' && actions.editing.id === id ? (
        <input
          autoFocus
          aria-label="修改标题"
          className="nodrag nopan"
          value={actions.editing.value}
          readOnly={actions.saving}
          onChange={(e) => actions.change(e.target.value)}
          maxLength={160}
          onClick={(e) => e.stopPropagation()}
          onBlur={(e) => {
            if (!e.currentTarget.dataset.cancel) actions.save();
          }}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.nativeEvent.isComposing || e.repeat || actions.saving) return;
            if (e.key === 'Escape') {
              e.currentTarget.dataset.cancel = '1';
              actions.rename('');
            }
            if (e.key === 'Enter') e.currentTarget.blur();
          }}
        />
      ) : (
        <strong
          onDoubleClick={() => !data.archived && actions.rename(id)}
          className={isHead ? 'head-node-title' : undefined}
        >
          {isHead && <Bookmark className="head-title-icon" />}
          <span>{data.title}</span>
        </strong>
      )}
      {!data.archived && (
        <button
          className="grow-task nodrag nopan"
          aria-label="新建后继任务"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            actions.grow(id);
          }}
        >
          +
        </button>
      )}
      {data.description && <p>{data.description}</p>}
      <span className="task-node-foot">
        <span className="node-status">
          <StatusIcon />
          {statusLabel}
        </span>
        {data.isFocused && <Pin className="node-focus" aria-label="已关注" />}
        {data.previewCount > 0 && (
          <span className="node-comments" title="任务评论">
            <MessageCircle aria-hidden="true" />
            {data.previewCount >= 3 ? '3+' : data.previewCount}
          </span>
        )}
      </span>
      {isHead && hp?.isDerived && (
        <span className="head-progress-track" aria-hidden="true">
          <span className="head-progress-fill" style={{ width: `${pct}%` }} />
        </span>
      )}
      <Handle
        type="source"
        position={Position.Right}
        isConnectable={!data.archived}
        className={data.archived ? 'readonly-port' : undefined}
      />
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
const MINI_MAP_WIDTH = 156;
const MINI_MAP_HEIGHT = 100;
const MINI_MAP_PADDING = 8;
const MINI_MAP_ASPECT_RATIO = (MINI_MAP_WIDTH - MINI_MAP_PADDING * 2) / (MINI_MAP_HEIGHT - MINI_MAP_PADDING * 2);

function CanvasMiniMap({
  nodes,
  edges,
  canvasWidth,
  canvasHeight
}: {
  nodes: TaskFlowNode[];
  edges: Edge[];
  canvasWidth: number;
  canvasHeight: number;
}) {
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
  const visible = useMemo(
    () => ({
      x: -viewport.x / viewport.zoom,
      y: -viewport.y / viewport.zoom,
      width: Math.max(1, canvasWidth / viewport.zoom),
      height: Math.max(1, canvasHeight / viewport.zoom)
    }),
    [canvasHeight, canvasWidth, viewport.x, viewport.y, viewport.zoom]
  );
  const visibleRef = useRef(visible);
  const graphBounds = useMemo<WorldBounds | null>(
    () =>
      nodes.length > 0
        ? {
            minX: Math.min(...nodes.map((node) => node.position.x)),
            minY: Math.min(...nodes.map((node) => node.position.y)),
            maxX: Math.max(...nodes.map((node) => node.position.x + FLOW_NODE_WIDTH)),
            maxY: Math.max(...nodes.map((node) => node.position.y + FLOW_NODE_HEIGHT))
          }
        : null,
    [nodes]
  );
  useEffect(() => {
    visibleRef.current = visible;
  }, [visible]);
  useEffect(() => {
    if (canvasWidth <= 1 || canvasHeight <= 1) return;
    const frame = window.requestAnimationFrame(() => {
      const latestVisible = visibleRef.current;
      setWorldBounds((current) =>
        current
          ? expandMiniMapBounds(current, graphBounds, latestVisible.width, latestVisible.height, MINI_MAP_ASPECT_RATIO)
          : createMiniMapBounds(latestVisible, graphBounds, MINI_MAP_ASPECT_RATIO)
      );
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
      x: ((event.clientX - bounds.left) * MINI_MAP_WIDTH) / bounds.width,
      y: ((event.clientY - bounds.top) * MINI_MAP_HEIGHT) / bounds.height
    };
  }

  function recenterViewport(event: ReactPointerEvent<SVGSVGElement>) {
    const point = pointerToSvg(event);
    const worldX = (point.x - activeGeometry.offsetX) / activeGeometry.scale;
    const worldY = (point.y - activeGeometry.offsetY) / activeGeometry.scale;
    void setViewport(
      {
        x: canvasWidth / 2 - worldX * viewport.zoom,
        y: canvasHeight / 2 - worldY * viewport.zoom,
        zoom: viewport.zoom
      },
      { duration: 180 }
    );
  }

  function onPointerDown(event: ReactPointerEvent<SVGSVGElement>) {
    const point = pointerToSvg(event);
    const frame = activeGeometry.viewportRect;
    const insideFrame =
      point.x >= frame.x && point.x <= frame.x + frame.width && point.y >= frame.y && point.y <= frame.y + frame.height;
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
    const worldDeltaX = (deltaClientX * MINI_MAP_WIDTH) / bounds.width / snapshot.scale;
    const worldDeltaY = (deltaClientY * MINI_MAP_HEIGHT) / bounds.height / snapshot.scale;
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
    if (event.currentTarget.hasPointerCapture(event.pointerId))
      event.currentTarget.releasePointerCapture(event.pointerId);
    dragSnapshot.current = null;
    setDragging(false);
  }

  return (
    <div className="canvas-minimap">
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
            return (
              <path
                key={edge.id}
                d={`M ${sourceX} ${sourceY} C ${sourceX + bend} ${sourceY}, ${targetX - bend} ${targetY}, ${targetX} ${targetY}`}
              />
            );
          })}
        </g>
        <g className="canvas-minimap-nodes">
          {nodes.map((node) => {
            const mappedWidth = Math.max(9, FLOW_NODE_WIDTH * geometry.scale);
            const mappedHeight = Math.max(6, FLOW_NODE_HEIGHT * geometry.scale);
            const centerX = geometry.mapX(node.position.x + FLOW_NODE_WIDTH / 2);
            const centerY = geometry.mapY(node.position.y + FLOW_NODE_HEIGHT / 2);
            return (
              <rect
                key={node.id}
                className="canvas-minimap-node"
                x={centerX - mappedWidth / 2}
                y={centerY - mappedHeight / 2}
                width={mappedWidth}
                height={mappedHeight}
                rx={2}
                fill={miniMapColors[node.data.status]}
                stroke={miniMapStrokes[node.data.status]}
              />
            );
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
    </div>
  );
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
    try {
      await onCreate({ title: title.trim(), description: description.trim(), nodeKind });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '创建失败');
      setBusy(false);
    }
  }
  return (
    <Dialog
      title={successor ? '新建后继任务' : nodeKind === 'head' ? '新建头节点' : '新建任务'}
      onClose={onClose}
      onSubmit={submit}
      submitLabel={successor ? '创建后继任务' : nodeKind === 'head' ? '添加头节点' : '添加任务'}
      busy={busy}
    >
      <div className="field">
        <span>节点类型</span>
        <div className="segmented compact" role="group" aria-label="节点类型">
          <button type="button" className={nodeKind === 'task' ? 'selected' : ''} onClick={() => setNodeKind('task')}>
            普通任务
          </button>
          <button type="button" className={nodeKind === 'head' ? 'selected' : ''} onClick={() => setNodeKind('head')}>
            <Bookmark />
            头节点（专题入口）
          </button>
        </div>
      </div>
      <label className="field">
        <span>标题</span>
        <input
          autoFocus
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          maxLength={160}
          placeholder={nodeKind === 'head' ? '专题或阶段名称' : '任务名称'}
        />
      </label>
      <label className="field">
        <span>简介</span>
        <textarea
          value={description}
          onChange={(event) => setDescription(event.target.value)}
          rows={3}
          maxLength={2000}
          placeholder="可选"
        />
      </label>
      {error && <p className="error-banner">{error}</p>}
    </Dialog>
  );
}

export function mergeNodes(current: TaskFlowNode[], mapped: TaskFlowNode[], keepDrag = false) {
  const previous = new Map(current.map((n) => [n.id, n]));
  return mapped.map((n) => {
    const old = previous.get(n.id);
    return old ? { ...old, ...n, position: keepDrag && old.dragging ? old.position : n.position } : n;
  });
}
function Editor({
  refreshError,
  back,
  returnLabel,
  graph,
  labels,
  onExportJson,
  onOpenArchiveDialog,
  onRestoreEvent,
  onCopy
}: {
  refreshError?: string;
  back: () => void;
  returnLabel: string;
  graph: EventGraph;
  labels: Label[];
  onExportJson: () => void;
  onOpenArchiveDialog: () => void;
  onRestoreEvent: () => void;
  onCopy: (input: CopyEventInput) => Promise<void>;
}) {
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const urlId = searchParams.get('task');
  const [selectedTaskIds, setSelectedTaskIds] = useState<string[]>(() =>
    urlId && defaultViewModeFor(graph.kind) === 'canvas' ? [urlId] : []
  );
  const [viewMode, setViewMode] = useState<EditorViewMode>(() => defaultViewModeFor(graph.kind));
  const [listInspector, setListInspector] = useState<string | null>(urlId);
  const selectedTaskId =
    viewMode === 'list' ? listInspector : selectedTaskIds.length === 1 ? selectedTaskIds[0]! : null;
  const [details, setDetails] = useState(false);
  const [busy, setBusy] = useState(false);
  const [edgeMenu, setEdgeMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const [editing, setEditing] = useState<RenameDraft | null>(null);
  const savingTitle = useRef(false);
  const [batchResult, setBatchResult] = useState<BatchResult | null>(null);
  const [dragging, setDragging] = useState(false);
  const writes = useIsMutating();
  function rename(id: string) {
    if (savingTitle.current || busy) return;
    if (!id) {
      setEditing(null);
      setError('');
      return;
    }
    if (editing) return;
    const task = graph.tasks.find((t) => t.id === id);
    if (task && !task.archivedAt && !graph.archivedAt)
      setEditing({ kind: 'task', id, baseRevision: task.revision, value: task.title, original: task.title });
  }
  function eventDraft(): RenameDraft {
    return { kind: 'event', id: graph.id, baseRevision: graph.revision, value: graph.title, original: graph.title };
  }
  function changeTitle(value: string) {
    setEditing((current) => ({ ...(current ?? eventDraft()), value }));
  }
  async function saveTitle() {
    if (!editing || savingTitle.current || busy) return;
    const title = editing.value.trim();
    if (!title) {
      setError('标题不能为空');
      return;
    }
    if (title === editing.original) {
      setEditing(null);
      setError('');
      return;
    }
    const value = { title, expectedRevision: editing.baseRevision };
    savingTitle.current = true;
    setError('');
    try {
      if (editing.kind === 'event') await updateEvent.mutateAsync(value);
      else await updateTask.mutateAsync({ id: editing.id, value });
      setEditing(null);
    } catch (e) {
      setError(
        e instanceof ApiError && e.status === 409
          ? '标题版本冲突，已保留输入。可复制草稿后按 Esc 重新编辑。'
          : '标题保存失败，已保留输入。' + (e instanceof Error ? e.message : '请重试')
      );
    } finally {
      savingTitle.current = false;
    }
  }
  const [draft, setDraft] = useState<{ source: string; title: string; key: string; revision: number } | null>(null);
  const [posting, setPosting] = useState(false);

  const dragSelection = useRef(false);
  function select(ids: string[]) {
    if (busy) return;
    setDetails(false);
    setEdgeMenu(null);
    if (viewMode === 'list') setListInspector(ids[0] ?? null);
    else setSelectedTaskIds(ids);
    const id = ids.length === 1 ? ids[0] : null;
    if (!dragSelection.current && id !== urlId) setSearchParams(id ? { task: id } : {}, { replace: true });
  }
  function grow(source: string) {
    if (draft || editing) return;
    if (!posting && !busy && !graph.archivedAt && !graph.tasks.find((t) => t.id === source)?.archivedAt) {
      const anchor = nodes.find((n) => n.id === source);
      if (anchor && canvasSize.width > 356) {
        const overflow =
          viewport.x +
          (draftPosition(anchor).x + FLOW_NODE_WIDTH) * viewport.zoom -
          (canvasSize.width - (selectedTaskId || details ? 356 : 0) - 16);
        const bottom =
          viewport.y + (draftPosition(anchor).y + FLOW_NODE_HEIGHT) * viewport.zoom - canvasSize.height + 20;
        if (overflow > 0 || bottom > 0)
          void setViewport(
            { ...viewport, x: viewport.x - Math.max(0, overflow), y: viewport.y - Math.max(0, bottom) },
            { duration: 160 }
          );
      }
      setDraft({ source, title: '', key: crypto.randomUUID(), revision: graph.revision });
    }
  }
  async function submitDraft() {
    if (!draft || posting) return;
    if (!draft.title.trim()) {
      setDraft(null);
      return;
    }
    setPosting(true);
    setError('');
    try {
      const { task } = await api.createSuccessorTask(
        draft.source,
        { title: draft.title.trim(), description: '', expectedRevision: draft.revision },
        draft.key
      );
      await refresh();
      setDraft(null);
      select([task.id]);
    } catch (e) {
      setError(e instanceof Error ? e.message : '创建失败，请重试');
      if (e instanceof ApiError && e.status === 409) {
        await refresh();
        const revision = queryClient.getQueryData<EventGraph>(['event', graph.id])?.revision;
        if (revision !== undefined && revision !== draft.revision)
          setDraft({ ...draft, revision, key: crypto.randomUUID() });
      }
    } finally {
      setPosting(false);
    }
  }
  async function batch(action?: BatchAction, head?: string) {
    if (writeLocked || locked.current || queryClient.isMutating() || dragStart.current) return;
    if (action === 'archive' || action === 'restore') {
      const count = action === 'archive' ? activeIds.length : archivedCount;
      if (
        !count ||
        !window.confirm(
          '确认' +
            (action === 'archive' ? '归档' : '恢复') +
            count +
            ' 项？' +
            (action === 'archive' ? '将退回关联依赖并移除 Focus 关注。' : '')
        )
      )
        return;
    }
    const retry = batchResult?.retry;
    if (!action && !retry) return;
    setBusy(true);
    setError('');
    setListInspector(null);
    setDetails(false);
    try {
      const result = action ? await runBatch(graph, selectedTaskIds, action, head) : await retry!();
      setBatchResult(result);
      if (result.suggestions.length) setSuggestedNextTasks(result.suggestions);
    } catch (e) {
      setError(String(e));
    } finally {
      await refresh();
      setBusy(false);
      setSelectedTaskIds([]);
      setSearchParams({}, { replace: true });
    }
  }
  const autoFocusComment = searchParams.get('comment') === '1';

  const [showArchived, setShowArchived] = useState(() => Boolean(graph.tasks.find((t) => t.id === urlId)?.archivedAt));

  const [moveDialogTaskIds, setMoveDialogTaskIds] = useState<string[] | null>(null);
  const [suggestedNextTasks, setSuggestedNextTasks] = useState<Task[]>([]);
  const [newOpen, setNewOpen] = useState(false);
  const [eventActionsOpen, setEventActionsOpen] = useState(false);
  const [copyOpen, setCopyOpen] = useState(false);
  const [taskDialog, setTaskDialog] = useState<{ sourceTaskId: string | null; nodeKind?: TaskNodeKind } | null>(null);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState('');

  const flowCanvasRef = useRef<HTMLDivElement>(null);
  const [canvasSize, setCanvasSize] = useState({ width: 1, height: 1 });
  const { fitView, setCenter, setViewport } = useReactFlow();
  const viewport = useViewport();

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
    return graph.dependencies.filter(
      (edge) => edge.retiredAt == null && visibleIds.has(edge.sourceTaskId) && visibleIds.has(edge.targetTaskId)
    );
  }, [graph.dependencies, visibleTasks]);

  const topics = useMemo(
    () => canvasTopics(visibleTasks, visibleDependencies, selectedTaskId),
    [visibleTasks, visibleDependencies, selectedTaskId]
  );
  const previews = useMemo(() => {
    const map = new Map<string, EventGraph['previewLatestComments'][number]>();
    // The event preview contains at most three comments for each task.
    const counts = new Map<string, number>();
    for (const c of graph.previewLatestComments ?? []) {
      if (!c.taskId) continue;
      counts.set(c.taskId, (counts.get(c.taskId) ?? 0) + 1);
      if (c.createdAt > (map.get(c.taskId)?.createdAt ?? '')) map.set(c.taskId, c);
    }
    return { latest: map, counts };
  }, [graph.previewLatestComments]);
  const mappedNodes = useMemo<TaskFlowNode[]>(
    () =>
      visibleTasks.map((task) => ({
        id: task.id,
        type: 'task',
        draggable: graph.archivedAt || task.archivedAt ? false : undefined,
        position: { x: task.positionX, y: task.positionY },
        data: {
          title: task.title,
          previewCount: previews.counts.get(task.id) ?? 0,
          description: previews.latest.get(task.id)?.content.trim() || task.description.trim(),
          nodeKind: task.nodeKind ?? 'task',
          headProgress: task.headProgress ?? null,
          status: task.status,
          statusChangedAt: task.statusChangedAt,
          archived: Boolean(graph.archivedAt || task.archivedAt),
          isFocused: focusedTaskSet.has(task.id)
        }
      })),
    [focusedTaskSet, graph.archivedAt, visibleTasks, previews]
  );

  const mappedEdges = useMemo<Edge[]>(() => {
    const byId = new Map(visibleTasks.map((t) => [t.id, t]));
    return visibleDependencies.map((edge) => {
      const source = byId.get(edge.sourceTaskId);
      const fromHead = source?.nodeKind === 'head';
      // Derived head status covers the whole topic. Tint only its active branches.
      const active =
        byId.get(edge.targetTaskId)?.status === 'in_progress' || (!fromHead && source?.status === 'in_progress');
      const highlighted = topics.links.has(edge.id) || edgeMenu?.id === edge.id || (!topics.focus.size && active);
      const opacity = topics.focus.size
        ? highlighted
          ? 1
          : 0.25
        : !highlighted && source?.status === 'completed'
          ? 0.42
          : 1;
      return {
        id: edge.id,
        selected: edgeMenu?.id === edge.id,
        source: edge.sourceTaskId,
        target: edge.targetTaskId,
        markerEnd: fromHead
          ? 'topic-dot-' + (highlighted ? 'green' : 'muted')
          : { type: MarkerType.ArrowClosed, color: highlighted ? '#137A55' : '#8FA197' },
        style: {
          opacity,
          strokeDasharray: fromHead ? '5 4' : undefined,
          stroke: highlighted ? '#137A55' : fromHead ? '#7D93A5' : '#8FA197',
          strokeWidth: highlighted ? 2.2 : 1.6
        },
        className: fromHead ? 'edge-head-expand' : undefined,
        animated: false
      };
    });
  }, [visibleDependencies, visibleTasks, topics, edgeMenu]);

  const [nodes, setNodes, onNodesChange] = useNodesState<TaskFlowNode>(mappedNodes);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>(mappedEdges);

  useLayoutEffect(() => setNodes((current) => mergeNodes(current, mappedNodes, true)), [mappedNodes, setNodes]);
  useLayoutEffect(
    () =>
      setNodes((current) => {
        const ids = new Set(selectedTaskIds);
        return current.map((node) =>
          node.selected === ids.has(node.id) ? node : { ...node, selected: ids.has(node.id) }
        );
      }),
    [mappedNodes, selectedTaskIds, setNodes]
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
      1.05,
      0
    );
    const target =
      live.find((t) => t.id === selectedTaskId) ??
      live.find((t) => focusedTaskSet.has(t.id)) ??
      live.sort((a, b) => a.positionY - b.positionY || a.positionX - b.positionX)[0];
    if (target && scale < 0.82)
      void setCenter(target.positionX + FLOW_NODE_WIDTH / 2, target.positionY + FLOW_NODE_HEIGHT / 2, { zoom: 0.9 });
    else void fitView({ padding: 0.06, minZoom: 0.82, maxZoom: 1.05 });
  }, [ready, viewMode, canvasSize, selectedTaskId, visibleTasks, focusedTaskSet, setCenter, fitView]);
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
    mutationFn: ({
      value,
      sourceTaskId
    }: {
      value: { title: string; description: string; nodeKind?: TaskNodeKind };
      sourceTaskId: string | null;
    }) => {
      const input = { ...value, expectedRevision: graph.revision };
      return sourceTaskId
        ? api.createSuccessorTask(sourceTaskId, input).then((result) => result.task)
        : api.createTask(graph.id, input);
    },
    onSuccess: async (task) => {
      setTaskDialog(null);
      await refresh();

      select([task.id]);
    },
    onError: (cause) => setError(cause instanceof Error ? cause.message : '创建任务失败')
  });

  useEffect(() => {
    function shortcut(e: KeyboardEvent) {
      if (
        e.isComposing ||
        e.repeat ||
        e.defaultPrevented ||
        taskDialog ||
        moveDialogTaskIds ||
        copyOpen ||
        busy ||
        editing
      )
        return;
      if (e.key === 'Escape') {
        if (newOpen || eventActionsOpen) {
          setNewOpen(false);
          setEventActionsOpen(false);
          return;
        }
        if (draft) {
          if (!posting) setDraft(null);
        } else select([]);
        return;
      }
      if (
        draft ||
        viewMode !== 'canvas' ||
        graph.archivedAt ||
        !selectedTaskId ||
        selectedTask?.archivedAt ||
        e.ctrlKey ||
        e.metaKey ||
        e.shiftKey ||
        e.altKey
      )
        return;
      if (!(e.target instanceof HTMLElement) || e.target.closest('input,textarea,select,button,[contenteditable=true]'))
        return;
      if (e.key === 'Tab' || e.key === 'F2') {
        e.preventDefault();
        if (e.key === 'Tab') grow(selectedTaskId);
        else rename(selectedTaskId);
      }
    }
    window.addEventListener('keydown', shortcut);
    return () => window.removeEventListener('keydown', shortcut);
  });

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
    mutationFn: ({
      id,
      value
    }: {
      id: string;
      value: Parameters<typeof api.updateTask>[1];
    }) => api.updateTask(id, value),
    onSuccess: async (_, { id }) => {
      await Promise.all([refresh(), queryClient.invalidateQueries({ queryKey: ['task-redirect', id] })]);
    },
    onError: (cause) => {
      if (cause instanceof ApiError && cause.code === 'REVISION_CONFLICT') {
        void queryClient.invalidateQueries({ queryKey: ['event', graph.id] });
        return;
      }
      setError(cause instanceof Error ? cause.message : '更新任务失败');
    }
  });

  const transition = useMutation({
    mutationFn: ({
      id,
      status,
      confirmed = false,
      comment,
      revision
    }: {
      id: string;
      status: TaskStatus;
      confirmed?: boolean;
      comment: string;
      revision?: number;
      afterSuccess: () => void;
    }) =>
      api.transitionTask(id, {
        toStatus: status,
        confirmSoftDependencies: confirmed,
        comment,
        expectedRevision: revision
      }),
    onSuccess: async (result, variables) => {
      variables.afterSuccess();
      if (result.focusRemoved && result.suggestedNextTasks.length > 0) {
        setSuggestedNextTasks(result.suggestedNextTasks);
      }
      await refresh();
      if (selectedTaskId) await queryClient.invalidateQueries({ queryKey: ['task-history', selectedTaskId] });
    },
    onError: async (cause, variables) => {
      if (
        cause instanceof ApiError &&
        (cause.code === 'SOFT_DEPENDENCY_CONFIRMATION' || cause.details?.code === 'SOFT_DEPENDENCY_CONFIRMATION')
      ) {
        const blockingIds = Array.isArray(cause.details?.blockingTaskIds)
          ? (cause.details.blockingTaskIds as string[])
          : [];
        const blockingTasks = Array.isArray(cause.details?.tasks) ? (cause.details.tasks as Task[]) : [];
        const names =
          blockingTasks.length > 0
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
    mutationFn: ({
      target,
      content,
      kind
    }: {
      target: { taskId: string } | { eventId: string };
      content: string;
      kind: CommentKind;
      afterSuccess: () => void;
    }) => api.createComment({ ...target, content, kind }),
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
        select([]);
      }
      setSelectedTaskIds((prev) => prev.filter((id) => id !== variables.taskId));
      await refresh();
    },
    onError: (cause) => setError(cause instanceof Error ? cause.message : '任务归档操作失败')
  });

  const createDependency = useMutation({
    mutationFn: (connection: Connection) =>
      api.createDependency(graph.id, {
        sourceTaskId: connection.source!,
        targetTaskId: connection.target!,
        expectedRevision: graph.revision
      }),
    onSuccess: refresh,
    onError: (cause) => setError(cause instanceof Error ? cause.message : '添加依赖失败')
  });

  const retireDependency = useMutation({
    mutationFn: (edgeId: string) =>
      api.deleteDependency(edgeId, { retirementReason: '画布移除依赖', expectedRevision: graph.revision }),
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
    if (busy || locked.current) return;
    locked.current = true;
    setSavingLayout(true);
    setError('');
    setUndo(null);
    const key = ['event', graph.id];
    const before =
      input.intent === 'reflow' && graph.layoutMode === 'manual'
        ? graph.tasks.filter((t) => !t.archivedAt).map((t) => ({ taskId: t.id, x: t.positionX, y: t.positionY }))
        : null;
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
      if (before && !result.skipped) {
        setUndo({
          intent: 'restore',
          positions: before,
          expectedLayoutRevision: result.layoutRevision,
          epoch: result.epoch
        });
      }
      if (input.intent !== 'drag') entered.current = false;
      void queryClient.invalidateQueries({ queryKey: ['events'] });
    } catch (cause) {
      const latest = queryClient.getQueryData<EventGraph>(key) ?? graph;
      const saved = new Map(latest.tasks.map((t) => [t.id, { x: t.positionX, y: t.positionY }]));
      setNodes((current) => current.map((n) => ({ ...n, position: saved.get(n.id) ?? n.position, dragging: false })));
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

  const activeIds = graph.tasks.filter((t) => !t.archivedAt && selectedTaskIds.includes(t.id)).map((t) => t.id);
  const archivedCount = graph.tasks.filter((t) => t.archivedAt && selectedTaskIds.includes(t.id)).length;
  const writeLocked = busy || !!writes || !!editing || savingLayout || dragging || posting || !!draft;
  function checkList(ids: string[]) {
    if (busy) return;
    setSelectedTaskIds(ids);
    if (ids.length >= 2) {
      setListInspector(null);
      setDetails(false);
      if (urlId) setSearchParams({}, { replace: true });
    }
  }
  function toggleMoveId(id: string) {
    (viewMode === 'list' ? checkList : select)(
      selectedTaskIds.includes(id) ? selectedTaskIds.filter((x) => x !== id) : [...selectedTaskIds, id]
    );
  }
  function draftPosition(anchor: TaskFlowNode) {
    const x = anchor.position.x + FLOW_NODE_WIDTH + 112;
    let y = anchor.position.y;
    while (
      nodes.some(
        (n) => Math.abs(n.position.x - x) < FLOW_NODE_WIDTH + 24 && Math.abs(n.position.y - y) < FLOW_NODE_HEIGHT + 24
      )
    )
      y += FLOW_NODE_HEIGHT + 52;
    return { x, y };
  }
  const source = nodes.find((n) => n.id === draft?.source);
  const draftCenterY = FLOW_NODE_HEIGHT / 2 - 2;
  const slot = source ? draftPosition(source) : null;
  const statusInfo = getEventStatusLabel(graph);
  return (
    <div className="editor-shell">
      <div className="editor-commandbar" inert={busy}>
        <button className="icon-button" onClick={back} aria-label={returnLabel}>
          <ArrowLeft />
        </button>
        <input
          aria-label="事件标题"
          className="event-title"
          value={editing?.kind === 'event' ? editing.value : graph.title}
          disabled={!!graph.archivedAt || editing?.kind === 'task'}
          readOnly={updateEvent.isPending}
          onFocus={() => {
            if (!editing) setEditing(eventDraft());
          }}
          onClick={() => {
            if (!editing) setEditing(eventDraft());
          }}
          onChange={(e) => changeTitle(e.target.value)}
          maxLength={160}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.repeat || savingTitle.current) return;
            if (e.key === 'Escape') {
              e.stopPropagation();
              rename('');
              e.currentTarget.dataset.cancel = '1';
              e.currentTarget.blur();
            }
            if (e.key === 'Enter') e.currentTarget.blur();
          }}
          onBlur={(e) => {
            if (e.target.dataset.cancel) {
              delete e.target.dataset.cancel;
              return;
            }
            if (editing?.kind === 'event') void saveTitle();
          }}
        />
        <KindBadge kind={graph.kind} showProject />
        <span className={'status-badge ' + statusInfo.toneClass}>
          {statusInfo.label} {graph.tasks.filter((t) => !t.archivedAt && t.status === 'completed').length}/
          {graph.tasks.filter((t) => !t.archivedAt).length}
        </span>
        <div className="commandbar-group" style={{ flex: 1 }}>
          <div className="commandbar-spacer" />
          <div className="segmented compact" role="tablist" aria-label="编辑视图切换">
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === 'canvas'}
              className={viewMode === 'canvas' ? 'selected' : ''}
              onClick={() => {
                setListInspector(null);
                setViewMode('canvas');
              }}
            >
              <GitBranch />
              画布
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === 'list'}
              className={viewMode === 'list' ? 'selected' : ''}
              disabled={!!editing || !!draft}
              onClick={() => {
                setListInspector(null);
                setViewMode('list');
              }}
            >
              <List />
              列表
            </button>
          </div>
          <div className="commandbar-spacer" />
          {!graph.archivedAt && (
            <div className="command-menu-wrap">
              <button
                className="button primary"
                onClick={() => {
                  setEventActionsOpen(false);
                  setNewOpen(!newOpen);
                }}
              >
                <Plus />
                新建
                <ChevronDown />
              </button>
              {newOpen && (
                <div className="command-menu" onClick={() => setNewOpen(false)}>
                  <>
                    <button type="button" onClick={() => setTaskDialog({ sourceTaskId: null, nodeKind: 'task' })}>
                      <Plus />
                      任务
                    </button>
                    <button type="button" onClick={() => setTaskDialog({ sourceTaskId: null, nodeKind: 'head' })}>
                      <Bookmark />
                      头节点
                    </button>
                  </>
                </div>
              )}
            </div>
          )}
        </div>
        <div className="commandbar-group">
          {!graph.archivedAt && (
            <button
              className={graph.isEventFocused ? 'button active' : 'button'}
              type="button"
              disabled={toggleEventFocus.isPending}
              onClick={() => toggleEventFocus.mutate()}
            >
              {graph.isEventFocused ? (
                <>
                  <PinOff />
                  已关注事件
                </>
              ) : (
                <>
                  <Pin />
                  关注事件
                </>
              )}
            </button>
          )}
          <button
            className={details ? 'button active' : 'button'}
            aria-pressed={details}
            onClick={() => {
              select([]);
              setDetails(!details);
            }}
          >
            事件详情
          </button>
        </div>
        <div className="command-menu-wrap align-right">
          <button
            className={eventActionsOpen ? 'button active' : 'button'}
            type="button"
            onClick={() => {
              setNewOpen(false);
              setEventActionsOpen((value) => !value);
            }}
            aria-label="事件操作"
            aria-expanded={eventActionsOpen}
          >
            <MoreHorizontal />
          </button>
          {eventActionsOpen && (
            <div className="command-menu">
              {archivedTaskCount > 0 && (
                <button
                  className={showArchived ? 'button active' : 'button'}
                  type="button"
                  onClick={() => {
                    if (showArchived) {
                      const liveSelection = selectedTaskIds.filter(
                        (id) => !graph.tasks.find((t) => t.id === id)?.archivedAt
                      );
                      if (viewMode === 'list') {
                        checkList(liveSelection);
                        if (selectedTask?.archivedAt) select([]);
                      } else select(liveSelection);
                    }
                    setShowArchived(!showArchived);
                    setEventActionsOpen(false);
                  }}
                >
                  {showArchived ? (
                    <>
                      <EyeOff />
                      隐藏归档任务 ({archivedTaskCount})
                    </>
                  ) : (
                    <>
                      <Eye />
                      显示归档任务 ({archivedTaskCount})
                    </>
                  )}
                </button>
              )}
              <button
                type="button"
                disabled={exporting}
                onClick={() => {
                  void exportCanvas();
                  setEventActionsOpen(false);
                }}
              >
                <ImageDown />
                画布 PNG
              </button>
              <button
                type="button"
                onClick={() => {
                  onExportJson();
                  setEventActionsOpen(false);
                }}
              >
                <FileJson />
                事件分享包 JSON
              </button>
              <button
                type="button"
                onClick={() => {
                  setEventActionsOpen(false);
                  setCopyOpen(true);
                }}
              >
                <Copy />
                复制事件
              </button>
              {graph.archivedAt ? (
                <button
                  type="button"
                  onClick={() => {
                    setEventActionsOpen(false);
                    onRestoreEvent();
                  }}
                >
                  <ArchiveRestore />
                  恢复事件
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setEventActionsOpen(false);
                    onOpenArchiveDialog();
                  }}
                >
                  <Archive />
                  归档事件
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      <div className="editor-body">
        <div className="flow-column" inert={busy}>
          {undo && undo.epoch === graph.epoch && undo.expectedLayoutRevision === graph.layoutRevision && (
            <div className="layout-undo" role="status">
              已恢复自动排版 ·{' '}
              <button type="button" onClick={() => void applyLayout(undo)}>
                撤销
              </button>
            </div>
          )}
          {refreshError && (
            <div className="refresh-warning" role="alert">
              刷新失败，已保留当前画布与草稿。{refreshError}
            </div>
          )}
          {batchResult && !error && (
            <div className={batchResult.failed ? 'canvas-error' : 'canvas-notice'} role="status">
              <details>
                <summary>{batchResult.summary}</summary>
                {batchResult.items.map((item) => (
                  <p key={item.id}>
                    {item.title} · {item.status} {item.reason}
                  </p>
                ))}
              </details>
              {batchResult.retry && (
                <button type="button" disabled={writeLocked} onClick={() => void batch()}>
                  重试核验
                </button>
              )}
              <button type="button" aria-label="关闭结果" onClick={() => setBatchResult(null)}>
                ×
              </button>
            </div>
          )}
          {error && (
            <div className="canvas-error">
              <span>{error}</span>
              <button type="button" onClick={() => setError('')} aria-label="关闭">
                ×
              </button>
            </div>
          )}

          {viewMode === 'canvas' ? (
            <div className="flow-canvas" ref={flowCanvasRef}>
              <Actions.Provider
                value={{
                  grow,
                  rename,
                  editing,
                  change: changeTitle,
                  saving: updateTask.isPending,
                  save: () => void saveTitle()
                }}
              >
                <ReactFlow
                  nodes={nodes}
                  edges={edges}
                  nodeTypes={nodeTypes}
                  onNodesChange={(changes) => {
                    if (busy) {
                      onNodesChange(changes.filter((c) => c.type !== 'select'));
                      return;
                    }
                    onNodesChange(changes);
                    if (changes.some((c) => c.type === 'select')) {
                      const ids = new Set(selectedTaskIds);
                      for (const c of changes)
                        if (c.type === 'select') {
                          if (c.selected) ids.add(c.id);
                          else ids.delete(c.id);
                        }
                      select([...ids]);
                    }
                  }}
                  autoPanOnNodeFocus={false}
                  selectNodesOnDrag={false}
                  onSelectionStart={() => {
                    dragSelection.current = true;
                  }}
                  onSelectionEnd={() => {
                    dragSelection.current = false;
                    const id = selectedTaskIds.length === 1 ? selectedTaskIds[0] : null;
                    setSearchParams(id ? { task: id } : {}, { replace: true });
                  }}
                  selectionKeyCode="Shift"
                  multiSelectionKeyCode={['Control', 'Meta']}
                  zoomOnDoubleClick={false}
                  onDoubleClick={(e) => {
                    if (!graph.archivedAt && (e.target as Element).classList.contains('react-flow__pane'))
                      setTaskDialog({ sourceTaskId: null });
                  }}
                  onEdgeClick={(e, edge) => {
                    if (graph.archivedAt) return;
                    select([]);
                    setEdgeMenu({ id: edge.id, x: e.clientX, y: e.clientY });
                  }}

                  onEdgesChange={onEdgesChange}
                  onNodeClick={(event, node) => {
                    if (busy) return;
                    if (event.ctrlKey || event.metaKey) {
                      toggleMoveId(node.id);
                      return;
                    }
                    if (event.shiftKey) return;
                    (event.currentTarget as HTMLElement).focus();
                    select([node.id]);
                    const right = viewport.x + (node.position.x + FLOW_NODE_WIDTH) * viewport.zoom;
                    const delta = right - (canvasSize.width - 356);
                    if (canvasSize.width > 356 && delta > 0)
                      void setViewport({ ...viewport, x: viewport.x - delta - 12 }, { duration: 180 });
                  }}
                  onPaneClick={() => {
                    setNewOpen(false);
                    setEventActionsOpen(false);
                    select([]);
                    if (!posting) setDraft(null);
                  }}
                  nodeClickDistance={4}
                  nodeDragThreshold={4}
                  onNodeDragStart={() => {
                    setDragging(true);
                    dragStart.current = {
                      version: layoutVersion,
                      zoom: viewport.zoom,
                      positions: new Map(nodes.map((n) => [n.id, n.position]))
                    };
                  }}
                  onNodeDragStop={(_event, node, moved) => {
                    const start = dragStart.current;
                    setDragging(false);
                    dragStart.current = null;
                    const origin = start?.positions.get(node.id);
                    if (
                      !origin ||
                      !start ||
                      Math.hypot(node.position.x - origin.x, node.position.y - origin.y) * start.zoom <= 4
                    ) {
                      setNodes((current) => mergeNodes(current, mappedNodes));
                      return;
                    }
                    const positions = (moved.length ? moved : [node])
                      .filter((n) => n.draggable !== false)
                      .map((n) => ({ taskId: n.id, x: n.position.x, y: n.position.y }));
                    void applyLayout({ ...start.version, intent: 'drag', positions });
                  }}
                  onConnect={(connection) => createDependency.mutate(connection)}
                  onEdgesDelete={(removed) => {
                    setEdgeMenu(null);
                    removed.forEach((edge) => retireDependency.mutate(edge.id));
                  }}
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
                  nodesDraggable={!graph.archivedAt && !savingLayout && !busy}
                  nodesConnectable={!graph.archivedAt && !busy}
                  edgesFocusable={!graph.archivedAt}
                  deleteKeyCode={graph.archivedAt || busy || draft || editing ? null : ['Backspace', 'Delete']}
                  minZoom={0.001}
                  maxZoom={1.6}
                  proOptions={{ hideAttribution: true }}
                >
                  <CanvasTopics model={topics} nodes={nodes} viewport={viewport} />
                  <Background gap={22} size={1.1} color="rgba(19, 122, 85, 0.11)" />
                  <Controls showInteractive={false} showFitView={false} />
                  {draft && source && slot && (
                    <ViewportPortal>
                      <div className="draft-card nodrag nopan" style={{ left: slot.x, top: slot.y }}>
                        <svg className="draft-link" aria-hidden="true">
                          <path
                            d={
                              'M -114 ' +
                              (draftCenterY + source.position.y - slot.y) +
                              ' h 56 V ' +
                              draftCenterY +
                              ' H 0'
                            }
                          />
                        </svg>
                        <input
                          autoFocus
                          aria-label="后继任务标题"
                          maxLength={160}
                          placeholder="输入标题，回车创建"
                          readOnly={posting}
                          value={draft.title}
                          onChange={(e) =>
                            setDraft({
                              ...draft,
                              title: e.target.value,
                              key: crypto.randomUUID(),
                              revision: graph.revision
                            })
                          }
                          onKeyDown={(e) => {
                            e.stopPropagation();
                            if (e.nativeEvent.isComposing || e.repeat) return;
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              void submitDraft();
                            }
                            if (e.key === 'Escape' && !posting) setDraft(null);
                          }}
                        />
                      </div>
                    </ViewportPortal>
                  )}
                  <CanvasMiniMap
                    key={graph.id}
                    nodes={nodes}
                    edges={edges}
                    canvasWidth={canvasSize.width}
                    canvasHeight={canvasSize.height}
                  />
                </ReactFlow>
              </Actions.Provider>
              <div className="layout-tools">
                {' '}
                {viewMode === 'canvas' && !graph.archivedAt && (
                  <>
                    <div className={graph.layoutMode === 'manual' ? 'layout-status manual' : 'layout-status'}>
                      {graph.layoutMode === 'manual' ? (
                        '已固定手工位置 ·'
                      ) : (
                        <span title="结构变化自动整理；拖动卡片可固定手工位置">自动排版中</span>
                      )}
                      <button
                        type="button"
                        className="button"
                        disabled={savingLayout || busy}
                        onClick={() => void applyLayout({ ...layoutVersion, intent: 'reflow', force: true })}
                      >
                        <LayoutTemplate />
                        重新排版
                      </button>
                    </div>
                  </>
                )}
                {viewMode === 'canvas' && (
                  <button
                    className="button"
                    type="button"
                    onClick={() => void fitView({ padding: 0.25, duration: 250, maxZoom: 1.2 })}
                  >
                    <Maximize2 />
                    查看全图
                  </button>
                )}
              </div>
              {edgeMenu && (
                <button
                  className="button"
                  style={{ position: 'fixed', left: edgeMenu.x, top: edgeMenu.y, zIndex: 12 }}
                  onClick={() => {
                    retireDependency.mutate(edgeMenu.id);
                    setEdgeMenu(null);
                  }}
                >
                  断开连线
                </button>
              )}
            </div>
          ) : (
            <EventListView
              graph={graph}
              selectedTaskId={selectedTaskId}
              selectedTaskIds={selectedTaskIds}
              showArchived={showArchived}
              onSelectTask={(taskId) => select([taskId])}
              onToggleTask={toggleMoveId}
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
                      <Pin />
                      加入关注：{nextTask.title}
                    </button>
                  ))}
                </div>
              </div>
              <button type="button" className="button small" onClick={() => setSuggestedNextTasks([])}>
                <X />
                忽略
              </button>
            </div>
          )}
        </div>

        {selectedTaskIds.length >= (viewMode === 'list' ? 1 : 2) && !graph.archivedAt && (
          <fieldset className="batch-tools" disabled={writeLocked || !!batchResult?.retry}>
            已选 {selectedTaskIds.length} 项
            <button onClick={() => (viewMode === 'list' ? checkList : select)(visibleTasks.map((t) => t.id))}>
              全选
            </button>
            <button onClick={() => (viewMode === 'list' ? checkList : select)([])}>清空</button>
            {(
              [
                ['archive', '归档'],
                ['restore', '恢复'],
                ['in_progress', '开始'],
                ['paused', '暂停'],
                ['completed', '完成'],
                ['focus', '加入 Focus'],
                ['unfocus', '移出 Focus']
              ] as const
            ).map(([action, label]) => (
              <button
                key={action}
                className={action === 'archive' ? 'batch-archive' : undefined}
                disabled={action === 'restore' ? !archivedCount : !activeIds.length}
                onClick={() => void batch(action)}
              >
                {label}
              </button>
            ))}
            <button
              disabled={!activeIds.length}
              onClick={() => {
                if (!queryClient.isMutating() && !locked.current && !dragStart.current) setMoveDialogTaskIds(activeIds);
              }}
            >
              迁移
            </button>
            <select
              disabled={!activeIds.length || !graph.tasks.some((t) => !t.archivedAt && t.nodeKind === 'head')}
              aria-label="挂到头节点"
              value=""
              onChange={(e) => void batch('attach', e.target.value)}
            >
              <option value="" disabled>
                挂到头节点
              </option>
              {graph.tasks
                .filter((t) => !t.archivedAt && t.nodeKind === 'head')
                .map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.title}
                  </option>
                ))}
            </select>
          </fieldset>
        )}
        {(selectedTask || details) && (
          <aside className="inspector" inert={busy}>
            {!selectedTask && (
              <button className="icon-button drawer-close" aria-label="收起详情" onClick={() => select([])}>
                <X />
              </button>
            )}
            {selectedTask ? (
              <TaskInspector
                key={selectedTask.id}
                onClose={() => select([])}
                graph={graph}
                task={selectedTask}
                isTaskFocused={focusedTaskSet.has(selectedTask.id)}
                history={history}
                comments={comments}
                autoFocusComment={autoFocusComment}
                onUpdate={(value) => updateTask.mutateAsync({ id: selectedTask.id, value })}
                onTransition={(status, comment, afterSuccess) =>
                  transition.mutate({
                    id: selectedTask.id,
                    status,
                    comment,
                    revision: selectedTask.revision,
                    afterSuccess
                  })
                }
                onToggleTaskFocus={() =>
                  setTaskFocus.mutate({
                    taskId: selectedTask.id,
                    focused: !focusedTaskSet.has(selectedTask.id)
                  })
                }
                onCreateComment={(content, kind, afterSuccess) =>
                  createComment.mutate({
                    target: { taskId: selectedTask.id },
                    content,
                    kind,
                    afterSuccess
                  })
                }
                onDisconnect={(id) => retireDependency.mutate(id)}
                onSelectTask={(id) => select([id])}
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
                onCreateEventComment={(content, kind, afterSuccess) =>
                  createComment.mutate({
                    target: { eventId: graph.id },
                    content,
                    kind,
                    afterSuccess
                  })
                }
                onCreateRelation={(input, afterSuccess) => createRelation.mutate({ input, afterSuccess })}
                onDeleteRelation={(relationId) => deleteRelation.mutate(relationId)}
                focusPending={toggleEventFocus.isPending}
                commentPending={createComment.isPending}
                relationPending={createRelation.isPending || deleteRelation.isPending}
              />
            )}
          </aside>
        )}

        {taskDialog && (
          <TaskDialog
            successor={Boolean(taskDialog.sourceTaskId)}
            initialNodeKind={taskDialog.nodeKind ?? 'task'}
            onClose={() => setTaskDialog(null)}
            onCreate={(value) =>
              createTask.mutateAsync({ value, sourceTaskId: taskDialog.sourceTaskId }).then(() => undefined)
            }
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
              setSelectedTaskIds([]);
              if (selectedTaskId && moveDialogTaskIds.includes(selectedTaskId)) {
                select([]);
              }
              await Promise.all([
                refresh(),
                queryClient.invalidateQueries({ queryKey: ['event', targetEventId] }),
                queryClient.invalidateQueries({ queryKey: ['task-redirect'] })
              ]);
            }}
          />
        )}
        <div className="sr-only" aria-live="polite">
          {updateEvent.isPending || updateTask.isPending ? '正在保存' : '已保存'}
        </div>
      </div>
    </div>
  );
}

export function EventEditorPage() {
  const { eventId = '' } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const [returnTo] = useState<'/' | '/memory' | '/timeline'>(() => {
    const raw =
      location.state && typeof location.state === 'object' && 'returnTo' in location.state
        ? location.state.returnTo
        : null;
    if (raw === '/' || raw === '/timeline') return raw;
    return '/memory';
  });
  const returnLabel = returnTo === '/' ? '返回聚焦工作台' : returnTo === '/timeline' ? '返回演进复盘' : '返回主存全景';
  const queryClient = useQueryClient();
  const [archiveDialogOpen, setArchiveDialogOpen] = useState(false);

  const {
    data: graph,
    isLoading,
    error
  } = useQuery({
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
  if (!graph) {
    return (
      <div className="empty-state">
        <h2>无法打开事件</h2>
        <p>{error?.message}</p>
        <button className="button" onClick={() => navigate('/memory')}>
          返回主存全景
        </button>
      </div>
    );
  }

  return (
    <section className="editor-page">
      <div className={graph.archivedAt ? 'editor-workspace archived' : 'editor-workspace'}>
        {graph.archivedAt && <div className="archive-banner">该事件已归档，恢复后才能编辑。</div>}
        <ReactFlowProvider>
          <Editor
            refreshError={error?.message}
            back={() => navigate(returnTo)}
            returnLabel={returnLabel}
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
