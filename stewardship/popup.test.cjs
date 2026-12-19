const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const html = fs.readFileSync(path.join(__dirname, 'popup.html'), 'utf8');
const script = fs.readFileSync(path.join(__dirname, 'popup.js'), 'utf8');
const plain = value => JSON.parse(JSON.stringify(value));
const settle = async () => { for (let i = 0; i < 10; i++) await new Promise(setImmediate); };
async function popup({ task = null, saved, stored = {}, hostError = false } = {}) {
  class Element {
    constructor(tag = '') {
      this.tagName = tag.toUpperCase(); this.value = ''; this.checked = this.disabled = this.open = false;
      this.textContent = ''; this.children = []; this.listeners = {}; this.dataset = {};
    }
    addEventListener(name, fn) { (this.listeners[name] ??= []).push(fn); }
    async emit(name) { for (const fn of this.listeners[name] ?? []) await fn({ preventDefault() {}, target: this }); await settle(); }
    querySelector() { return this.summary ??= new Element('summary'); }
    querySelectorAll(tag) { return this.children.filter(child => child.tagName === tag.toUpperCase()); }
    setAttribute(name, value) { this[name] = value; }
    replaceChildren(...children) { this.children = []; this.append(...children); }
    append(...children) { for (const child of children) this.children.push(...(child.tagName === 'FRAGMENT' ? child.children : [child])); }
  }
  const elements = new Map();
  for (const [, tag, attrs, id] of html.matchAll(/<(\w+)\b([^>]*\bid="([^"]+)"[^>]*)>/g)) {
    const el = new Element(tag);
    el.id = id; el.type = attrs.match(/\btype="([^"]*)"/)?.[1] ?? '';
    Object.defineProperty(el, 'valueAsNumber', { get() { return Number(this.value); } });
    el.validity = { valid: true };
    el.checked = /\bchecked\b/.test(attrs); el.disabled = /\bdisabled\b/.test(attrs); el.open = /\bopen\b/.test(attrs);
    el.value = attrs.match(/\bvalue="([^"]*)"/)?.[1] ?? '';
    elements.set(id, el);
  }
  elements.get('dismiss-stat-key').value = 'end';
  const values = new Map(saved ? [['fengbao-auto-training', saved]] : []);
  const store = { shelterLogs: ['测试日志'], ...structuredClone(stored) }, injections = [], messages = [], exported = [];
  const local = { async get(keys) { return Object.fromEntries((Array.isArray(keys) ? keys : [keys]).map(key => [key, store[key]])); },
    async set(values) { Object.assign(store, values); }, async remove(key) { delete store[key]; } };
  const page = vm.createContext({ __fengbaoShelterAuto: task, window: { addEventListener() {}, postMessage() {} },
    location: { origin: 'https://game.arkengine.me' },
    chrome: { storage: { local, onChanged: { addListener() {} } } }, clearTimeout() {},
    fetch: async () => ({ ok: true, json: async () => ({ serverTime: 1000000, state: { rooms: [], residents: [], births: [], quests: [] } }) }) });
  // 与真实任务一致：运行中把面板传入的队列暴露给刷新轮询。
  vm.runInContext(`function startShelterAuto(...args) {
    globalThis.selected = args;
    globalThis.__fengbaoShelterAuto = { running: true, intervalSeconds: args[0], recallEvents: args[1],
      dismissEnabled: args[2], dismissTotal: args[3], dismissStatEnabled: args[4], dismissStatKey: args[5], dismissStat: args[6],
      rescueCount: args[7], rescueEnabled: args[8], rescueMode: args[9], godEnabled: args[10], birthEnabled: args[11],
      questEnabled: args[12], trainingOptions: args[13], upgradeEnabled: args[14], upgradeDigEnabled: args[15], upgradeOrder: args[16], craftOutfitsEnabled: args[17], craftMultiEnabled: args[24], craftOutfitStat: args[25], targetEnabled: args[18], targetRoom: args[19], targetCount: args[20], targetStat: args[21], targetQueue: args[26], populationOptions: args[22], targetProgress: args[23], layoutEnabled: args[27], upgradeRoomEnabled: args[28] ?? true, upgradeDigReserve: args[29] === true, logs: [], parentReturns: [], message: '运行中' };
  }`, page);
  const context = vm.createContext({
    structuredClone,
    document: { getElementById: id => elements.get(id), querySelector(selector) { assert.ok(elements.has(selector.slice(1)), selector); return elements.get(selector.slice(1)); },
      createElement: tag => new Element(tag), createDocumentFragment: () => new Element('fragment') },
    localStorage: { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) },
    setTimeout: () => 1, clearTimeout() {},
    window: { showSaveFilePicker: async () => ({ name: '日志.txt', createWritable: async () => ({
      write: async text => exported.push(text), close: async () => {} }) }) },
    chrome: { storage: { local }, tabs: { query: async () => [{ id: 42, url: 'https://game.arkengine.me/shelter' }] },
      runtime: { sendMessage: async message => { messages.push(message); return hostError ? { error: '未安装' } : { ok: true }; },
        sendNativeMessage: async () => { if (hostError) throw new Error('未安装'); return { ok: true, file: '测试目录/logs/shelter.log' }; } },
      scripting: { executeScript: async request => {
        injections.push(request);
        assert.equal(request.target.tabId, 42);
        if (request.files) {
          for (const file of request.files.filter(file => !file.endsWith('runner.js'))) vm.runInContext(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), page);
          return [];
        }
        page.args = request.args ?? [];
        const result = await vm.runInContext(`(${request.func.toString()})(...args)`, page);
        return [{ result: result === undefined ? undefined : structuredClone(result) }];
      } }
    }
  });
  for (const file of ['../shared/settings-storage.js', 'settings.js']) vm.runInContext(fs.readFileSync(path.join(__dirname, file), 'utf8'), context);
  vm.runInContext(script, context); await settle();
  return { elements, page, context, values, store, exported, messages };
}

