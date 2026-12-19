import { test, expect } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { executeCommand } from '../packages/cli/dist/commands.js';
import { parseArgv } from '../packages/cli/dist/args.js';
import { join } from 'node:path';
import { FetchTransport, SagnexClient } from '../packages/sdk/dist/index.js';
import { executeTool } from '../packages/mcp/dist/tools.js';
import { addCalendarDays } from '../packages/core/dist/index.js';

test.use({ timezoneId: 'America/Los_Angeles', deviceScaleFactor: 1 });
test('S05 due strip, deep link, PNG, date editing and MCP conflict', async ({ page, browser, baseURL }) => {
  test.setTimeout(90000);
  const client = new SagnexClient(new FetchTransport(baseURL));
  const dir = process.env.DUE_SCREENSHOTS;
  const day = (await client.getWorkspace()).upcomingDue!.asOfDate;
  const date = (n: number) => addCalendarDays(day, n);
  const resize = (width: number, height: number) => page.setViewportSize({ width, height });
  async function capture(id: string) {
    await page.evaluate(() => document.fonts.ready);
    await page.waitForLoadState('networkidle');
    const { width, height } = page.viewportSize()!;
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    if (!dir) return;
    const prefix = join(dir, id + '-' + width + 'x' + height);
    await page.screenshot({ path: prefix + '.png', animations: 'disabled' });
    if (id === 'V03' || await page.evaluate(() => document.documentElement.scrollHeight > innerHeight))
      await page.screenshot({ path: prefix + '-fullPage.png', fullPage: true, animations: 'disabled' });
  }
  if (dir) {
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'fixture.json'), JSON.stringify({ day, chromium: browser.version() }));
  }
  const project = await client.createEvent({ title: '春季田野调查' });
  const other = await client.createEvent({ title: '研究与复查' });
  const target = { type: 'event' as const, eventId: project.id };
  const rows = page.locator('.due-row');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  try {
    const focusTask = await client.createTask(project.id, { title: '核对样地坐标与路线' });
    await client.createTask(project.id, { title: '整理访谈提纲' });
    await client.setFocus({ target });
    await resize(1440, 900);
    await page.goto('/');
    await expect(page.locator('.active-export')).toBeVisible();
    await expect(page.locator('.due-strip')).toHaveCount(0);
    await capture('V01');
    const long = '核对国自然申请书中的年度研究计划、关键技术路线和合作单位预算说明并提交复核';
    const t = await client.createTask(other.id, { title: long, dueDate: day });
    const prerequisite = await client.createTask(other.id, { title: '补齐预算附件' });
    await client.transitionTask(t.id, { toStatus: 'in_progress' });
    await client.transitionTask(t.id, { toStatus: 'paused' });
    await client.transitionTask(prerequisite.id, { toStatus: 'in_progress' });
    await client.createDependency(other.id, { sourceTaskId: prerequisite.id, targetTaskId: t.id });
    await client.updateTask(focusTask.id, { dueDate: date(-1) });
    const titles = ['提交复查材料','校对物种名录','预约实验室','汇总样本编号','复核仪器清单','确认车辆安排','提交阶段小结',
      '整理调查许可','联系采样点','检查备用电源','核对耗材','发送行程确认','补录历史样本','复盘秋季调查','整理存档'];
    for (const [index, delta] of [1,2,3,4,5,6,7,8,9,10,11,13,-4,-5,-6].entries())
      await client.createTask(other.id, { title: titles[index]!, dueDate: date(delta) });
    const workspace = await client.getWorkspace();
    const cli = async (...args: string[]) => JSON.parse((await executeCommand(client, parseArgv(args))).text);
    expect(await cli('focus', 'list')).toEqual(workspace);
    expect(await cli('task', 'comments', t.id)).toEqual([]);
    expect((await cli('show', other.id)).tasks).toContainEqual(expect.objectContaining({ id: t.id, dueDate: day }));
    for (const mode of ['focus', 'all']) {
      const brief = await cli('brief', ...(mode === 'all' ? ['--all'] : []));
      expect(brief.workspace).toEqual(workspace);
      expect((await executeTool(client, 'sagnex_brief', { mode })).structuredContent).toEqual(brief);
    }
    await page.reload();
    await expect(rows).toHaveCount(3);
    await expect(rows.first()).toHaveAccessibleName(/今天.*核对国自然.*暂停.*前置未完成 ×1/);
    await expect(page.locator('.governance-strip')).toBeVisible();
    await expect(page.locator('.active-export .due-strip')).toHaveCount(0);
    await capture('V02');
    const toggle = page.locator('.due-strip [aria-expanded]');
    await toggle.focus();
    await page.keyboard.press('Enter');
    await expect(rows).toHaveCount(15);
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await expect(page.locator('.due-strip')).toContainText('另有 2 项未列，其中 2 项逾期');
    await capture('V03');
    await toggle.press('Space');
    await expect(rows).toHaveCount(3);
    const download = page.waitForEvent('download');
    await button('导出快照').click();
    const png = await download;
    expect(await png.failure()).toBeNull();
    if (dir) await png.saveAs(join(dir, 'V04-export-1440x900.png'));
    await resize(390, 844);
    await capture('V07a');
    await toggle.click();
    await capture('V07b');
    await toggle.click();
    await resize(320, 740);
    await capture('V09');
    await client.removeFocus({ target });
    await resize(1280, 800);
    await page.reload();
    await expect(page.getByText('当前工作集为空')).toBeVisible();
    await expect(rows).toHaveCount(3);
    await capture('V04');
    await resize(1440, 900);
    await rows.first().press('Enter');
    await expect(page).toHaveURL(new RegExp(other.id + '.*' + t.id));
    await expect(page.locator('.inspector').getByLabel('标题', { exact: true })).toHaveValue(long);
    const edit = page.getByRole('button', { name: /截止 .*编辑/ });
    const current = async () => (await client.getTask(t.id)).task.dueDate;
    await button('清除').click();
    await expect.poll(current).toBeNull();
    await page.reload();
    await expect(button('+ 设置日期')).toBeVisible();
    await capture('V05a');
    await button('+ 设置日期').click();
    await capture('V05b');
    await button('3 天后').click();
    await expect.poll(current).toBe(date(3));
    await expect(edit).toBeVisible();
    await capture('V05c');
    await edit.click();
    await resize(390, 844);
    await page.getByLabel('截止日期').focus();
    await capture('V08');
    await page.getByLabel('截止日期').fill(date(5));
    await expect.poll(current).toBe(date(5));
    await page.reload();
    await expect(edit).toContainText(date(5));
    await resize(1280, 800);
    const external = await executeTool(client, 'sagnex_mutate_task', {
      mutation: { action: 'update', taskId: t.id, input: { dueDate: date(6) } },
      idempotencyKey: 'external-' + t.id
    });
    expect(external).not.toHaveProperty('isError');
    await button('清除').click();
    await expect(page.locator('.conflict-banner')).toBeVisible();
    expect(await current()).toBe(date(6));
    const conflict = page.locator('.conflict-banner');
    await expect(conflict).toContainText('服务端 ' + date(6));
    await conflict.scrollIntoViewIfNeeded();
    await expect(conflict).toBeInViewport({ ratio: 1 });
    await capture('V06a');
    await button('放弃本地修改').click();
    await expect(edit).toContainText(date(6));
    await button('返回聚焦工作台').click();
    await expect(page).toHaveURL('/');
    const head = await client.createTask(other.id, { title: '下阶段工作', nodeKind: 'head' });
    await page.goto('/events/' + other.id + '?task=' + head.id);
    await expect(page.getByText('头节点信息')).toBeVisible();
    await expect(page.locator('.due-field')).toHaveCount(0);
    await capture('V06b');
  } finally {
    await client.archiveEvent(project.id);
    await client.archiveEvent(other.id);
    await client.close();
  }
});

