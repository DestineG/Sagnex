import { expect, test } from '@playwright/test';
import { stat } from 'node:fs/promises';

test('renders active cards and editor across desktop and mobile', async ({ page, request }) => {
  const eventTitle = `秋季版本发布-${Date.now().toString().slice(-6)}`;
  const createdEventIds: string[] = [];
  const eventResponse = await request.post('/api/events', { data: { title: eventTitle, description: '完成发布内容、渠道和上线检查', labelIds: [] } });
  const event = await eventResponse.json();
  createdEventIds.push(event.id);
  const firstResponse = await request.post(`/api/events/${event.id}/tasks`, { data: { title: '需求确认', description: '', positionX: 60, positionY: 150 } });
  const first = await firstResponse.json();
  const secondResponse = await request.post(`/api/events/${event.id}/tasks`, { data: { title: '内容校对', description: '检查正文、链接与发布渠道中的文案', positionX: 300, positionY: 80 } });
  const second = await secondResponse.json();
  const thirdResponse = await request.post(`/api/events/${event.id}/tasks`, { data: { title: '封面确认', description: '', positionX: 300, positionY: 230 } });
  const third = await thirdResponse.json();
  const fourthResponse = await request.post(`/api/events/${event.id}/tasks`, { data: { title: '正式发布', description: '', positionX: 550, positionY: 150 } });
  const fourth = await fourthResponse.json();
  await request.post(`/api/events/${event.id}/dependencies`, { data: { sourceTaskId: first.id, targetTaskId: second.id } });
  await request.post(`/api/events/${event.id}/dependencies`, { data: { sourceTaskId: first.id, targetTaskId: third.id } });
  await request.post(`/api/events/${event.id}/dependencies`, { data: { sourceTaskId: second.id, targetTaskId: fourth.id } });
  await request.post(`/api/events/${event.id}/dependencies`, { data: { sourceTaskId: third.id, targetTaskId: fourth.id } });
  await request.post(`/api/tasks/${first.id}/transition`, { data: { toStatus: 'in_progress', confirmSoftDependencies: false } });
  await request.post(`/api/tasks/${first.id}/transition`, { data: { toStatus: 'completed', confirmSoftDependencies: false } });
  await request.post(`/api/tasks/${third.id}/transition`, { data: { toStatus: 'in_progress', confirmSoftDependencies: false } });
  await request.post(`/api/tasks/${second.id}/transition`, { data: { toStatus: 'in_progress', confirmSoftDependencies: false } });
  await request.post(`/api/tasks/${second.id}/transition`, { data: { toStatus: 'paused', confirmSoftDependencies: false } });

  const createEventWithTask = async (title: string, status: 'not_started' | 'in_progress' | 'paused') => {
    const created = await (await request.post('/api/events', { data: { title, description: '', labelIds: [] } })).json();
    createdEventIds.push(created.id);
    const task = await (await request.post(`/api/events/${created.id}/tasks`, { data: { title: `${title}-任务`, description: '', positionX: 80, positionY: 100 } })).json();
    if (status !== 'not_started') await request.post(`/api/tasks/${task.id}/transition`, { data: { toStatus: 'in_progress', confirmSoftDependencies: false } });
    if (status === 'paused') await request.post(`/api/tasks/${task.id}/transition`, { data: { toStatus: 'paused', confirmSoftDependencies: false } });
    return created;
  };
  const extraActiveTitles = [`运行事件甲-${Date.now()}`, `运行事件乙-${Date.now()}`, `暂停事件-${Date.now()}`];
  await createEventWithTask(extraActiveTitles[0]!, 'in_progress');
  await createEventWithTask(extraActiveTitles[1]!, 'in_progress');
  await createEventWithTask(extraActiveTitles[2]!, 'paused');
  // Activity and Focus are independent. Only the four cards under test are focused.
  for (const eventId of createdEventIds) {
    const response = await request.put('/api/focus', { data: { target: { type: 'event', eventId } } });
    expect(response.status()).toBe(200);
  }
  const planningTitle = `待规划事件-${Date.now()}`;
  await createEventWithTask(planningTitle, 'not_started');
  const betweenStepsTitle = `阶段间隔事件-${Date.now()}`;
  const betweenSteps = await createEventWithTask(betweenStepsTitle, 'in_progress');
  const betweenGraph = await (await request.get(`/api/events/${betweenSteps.id}`)).json();
  await request.post(`/api/tasks/${betweenGraph.tasks[0].id}/transition`, { data: { toStatus: 'completed', confirmSoftDependencies: false } });
  await request.post(`/api/events/${betweenSteps.id}/tasks`, { data: { title: '下一阶段', description: '', positionX: 300, positionY: 100 } });

  await page.setViewportSize({ width: 2560, height: 1080 });
  await page.goto('/');
  await expect(page.getByText(eventTitle)).toBeVisible();
  await expect(page.getByText(planningTitle)).toHaveCount(0);
  await expect(page.getByText(betweenStepsTitle)).toHaveCount(0);
  const activeCardBoxes = await Promise.all([eventTitle, ...extraActiveTitles].map(async (title) => page.locator('.event-card').filter({ hasText: title }).boundingBox()));
  expect(activeCardBoxes.every((box) => box !== null)).toBe(true);
  expect(new Set(activeCardBoxes.map((box) => Math.round(box!.y))).size).toBe(1);
  await expect(page.getByText(/尚未完成的事件/)).toHaveCount(0);
  const activeCard = page.locator('.event-card').filter({ hasText: eventTitle });
  await expect(activeCard.locator('.active-focus-node')).toHaveCount(1);
  await expect(activeCard.locator('.active-compact-node')).toHaveCount(2);
  await expect(activeCard.locator('.active-focus-edges path')).toHaveCount(2);
  await expect(activeCard.getByLabel('1 个进行中任务')).toBeVisible();
  await expect(activeCard.getByLabel('1 个暂停任务')).toBeVisible();
  const nextActiveButton = activeCard.getByRole('button', { name: '下一个活跃任务' });
  expect(Number(await nextActiveButton.evaluate((element) => getComputedStyle(element.parentElement!).opacity))).toBe(0);
  const focusGraphBox = await activeCard.locator('.active-focus-graph').boundingBox();
  expect(focusGraphBox).not.toBeNull();
  await page.mouse.move(focusGraphBox!.x + focusGraphBox!.width / 2, focusGraphBox!.y + 18);
  await expect.poll(async () => Number(await nextActiveButton.evaluate((element) => getComputedStyle(element.parentElement!).opacity))).toBe(1);
  await nextActiveButton.click();
  const currentFocusLayer = activeCard.locator('.active-focus-layer-current');
  expect(await currentFocusLayer.evaluate((element) => getComputedStyle(element).animationDuration)).toBe('0.28s');
  await expect(currentFocusLayer.locator('.active-focus-node')).toHaveAttribute('aria-label', '内容校对，已暂停');
  await page.waitForTimeout(110);
  await activeCard.screenshot({ path: 'test-results/active-transition.png' });
  await expect(activeCard.locator('.active-focus-layer-outgoing')).toHaveCount(0);
  await expect(activeCard.locator('.active-focus-layer-current .active-focus-edges path')).toHaveCount(2);
  await page.locator('.active-export').evaluate((element) => element.classList.add('exporting'));
  await expect(activeCard.locator('.active-focus-carousel')).toHaveCSS('display', 'none');
  await page.locator('.active-export').evaluate((element) => element.classList.remove('exporting'));
  const mainBox = await page.locator('.main-content').boundingBox();
  const actionsBox = await page.locator('.active-page-head .head-actions').boundingBox();
  expect(mainBox).not.toBeNull();
  expect(actionsBox).not.toBeNull();
  expect(Math.abs(mainBox!.x + mainBox!.width - actionsBox!.x - actionsBox!.width - 36)).toBeLessThan(2);
  await page.screenshot({ path: 'test-results/active-desktop.png', fullPage: true });
  const activeDownloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: '导出快照' }).click();
  const activeDownload = await activeDownloadPromise;
  await activeDownload.saveAs('test-results/active-export.png');
  expect((await stat('test-results/active-export.png')).size).toBeGreaterThan(5_000);
  await expect(activeCard.locator('.active-focus-layer-current .active-focus-node')).toHaveAttribute('aria-label', '内容校对，已暂停');
  await page.goto('/events');
  const eventTile = page.locator('.event-tile').filter({ hasText: eventTitle });
  await expect(eventTile.locator('.status-overview-node')).toHaveCount(4);
  await expect(eventTile.locator('.status-overview-edges path')).toHaveCount(4);
  await expect(eventTile.locator('.status-overview-graph text')).toHaveCount(0);
  await page.screenshot({ path: 'test-results/events-desktop.png', fullPage: true });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/events/${event.id}?task=${third.id}`);
  await expect(page.locator('.inspector input').first()).toHaveValue('封面确认');
  await expect(page.locator('.canvas-minimap')).toBeVisible();
  // The overlay drawer covers the minimap. Close it before pointer interaction.
  await page.getByRole('button', { name: '收起详情' }).click();
  await expect(page.locator('.inspector')).toHaveCount(0);
  await page.waitForTimeout(400);
  const minimapSvg = page.locator('.canvas-minimap-svg');
  const minimapNode = page.locator('.canvas-minimap-node').first();
  await expect(page.locator('.canvas-minimap')).toHaveCSS('width', '156px');
  await expect(page.locator('.canvas-minimap')).toHaveCSS('height', '100px');
  expect(await minimapSvg.boundingBox()).toMatchObject({ width: 154, height: 98 });
  await expect(minimapSvg).toHaveAttribute('viewBox', '0 0 156 100');
  expect((await minimapNode.boundingBox())!.width).toBeGreaterThan(10);
  const initialMinimapBox = (await minimapSvg.boundingBox())!;
  const initialFrameBox = (await page.getByTestId('minimap-viewport').boundingBox())!;
  expect(initialFrameBox.width / initialMinimapBox.width).toBeLessThan(0.65);
  expect(initialFrameBox.height / initialMinimapBox.height).toBeLessThan(0.65);
  const readMinimapViewport = async () => {
    const viewport = page.getByTestId('minimap-viewport');
    return {
      x: Number(await viewport.getAttribute('data-world-x')),
      y: Number(await viewport.getAttribute('data-world-y')),
      width: Number(await viewport.getAttribute('data-world-width')),
      height: Number(await viewport.getAttribute('data-world-height'))
    };
  };
  const viewportBeforePan = await readMinimapViewport();
  const paneBox = await page.locator('.react-flow__pane').boundingBox();
  expect(paneBox).not.toBeNull();
  await page.mouse.move(paneBox!.x + 70, paneBox!.y + paneBox!.height - 100);
  await page.mouse.down();
  await page.mouse.move(paneBox!.x + 180, paneBox!.y + paneBox!.height - 100, { steps: 5 });
  await page.mouse.up();
  await expect.poll(async () => (await readMinimapViewport()).x).not.toBe(viewportBeforePan.x);
  const viewportAfterPan = await readMinimapViewport();
  expect(viewportAfterPan.width).toBeCloseTo(viewportBeforePan.width, 5);
  expect(viewportAfterPan.height).toBeCloseTo(viewportBeforePan.height, 5);
  const frameAfterPan = (await page.getByTestId('minimap-viewport').boundingBox())!;
  expect(frameAfterPan.width).toBeCloseTo(initialFrameBox.width, 1);
  expect(frameAfterPan.height).toBeCloseTo(initialFrameBox.height, 1);

  const dragDistance = 24;
  await page.mouse.move(frameAfterPan.x + frameAfterPan.width / 2, frameAfterPan.y + frameAfterPan.height / 2);
  await page.mouse.down();
  await page.mouse.move(frameAfterPan.x + frameAfterPan.width / 2 + dragDistance, frameAfterPan.y + frameAfterPan.height / 2, { steps: 4 });
  await page.mouse.up();
  await expect.poll(async () => (await page.getByTestId('minimap-viewport').boundingBox())!.x).toBeGreaterThan(frameAfterPan.x + 15);
  const frameAfterDrag = (await page.getByTestId('minimap-viewport').boundingBox())!;
  expect(frameAfterDrag.x - frameAfterPan.x).toBeCloseTo(dragDistance, 0);
  expect(frameAfterDrag.width).toBeCloseTo(frameAfterPan.width, 1);
  await page.screenshot({ path: 'test-results/editor-desktop.png', fullPage: true });
  const canvasDownloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: '事件操作', exact: true }).click();
  await page.getByRole('button', { name: '画布 PNG' }).click();
  const canvasDownload = await canvasDownloadPromise;
  await canvasDownload.saveAs('test-results/event-canvas-export.png');
  expect((await stat('test-results/event-canvas-export.png')).size).toBeGreaterThan(5_000);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  const mobileActiveCard = page.locator('.event-card').filter({ hasText: eventTitle });
  expect(Number(await mobileActiveCard.getByRole('button', { name: '下一个活跃任务' }).evaluate((element) => getComputedStyle(element.parentElement!).opacity))).toBeGreaterThan(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  await page.screenshot({ path: 'test-results/active-mobile.png', fullPage: true });
  await page.goto('/events');
  await expect(page.locator('.event-tile').filter({ hasText: eventTitle }).locator('.status-overview-node')).toHaveCount(4);
  await page.screenshot({ path: 'test-results/events-mobile.png', fullPage: true });
  await page.goto(`/events/${event.id}?task=${third.id}`);
  await expect(page.locator('.canvas-minimap')).not.toBeVisible();
  await page.screenshot({ path: 'test-results/editor-mobile.png', fullPage: true });

  for (const eventId of createdEventIds) {
    await request.post(`/api/events/${eventId}/archive`);
    await request.delete(`/api/events/${eventId}`);
  }
});
