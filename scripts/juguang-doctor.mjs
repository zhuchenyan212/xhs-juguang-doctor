#!/usr/bin/env node
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { parseArgs, fail, printJson } from './lib/cli.mjs';
const HELP_TEXT = '用法: node juguang-doctor --input <csv> [--json] [--out <md>]';
function gradeCn(g) { return g === 'green' ? '绿' : g === 'yellow' ? '黄' : g === 'unknown' ? '未知' : '红'; }
function parseCsvText(text) {
  const lines = String(text == null ? '' : text).replace(/^\uFEFF/, '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return [];
  const header = lines[0].split(',').map((h) => h.trim());
  return lines.slice(1).map((line) => {
    const cells = line.split(',').map((c) => c.trim());
    const row = {};
    header.forEach((h, i) => { row[h] = cells[i] === undefined ? '' : cells[i]; });
    return row;
  });
}
function pick(row, names) {
  for (const name of names) {
    if (row[name] !== undefined && String(row[name]).trim() !== '') return String(row[name]).trim();
  }
  return '';
}
function toNum(v, field) {
  const n = Number(String(v == null ? '' : v).trim());
  if (!Number.isFinite(n)) throw new Error('字段「' + field + '」不是数字：' + v);
  return n;
}
function pct(x) { return Math.round(x * 1000) / 10; }
function rateOf(num, den) { return den > 0 ? num / den : null; }
function levelOf(x, hi, lo) { if (x === null) return 'unknown'; return x >= hi ? 'green' : x >= lo ? 'yellow' : 'red'; }
function worst(levels) {
  if (levels.indexOf('red') >= 0) return 'red';
  if (levels.indexOf('yellow') >= 0) return 'yellow';
  if (levels.indexOf('unknown') >= 0) return 'unknown';
  return 'green';
}
function parseRows(raw) {
  if (!Array.isArray(raw)) throw new Error('输入必须是行数组');
  const rows = raw.map(normalizeRow);
  if (!rows.length) throw new Error('清单为空，请提供至少一行数据');
  return rows;
}
function parseCsv(text) { return parseRows(parseCsvText(text)); }const ITEM_ALIASES = ["plan","计划","聚光计划"];
const NUM_ALIASES = ["addcart","加购"];
const DEN_ALIASES = ["clicks","点击"];
const HI = 0.1;
const LO = 0.05;
function normalizeRow(row) {
  const name = pick(row, ITEM_ALIASES);
  const numRaw = pick(row, NUM_ALIASES);
  const denRaw = pick(row, DEN_ALIASES);
  if (name === '') throw new Error('缺少名称列（plan）');
  if (numRaw === '' || denRaw === '') throw new Error('缺少数值列（addcart / clicks）');
  const num = toNum(numRaw, 'addcart');
  const den = toNum(denRaw, 'clicks');
  if (den < 0 || num < 0) throw new Error('数值不能为负');
  if (num > den) throw new Error('addcart 不能大于 clicks');
  return { item: name, num, den, r: rateOf(num, den) };
}
function parseJuguangDoctorJson(text) { return parseRows(JSON.parse(text)); }
function analyze(rows) {
  const details = rows.map((row) => ({
    item: row.item, num: row.num, den: row.den,
    r_pct: row.r === null ? null : pct(row.r),
    level: levelOf(row.r, HI, LO),
  }));
  const sumNum = rows.reduce((a, r) => a + r.num, 0);
  const sumDen = rows.reduce((a, r) => a + r.den, 0);
  const overall = rateOf(sumNum, sumDen);
  const weak = details.filter((d) => d.level !== 'green').map((d) => d.item);
  const best = details.slice().sort((a, b) => (b.r_pct || 0) - (a.r_pct || 0))[0] || null;
  const grade = worst(details.map((d) => d.level).concat([levelOf(overall, HI, LO)]));
  const actions = weak.slice(0, 5).map((item) => {
    const d = details.find((x) => x.item === item);
    return '【' + item + '】先查落地页承接与商品页转化（当前 ' + d.r_pct + '%，目标 ≥ ' + pct(HI) + '%）';
  });
  return {
    total: rows.length, sum_num: sumNum, sum_den: sumDen,
    overall_pct: overall === null ? null : pct(overall), grade, weak_items: weak,
    best_item: best ? best.item : null, best_pct: best ? best.r_pct : null,
    actions, details, thresholds: { hi: pct(HI), lo: pct(LO) },
  };
}
function toMarkdown(r) {
  const lines = [];
  lines.push('# 小红书聚光投放诊断与优化师分析报告');
  lines.push('');
  lines.push('- 总体点击加购率：' + (r.overall_pct === null ? '未知' : r.overall_pct + '%') + '（分级：' + gradeCn(r.grade) + '）');
  lines.push('- 明细 ' + r.total + ' 行；待改进 ' + r.weak_items.length + ' 项；总体addcart ' + r.sum_num + ' / clicks ' + r.sum_den);
  if (r.best_item) lines.push('- 表现最好：' + r.best_item + '（' + r.best_pct + '%）');
  lines.push('');
  lines.push('## 明细与分级');
  r.details.forEach((d) => lines.push('- 「' + d.item + '」： addcart ' + d.num + ' / clicks ' + d.den + ' → 点击加购率 ' + (d.r_pct === null ? '未知' : d.r_pct + '%') + '（' + gradeCn(d.level) + '）'));
  lines.push('');
  lines.push('## 优先动作');
  r.actions.forEach((a) => lines.push('- ' + a));
  if (!r.actions.length) lines.push('- 各项均达绿档，保持当前节奏并按月复盘');
  lines.push('');
  lines.push('> 阈值为启发式自查口径，不是小红书官方标准；加购率阈值为电商类目启发式口径。');
  return lines.join('\n');
}

function main() {
  const { flags } = parseArgs(process.argv.slice(2), { booleans: ['json', 'help'] });
  if (flags.help) { process.stdout.write(HELP_TEXT); return; }
  if (!flags.input) fail('缺少 --input 参数（CSV 文件路径）');
  let rows;
  try { rows = parseCsv(fs.readFileSync(flags.input, 'utf8')); } catch (error) { fail('读取或解析输入失败：' + error.message); }
  const result = analyze(rows);
  if (flags.json) { printJson(Object.assign({ ok: true, input: flags.input }, result)); return; }
  const md = toMarkdown(result);
  if (flags.out) { fs.writeFileSync(flags.out, md, 'utf8'); printJson({ ok: true, out: flags.out, grade: result.grade }); return; }
  process.stdout.write(md + '\n');
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();

export { parseJuguangDoctorJson, analyze as analyzeJuguangDoctor };