test('托管面板默认600秒、原生救援三次，进阶开关关闭并传递保存的训练偏好', async () => {
  const ui = await popup(); const get = id => ui.elements.get(id);
  assert.equal(get('interval').value, '600');
  assert.ok(get('rescue-enabled').checked && get('rescue-mode-auto').checked);
  assert.equal(get('rescue-count').value, '3');
  for (const id of ['god-enabled', 'birth-enabled', 'quest-enabled']) assert.equal(get(id).checked, false);
  // 训练偏好（魅力、幸运）默认开启，可以直接勾掉并保存。
  for (const id of ['train-charisma', 'train-luck']) assert.equal(get(id).checked, true);
  get('train-luck').checked = false; await get('train-luck').emit('change');
  get('quest-enabled').checked = true;
  await get('settings').emit('submit');
  assert.equal(ui.page.selected[12], true);
  assert.deepEqual(JSON.parse(JSON.stringify(ui.page.selected[13])), { trainCharisma: true, trainLuck: false });
  assert.equal(get('train-luck').disabled, true);
  const reopened = await popup({ saved: ui.values.get('fengbao-auto-training') });
  assert.equal(reopened.elements.get('train-luck').checked, false);
  assert.equal(reopened.elements.get('train-charisma').checked, true);
  // 没有保存过偏好时保持默认开启。
  const fresh = await popup();
  assert.equal(fresh.elements.get('train-charisma').checked, true);
  assert.equal(fresh.elements.get('train-luck').checked, true);
});

test('运行中优先显示任务内存日志，不使用滞后的存储日志', async () => {
  const task = { running: true, intervalSeconds: 600, recallEvents: 6, logs: ['最新日志'], parentReturns: [] };
  const ui = await popup({ task, stored: { shelterLogs: ['旧日志'] } });
  assert.equal(ui.elements.get('logs').value, '最新日志');
});

