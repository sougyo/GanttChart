#!/usr/bin/env node

'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const source = fs.readFileSync(path.resolve(__dirname, '..', 'index.html'), 'utf8');

function extractFunction(name) {
  const start = source.indexOf(`function ${name}(`);
  assert.notStrictEqual(start, -1, `${name} must exist`);
  const end = source.indexOf('\nfunction ', start + 1);
  return source.slice(start, end === -1 ? source.length : end);
}

function createRenderer(unit) {
  const calls = [];
  // Record drawing commands so excluded items cannot pass by being clipped at an edge.
  const drawingContext = new Proxy({
    measureText: text => ({ width: String(text).length * 8 })
  }, {
    get(target, key) {
      if (key in target) return target[key];
      return (...args) => calls.push({ method: key, args, color: target.fillStyle, stroke: target.strokeStyle });
    }
  });
  const context = {
    state: { fontSize: 14, timeUnit: unit, rows: [], arrows: [], thunderLine: { visible: false } },
    window: { devicePixelRatio: 1 },
    document: {
      documentElement: {},
      createElement: () => ({ getContext: () => drawingContext })
    },
    getComputedStyle: () => ({
      getPropertyValue: key => ({ '--bar-height': '24', '--sidebar-width': '180', '--header-height': '40' })[key]
    }),
    computeRowLayout() {},
    rowHeights: [44], rowYOffsets: [0], totalBodyHeight: 44,
    colWidth: 80, COLORS: ['#4CAF50'],
    getLaneCenterY: (row, lane, height) => height / 2,
    getProgressDateForLane: () => null,
    t: key => key
  };
  vm.createContext(context);
  for (const name of [
    'parseDate', 'fmtDate', 'addDays', 'daysBetween', 'monthStart', 'monthEnd', 'weekStart',
    'generateColumns', 'getXForDate', 'getXForDateEnd', 'isItemInDateRange',
    'getArrowAnchorPos', 'roundRect', 'renderToCanvas'
  ]) {
    vm.runInContext(extractFunction(name), context);
  }
  context.columns = context.generateColumns('2026-01-10', '2026-01-20', unit);
  return { context, calls };
}

for (const unit of ['day', 'week', 'month']) {
  const { context, calls } = createRenderer(unit);
  const start = context.fmtDate(context.columns[0].start);
  const end = context.fmtDate(context.columns[context.columns.length - 1].end);
  const before = context.fmtDate(context.addDays(context.parseDate(start), -1));
  const after = context.fmtDate(context.addDays(context.parseDate(end), 1));
  const items = [
    { type: 'milestone', date: start, label: 'first-day', milestoneShape: '▲' },
    { type: 'milestone', date: end, label: 'last-day', milestoneShape: '▼', labelPosition: 'before' },
    { type: 'milestone', date: before, label: 'before-range', milestoneShape: '△' },
    { type: 'milestone', date: after, label: 'after-range', milestoneShape: '▽', labelPosition: 'before' },
    { type: 'task', startDate: before, endDate: before, label: 'old-task', taskLabelPosition: 'right', color: '#ff0001' },
    { type: 'task', startDate: after, endDate: after, label: 'future-task', taskLabelPosition: 'left', color: '#ff0002' },
    { type: 'task', startDate: before, endDate: start, label: 'overlap-start', taskLabelPosition: 'above', color: '#00ff01' },
    { type: 'task', startDate: end, endDate: after, label: 'overlap-end', taskLabelPosition: 'above', color: '#00ff02' }
  ];
  const row = { name: 'Release', items };
  context.state.rows = [row];
  context.visibleRows = [{ row, originalIndex: 0 }];
  const ref = itemIndex => ({ rowIndex: 0, itemIndex, edge: 'right' });
  context.state.arrows = [
    { from: ref(0), to: ref(1) },
    { from: ref(0), to: ref(3) },
    { from: ref(2), to: ref(1) },
    { from: ref(4), to: ref(1) },
    { from: ref(0), to: ref(5) }
  ];

  context.renderToCanvas();
  const text = calls.filter(call => call.method === 'fillText').map(call => call.args[0]);
  for (const label of ['first-day', 'last-day', '▲', '▼', 'overlap-start', 'overlap-end']) {
    assert(text.includes(label), `${unit}: visible item ${label} must be drawn`);
  }
  for (const label of ['before-range', 'after-range', '△', '▽', 'old-task', 'future-task']) {
    assert(!text.includes(label), `${unit}: out-of-range item ${label} must not be drawn`);
  }
  for (const color of ['#ff0001', '#ff0002']) {
    assert(!calls.some(call => call.method === 'fill' && call.color === color),
      `${unit}: out-of-range task bars must not be drawn`);
  }
  for (const color of ['#00ff01', '#00ff02']) {
    assert(calls.some(call => call.method === 'fill' && call.color === color),
      `${unit}: partially visible task bars must still be drawn`);
  }
  assert.strictEqual(calls.filter(call => call.method === 'stroke' && call.stroke === '#666').length, 1,
    `${unit}: only arrows with both items in range must be drawn`);
}

console.log('Image copy range checks passed.');
