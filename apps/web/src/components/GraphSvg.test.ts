import type { Dependency, Task } from '@sagnex/contracts';
import { createElement, Fragment } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { GraphSvg, truncateSvgText } from './GraphSvg';

describe('truncateSvgText', () => {
  it('accounts for the rendered width of mixed text', () => {
    const value = 'English四级考试VocabularyReview';
    const result = truncateSvgText(value, 120, 15);
    expect(result).toMatch(/…$/);
    expect(result.length).toBeLessThan(value.length);
  });

  it('keeps short titles unchanged', () => {
    expect(truncateSvgText('英语四级', 170, 15)).toBe('英语四级');
  });
});

describe('GraphSvg static export', () => {
  const now = '2026-01-01T00:00:00.000Z';
  const tasks: Task[] = (['not_started', 'in_progress', 'paused', 'completed'] as const).map((status, index) => ({
    id: String(index), eventId: 'event', title: '任务' + index, description: '进展', status, revision: 1,
    positionX: index * 348, positionY: 0, createdAt: now, updatedAt: now, statusChangedAt: now, archivedAt: null
  }));
  const edge: Dependency = {
    id: 'dep', sourceTaskId: '0', targetTaskId: '1', createdAt: now, retiredAt: null, retirementReason: null
  };
  const graph = () => createElement(GraphSvg, { tasks: [
    { ...tasks[0]!, nodeKind: 'head', headProgress: null }, ...tasks.slice(1)
  ], dependencies: [edge] });

  it('exports self-contained status cards, clipped text and curved arrows', () => {
    const markup = renderToStaticMarkup(graph());
    const svg = new DOMParser().parseFromString(markup, 'image/svg+xml');
    expect(markup).not.toContain('var(');
    expect(svg.querySelector('svg > rect')?.getAttribute('fill')).toBe('#F4F7F5');
    expect(svg.querySelector('pattern circle')?.getAttribute('fill')).toBe('#CFE0D7');
    expect(svg.querySelectorAll('rect[width="236"][height="96"]')).toHaveLength(4);
    expect(svg.querySelectorAll('text[clip-path]')).toHaveLength(8);
    expect(svg.querySelectorAll('rect[height="3.5"]')).toHaveLength(1);
    expect(svg.querySelector('rect[height="3.5"]')?.getAttribute('fill')).toBe('#5B7387');
    const rails = svg.querySelectorAll('rect[width="3"][height="80"][pointer-events="none"]');
    expect([...rails].map((rail) => rail.getAttribute('fill'))).toEqual(['#137A55', '#C2721B', '#28748F']);
    expect([...svg.querySelectorAll('rect[rx="11"]')].map((chip) => chip.getAttribute('fill')))
      .toEqual(['#F1F5F3', '#E5F5ED', '#FEF2DE', '#E6F4F7']);
    expect(svg.querySelector('.graph-edges path')?.getAttribute('d')).toMatch(/C/);
    expect(svg.querySelector('.graph-edges path')?.getAttribute('stroke')).toBe('#7D9186');
    expect(svg.querySelector('marker path')?.getAttribute('fill')).toBe('#7D9186');
  });

  it('scopes every grid, gradient, clip and arrow reference to its own graph', () => {
    const root = document.createElement('div');
    root.innerHTML = renderToStaticMarkup(createElement(Fragment, null, graph(), graph()));
    const ids = [...root.querySelectorAll('defs [id]')].map((el) => el.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const svg of root.querySelectorAll('svg')) {
      const local = [...svg.querySelectorAll('defs [id]')].map((el) => el.id);
      for (const [, id] of svg.innerHTML.matchAll(/url\(#([^)]+)\)/g)) expect(local).toContain(id);
    }
  });
});