test('S05 serializes a clear while the title PATCH is pending', async ({ page, baseURL }) => {
  const client = new SagnexClient(new FetchTransport(baseURL));
  const event = await client.createEvent({ title: '并发保存测试' });
  const task = await client.createTask(event.id, { title: '初稿', dueDate: '2028-01-31' });
  const writes: unknown[] = [];
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  try {
    await page.route('**/api/tasks/' + task.id, async route => {
      if (route.request().method() === 'PATCH') {
        writes.push(route.request().postDataJSON());
        if (writes.length === 1) await pending;
      }
      await route.continue();
    });
    await page.goto('/events/' + event.id + '?task=' + task.id);
    const title = page.locator('.inspector').getByLabel('标题', { exact: true });
    await title.fill('校对定稿');
    await expect.poll(() => writes.length).toBe(1);
    await page.getByRole('button', { name: '清除', exact: true }).click();
    await expect(page.getByText('+ 设置日期')).toBeVisible();
    expect(writes).toEqual([{ title: '校对定稿', expectedRevision: task.revision }]);
    release();
    await expect.poll(async () => (await client.getTask(task.id)).task.dueDate).toBeNull();
    expect(writes).toEqual([{ title: '校对定稿', expectedRevision: task.revision },
      { dueDate: null, expectedRevision: task.revision + 1 }]);
    await page.reload();
    await expect(title).toHaveValue('校对定稿');
    await expect(page.getByText('+ 设置日期')).toBeVisible();
    await expect(page.locator('.conflict-banner')).toHaveCount(0);
  } finally {
    release();
    await client.archiveEvent(event.id);
    await client.close();
  }
});