test('托管面板恢复运行参数、显示具体归岗原因并请求结束配对和停止', async () => {
  const task = { running: true, godEnabled: false, birthEnabled: true, intervalSeconds: 600, recallEvents: 6,
    rescueEnabled: true, rescueMode: 'auto', rescueCount: 1, dismissTotal: 20, trainingOptions: { trainLuck: true },
    parentReturns: [{ residentId: 1, name: '亲本★', originalRoomId: 2, status: 'waiting', note: '升级中、停电' }], logs: [],
    wake() { this.woken = true; } };
  const ui = await popup({ task });
  assert.equal(ui.elements.get('toggle').formNoValidate, true);
  assert.equal(ui.elements.get('train-luck').checked, true);
  assert.match(ui.elements.get('return-records').children[0].textContent, /升级中、停电/);
  await ui.elements.get('return-parents').emit('click');
  assert.equal(task.birthEnabled, false); assert.equal(task.returnRequested, true); assert.equal(task.woken, true);
  await ui.elements.get('settings').emit('submit');
  assert.equal(task.stopRequested, true);
  task.running = false; await ui.context.refresh();
  assert.match(ui.elements.get('status').textContent, /重新开启托管/);
});

test('托管设置保存升级挖层造服装选项，重开后恢复并按相同参数启动', async () => {
  const ui = await popup();
  for (const id of ['upgrade-enabled', 'upgrade-dig-enabled', 'upgrade-craft-enabled']) {
    ui.elements.get(id).checked = true; await ui.elements.get(id).emit('change');
  }
  const reopened = await popup({ stored: ui.store });
  for (const id of ['upgrade-enabled', 'upgrade-dig-enabled', 'upgrade-craft-enabled']) assert.equal(reopened.elements.get(id).checked, true);
  await reopened.elements.get('settings').emit('submit');
  assert.equal(reopened.page.selected[14], true);
  assert.equal(reopened.page.selected[15], true);
  assert.equal(reopened.page.selected[17], true);
  assert.equal(reopened.elements.get('upgrade-enabled').disabled, true);
  const order = reopened.elements.get('upgrade-order').children;
  assert.equal(order.length, 27);
  // 新版进阶建筑排在最后，作为最低升级优先级；基因觉醒舱在队列末尾。
  assert.equal(order.at(-1).dataset.key, 'awakening_pod');
  assert.equal(order.at(-1).children[0].textContent, '基因觉醒舱');
  assert.deepEqual(order.slice(14, 27).map(item => item.dataset.key), ['smelter', 'hydroponics', 'fusion_reactor',
    'battery_bank', 'cooling_tower', 'air_scrubber', 'drone_bay', 'mod_bench', 'munitions_plant', 'surface_turret',
    'radar_station', 'freight_hub', 'awakening_pod']);
});

