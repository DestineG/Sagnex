import { expect, test } from '@playwright/test';
import { stat } from 'node:fs/promises';

test('creates a deep event copy from the event actions menu', async ({ page, request }) => {
  const suffix = Date.now().toString().slice(-6);
  const sourceTitle = `复制来源-${suffix}`;
  const copiedTitle = `拆分副本-${suffix}`;
  const created = await request.post('/api/events', {
    data: { title: sourceTitle, description: '复制简介', labelIds: [] }
  });
  const source = await created.json();
  const taskResponse = await request.post(`/api/events/${source.id}/tasks`, {
    data: { title: '保留进度', description: '', positionX: 40, positionY: 80 }
  });
  const task = await taskResponse.json();
  await request.post(`/api/tasks/${task.id}/transition`, {
    data: { toStatus: 'in_progress', confirmSoftDependencies: false, comment: '深拷贝状态备注' }
  });
  await request.post(`/api/tasks/${task.id}/comments`, { data: { content: '深拷贝任务评论' } });

  await page.goto(`/events/${source.id}`);
  await page.getByRole('button', { name: '事件操作' }).click();
  await page.getByRole('button', { name: '复制事件' }).click();
  await page.getByLabel('副本标题').fill(copiedTitle);
  await page.getByRole('radio', { name: /深拷贝/ }).check();
  const copyResponse = page.waitForResponse(
    (response) => response.url().endsWith(`/api/events/${source.id}/copy`) && response.request().method() === 'POST'
  );
  await page.getByRole('button', { name: '创建副本' }).click();
  const copiedFromResponse = await (await copyResponse).json();
  const copiedId = copiedFromResponse.id as string;
  expect(copiedId).not.toBe(source.id);
  await expect(page).toHaveURL(new RegExp(`/events/${copiedId}$`));
  const copied = await (await request.get(`/api/events/${copiedId}`)).json();
  expect(copied).toMatchObject({ title: copiedTitle, description: '复制简介', archivedAt: null });
  expect(copied.tasks).toHaveLength(1);
  expect(copied.tasks[0]).toMatchObject({
    title: '保留进度',
    status: 'in_progress',
    positionX: task.positionX,
    positionY: task.positionY
  });
  expect(await (await request.get(`/api/tasks/${copied.tasks[0].id}/history`)).json()).toEqual([
    expect.objectContaining({ comment: '深拷贝状态备注' })
  ]);
  expect(await (await request.get(`/api/tasks/${copied.tasks[0].id}/comments`)).json()).toEqual([
    expect.objectContaining({ content: '深拷贝任务评论' })
  ]);
});

test('confirms soft archive and retains tasks on cancellation or failure', async ({ page, request }) => {
  const suffix = Date.now().toString().slice(-6);
  const created = await request.post('/api/events', {
    data: { title: `删除流程-${suffix}`, description: '', labelIds: [] }
  });
  const event = await created.json();
  const first = await (
    await request.post(`/api/events/${event.id}/tasks`, {
      data: { title: '键盘删除任务', description: '', positionX: 40, positionY: 80 }
    })
  ).json();
  const remaining = await (
    await request.post(`/api/events/${event.id}/tasks`, {
      data: { title: '保留任务', description: '', positionX: 1800, positionY: 900 }
    })
  ).json();
  await request.post(`/api/events/${event.id}/dependencies`, {
    data: { sourceTaskId: first.id, targetTaskId: remaining.id }
  });

  await page.goto(`/events/${event.id}?task=${first.id}`);
  await expect(page.locator('.inspector input').first()).toHaveValue('键盘删除任务');
  let cancelledDialogMessage = '';
  page.once('dialog', async (dialog) => {
    cancelledDialogMessage = dialog.message();
    await dialog.dismiss();
  });
  await page.keyboard.press('Delete');
  await expect.poll(() => cancelledDialogMessage).toContain('软归档任务');
  await expect(page.locator('.task-node').filter({ hasText: '键盘删除任务' })).toHaveCount(1);
  const graphAfterCancel = await (await request.get(`/api/events/${event.id}`)).json();
  expect(graphAfterCancel.tasks).toHaveLength(2);
  expect(graphAfterCancel.dependencies).toHaveLength(1);

  const archiveResponse = page.waitForResponse(
    (r) => r.url().endsWith('/api/tasks/' + first.id + '/archive') && r.request().method() === 'POST'
  );
  page.once('dialog', (confirmation) => confirmation.accept());
  await page.keyboard.press('Delete');
  expect((await archiveResponse).status()).toBe(200);
  await expect(page.locator('.task-node').filter({ hasText: '键盘删除任务' })).toHaveCount(0);
  await expect(page.locator('.task-node').filter({ hasText: '保留任务' })).toBeVisible();
  const after = await (await request.get('/api/events/' + event.id)).json();
  expect(after.tasks).toContainEqual(expect.objectContaining({ id: first.id, archivedAt: expect.any(String) }));
  expect(after.dependencies).toContainEqual(
    expect.objectContaining({ sourceTaskId: first.id, targetTaskId: remaining.id, retiredAt: expect.any(String) })
  );
  expect((await request.get('/api/tasks/' + first.id + '/history')).status()).toBe(200);

  const failing = await (
    await request.post(`/api/events/${event.id}/tasks`, {
      data: { title: '失败回滚任务', description: '', positionX: 2600, positionY: 1400 }
    })
  ).json();
  await page.goto(`/events/${event.id}?task=${failing.id}`);
  await expect(page.locator('.inspector input').first()).toHaveValue('失败回滚任务');
  await page.route('**/api/tasks/' + failing.id + '/archive', (route) =>
    route.fulfill({ status: 500, json: { message: '模拟归档失败' } })
  );
  await page.getByLabel('更多任务操作').click();
  page.once('dialog', (confirmation) => confirmation.accept());
  await page.getByRole('button', { name: '软归档任务' }).click();
  await expect(page.locator('.canvas-error')).toContainText('模拟归档失败');
  await expect(page.locator('.task-node').filter({ hasText: '失败回滚任务' })).toBeVisible();
  await expect(page.locator('.inspector input').first()).toHaveValue('失败回滚任务');
});

