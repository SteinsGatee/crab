/**
 * 验收驱动：通过本机 Crab 服务的 HTTP API 跑完整链路，把每个任务的完整记录（任务快照 + 执行事件）落盘到 records/。
 * 用法：node examples/acceptance/run.mjs [起始步骤]
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const { url, token } = JSON.parse(readFileSync(join(process.env.CRAB_HOME ?? join(homedir(), '.crab'), 'server.json'), 'utf8'));
const out = join(here, process.env.RECORDS ?? 'records');
mkdirSync(out, { recursive: true });
const H = { 'x-crab-token': token, 'content-type': 'application/json' };
const api = async (path, body, method) => {
  const r = await fetch(url + path, { method: method ?? (body ? 'POST' : 'GET'), headers: H, ...(body ? { body: JSON.stringify(body) } : {}) });
  const j = await r.json();
  if (!r.ok) throw new Error(`${path} ${r.status} ${JSON.stringify(j)}`);
  return j;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toLocaleTimeString('zh-CN'), ...a);
const file = (name) => ({ name, base64: readFileSync(join(here, name)).toString('base64') });

async function wait(id, until = (t) => ['done', 'failed', 'stopped'].includes(t.status)) {
  for (;;) {
    const { task } = await api(`/api/tasks/${id}`);
    if (until(task)) return task;
    await sleep(3000);
  }
}
async function save(step, id) {
  const r = await api(`/api/tasks/${id}`);
  writeFileSync(join(out, `${step}-${id}.json`), JSON.stringify(r, null, 2));
  const t = r.task;
  log(`[${step}] ${t.id} ${t.status} · ${t.complexity} · 技能 ${t.skill ?? '-'}@v${t.skillVersion ?? '-'} · 记忆 ${t.memories.map((m) => 'M#' + m.id).join(',') || '-'} · 修复 ${t.metrics.repairRounds} · 修订 ${t.metrics.planRevisions} · 出错 ${t.metrics.toolErrors} · 介入 ${t.metrics.interventions} · ${(t.metrics.durationMs / 1000).toFixed(0)}s · 产物 ${t.artifacts.map((a) => a.path).join(', ') || '-'}`);
  if (t.learned) log(`   复盘：${t.learned.summary}`, t.learned.skill ? `| 技能 ${t.learned.skill.decision}：${t.learned.skill.reason}` : '');
  return t;
}

const steps = {
  // 会话 1：只是告诉它项目约定
  async s1() {
    const t = await api('/api/tasks', { input: '记住：「Q4销售复盘」这个项目的报告约定——金额统一用万元、保留 1 位小数；报告文件命名为 YYYYMMDD-主题.html；开头先写三条结论，再放图表。' });
    await wait(t.id);
    return save('s1-remember', t.id);
  },
  // 会话 2（新会话）：真实任务，验证跨会话召回 + 规划 + 技能 + 沙箱 + 检查 + 交付
  async s2() {
    const t = await api('/api/tasks', { input: '帮我把这份 Q4销售复盘 的订单明细做成复盘报告，周一给区域负责人开会用。', files: [file('q4-sales.csv')] });
    await wait(t.id);
    return save('s2-report', t.id);
  },
  // 用户纠正：新约定写入记忆，并在同一任务上继续改
  async s3() {
    const id = JSON.parse(readFileSync(join(out, 'last-s2.json'), 'utf8')).id;
    await api(`/api/tasks/${id}/message`, { text: '销售人员排名只放前 5 名就行，其余合并为“其他”。以后这个项目的报告都这样。' });
    await sleep(1500);
    await wait(id);
    return save('s3-correction', id);
  },
  // 失败与恢复：执行中途注入中断（叫停），确认定位与产物保留，再从失败处继续
  async s4() {
    const t = await api('/api/tasks', { input: '把附件这份讲义整理成学习笔记，出 10 道自测题（答案和解析放最后），再给一个两周的复习计划。', files: [file('lecture-hypothesis-testing.md')] });
    await wait(t.id, (x) => x.phase === 'execute' && (x.outline?.steps ?? []).some((s) => s.status === 'done'));
    await sleep(15000);
    await api(`/api/tasks/${t.id}/stop`, {});
    const stopped = await wait(t.id);
    writeFileSync(join(out, `s4a-interrupted-${t.id}.json`), JSON.stringify(await api(`/api/tasks/${t.id}`), null, 2));
    log(`[s4a] 注入中断 → ${stopped.status}，失败位置：${stopped.error?.step ?? stopped.error?.phase}，保留产物：${stopped.artifacts.map((a) => a.path).join(', ') || '无'}，步骤：${(stopped.outline?.steps ?? []).map((s) => s.id + ':' + s.status).join(' ')}`);
    await api(`/api/tasks/${t.id}/retry`, {});
    await sleep(1500);
    await wait(t.id);
    return save('s4b-recovered', t.id);
  },
  // 会话 3（新会话）：同一项目的后续任务，验证约定 + 纠正 + 经验被复用
  async s5() {
    const t = await api('/api/tasks', { input: '同样是 Q4销售复盘 项目，用这份明细给渠道经理单独出一份按渠道分析的报告。', files: [file('q4-sales.csv')] });
    await wait(t.id);
    return save('s5-reuse', t.id);
  },
  // 简单任务：不列大纲，直接完成
  async s6() {
    const t = await api('/api/tasks', { input: '597.1 万元按 1 美元 = 7.12 元人民币，折合多少万美元？保留 1 位小数。' });
    await wait(t.id);
    return save('s6-simple', t.id);
  },
};

const order = ['s1', 's2', 's3', 's4', 's5', 's6'];
const from = process.argv[2] ?? 's1';
for (const k of order.slice(order.indexOf(from))) {
  log(`== ${k}`);
  const t = await steps[k]();
  if (k === 's2') writeFileSync(join(out, 'last-s2.json'), JSON.stringify({ id: t.id }));
}
writeFileSync(join(out, 'metrics.json'), JSON.stringify(await api('/api/rsi/metrics'), null, 2));
log('完成');