test('子菜单改名为自动建造升级，房间升级开关默认开启且可随实际任务恢复', async () => {
  assert.match(html, /<span>自动建造升级<\/span>/);
  const ui = await popup();
  ui.elements.get('upgrade-enabled').checked = true;
  await ui.elements.get('upgrade-enabled').emit('change');
  assert.equal(ui.elements.get('upgrade-room-enabled').checked, true);
  ui.elements.get('upgrade-room-enabled').checked = false;
  ui.elements.get('upgrade-dig-enabled').checked = true;
  ui.elements.get('upgrade-dig-reserve').checked = true;
  assert.equal(ui.elements.get('retire-enabled').disabled, false);
  ui.elements.get('retire-enabled').checked = true;
  ui.elements.get('upgrade-craft-enabled').checked = true;
  await ui.elements.get('upgrade-craft-enabled').emit('change');
  await ui.elements.get('settings').emit('submit');
  assert.equal(ui.page.selected[14], true);
  assert.equal(ui.page.selected[28], false);
  // 新开关在参数末尾（私有库索引 31/32，公开库索引 29/30）。
  assert.equal(ui.page.selected[29], true);
  assert.equal(ui.page.selected[30], true, '自动退休开关随启动参数传递');
  const reopened = await popup({ stored: ui.store });
  assert.equal(reopened.elements.get('retire-enabled').checked, true);
  assert.equal(reopened.elements.get('upgrade-room-enabled').checked, false);
  assert.equal(reopened.elements.get('upgrade-dig-reserve').checked, true);
  // 运行中恢复任务状态：任务里的房间升级开关为 false 时回显为关闭，未记录时按开启处理。
  const runningOff = await popup({ task: { running: true, intervalSeconds: 600, recallEvents: 6, dismissTotal: 60,
    upgradeEnabled: true, upgradeRoomEnabled: false, upgradeDigEnabled: true, craftOutfitsEnabled: false,
    parentReturns: [], logs: [] } });
  assert.equal(runningOff.elements.get('upgrade-room-enabled').checked, false);
  const runningOld = await popup({ task: { running: true, intervalSeconds: 600, recallEvents: 6, dismissTotal: 60,
    upgradeEnabled: true, upgradeDigEnabled: true, craftOutfitsEnabled: false, parentReturns: [], logs: [] } });
  assert.equal(runningOld.elements.get('upgrade-room-enabled').checked, true);
});

test('多工坊同时制作默认关闭，勾选自动造服装后可开并随启动参数传递', async () => {
  const ui = await popup();
  const multi = ui.elements.get('upgrade-craft-multi-enabled');
  assert.equal(multi.checked, false);
  assert.equal(multi.disabled, true);
  ui.elements.get('upgrade-enabled').checked = true;
  await ui.elements.get('upgrade-enabled').emit('change');
  ui.elements.get('upgrade-craft-enabled').checked = true;
  await ui.elements.get('upgrade-craft-enabled').emit('change');
  assert.equal(multi.disabled, false);
  multi.checked = true;
  await multi.emit('change');
  const reopened = await popup({ stored: ui.store });
  assert.equal(reopened.elements.get('upgrade-craft-multi-enabled').checked, true);
  await reopened.elements.get('settings').emit('submit');
  assert.equal(reopened.page.selected[17], true);
  assert.equal(reopened.page.selected[24], true);
});

test('服装款式默认随机制作，开启自动造服装后可选并随启动参数传递', async () => {
  const ui = await popup();
  const select = ui.elements.get('upgrade-craft-stat');
  assert.equal(select.value, '');
  assert.equal(select.disabled, true);
  ui.elements.get('upgrade-enabled').checked = true;
  await ui.elements.get('upgrade-enabled').emit('change');
  // 自动造服装未开启时仍不可选款式。
  assert.equal(select.disabled, true);
  ui.elements.get('upgrade-craft-enabled').checked = true;
  await ui.elements.get('upgrade-craft-enabled').emit('change');
  assert.equal(select.disabled, false);
  select.value = 'agi';
  await select.emit('change');
  const reopened = await popup({ stored: ui.store });
  assert.equal(reopened.elements.get('upgrade-craft-stat').value, 'agi');
  await reopened.elements.get('settings').emit('submit');
  assert.equal(reopened.page.selected[25], 'agi');
  // 未勾选自动造服装时不把上次选择的款式传给托管。
  const skipped = await popup();
  skipped.elements.get('upgrade-enabled').checked = true;
  await skipped.elements.get('upgrade-enabled').emit('change');
  skipped.elements.get('upgrade-craft-stat').value = 'agi';
  await skipped.elements.get('settings').emit('submit');
  assert.equal(skipped.page.selected[25], '');
});