test('completes the local event workflow', async ({ page, request }) => {
  const suffix = Date.now().toString().slice(-6);
  const labelName = `测试-${suffix}`;
  const eventTitle = `发布计划-${suffix}`;

  await page.goto('/labels');
  await page.getByRole('button', { name: '新建标签' }).first().click();
  await page.getByLabel('名称').fill(labelName);
  await page.getByRole('tab', { name: 'SVG 图标' }).click();
  await page.getByRole('button', { name: '自定义 SVG' }).click();
  await page
    .getByLabel('SVG 标签')
    .fill(
      '<!-- tags: [test] --><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M3 3h18v18H3z" /></svg>'
    );
  await page.getByLabel('自定义颜色').fill('#4b62a8');
  await expect(page.locator('.preview-tag')).toContainText(labelName);
  await expect(page.locator('.preview-tag svg')).toHaveAttribute('fill', 'currentColor');
  await page.getByRole('button', { name: '保存' }).click();
  await expect(page.getByText(labelName)).toBeVisible();
  await expect(page.locator('.label-row').filter({ hasText: labelName }).locator('.label-name > i')).toHaveCount(0);

  await page.getByRole('link', { name: '主存全景' }).click();
  await page.getByRole('button', { name: '新建事件' }).first().click();
  await page.getByLabel('标题').fill(eventTitle);
  await page.getByLabel('简介').fill('验证并行依赖和状态历史');
  await page.getByRole('button', { name: '选择标签' }).click();
  await page.getByRole('option', { name: labelName }).click();
  await page.getByRole('button', { name: '创建并规划' }).click();
  await expect(page).toHaveURL(/\/events\/[0-9a-f-]+$/);
  const eventId = page.url().split('/events/')[1]!;
  const eventListRefresh = page.waitForResponse(
    (response) =>
      response.url().includes('/api/events?') &&
      new URL(response.url()).searchParams.get('preview') === 'true' &&
      response.request().method() === 'GET'
  );
  await page.getByRole('button', { name: '返回主存全景' }).click();
  await eventListRefresh;
  await expect(page).toHaveURL(/\/memory$/);
  await page.locator('.event-tile').filter({ hasText: eventTitle }).click();

  await page.getByRole('button', { name: '新建', exact: true }).click();
  await page.getByRole('button', { name: '任务', exact: true }).click();
  await page.getByPlaceholder('任务名称').fill('前置任务');
  await page.getByRole('button', { name: '添加任务' }).click();
  await expect(page.locator('.inspector input').first()).toHaveValue('前置任务');

  const sourceNode = page.locator('.task-node').filter({ hasText: '前置任务' });
  await sourceNode.click();
  await page.keyboard.press('Tab');
  const draft = page.getByLabel('后继任务标题');
  await expect(draft).toBeFocused();
  await draft.fill('后续任务');
  const successorResponse = page.waitForResponse(
    (response) => response.url().endsWith('/successors') && response.request().method() === 'POST'
  );
  await draft.press('Enter');
  expect((await successorResponse).status()).toBe(201);
  await expect(page.locator('.inspector input').first()).toHaveValue('后续任务');

  const inspectorTitle = page.locator('.inspector input').first();
  await inspectorTitle.focus();
  await page.keyboard.press('Tab');
  await expect(draft).toHaveCount(0);
  await expect(page.locator('.inspector textarea').first()).toBeFocused();

  const graphResponse = await request.get(`/api/events/${eventId}`);
  const graph = await graphResponse.json();
  const source = graph.tasks.find((task: { title: string }) => task.title === '前置任务');
  const target = graph.tasks.find((task: { title: string }) => task.title === '后续任务');
  expect(graph.dependencies).toEqual(
    expect.arrayContaining([expect.objectContaining({ sourceTaskId: source.id, targetTaskId: target.id })])
  );

  page.once('dialog', (dialog) => dialog.accept());
  await page.getByLabel('本次状态备注（可选）').fill('开始处理后续任务');
  await page.getByRole('button', { name: '开始', exact: true }).click();
  await page.locator('.inspector summary').filter({ hasText: '状态历史' }).click();
  await expect(page.getByText('未开始 → 进行中')).toBeVisible();
  await expect(page.getByText('开始处理后续任务')).toBeVisible();
  await page.getByLabel('任务评论').fill('这是一条独立评论');
  await page.getByRole('button', { name: '提交评论' }).click();
  await expect(page.locator('.inspector .comment-list')).toContainText('这是一条独立评论');
  const comments = await (await request.get('/api/tasks/' + target.id + '/comments')).json();
  expect(comments).toContainEqual(expect.objectContaining({ content: '这是一条独立评论' }));
  await expect(page.locator('.canvas-minimap')).toBeVisible();

  await page.getByRole('button', { name: '新建', exact: true }).click();
  await page.getByRole('button', { name: '任务', exact: true }).click();
  await page.getByPlaceholder('任务名称').fill('待删除任务');
  await page.getByRole('button', { name: '添加任务' }).click();
  await expect(page.locator('.inspector input').first()).toHaveValue('待删除任务');
  const disposableGraph = await (await request.get(`/api/events/${eventId}`)).json();
  const disposable = disposableGraph.tasks.find((task: { title: string }) => task.title === '待删除任务');
  await page.getByRole('button', { name: '开始', exact: true }).click();
  await page.locator('.inspector summary').filter({ hasText: '状态历史' }).click();
  await expect(page.getByText('未开始 → 进行中')).toBeVisible();
  page.once('dialog', (dialog) => dialog.accept());
  const archivedTask = page.waitForResponse(
    (r) => r.url().endsWith('/api/tasks/' + disposable.id + '/archive') && r.request().method() === 'POST'
  );
  await page.getByLabel('更多任务操作').click();
  await page.getByRole('button', { name: '软归档任务' }).click();
  expect((await archivedTask).status()).toBe(200);
  await expect(page.locator('.task-node').filter({ hasText: '待删除任务' })).toHaveCount(0);
  const history = await request.get('/api/tasks/' + disposable.id + '/history');
  expect(history.status()).toBe(200);
  expect(await history.json()).toContainEqual(expect.objectContaining({ toStatus: 'in_progress' }));

  const canvasDownloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: '事件操作' }).click();
  await page.getByRole('button', { name: '画布 PNG' }).click();
  const canvasDownload = await canvasDownloadPromise;
  const canvasDownloadPath = await canvasDownload.path();
  expect(canvasDownloadPath).not.toBeNull();
  expect((await stat(canvasDownloadPath!)).size).toBeGreaterThan(1000);

  const focus = page.getByRole('button', { name: '关注事件', exact: true });
  if (await focus.isVisible()) await focus.click();
  await expect(page.getByRole('button', { name: '已关注事件' })).toBeVisible();
  await page.getByRole('link', { name: '聚焦工作台' }).click();
  await expect(page.getByText(eventTitle)).toBeVisible();
  const activeCard = page.getByRole('article').filter({ hasText: eventTitle });
  await expect(activeCard.locator('.event-tag-row .label-tag-icon')).toBeVisible();
  await expect(activeCard.locator('.label-tag > i')).toHaveCount(0);
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: '导出快照' }).click();
  const download = await downloadPromise;
  const downloadPath = await download.path();
  expect(downloadPath).not.toBeNull();
  expect((await stat(downloadPath!)).size).toBeGreaterThan(1000);

  await activeCard.getByRole('button', { name: '后续任务，进行中' }).click();
  await expect(page).toHaveURL(new RegExp(`task=${target.id}`));
  await expect(page.locator('.inspector input').first()).toHaveValue('后续任务');
  const activeListRefresh = page.waitForResponse(
    (response) => response.url().includes('/api/focus') && response.request().method() === 'GET'
  );
  await page.goBack();
  await activeListRefresh;
  await expect(page).toHaveURL(/\/$/);
  await activeCard.getByRole('button', { name: '后续任务，进行中' }).click();
  const archiveResponse = page.waitForResponse((response) => response.url().endsWith(`/api/events/${eventId}/archive`));
  await page.getByRole('button', { name: '事件操作' }).click();
  await page.getByRole('button', { name: '归档事件' }).click();
  await page.getByRole('button', { name: '确认归档' }).click();
  const archived = await archiveResponse;
  expect(archived.status(), await archived.text()).toBe(200);
  await expect(page.getByText('该事件已归档，恢复后才能编辑。')).toBeVisible();

  await page.getByRole('link', { name: '主存全景' }).click();
  await page.getByRole('tab', { name: '历史归档' }).click();
  const tile = page.locator('.event-tile').filter({ hasText: eventTitle });
  await tile.getByRole('button', { name: '事件操作' }).click();
  await tile.getByRole('button', { name: '永久删除' }).click();
  await page.getByRole('button', { name: '永久删除', exact: true }).last().click();
  await expect(tile).toHaveCount(0);

  await page.goto('/labels');
  const labelRow = page.locator('.label-row').filter({ hasText: labelName });
  await labelRow.getByRole('button', { name: `编辑${labelName}` }).click();
  await page.getByRole('tab', { name: 'Emoji' }).click();
  await page.getByRole('button', { name: '选择 Emoji 学习' }).click();
  await expect(page.locator('.preview-tag')).toContainText(labelName);
  await page.getByRole('button', { name: '保存' }).click();
  await labelRow.getByRole('button', { name: `删除${labelName}` }).click();
  await page.getByRole('button', { name: '删除标签', exact: true }).click();
  await expect(labelRow).toHaveCount(0);
});

