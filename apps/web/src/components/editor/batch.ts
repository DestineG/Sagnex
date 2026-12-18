import type { EventGraph, Task, TaskStatus } from '@sagnex/contracts';
import { computeTopologicalLayers } from '@sagnex/core';
import { api, ApiError } from '../../api';

export type BatchAction = 'archive' | 'restore' | 'focus' | 'unfocus' | 'attach' | Exclude<TaskStatus, 'not_started'>;

type ItemResult = { id: string; title: string; status: '成功' | '跳过' | '失败' | '未执行' | '待核验'; reason: string };
export type BatchResult = {
  summary: string;
  failed: number;
  items: ItemResult[];
  suggestions: Task[];
  retry?: () => Promise<BatchResult>;
};
export async function runBatch(
  graph: EventGraph,
  ids: string[],
  action: BatchAction,
  head?: string
): Promise<BatchResult> {
  const selected = new Set(ids);
  const tasks = new Map(graph.tasks.map((t) => [t.id, t]));
  const sorted = ['completed', 'in_progress', 'paused'].includes(action)
    ? computeTopologicalLayers(
        graph.tasks.filter((t) => !t.archivedAt).map((t) => t.id),
        graph.dependencies
      )
        .flat()
        .filter((id) => selected.has(id))
    : ids;
  const order = [...new Set([...sorted, ...ids])];
  let revision = graph.revision;
  const suggestions = new Map<string, Task>();
  const items: ItemResult[] = order.map((id) => ({
    id,
    title: tasks.get(id)?.title ?? id,
    status: '未执行',
    reason: '队列已暂停'
  }));
  function report(retry?: BatchResult['retry']): BatchResult {
    const count = (status: ItemResult['status']) => items.filter((i) => i.status === status).length;
    const failed = count('失败');
    return {
      items: items.map((i) => ({ ...i })),
      failed,
      retry,
      suggestions: [...suggestions.values()],
      summary:
        '成功 ' +
        count('成功') +
        ' / 跳过 ' +
        count('跳过') +
        ' / 失败 ' +
        failed +
        ' / 未执行 ' +
        count('未执行') +
        (retry ? ' / 待核验 1' : '')
    };
  }
  function prepare(t: Task): string | (() => Promise<void>) {
    const id = t.id,
      expectedRevision = t.revision;
    let key = crypto.randomUUID();
    if (action === 'archive' || action === 'restore') {
      const archived = action === 'archive';
      if (Boolean(t.archivedAt) === archived) return archived ? '已归档' : '已处于活跃状态';
      const payload = { archived, expectedRevision };
      return async () => {
        await api.archiveTask(id, payload, key);
      };
    }
    if (t.archivedAt) return '任务已归档';
    if (action === 'attach') {
      if (!head || head === id) return '不能挂到自身';
      if (graph.dependencies.some((e) => !e.retiredAt && e.sourceTaskId === head && e.targetTaskId === id))
        return '依赖已存在';
      const payload = { sourceTaskId: head, targetTaskId: id, expectedRevision: revision };
      return async () => {
        await api.createDependency(graph.id, payload, key);
        revision++;
      };
    }
    if (action === 'focus' || action === 'unfocus') {
      const target = { type: 'task' as const, taskId: id };
      if (graph.focusedTaskIds.includes(id) === (action === 'focus')) return action === 'focus' ? '已关注' : '未关注';
      return async () => {
        if (action === 'focus') await api.setFocus({ target, focused: true }, key);
        else await api.removeFocus({ target }, key);
      };
    }
    if (t.headProgress?.isDerived) return '头节点状态由子任务推导';
    if (t.status === action) return '已处于目标状态';
    if (action === 'paused' && t.status !== 'in_progress') return '仅进行中的任务可暂停';
    let payload = { toStatus: action, comment: '', expectedRevision, confirmSoftDependencies: false };
    return async () => {
      let result;
      try {
        result = await api.transitionTask(id, payload, key);
      } catch (e) {
        if (
          payload.confirmSoftDependencies ||
          !(e instanceof ApiError) ||
          (e.code !== 'SOFT_DEPENDENCY_CONFIRMATION' && e.details?.code !== 'SOFT_DEPENDENCY_CONFIRMATION')
        )
          throw e;
        const blockers = e.details?.blockingTaskIds;
        const names = Array.isArray(blockers) ? blockers.map((id) => tasks.get(id)?.title).join('、') : '';
        if (!window.confirm(report().summary + '。' + t.title + ' 的前置任务尚未完成 ' + names + '，仍要继续吗？'))
          throw new ApiError('用户取消确认', 400, 'DECLINED');
        payload = { ...payload, confirmSoftDependencies: true };
        key = crypto.randomUUID();
        result = await api.transitionTask(id, payload, key);
      }
      if (result.focusRemoved) for (const next of result.suggestedNextTasks) suggestions.set(next.id, next);
      if (action === 'completed') suggestions.delete(id);
    };
  }
  // Retain the actual request closure across an ambiguous outcome. This also
  // preserves the replacement key generated after a soft-dependency prompt.
  async function execute(index: number, replay?: () => Promise<void>): Promise<BatchResult> {
    for (let i = index; i < items.length; i++) {
      const item = items[i]!,
        task = tasks.get(item.id);
      const request = i === index && replay ? replay : task ? prepare(task) : '任务不存在';
      if (typeof request === 'string') {
        item.status = '跳过';
        item.reason = request;
        continue;
      }
      try {
        await request();
        item.status = '成功';
        item.reason = '';
      } catch (e) {
        item.reason = e instanceof Error ? e.message : String(e);
        if (!(e instanceof ApiError) || e.status === 408 || e.status >= 500 || e.status === 0) {
          item.status = '待核验';
          return report(() => execute(i, request));
        }
        if (e.code === 'DECLINED' || (action === 'attach' && (e.code === 'CONFLICT' || e.code === 'CYCLE_DETECTED'))) {
          item.status = '跳过';
          continue;
        }
        item.status = '失败';
        if (e.status === 409 || e.code === 'REVISION_CONFLICT') break;
      }
    }
    return report();
  }
  return execute(0);
}