test('目标建造控件独立保存恢复，启动参数不挤占训练偏好及升级选项', async () => {
  const progress = { room: 'training', trainStat: 'agi', startFloor: 23 };
  const ui = await popup({ stored: { shelterTargetProgress: progress } });
  ui.elements.get('target-enabled').checked = true;
  ui.elements.get('target-room').value = 'training';
  ui.elements.get('target-count').value = '12';
  ui.elements.get('target-stat').value = 'agi';
  await ui.elements.get('target-enabled').emit('change');
  const reopened = await popup({ stored: { ...ui.store, shelterTargetProgress: progress } });
  assert.equal(reopened.elements.get('target-enabled').checked, true);
  assert.equal(reopened.elements.get('target-stat').disabled, false);
  await reopened.elements.get('settings').emit('submit');
  assert.deepEqual(Array.from(reopened.page.selected.slice(18, 22)), [true, 'training', 12, 'agi']);
  // 队列为空时兼容旧的单项配置，作为一项队列传给托管。
  assert.deepEqual(plain(reopened.page.selected[26]), [{ room: 'training', count: 12, trainStat: 'agi' }]);
  assert.equal(reopened.page.selected[14], false);
  assert.deepEqual(JSON.parse(JSON.stringify(reopened.page.selected[13])), { trainCharisma: true, trainLuck: true });
  assert.deepEqual(JSON.parse(JSON.stringify(reopened.page.selected[23])), progress);
});

test('目标建造队列可添加、调整、删除并保存恢复，随启动参数传递', async () => {
  const ui = await popup(); const get = id => ui.elements.get(id);
  get('target-enabled').checked = true;
  await get('target-enabled').emit('change');
  assert.equal(get('target-add').disabled, false);
  // 训练属性选择随建筑切换显示。
  assert.equal(get('target-stat').hidden, true);
  get('target-room').value = 'training';
  await get('target-room').emit('change');
  assert.equal(get('target-stat').hidden, false);
  get('target-count').value = '6';
  get('target-stat').value = 'per';
  await get('target-add').emit('click');
  get('target-room').value = 'storage';
  await get('target-room').emit('change');
  get('target-count').value = '12';
  await get('target-add').emit('click');
  const items = () => get('target-queue').children;
  assert.equal(items().length, 2);
  assert.equal(items()[0].children[0].textContent, '6 格训练室（感知）');
  assert.equal(items()[1].children[0].textContent, '12 格仓库');
  // 第一项不能上移，最后一项不能下移。
  assert.equal(items()[0].children[1].disabled, true);
  assert.equal(items()[1].children[2].disabled, true);
  await items()[1].children[1].emit('click');
  assert.equal(items()[0].children[0].textContent, '12 格仓库');
  assert.deepEqual(plain(ui.store.shelterTargetQueue), [
    { room: 'storage', count: 12, trainStat: null },
    { room: 'training', count: 6, trainStat: 'per' }
  ]);
  await items()[0].children[3].emit('click');
  assert.equal(items().length, 1);
  // 非法格数不加入队列，并提示。
  get('target-count').value = '0';
  await get('target-add').emit('click');
  assert.equal(items().length, 1);
  assert.match(get('status').textContent, /正整数/);
  // 重新打开面板恢复队列，启动托管时按队列顺序传递。
  const reopened = await popup({ stored: ui.store });
  assert.equal(reopened.elements.get('target-queue').children.length, 1);
  assert.equal(reopened.elements.get('target-queue').children[0].children[0].textContent, '6 格训练室（感知）');
  await reopened.elements.get('settings').emit('submit');
  assert.deepEqual(plain(reopened.page.selected[26]), [{ room: 'training', count: 6, trainStat: 'per' }]);
  // 运行中队列锁定，轮询显示任务中的队列。
  assert.equal(reopened.elements.get('target-add').disabled, true);
  assert.equal(reopened.elements.get('target-queue').children[0].children[3].disabled, true);
});