test('opens the overlay and creates an inline successor without hiding measured nodes', async ({ page, request }) => {
  const created = await request.post('/api/events', { data: { title: '原地后继回归', description: '', labelIds: [] } });
  expect(created.ok()).toBeTruthy();
  const event = await created.json();
  await page.goto('/events/' + event.id);
  await page.getByRole('button', { name: '新建', exact: true }).click();
  await page.getByRole('button', { name: '头节点', exact: true }).click();
  await page.getByPlaceholder('专题或阶段名称').fill('起点');
  await page.getByRole('button', { name: '添加头节点' }).click();
  await expect(page.locator('.inspector input').first()).toHaveValue('起点');
  await page.keyboard.press('Escape');
  await expect(page.locator('.inspector')).toHaveCount(0);
  const card = page.locator('.task-node.is-head-node').filter({ hasText: '起点' });
  await card.click();
  await expect(page.locator('.inspector')).toBeVisible();
  await page.keyboard.press('Tab');
  const draft = page.getByLabel('后继任务标题');
  await expect(draft).toBeFocused();
  await draft.fill('第二步');
  await draft.press('Enter');
  await expect(page.locator('.inspector input').first()).toHaveValue('第二步');
  const child = page.locator('.task-node:not(.is-head-node)').filter({ hasText: '第二步' });
  const path = page.locator('svg .react-flow__edge path.react-flow__edge-path');
  for (const node of [card, child, null, card, child, null]) {
    if (node) {
      await node.click();
      await expect(page.locator('.inspector input').first()).toHaveValue(node === card ? '起点' : '第二步');
    } else {
      await page.locator('.react-flow__pane').click({ position: { x: 30, y: 30 } });
      await expect(page.locator('.inspector')).toHaveCount(0);
    }
    await expect(card).toBeVisible();
    await expect(child).toBeVisible();
    await expect(path).toHaveCount(1);
    await expect(path).toHaveAttribute('d', /^M/);
    await expect.poll(() => path.evaluate((p) => (p as SVGPathElement).getTotalLength())).toBeGreaterThan(0);
  }
});