test('运行中面板按任务内存显示完整建造队列，不退回单项配置', async () => {
  const task = { running: true, intervalSeconds: 600, recallEvents: 6, dismissTotal: 60,
    targetEnabled: true, targetRoom: 'power', targetCount: 4, targetStat: 'str',
    targetQueue: [{ room: 'power', count: 4, trainStat: null }, { room: 'training', count: 6, trainStat: 'agi' }],
    parentReturns: [], logs: [] };
  const ui = await popup({ task });
  const items = ui.elements.get('target-queue').children;
  assert.equal(items.length, 2);
  assert.equal(items[0].children[0].textContent, '4 格发电站');
  assert.equal(items[1].children[0].textContent, '6 格训练室（敏捷）');
  assert.equal(ui.elements.get('target-add').disabled, true);
});

test('日志导出和清空可用，本地日志未安装时保留托管能力并显示错误', async () => {
  let cleared = false;
  const task = { running: false, logs: ['测试日志'], parentReturns: [], clearLogs: async () => { cleared = true; task.logs = []; } };
  const ui = await popup({ task, hostError: true });
  assert.match(ui.elements.get('log-file').textContent, /未安装/);
  await ui.elements.get('export-logs').emit('click');
  assert.deepEqual(ui.exported, ['测试日志']);
  await ui.elements.get('clear-logs').emit('click');
  assert.equal(cleared, true);
  assert.match(ui.elements.get('status').textContent, /本地日志文件清空失败.*未安装/);
  assert.equal(ui.elements.get('toggle').disabled, false);
});

test('人口优化默认关闭、阈值60和待岗5人，设置保存并追加传参，不改原新人遣散配置', async () => {
  const ui = await popup();
  assert.equal(ui.elements.get('population-enabled').checked, false);
  assert.equal(ui.elements.get('population-total').value, '60');
  assert.equal(ui.elements.get('population-min-idle').value, '5');
  assert.equal(ui.elements.get('population-total').disabled, true);
  ui.elements.get('population-enabled').checked = true;
  ui.elements.get('population-total').value = '63';
  ui.elements.get('population-min-idle').value = '8';
  await ui.elements.get('population-enabled').emit('change');
  assert.equal(ui.elements.get('population-total').disabled, false);
  const reopened = await popup({ stored: ui.store });
  assert.equal(reopened.elements.get('population-enabled').checked, true);
  assert.equal(reopened.elements.get('population-total').value, 63);
  await reopened.elements.get('settings').emit('submit');
  assert.deepEqual(JSON.parse(JSON.stringify(reopened.page.selected[22])), { enabled: true, total: 63, minIdle: 8 });
  assert.equal(reopened.page.selected[2], false);
  assert.equal(reopened.page.selected[4], false);
  assert.equal(reopened.elements.get('population-enabled').disabled, true);
  assert.equal(reopened.elements.get('population-min-idle').disabled, true);
});

test('人口优化运行参数优先于本地配置，旧任务无该参数时维持关闭', async () => {
  const task = { running: true, intervalSeconds: 600, recallEvents: 6, dismissTotal: 60,
    populationOptions: { enabled: true, total: 60, minIdle: 7 }, parentReturns: [], logs: [] };
  const ui = await popup({ task, stored: { 'fengbao-settings-stewardship': { 'population-total': 65 } } });
  assert.equal(ui.elements.get('population-total').value, 60);
  assert.equal(ui.elements.get('population-min-idle').value, 7);
  delete task.populationOptions;
  await ui.context.refresh();
  assert.equal(ui.elements.get('population-enabled').checked, false);
});

test('布局改造默认关闭，勾选后保存恢复并随启动参数传递', async () => {
  const ui = await popup();
  const get = id => ui.elements.get(id);
  assert.equal(get('layout-enabled').checked, false);
  assert.equal(get('layout-section').open, false);
  get('layout-enabled').checked = true;
  await get('layout-enabled').emit('change');
  assert.equal(get('layout-section').open, true);
  const reopened = await popup({ stored: ui.store });
  assert.equal(reopened.elements.get('layout-enabled').checked, true);
  await reopened.elements.get('settings').emit('submit');
  assert.equal(reopened.page.selected[27], true);
  assert.ok(reopened.elements.get('layout-enabled').disabled, '运行中锁定');
});
