const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { randomUUID } = require('node:crypto');
const { test } = require('node:test');
const root = path.resolve(__dirname, '..');
const scripts = ['shared/shelter-rules.js', 'stewardship/upgrade-plan.js', 'stewardship/target-plan.js', 'stewardship/layout-plan.js', 'workforce/planner.js', 'workforce/gear.js', 'stewardship/god-plan.js', 'stewardship/runner.js'];
const source = scripts.map(file => fs.readFileSync(path.join(root, file), 'utf8')).join('\n');
const keys = ['str', 'per', 'end', 'cha', 'int', 'agi', 'lck'];
const stats = (value = 5, extra = {}) => Object.assign(Object.fromEntries(keys.map(key => [key, value])), extra);
const now = 1000000;
const at = (hour, minute = 0) => new Date(2026, 10, 24, hour, minute, 0, 0).getTime();
const room = (id, type, extra = {}) => ({ id, type, level: 1, width: 1, floor: id, col: 0,
  builtAt: 0, upgradeAt: null, incident: null, unpowered: false, craft: null, trainStat: null, ...extra });
const person = (id, extra = {}) => ({ id, name: `居民-${String(id).padStart(3, '0')}`, roomId: null,
  adultAt: 0, away: null, deadAt: null, xp: 0, hp: 100, happiness: 100, stats: stats(), parents: [],
  familyCooldownUntil: null, romance: null, weaponId: null, outfitId: null, training: 0, ...extra });
const view = (residents = [], rooms = [], extra = {}) => ({ serverTime: now, env: { quests: [], events: [], week: 'w1' },
  state: { residents, rooms, items: [], births: [], quests: [], weekly: { week: 'w1', completed: [] },
    explorers: [], resources: { stimpak: 100 }, legacy: { perks: {} }, ...extra } });
const plain = value => JSON.parse(JSON.stringify(value));
const populationOptions = { enabled: true, total: 60, minIdle: 5 };
const populationFixture = () => view([
  ...Array.from({ length: 10 }, (_, index) => person(index + 1, { parents: [101, 102], stats: stats(9) })),
  person(101, { roomId: 2, stats: stats(10) }), person(102, { roomId: 2, stats: stats(10) })
], [room(1, 'quarters', { width: 3 }), room(2, 'radio')]);
function load(globals = {}) {
  const context = vm.createContext({ AbortSignal, crypto: { randomUUID }, Date,
    location: { origin: 'https://game.arkengine.me', pathname: '/shelter' }, ...globals });
  vm.runInContext(source, context);
  return context;
}
const settle = async () => { for (let turn = 0; turn < 80; turn++) await new Promise(setImmediate); };
async function run(initial, options = {}, hooks = {}) {
  const server = structuredClone(initial), actions = [], requests = [], timers = new Map();
  let timerId = 0, clock = initial.serverTime, gets = 0;
  // 与游戏一致：相邻同类同级的非独立房间自动合并，居民房间 id 跟随合并后的房间。
  // 拆分后新单格的 separate 保持原房间的值：原房间关闭了自动合并，拆出的单格也关闭。
  const normalizeFloor = floor => {
    const list = server.state.rooms.filter(item => item.floor === floor).sort((left, right) => left.col - right.col);
    for (let index = 1; index < list.length; index++) {
      const room = list[index], previous = list[index - 1];
      if (room.type !== 'elevator' && previous.type !== 'elevator' && previous.type === room.type && previous.level === room.level &&
          !previous.separate && !room.separate &&
          previous.builtAt <= server.serverTime && room.builtAt <= server.serverTime) {
        previous.width += room.width;
        for (const resident of server.state.residents) if (resident.roomId === room.id) resident.roomId = previous.id;
        server.state.rooms.splice(server.state.rooms.indexOf(room), 1);
        list.splice(index, 1);
        index--;
      }
    }
  };
  class FakeDate extends Date { static now() { return clock; } }
  const context = load({ Date: FakeDate,
    setTimeout(callback, ms) { const id = ++timerId; timers.set(id, { callback, ms }); return id; },
    clearTimeout(id) { timers.delete(id); }, ...hooks.globals });
  context.fetch = async (url, init = {}) => {
    const payload = init.method === 'POST' ? JSON.parse(init.body) : null;
    const action = payload?.action;
    if (action) { actions.push(structuredClone(action)); requests.push(payload); } else gets++;
    // 读取时模拟游戏把已经建好、相邻同级同类且开启自动合并的房间并起来。
    if (!action) for (let floor = 1; floor <= Number(server.state.depth || 0); floor++) normalizeFloor(floor);
    const response = await hooks.before?.({ server, action, payload, actions, gets, context });
    if (response) return response;
    if (action) {
      const resident = server.state.residents.find(item => item.id === action.residentId);
      if (action.type === 'assign') {
        const target = server.state.rooms.find(room => room.id === action.roomId);
        if (target) {
          assert.equal(target.upgradeAt, null, '提交时不能入住升级房间');
          assert.equal(target.unpowered, false, '提交时不能入住停电房间');
          assert.ok(target.builtAt <= server.serverTime);
          if (!target.incident) assert.ok(server.state.residents.filter(item => item.roomId === target.id && item.deadAt === null && item.adultAt <= server.serverTime).length < target.width * 2);
        }
        resident.roomId = action.roomId;
      } else if (action.type === 'rename_resident') resident.name = action.name;
      else if (action.type === 'dismiss') server.state.residents = server.state.residents.filter(item => item.id !== action.residentId);
      else if (action.type === 'retire') {
        assert.ok(resident && resident.deadAt === null && resident.away === null, '退休时居民必须在避难所');
        assert.ok(resident.xp >= 7203, '只有 50 级（经验 7203）居民可以退休');
        server.state.residents = server.state.residents.filter(item => item.id !== action.residentId);
        server.state.retired = [...(server.state.retired ?? []), { residentId: action.residentId, name: resident.name, xp: resident.xp }];
      }
      else if (action.type === 'equip') {
        const field = action.slot === 'weapon' ? 'weaponId' : 'outfitId';
        for (const item of server.state.residents) if (item[field] === action.itemId) item[field] = null;
        resident[field] = action.itemId;
      } else if (action.type === 'quest_start') server.state.quests.push({ id: server.state.quests.length + 1, questId: action.questId,
        team: [...action.team], returnAt: null, status: 'active' });
      else if (action.type === 'quest_claim') server.state.quests = server.state.quests.filter(item => item.id !== action.runId);
      else if (action.type === 'rescue_incident') server.state.rooms.find(item => item.id === action.roomId).incident = null;
      else if (action.type === 'upgrade') server.state.rooms.find(item => item.id === action.roomId).upgradeAt = server.serverTime + 3600000;
      else if (action.type === 'craft') {
        const targeted = Boolean(action.outfitStat);
        server.state.rooms.find(item => item.id === action.roomId).craft = {
          tier: action.tier, doneAt: server.serverTime + 3600000, ...(targeted ? { outfitStat: action.outfitStat } : {}),
        };
        // 定向成本与相邻改装台折扣同时生效，按官方材料预算取整。
        const craftRoom = server.state.rooms.find(item => item.id === action.roomId);
        const multiplier = context.shelterCraftModifiers(server, craftRoom).cost;
        server.state.resources.scrap = (Number(server.state.resources.scrap) || 0) - Math.max(1, Math.round((targeted ? 120 : 80) * (action.tier + 1) ** 2 * multiplier));
        server.state.resources.parts = (Number(server.state.resources.parts) || 0) - Math.max(0, Math.round((4 * action.tier + (targeted ? 2 * (action.tier + 1) : 0)) * multiplier));
      }
      else if (action.type === 'dig') server.state.digging = { floor: server.state.depth + 1 };
      else if (action.type === 'build') {
        // 与游戏一致：开始建造时扣除废料（基础造价 ×(1 + 0.2 × 该建筑当前总格数)）。
        const base = { power: 100, water: 100, food: 100, diner: 100, scrap: 100, storage: 100, tailor: 100, quarters: 100,
          training: 100, door: 100, sorter: 100, smelter: 100, fusion_reactor: 100, awakening_pod: 100, elevator: 100 }[action.room] ?? 100;
        const totalWidth = server.state.rooms.filter(item => item.type === action.room).reduce((sum, item) => sum + Number(item.width || 0), 0);
        server.state.resources.scrap = (Number(server.state.resources.scrap) || 0) - Math.ceil(base * (1 + 0.2 * totalWidth));
        server.state.rooms.push(room(Math.max(0, ...server.state.rooms.map(item => item.id)) + 1,
          action.room, { floor: action.floor, col: action.col, trainStat: action.trainStat, builtAt: server.serverTime + 3600000 }));
        normalizeFloor(action.floor);
      }
      else if (action.type === 'auto_merge') {
        const merged = server.state.rooms.find(item => item.id === action.roomId);
        if (merged) {
          merged.separate = false;
          normalizeFloor(merged.floor);
        }
      }
      else if (action.type === 'split_room') {
        const split = server.state.rooms.find(item => item.id === action.roomId);
        assert.ok(action.type !== 'split_room' || split && split.width > 1, '不应拆分单格房间');
        const index = server.state.rooms.indexOf(split);
        // 与游戏一致：拆分后关闭自动合并，拆出的单格都带 separate。
        const pieces = Array.from({ length: split.width }, (_, offset) => room(split.id + offset,
          split.type, { floor: split.floor, col: split.col + offset, level: split.level, separate: true }));
        server.state.rooms.splice(index, 1, ...pieces);
        // 游戏把拆分前房间的居民放到子房间中人数最多的那一格；这里人数相同，放到最右一格。
        for (const resident of server.state.residents) if (resident.roomId === split.id) resident.roomId = split.id + split.width - 1;
      }
      else if (action.type === 'demolish') {
        const index = server.state.rooms.findIndex(item => item.id === action.roomId);
        server.state.rooms.splice(index, 1);
      }
      else if (action.type === 'move_room') {
        // 与游戏一致：移动整间房间到目标层末尾；自动整理两层通道，人员跟随房间。
        const moved = server.state.rooms.find(item => item.id === action.roomId);
        assert.ok(moved, '移动的房间存在');
        assert.equal(action.beforeRoomId ?? null, null, '只支持移到楼层末尾');
        const sourceFloor = moved.floor;
        const used = server.state.rooms.filter(item => item.floor === action.floor && item.type !== 'elevator')
          .reduce((sum, item) => sum + (item.id === moved.id ? 0 : item.width), moved.width);
        assert.ok(used <= 6, '目标楼层放得下');
        assert.equal(server.state.rooms.find(item => item.id === action.roomId).upgradeAt ?? null, null);
        const lastCol = server.state.rooms.filter(item => item.floor === action.floor)
          .reduce((max, item) => Math.max(max, item.col + item.width - 1), 1);
        moved.floor = action.floor;
        moved.col = lastCol + 1;
        // 勾选“移动后开启自动合并”时，搬过来的房间也恢复自动合并，与相邻同级同类房间合并。
        if (action.autoMerge) moved.separate = false;
        for (const resident of server.state.residents) if (resident.roomId === moved.id) resident.roomId = moved.id;
        // 与游戏移动后一致：留在该层的房间重新排成连续通道，保留各自的顺序和宽度。
        for (const floor of [sourceFloor, action.floor]) {
          let col = 2;
          for (const item of server.state.rooms.filter(room => room.floor === floor && room.type !== 'elevator').sort((a, b) => a.col - b.col)) {
            item.col = col;
            col += item.width;
          }
          if (action.autoMerge) normalizeFloor(floor);
        }
      }
    }
    await hooks.after?.({ server, action, actions, gets, context });
    return { ok: true, status: 200, redirected: false, json: async () => structuredClone(action ? { view: server } : server) };
  };
  context.startShelterAuto(options.interval ?? 600, 6, options.dismiss ?? false, options.total ?? 20,
    options.dismissStat ?? false, options.statKey ?? 'end', options.stat ?? 4, options.rescues ?? 1,
    options.rescue ?? false, options.mode ?? 'auto', options.god ?? false, options.birth ?? false, options.quest ?? false,
    options.training ?? {}, options.upgrade ?? false, options.dig ?? false, options.upgradeOrder ?? [], options.craft ?? false,
    options.target ?? false, options.targetRoom ?? '', options.targetCount ?? 0, options.targetStat ?? 'str', options.population ?? {},
    options.targetProgress ?? null, options.craftMulti ?? false, options.craftStat ?? '',
    options.targetQueue ?? [], options.layout ?? false, options.upgradeRoom ?? true, options.digReserve ?? false, options.retire ?? false);
  if (options.layoutFloor) context.__fengbaoShelterAuto.layoutFloor = options.layoutFloor;
  await settle();
  const task = context.__fengbaoShelterAuto;
  assert.ok(task, '托管任务已创建');
  assert.equal(task.cycleRunning, false, task.logs.join('\n'));
  const tick = async (ms = 30000) => {
    const timer = timers.get([...timers.keys()].at(-1));
    assert.ok(timer, '存在下一次检查');
    timers.delete([...timers.keys()].at(-1));
    clock += ms;
    server.serverTime = clock;
    timer.callback();
    await settle();
  };
  const stop = async () => { task.stopRequested = true; task.wake?.(); await settle(); assert.equal(task.running, false); };
  return { server, context, task, actions, requests, tick, stop, timers };
}

test('新版电台达不到60分或暂停招募时，人口优化保留旧居民及新人', async () => {
  for (const [total, paused, allowed] of [[60, false, false], [49, true, false], [49, false, true]]) {
    const state = populationFixture();
    state.serverTime = at(12);
    state.state.rooms[1].level = 3;
    state.state.radioRecruitmentPaused = paused;
    state.state.residents[0].stats = stats(5);
    const result = await run(state, { population: { ...populationOptions, total } });
    await result.tick(600000);
    assert.equal(result.actions.some(action => action.type === 'dismiss'), allowed);
    if (!allowed) {
      result.server.state.residents.push(person(20, { stats: stats(5) }));
      await result.tick(600000);
      assert.ok(!result.actions.some(action => action.type === 'dismiss'));
      assert.match(result.task.logs.join('\n'), /暂无能达到/);
    }
    await result.stop();
  }
});

test('新版达到十层使用第三施工位，低于十层仍限两个', async () => {
  for (const depth of [9, 10]) {
    const state = view([], [room(1, 'power', { upgradeAt: now + 10000 }),
      room(2, 'water', { builtAt: now + 10000 }), room(3, 'scrap')],
    { depth, resources: { scrap: 10000, parts: 100 } });
    const upgraded = await run(state, { upgrade: true });
    assert.equal(upgraded.actions.filter(action => action.type === 'upgrade').length, depth === 10 ? 1 : 0);
    await upgraded.stop();
    const buildState = view([], [room(1, 'elevator', { floor: 1, col: 1 })], { depth, resources: { scrap: 10000 } });
    const built = await run(buildState, { target: true, targetRoom: 'power', targetCount: 6 });
    assert.equal(built.actions.filter(action => action.type === 'build').length, depth === 10 ? 3 : 2);
    await built.stop();
  }
});

test('新版无人机港支持第四施工位，提交前休眠则取消额外施工', async () => {
  for (const sleeping of [false, true]) {
    const state = view([person(1, { roomId: 5 })], [room(1, 'elevator', { floor: 1, col: 1 }),
      ...[2, 3, 4].map(id => room(id, 'water', { builtAt: now + 10000 })), room(5, 'drone_bay')],
      { depth: 10, resources: { scrap: 10000, parts: 100 } });
    let mutated = false;
    const result = await run(state, { target: true, targetRoom: 'power', targetCount: 1 }, {
      before({ server, action, context }) {
        if (sleeping && !action && context.__fengbaoShelterAuto.targetProgress && !mutated) {
          mutated = true; server.state.rooms.find(room => room.id === 5).sleeping = true;
        }
      }
    });
    assert.equal(result.actions.filter(action => action.type === 'build').length, sleeping ? 0 : 1);
    await result.stop();
  }
});

test('新版已排队升级不会重复提交，休眠宿舍不建立全10配对', async () => {
  const queued = await run(view([], [room(1, 'power', { upgradeQueuedAt: 0 })],
    { resources: { scrap: 10000, parts: 100 } }), { upgrade: true });
  assert.ok(!queued.actions.some(action => action.type === 'upgrade')); await queued.stop();
  const state = view([person(1, { stats: stats(10) }), person(2, { stats: stats(10) })],
    [room(1, 'quarters', { sleeping: true }), room(2, 'power')]);
  const birth = await run(state, { birth: true });
  assert.ok(!birth.actions.some(action => action.type === 'assign' && action.roomId === 1));
  await birth.stop();
});

test('新版补岗激活净化穹顶，造神不会抽走唯一辅助值班者', () => {
  const state = view([person(1, { roomId: 1, stats: stats(9) }), person(2, { stats: stats(10) }),
    person(3, { roomId: 3, stats: stats(10) }), person(4, { roomId: 4, stats: stats(10) }),
    person(5, { roomId: 5, stats: stats(10) })], [room(1, 'air_scrubber'), room(2, 'training', { trainStat: 'str' }),
    room(3, 'fusion_reactor', { level: 3 }), room(4, 'hydroponics', { level: 3 }), room(5, 'water', { level: 3 })]);
  const context = load();
  assert.ok(!context.planShelterGod(state).assignments.some(item => item.residentId === 1));
  state.state.residents[0].roomId = null;
  assert.equal(context.shelterSupportVacancy(state).id, 1);
});

test('建造提交前施工位被占用时取消，不超额建造', async () => {
  const state = view([], [room(1, 'elevator', { floor: 1, col: 1 })], { depth: 10, resources: { scrap: 10000 } });
  let mutated = false;
  const result = await run(state, { target: true, targetRoom: 'power', targetCount: 1 }, {
    before({ server, action, context }) {
      if (!action && context.__fengbaoShelterAuto.targetProgress && !mutated) {
        mutated = true;
        server.state.rooms.push(...[2, 3, 4].map(id => room(id, 'water', { upgradeAt: now + 10000 })));
      }
    }
  });
  assert.ok(mutated);
  assert.ok(!result.actions.some(action => action.type === 'build'));
  await result.stop();
});

test('分拣站目标建造遵守开放开关与玩法等级', async () => {
  for (const [open, level, expected] of [[true, 5, 1], [false, 5, 0], [true, 4, 0]]) {
    const state = view([], [room(1, 'elevator', { floor: 1, col: 1 })], { depth: 10, resources: { scrap: 10000 } });
    state.switches = { sorterBuild: open }; state.progress = { level };
    const result = await run(state, { target: true, targetRoom: 'sorter', targetCount: 1 });
    assert.equal(result.actions.filter(action => action.type === 'build').length, expected);
    await result.stop();
  }
});

test('新版日常服装保留锁定赠送居民和外出预约，分拣站使用幸运服装', () => {
  const state = view([person(1, { roomId: 1, locked: true, outfitId: 1 }),
    person(2, { roomId: 1, giftOffer: {}, outfitId: 2 }), person(3, { away: { reservedEquipment: { outfit: 3 } } }),
    person(4, { roomId: 2 })], [room(1, 'power'), room(2, 'sorter')], {
    items: [1, 2, 3, 4].map(id => ({ id, name: `服装${id}`, slot: 'outfit', bonus: { lck: 8 - id } }))
  });
  assert.deepEqual(plain(load().planOutfits(state).changes).map(item => [item.residentId, item.itemId]), [[4, 4]]);
});

test('原生救援已自动回岗时只完成记录，不再调动', async () => {
  const state = view([person(1, { roomId: 1 })], [room(1, 'diner'),
    room(2, 'water', { incident: { kind: 'fire', since: 1 } })]);
  const result = await run(state, { rescue: true, mode: 'workers' });
  assert.equal(result.server.state.residents[0].roomId, 2);
  result.server.state.rooms[1].incident = null;
  result.server.state.residents[0].roomId = 1;
  const before = result.actions.length;
  await result.tick();
  assert.ok(!result.actions.slice(before).some(action => action.type === 'assign'));
  assert.equal(result.task.incidentSnapshot?.length ?? 0, 0);
  assert.doesNotMatch(result.task.logs.join('\n'), /取消自动归岗/);
  await result.stop();
});

test('存在锁定或赠送居民时，一键救援逐人调度并保留保护对象', async () => {
  const state = view([person(1, { roomId: 1, locked: true }), person(2, { roomId: 1, giftOffer: {} }),
    person(3, { roomId: 3 })], [room(1, 'diner'), room(2, 'water', { incident: { kind: 'fire', since: 1 } }), room(3, 'scrap')]);
  const result = await run(state, { rescue: true });
  assert.ok(!result.actions.some(action => action.type === 'rescue_incident'));
  assert.deepEqual(result.actions.filter(action => action.type === 'assign').map(action => action.residentId), [3]);
  await result.stop();
});

test('人口优化默认关闭；开启后满人口、连续待岗十分钟才按低分逐人清理，等待补员', async () => {
  const state = populationFixture();
  state.state.residents[0].stats = stats(5);
  state.state.residents[1].stats = stats(8);
  const disabled = await run(state);
  await disabled.tick(600000);
  assert.ok(!disabled.actions.some(action => action.type === 'dismiss'));
  await disabled.stop();
  const result = await run(state, { population: populationOptions, birth: true });
  assert.ok(!result.actions.some(action => action.type === 'dismiss'));
  await result.tick(600000);
  assert.deepEqual(result.actions.filter(action => action.type === 'dismiss').map(action => action.residentId), [1]);
  await result.tick(600000);
  assert.equal(result.actions.filter(action => action.type === 'dismiss').length, 1, '空余人口名额未补满时不继续清理');
  result.server.state.residents.push(person(13, { parents: [101, 102], stats: stats(10) }));
  await result.tick(600000);
  assert.deepEqual(result.actions.filter(action => action.type === 'dismiss').map(action => action.residentId), [1, 2]);
  await result.stop();
});

test('人口优化严格保留基础总属性60；自定义阈值独立于新人遣散条件', async () => {
  for (const [score, total, expected] of [[59, 60, [1]], [60, 60, []], [60, 61, [1]]]) {
    const state = populationFixture();
    state.state.residents[0].stats = stats(8, { str: 10, per: score - 50 });
    const result = await run(state, { population: { ...populationOptions, total }, birth: true });
    await result.tick(600000);
    assert.deepEqual(result.actions.filter(action => action.type === 'dismiss').map(action => action.residentId), expected);
    await result.stop();
  }
});

test('人口优化要求足够待岗人数、满人口和实际可用补员来源', async () => {
  for (const blocked of ['vacancy', 'idle', 'radio-empty', 'radio-upgrade', 'radio-power', 'radio-building', 'radio-paused']) {
    const state = populationFixture();
    state.state.residents[0].stats = stats(5);
    state.state.rooms[1].level = 3;
    if (blocked === 'radio-paused') state.state.radioRecruitmentPaused = true;
    if (blocked === 'vacancy') state.state.residents.pop();
    if (blocked === 'idle') for (const resident of state.state.residents.slice(1, 8)) resident.adultAt = now + 3600000;
    if (blocked === 'radio-empty') for (const resident of state.state.residents.slice(10)) resident.roomId = null;
    if (blocked === 'radio-upgrade') state.state.rooms[1].upgradeAt = now + 3600000;
    if (blocked === 'radio-power') state.state.rooms[1].unpowered = true;
    if (blocked === 'radio-building') state.state.rooms[1].builtAt = now + 3600000;
    // 空电台要避免高属性补岗重新形成可用招募来源。
    if (blocked === 'radio-empty') state.state.rooms[1].craft = {};
    const result = await run(state, { population: { ...populationOptions, total: 49 } });
    await result.tick(600000);
    assert.ok(!result.actions.some(action => action.type === 'dismiss'), blocked);
    await result.stop();
  }
});

test('人口优化保护岗位训练、儿童、外出、家庭、亲本、任务、挂载与装备，不用装备虚增属性', async () => {
  for (const blocked of ['job', 'training', 'child', 'away', 'romance', 'cooldown', 'star', 'quest', 'birth', 'return', 'weapon', 'outfit', 'invalid', 'locked', 'gift']) {
    const state = populationFixture();
    const resident = state.state.residents[0];
    resident.stats = stats(5);
    const globals = {};
    if (blocked === 'job' || blocked === 'training') {
      resident.roomId = 3;
      state.state.rooms.push(room(3, blocked === 'job' ? 'power' : 'training', { trainStat: 'str', upgradeAt: now + 3600000 }));
    }
    if (blocked === 'child') resident.adultAt = now + 3600000;
    if (blocked === 'away') resident.away = {};
    if (blocked === 'romance') resident.romance = { partnerId: 2, progress: 0.5 };
    if (blocked === 'cooldown') resident.familyCooldownUntil = now + 3600000;
    if (blocked === 'star') resident.name = '亲本★';
    if (blocked === 'quest') state.state.quests = [{ id: 1, team: [1], status: 'active', returnAt: null }];
    if (blocked === 'birth') state.state.births = [{ parents: [1, 2], dueAt: now + 3600000 }];
    if (blocked === 'return') globals.__fengbaoDormAssignment = { monitoring: true, entries: [{ residentId: 1, originalRoomId: 2, status: 'waiting' }] };
    if (blocked === 'weapon') resident.weaponId = 1;
    if (blocked === 'outfit') resident.outfitId = 1;
    if (blocked === 'invalid') delete resident.stats.str;
    if (blocked === 'locked') resident.locked = true;
    if (blocked === 'gift') resident.giftOffer = { to: 'friend' };
    const result = await run(state, { population: populationOptions, birth: true }, { globals });
    await result.tick(600000);
    assert.ok(!result.actions.some(action => action.type === 'dismiss'), blocked);
    await result.stop();
  }
});

test('人口优化先用达标成人补空位，跳过升级施工停电房间及归岗预留名额', async () => {
  for (const blocked of ['none', 'upgrade', 'building', 'power', 'reserved']) {
    const state = populationFixture();
    // 库存在低位：补人是补真实缺口，不是往富余岗位硬塞。
    state.state.resources.food = 50;
    state.state.resources.water = 50;
    state.state.resources.power = 50;
    const target = room(3, 'power');
    state.state.rooms.push(target);
    if (blocked === 'upgrade') target.upgradeAt = now + 3600000;
    if (blocked === 'building') target.builtAt = now + 3600000;
    if (blocked === 'power') target.unpowered = true;
    const globals = blocked === 'reserved' ? { __fengbaoDormAssignment: { monitoring: true, entries:
      [101, 102].map(residentId => ({ residentId, originalRoomId: 3, status: 'waiting' })) } } : {};
    const result = await run(state, { population: populationOptions, birth: true }, { globals });
    const assignments = result.actions.filter(action => action.type === 'assign' && action.roomId === 3);
    // 一个达标成人补上电力缺口后产出转正，不再继续往发电站塞人；
    // 被升级、施工、停电或归岗预留挡住时一个都不补。
    assert.equal(assignments.length, blocked === 'none' ? 1 : 0, blocked);
    await result.stop();
  }
});

test('人口优化仅将全10配对计为生育补员来源，只有9+10时不清理', async () => {
  for (const qualified of [false, true]) {
    const state = populationFixture();
    state.state.rooms[1].type = 'storage';
    // 满人口时在岗父母不受宿舍清理影响，待释放名额后才参与生育。
    state.state.residents[0].stats = stats(5);
    state.state.residents[10].stats = stats(qualified ? 10 : 9);
    state.state.residents[11].stats = stats(10);
    // 其余待岗成人都与亲本有亲属关系，避免另选到10+10。
    const result = await run(state, { population: populationOptions, birth: true });
    await result.tick(600000);
    assert.equal(result.actions.some(action => action.type === 'dismiss'), qualified);
    await result.stop();
  }
});

test('人口优化新电台成人严格按60筛选，每轮最多1人；60保留，批次队列跨轮处理', async () => {
  const result = await run(populationFixture(), { population: populationOptions, birth: true });
  result.server.state.residents.push(person(20, { stats: stats(5) }), person(21, { stats: stats(6) }), person(22, { stats: stats(8, { str: 10, per: 10 }) }));
  await result.tick(600000);
  assert.deepEqual(result.actions.filter(action => action.type === 'dismiss').map(action => action.residentId), [20]);
  assert.ok(result.server.state.residents.some(resident => resident.id === 22));
  await result.tick(600000);
  assert.deepEqual(result.actions.filter(action => action.type === 'dismiss').map(action => action.residentId), [20, 21]);
  await result.stop();
});

test('人口优化遣散前刷新复核；候选属性、装备、人口、岗位或补员状态变化均取消', async () => {
  for (const changed of ['stats', 'gear', 'population', 'job', 'radio', 'stop']) {
    const state = populationFixture(); state.state.residents[0].stats = stats(5);
    let collects = 0, reads = 0, mutated = false;
    const result = await run(state, { population: populationOptions, birth: true }, { before({ server, action, context }) {
      if (action?.type === 'collect_all') { collects++; reads = 0; }
      if (!action && collects === 2 && ++reads === 2) {
        mutated = true;
        if (changed === 'stats') server.state.residents[0].stats = stats(10);
        if (changed === 'gear') server.state.residents[0].weaponId = 1;
        if (changed === 'population') server.state.residents.pop();
        if (changed === 'job') server.state.residents[0].roomId = 1;
        if (changed === 'radio') server.state.residents[10].locked = true;
        if (changed === 'stop') context.__fengbaoShelterAuto.stopRequested = true;
      }
    } });
    await result.tick(600000);
    assert.ok(mutated, changed);
    assert.ok(!result.actions.some(action => action.type === 'dismiss'), changed);
    await result.stop();
  }
});

test('人口优化遣散结果不明时停止，不自动重试或继续换人遣散', async () => {
  for (const failure of ['network', 'unchanged', '5xx']) {
    const state = populationFixture(); state.state.residents[0].stats = stats(5);
    state.state.residents[1].stats = stats(6);
    const result = await run(state, { population: populationOptions, birth: true }, { before({ server, action }) {
      if (action?.type !== 'dismiss') return;
      if (failure === 'network') throw new Error('网络中断');
      return { ok: failure === 'unchanged', status: failure === '5xx' ? 503 : 200, json: async () => ({ view: structuredClone(server) }) };
    } });
    await result.tick(600000);
    assert.equal(result.task.running, false, failure);
    assert.equal(result.actions.filter(action => action.type === 'dismiss').length, 1, failure);
    assert.match(result.task.logs.join('\n'), /请核对本次遣散结果/);
  }
});

test('人口优化拒绝无效参数，未创建任务前抛错', () => {
  for (const options of [{ total: 0 }, { total: 71 }, { total: 59.5 }, { minIdle: 1 }, { minIdle: 201 }, { enabled: 'true' }]) {
    const context = load();
    assert.throws(() => context.startShelterAuto(600, 6, false, 60, false, 'end', 4, 1, false,
      'auto', false, false, false, {}, false, false, [], false, false, '', 0, 'str', { enabled: true, ...options }), /人口优化/);
    assert.equal(context.__fengbaoShelterAuto, undefined);
  }
});

test('人口优化未开启时无效的禁用输入不阻止其他托管功能启动', async () => {
  const result = await run(populationFixture(), { population: { enabled: false, total: NaN, minIdle: 0 } });
  assert.equal(result.task.running, true);
  assert.equal(result.task.populationOptions.total, 60);
  assert.equal(result.task.populationOptions.minIdle, 5);
  await result.stop();
});

test('人口优化即使缩短托管间隔，连续遣散也必须间隔十分钟', async () => {
  const result = await run(populationFixture(), { population: populationOptions, interval: 60, birth: true });
  result.server.state.residents.push(person(20, { stats: stats(5) }), person(21, { stats: stats(6) }));
  await result.tick(60000);
  assert.deepEqual(result.actions.filter(action => action.type === 'dismiss').map(action => action.residentId), [20]);
  await result.tick(60000);
  assert.equal(result.actions.filter(action => action.type === 'dismiss').length, 1);
  await result.tick(540000);
  assert.deepEqual(result.actions.filter(action => action.type === 'dismiss').map(action => action.residentId), [20, 21]);
  await result.stop();
});

test('人口优化重新观察待岗，临时离开或返回时重新计时；普通事故暂停', async () => {
  const state = populationFixture(); state.state.residents[0].stats = stats(5);
  const result = await run(state, { population: populationOptions, interval: 60, birth: true });
  result.server.state.residents[0].roomId = 1;
  await result.tick(60000);
  result.server.state.residents[0].roomId = null;
  await result.tick(540000);
  assert.ok(!result.actions.some(action => action.type === 'dismiss'));
  result.server.state.rooms[1].incident = { kind: 'fire', since: 1 };
  await result.tick(600000);
  assert.ok(!result.actions.some(action => action.type === 'dismiss'));
  result.server.state.rooms[1].incident = null;
  await result.tick(60000);
  assert.deepEqual(result.actions.filter(action => action.type === 'dismiss').map(action => action.residentId), [1]);
  await result.stop();
});

test('人口优化保护待再次探险者和夜间延后救援者', async () => {
  for (const protection of ['dispatch', 'deferred']) {
    const state = populationFixture(); state.state.residents[0].stats = stats(5);
    state.state.resources.stimpak = 0;
    if (protection === 'deferred') state.serverTime = at(1);
    const result = await run(state, { population: populationOptions, birth: true });
    if (protection === 'dispatch') result.task.pendingDispatch[1] = { healed: true, residentId: 1, stimpaks: 999 };
    else result.task.incidentSnapshot = [{ residentId: 1, status: 'deferred', kind: 'rescue',
      originalRoomId: null, expectedRoomId: null, incidentRoomId: 3, incidentRoomType: 'door', incidentKind: 'raiders',
      incidentKey: JSON.stringify([3, 'raiders', 1]) }];
    if (protection === 'deferred') {
      result.server.state.rooms.push(room(3, 'door', { incident: { kind: 'raiders', since: 1 } }));
    }
    await result.tick(600000);
    assert.ok(!result.actions.some(action => action.type === 'dismiss'), protection);
    await result.stop();
  }
});

test('造神目标排除升级、施工、停电和事故，并计入外出成人与挂载预留', () => {
  const state = view([person(1, { name: '亲本★', roomId: 1, stats: stats(10, { per: 9 }) })],
    [room(1, 'training', { trainStat: 'str' }), room(2, 'training', { trainStat: 'per' })]);
  for (const changed of [{ upgradeAt: now + 1 }, { builtAt: now + 1 }, { unpowered: true }, { incident: {} }]) {
    const copy = structuredClone(state); Object.assign(copy.state.rooms[1], changed);
    assert.ok(!load().planShelterGod(copy).assignments.some(item => item.roomId === 2));
  }
  state.state.residents.push(person(2, { roomId: 2, away: {} }), person(3, { roomId: 2, away: {} }));
  assert.ok(!load().planShelterGod(state).assignments.some(item => item.roomId === 2));
  state.state.residents[1].roomId = null;
  const context = load({ __fengbaoDormAssignment: { monitoring: true, entries: [{ residentId: 2, originalRoomId: 2, status: 'waiting' }] } });
  assert.ok(!context.planShelterGod(state).assignments.some(item => item.roomId === 2));
});

test('托管训练魅力幸运默认关闭，可分别开启；练满允许属性者让出训练位', () => {
  const state = view([person(1, { roomId: 1, stats: stats(10, { cha: 9, lck: 9 }) })],
    [room(1, 'training', { trainStat: 'str' }), room(2, 'training', { trainStat: 'cha' }), room(3, 'training', { trainStat: 'lck' })]);
  const context = load();
  assert.equal(context.planShelterGod(state).assignments[0].roomId, null);
  assert.equal(context.planShelterGod(state, new Set(), false, false, { trainCharisma: true }).assignments[0].roomId, 2);
  assert.equal(context.planShelterGod(state, new Set(), false, false, { trainLuck: true }).assignments[0].roomId, 3);
});

test('同产品迁向高级房间时保护周常队员、外出占位和原岗预留', () => {
  const state = view([person(1, { roomId: 1 }), person(2, { roomId: 2, away: {} }), person(3, { roomId: 2, away: {} })],
    [room(1, 'power'), room(2, 'power', { level: 3 })]);
  const context = load();
  assert.equal(context.planRoomUpgrade(state).length, 0);
  state.state.residents.pop();
  assert.equal(context.planRoomUpgrade(state)[0].roomId, 2);
  state.state.quests = [{ team: [1] }];
  assert.equal(context.planRoomUpgrade(state).length, 0);
});

test('资源补缺可从电台调人，不抽训练室，不让其他资源转负', () => {
  const state = view([person(1, { roomId: 1 }), person(2, { roomId: 3 })],
    [room(1, 'radio'), room(2, 'diner'), room(3, 'training', { trainStat: 'str' })]);
  const context = load();
  const plan = plain(context.planResourceBalance(state));
  assert.equal(plan[0].residentId, 1);
  assert.equal(plan[0].roomId, 2);
  assert.ok(!plan.some(item => item.residentId === 2));
});

test('资源补缺按库存判断缺口：库存充足时不从废料回收站抽人，偏低时才补', () => {
  // 餐厅空着有人均 8/时的食物消耗；1000 份库存远高于上限 10%，不算缺口。
  const state = view([person(1, { roomId: 1 })], [room(1, 'scrap'), room(2, 'diner'), room(3, 'diner')],
    { resources: { scrap: 0, food: 1000, water: 1000, power: 1000 } });
  // 建了一间未值班的发电站：只供 1 人时电力产出为负。
  state.state.rooms.push(room(5, 'power', { floor: 5 }));
  const context = load();
  assert.equal(plain(context.planResourceBalance(state)).length, 0);
  state.state.resources.food = 10;
  const plan = plain(context.planResourceBalance(state));
  assert.equal(plan.length, 1);
  assert.equal(plan[0].residentId, 1);
  assert.equal(plan[0].roomId, 2);
});

test('练满居民上岗：电力富余时优先进未满的废料回收站，废料堆满且无缺口时留在门外', () => {
  const state = view([person(1, { roomId: 2, stats: stats(10) }), person(3, { stats: stats(10) })],
    [room(2, 'power', { level: 3 }), room(4, 'scrap')],
    { resources: { power: 1200, scrap: 0, food: 10000, water: 10000 } });
  const context = load();
  const plan = plain(context.planShelterGod(state, new Set(), false, true));
  assert.equal(plan.assignments.length, 1);
  assert.equal(plan.assignments[0].roomId, 4, '电力已富余，不把人塞回发电站');
  // 废料堆满后不再补废料回收站，也没有零件、医务室、电台空位，人留在门外。
  state.state.resources.scrap = 2100;
  assert.equal(plain(context.planShelterGod(state, new Set(), false, true)).assignments.length, 0);
});

test('产出为负但库存充足时不塞人、偏低时才补对应资源岗位', () => {
  const state = view([person(1, { stats: stats(10) })],
    [room(2, 'power'), room(3, 'diner')],
    { resources: { power: 1000, food: 5000, water: 5000, scrap: 10000 } });
  const context = load();
  // 电力、食物库存都高于上限 10%，空闲居民留在门外，不硬塞进发电站或餐厅。
  assert.equal(plain(context.planShelterGod(state, new Set(), false, true)).assignments.length, 0);
  state.state.resources.food = 10;
  const plan = plain(context.planShelterGod(state, new Set(), false, true));
  assert.equal(plan.assignments.length, 1);
  assert.equal(plan.assignments[0].roomId, 3);
});

test('日常服装分配保护周常队员和配对居民的装备', () => {
  const state = view([person(1, { roomId: 1 }), person(2, { outfitId: 1 })], [room(1, 'power')],
    { items: [{ id: 1, slot: 'outfit', name: '力量服', bonus: { str: 7 } }], quests: [{ team: [2] }] });
  assert.equal(load().planOutfits(state).changes.length, 0);
  state.state.quests = [];
  assert.equal(load().planOutfits(state).changes.length, 1);
});

test('日常服装全局分配允许在岗居民转交给更高等级岗位，儿童装备保持', () => {
  const state = view([person(1, { roomId: 1, outfitId: 1 }), person(2, { roomId: 2 }),
    person(3, { adultAt: now + 1000, outfitId: 2 })], [room(1, 'power'), room(2, 'power', { level: 3 })],
  { items: [{ id: 1, slot: 'outfit', name: '力量服', bonus: { str: 5 } }, { id: 2, slot: 'outfit', bonus: { str: 7 } }] });
  const changes = plain(load().planOutfits(state).changes);
  assert.equal(changes.length, 1);
  assert.equal(changes[0].residentId, 2); assert.equal(changes[0].itemId, 1);
});

test('自动升级可独立运行，按自定顺序升级并保护挂载预留原岗', async () => {
  const state = view([], [room(1, 'power'), room(2, 'scrap')], { resources: { scrap: 10000, parts: 100 } });
  const result = await run(state, { upgrade: true, upgradeOrder: ['scrap', 'power'] });
  assert.deepEqual(result.actions.filter(action => action.type === 'upgrade').map(action => action.roomId), [2]);
  await result.tick();
  assert.deepEqual(result.actions.filter(action => action.type === 'upgrade').map(action => action.roomId), [2, 1]);
  await result.tick();
  assert.equal(result.actions.filter(action => action.type === 'upgrade').length, 2);
  await result.stop();
  state.state.residents.push(person(1));
  const guarded = await run(state, { upgrade: true, upgradeOrder: ['power', 'scrap'] }, { globals: {
    __fengbaoDormAssignment: { monitoring: true, entries: [{ residentId: 1, originalRoomId: 1, status: 'waiting' }] }
  } });
  assert.deepEqual(guarded.actions.filter(action => action.type === 'upgrade').map(action => action.roomId), [2]);
  await guarded.stop();
});

test('自动升级保留施工位限制，挖层与造服装可独立于房间施工推进', async () => {
  const state = view([person(1, { roomId: 3 })], [room(1, 'power', { upgradeAt: now + 10000 }),
    room(2, 'scrap', { builtAt: now + 10000 }), room(3, 'tailor', { level: 3 })],
  { depth: 2, resources: { scrap: 10000, parts: 100 } });
  const result = await run(state, { upgrade: true, dig: true, craft: true });
  assert.deepEqual(result.actions.filter(action => ['dig', 'craft', 'upgrade', 'rush'].includes(action.type)),
    [{ type: 'dig' }, { type: 'craft', roomId: 3, tier: 6 }]);
  await result.stop();
});

test('关闭房间升级子开关后不升级房间，挖层和造服装仍照常进行', async () => {
  const state = view([person(1, { roomId: 3 })], [room(1, 'power'), room(2, 'scrap'),
    room(3, 'tailor', { level: 3 })], { depth: 2, resources: { scrap: 10000, parts: 100 } });
  const result = await run(state, { upgrade: true, upgradeRoom: false, dig: true, craft: true });
  const types = result.actions.map(action => action.type);
  assert.ok(types.includes('dig'), '仍会自动挖层');
  assert.ok(types.includes('craft'), '仍会自动造服装');
  assert.ok(!types.includes('upgrade'), '不应升级任何房间');
  await result.stop();
  // 只开造服装、关闭房间升级时，服装仍会自动制作。
  const onlyCraft = await run(state, { upgrade: true, upgradeRoom: false, dig: false, craft: true });
  assert.ok(onlyCraft.actions.some(action => action.type === 'craft'));
  assert.ok(!onlyCraft.actions.some(action => action.type === 'dig'));
  assert.ok(!onlyCraft.actions.some(action => action.type === 'upgrade'));
  await onlyCraft.stop();
});


test('预留挖下一层废料：没攒够下一层费用时不升级、不建造、不造服装', async () => {
  const ctx = load();
  // 深度 3 已挖好，挖第 4 层需 ceil(120×4^1.4)=836 废料。当前只有 600 废料：
  // 打开预留后，升级发电站（1500）、目标建造发电站、造 6 档服装（3920）都不能花这笔钱。
  assert.equal(ctx.shelterDigReserve(true, true, 3, null), 836);
  assert.equal(ctx.shelterDigReserve(false, true, 3, null), 0);
  assert.equal(ctx.shelterDigReserve(true, false, 3, null), 0);
  const state = view([person(1, { roomId: 3 })], [
    room(1, 'power'), room(2, 'scrap'), room(3, 'tailor', { level: 3 }),
    room(4, 'elevator', { floor: 3, col: 1 }), room(5, 'elevator', { floor: 1, col: 1 }),
  ], { depth: 3, resources: { scrap: 600, parts: 100 } });
  const result = await run(state, { upgrade: true, dig: true, craft: true, digReserve: true,
    target: true, targetQueue: [{ room: 'power', count: 1, trainStat: null }], upgradeOrder: ['power'] });
  assert.equal(result.actions.filter(action => action.type === 'upgrade').length, 0, '没攒够下一层费用时不应升级');
  assert.equal(result.actions.filter(action => action.type === 'craft').length, 0, '没攒够下一层费用时不应造服装');
  await result.stop();
  // 同状态只开目标建造：目标建造也不能把这笔废料花掉。
  const buildState = view([], [room(1, 'elevator', { floor: 1, col: 1 }), room(2, 'power'), room(3, 'scrap')],
    { depth: 3, resources: { scrap: 1000, parts: 100 } });
  // 总废料 1000：预留 836 后只剩 164，目标建造下一格也要花这笔钱，所以这一格不应提交；
  // 升级 1 级发电站需要 1500，更不够。
  const building = await run(buildState, { upgrade: true, dig: true, digReserve: true,
    target: true, targetQueue: [{ room: 'power', count: 1, trainStat: null }], upgradeOrder: ['power'] });
  const spent = building.actions.filter(action => ['build', 'upgrade', 'craft'].includes(action.type));
  assert.equal(spent.length, 0, '预留期间不应消耗废料去建造、升级或造服装');
  // 预留拦住后日志 quiet 提示可能因节流不写入，这里只确认没有花费废料的动作。
  await building.stop();
  // 同配置但不勾选预留：升级照常进行（对照）。
  const plain = await run(view([person(1, { roomId: 3 })], [room(1, 'power'), room(2, 'scrap'), room(3, 'tailor', { level: 3 }),
    room(4, 'elevator', { floor: 3, col: 1 })], { depth: 3, resources: { scrap: 6000, parts: 100 } }),
  { upgrade: true, dig: false, digReserve: false, upgradeOrder: ['power'] });
  assert.ok(plain.actions.some(action => action.type === 'upgrade'), '关闭预留时升级不受影响');
  await plain.stop();
});

test('预留挖下一层废料：正在挖的层也预留下一层费用，挖好后正好接着挖', async () => {
  const ctx = load();
  // 正在挖第 3 层（digging.floor=3），挖完第 4 层需 836 废料；与深度 3 已挖好时的预算是同一笔钱。
  assert.equal(ctx.shelterDigReserve(true, true, 2, { floor: 3 }), 836);
  const state = view([person(1, { roomId: 3 })], [
    room(1, 'power'), room(2, 'scrap'), room(3, 'tailor', { level: 3 }),
  ], { depth: 2, resources: { scrap: 1000, parts: 100 }, digging: { floor: 3 } });
  const result = await run(state, { upgrade: true, dig: true, craft: true, digReserve: true, upgradeOrder: ['power'] });
  assert.equal(result.actions.filter(action => action.type === 'upgrade').length, 0, '正在挖层时升级会动预留');
  assert.equal(result.actions.filter(action => action.type === 'craft').length, 0, '正在挖层时造服装会动预留');
  await result.stop();
  // 本层挖好（depth 3）、废料已备齐第 4 层（836），还多出 264：挖层优先，这一轮先挖下一层。
  const ready = await run(view([person(1, { roomId: 3 })], [room(1, 'power'), room(2, 'scrap'),
    room(3, 'tailor', { level: 3 }), room(4, 'elevator', { floor: 3, col: 1 })],
  { depth: 3, resources: { scrap: 1100, parts: 100 } }),
  { upgrade: true, dig: true, craft: true, digReserve: true, upgradeOrder: ['power'] });
  assert.deepEqual(ready.actions.filter(action => ['dig', 'upgrade', 'craft'].includes(action.type)).map(action => action.type), ['dig']);
  await ready.stop();
  // 挖好后只剩 264，不够下一层；接下来非挖层轮次里，预留仍在（264 < 下一层 1266），升级和造服装继续停手。
  const after = await run(view([person(1, { roomId: 3 })], [room(1, 'power'), room(2, 'scrap'),
    room(3, 'tailor', { level: 3 }), room(4, 'elevator', { floor: 4, col: 1 })],
  { depth: 4, resources: { scrap: 1000, parts: 100 } }),
  { upgrade: true, dig: true, craft: true, digReserve: true, upgradeOrder: ['power'] });
  // 第 4 层已挖好，第 5 层需 120×5^1.4=1141；当前 1000 不够，升级和造服装都必须停手（挖层尝试不超过一次）。
  assert.equal(after.actions.filter(action => action.type === 'upgrade' || action.type === 'craft').length, 0,
    '下一层费用没攒够时，预留仍要拦住升级和造服装');
  assert.ok(after.actions.filter(action => action.type === 'dig').length <= 1, '挖层不会重复提交');
  await after.stop();
  // 正在挖第 3 层、当前废料 600 已够第 3 层费用（560），但下一层第 4 层要 836：
  // 升级 1 级废料回收站（需 250）本可负担，但不能动这笔预留；造服装同样不能。
  const diggingState = view([person(1, { roomId: 3 }), person(2, { roomId: 2 })], [
    room(1, 'power'), room(2, 'scrap'), room(3, 'tailor', { level: 3 }),
  ], { depth: 2, resources: { scrap: 600, parts: 100 }, digging: { floor: 3 } });
  const digging = await run(diggingState, { upgrade: true, dig: true, craft: true, digReserve: true, upgradeOrder: ['scrap'] });
  assert.equal(digging.actions.filter(action => action.type === 'upgrade' || action.type === 'craft').length, 0,
    '正在挖层时，升级和造服装不能花掉下一层的预留');
  await digging.stop();
});

test('自动退休：开启后 50 级居民自动退休，未满级/关闭开关/外出/锁定时不退休', async () => {
  const base = () => view([
    person(1, { roomId: 1, xp: 10000 }),
    person(2, { roomId: 1, xp: 7202 }),
    person(3, { roomId: null, xp: 12000 }),
    person(4, { roomId: 1, xp: 20000, away: { since: now - 60000 } }),
    person(5, { roomId: 1, xp: 10000, deadAt: now - 1000 }),
    person(6, { roomId: 1, xp: 10000, locked: true }),
    person(7, { roomId: 1, xp: 10000, giftOffer: { until: now + 60000 } }),
  ], [room(1, 'power'), room(2, 'scrap')], { resources: { scrap: 100, parts: 100 } });
  // 关闭开关：一个都不退。
  const off = await run(base(), { retire: false });
  assert.equal(off.actions.filter(action => action.type === 'retire').length, 0);
  await off.stop();
  // 开启开关：首轮只退 1 人，优先在岗居民（ID 1，满级）；下一轮继续退待岗的 ID 3。
  const on = await run(base(), { retire: true });
  const retires = () => on.actions.filter(action => action.type === 'retire').map(action => action.residentId);
  assert.deepEqual(retires(), [1], '首轮最多退休 1 人');
  await on.tick(60000);
  assert.deepEqual(retires(), [1, 3], '下一轮继续退下一名满级居民（待岗的 ID 3）');
  await on.tick(60000);
  assert.deepEqual(retires(), [1, 3], '外出(ID 4)、死亡(ID 5)、锁定(ID 6)、赠送中(ID 7)、未满级(ID 2)都不退休');
  assert.ok(!on.server.state.residents.some(item => item.id === 1 || item.id === 3));
  assert.ok(on.server.state.residents.some(item => item.id === 2), '49 级（经验 7202）居民保留');
  assert.match(on.task.logs.join('\n'), /自动退休：居民-001（ID 1）已达 50 级，已退休（\+6 传承）/);
  // 外出的居民回避难所后下一轮退休。
  on.server.state.residents.find(item => item.id === 4).away = null;
  await on.tick(60000);
  assert.deepEqual(retires(), [1, 3, 4]);
  await on.stop();
});

test('自动退休：退休失败后 30 分钟内不再重试，其他满级居民照常退休', async () => {
  // 明确的 4xx 业务错误不重试，直接记冷却 30 分钟；ID 2 下一轮照常退休。
  let fail = true;
  const state = view([person(1, { roomId: 1, xp: 10000 }), person(2, { roomId: 1, xp: 10000 })],
    [room(1, 'power'), room(2, 'scrap')], { resources: { scrap: 100, parts: 100 } });
  const result = await run(state, { retire: true }, {
    before: ({ action }) => {
      if (action?.type === 'retire' && action.residentId === 1 && fail) return { ok: false, status: 400, redirected: false,
        json: async () => ({ error: '模拟失败' }) };
    },
  });
  const count = id => result.actions.filter(action => action.type === 'retire' && action.residentId === id).length;
  assert.equal(count(1), 1, 'ID 1 第一次尝试失败');
  assert.match(result.task.logs.join('\n'), /自动退休：居民-001（ID 1）退休失败.*30 分钟内跳过/);
  assert.equal(result.task.retireBlocked[1], now + 30 * 60000, '记录了冷却到期时间（测试时钟 30 分钟后）');
  await result.tick(60000);
  assert.equal(count(1), 1, '30 分钟内跳过 ID 1');
  assert.equal(count(2), 1, 'ID 2 照常退休');
  fail = false;
  await result.tick(60000);
  assert.equal(count(1), 1, '仍在 30 分钟冷却内');
  assert.ok(!result.task.retireBlocked[2], '成功退休的居民不保留冷却记录');
  await result.stop();
});

test('自动升级包含垃圾分拣站和进阶建筑，进阶建筑默认排在最后', async () => {
  const context = load();
  assert.equal(context.shelterUpgradeGroups.indexOf('sorter'), 13);
  assert.equal(context.shelterUpgradeGroups[12], 'radio');
  assert.equal(context.shelterUpgradeGroups.at(-1), 'awakening_pod');
  assert.equal(context.shelterUpgradeGroups.length, 27);
  const state = view([], [room(1, 'sorter')], { resources: { scrap: 10000, parts: 100 } });
  const result = await run(state, { upgrade: true, upgradeOrder: ['sorter'] });
  assert.deepEqual(result.actions.filter(action => action.type === 'upgrade').map(action => action.roomId), [1]);
  await result.stop();
});

test('进阶建筑按玩法等级和科技解锁才提交建造，未解锁时队列停在该项', async () => {
  for (const [roomType, level, techs, expected] of [
    ['fusion_reactor', 10, ['tech_fusion_core'], 1], ['fusion_reactor', 10, [], 0], ['fusion_reactor', 9, ['tech_fusion_core'], 0],
    ['smelter', 8, [], 1], ['smelter', 7, [], 0], ['awakening_pod', 12, ['tech_awakening_lab'], 1]]) {
    const state = view([], [room(1, 'elevator', { floor: 1, col: 1 })],
      { depth: 6, resources: { scrap: 10000 }, progress: { level } });
    state.env.unlockedTechs = techs;
    const result = await run(state, { target: true, targetRoom: roomType, targetCount: 1 });
    if (expected) assert.equal(result.actions.filter(action => action.type === 'build').length, 1, `${roomType} ${level} ${techs}`);
    else {
      // 首轮可能被游戏页面里的其他任务占用而跳过；未解锁时一整轮后仍然不提交建造。
      await result.tick();
      await result.tick();
      assert.ok(!result.actions.some(action => action.type === 'build'), `${roomType} ${level}`);
      const context = load();
      assert.notEqual(context.shelterBuildUnlockReason({ ...state, serverTime: at(12) }, roomType), '',
        `${roomType} ${level} ${techs} 应当未解锁`);
    }
    await result.stop();
  }
});

test('无人机港有人值班且正常供电时施工上限提升到四个', async () => {
  const build = rooms => view([person(1, { roomId: rooms.find(room => room.type === 'drone_bay')?.id ?? 0 }), person(2), person(3),
    person(4)], rooms, { depth: 10, resources: { scrap: 10000 } });
  const rooms = [room(1, 'elevator', { floor: 1, col: 1 }), room(2, 'drone_bay', { floor: 1, col: 2 }),
    room(3, 'power', { floor: 2, col: 2 }), room(4, 'water', { floor: 3, col: 2 })];
  for (const [drone, expected] of [[{ type: 'drone_bay', floor: 1, col: 2, level: 1 }, 4],
    [{ type: 'drone_bay', floor: 1, col: 2, level: 1, unpowered: true }, 3],
    [{ type: 'drone_bay', floor: 1, col: 2, level: 1, sleeping: true }, 3]]) {
    const state = build(rooms);
    Object.assign(state.state.rooms[1], { builtAt: 0, upgradeAt: null, incident: null, unpowered: false, sleeping: false }, drone);
    const context = load();
    assert.equal(context.shelterConstructionLimit(state), expected, JSON.stringify(drone));
  }
});

test('服装图鉴高档集齐后制作下一档，资源不足及停电工坊等待', async () => {
  for (const blocked of ['none', 'resource', 'unpowered']) {
    const state = view([person(1, { roomId: 1 })], [room(1, 'tailor', { level: 3, unpowered: blocked === 'unpowered' })],
    { resources: { scrap: blocked === 'resource' ? 0 : 10000, parts: 100 },
      codex: { items: ['工装', '侦察斗篷', '白大褂', '演出服', '护甲', '幸运夹克', '轻行服'].map(base => `星核${base}/6`) } });
    const result = await run(state, { upgrade: true, craft: true });
    assert.deepEqual(result.actions.filter(action => action.type === 'craft'), blocked === 'none' ? [{ type: 'craft', roomId: 1, tier: 5 }] : []);
    await result.stop();
  }
});

test('服装图鉴包含轻行服，缺该款 6 档时继续制作 6 档', async () => {
  const six = ['工装', '侦察斗篷', '白大褂', '演出服', '护甲', '幸运夹克'];
  for (const [bases, tier] of [[six, 6], [[...six, '轻行服'], 5]]) {
    const state = view([person(1, { roomId: 1 })], [room(1, 'tailor', { level: 3 })],
    { resources: { scrap: 10000, parts: 100 }, codex: { items: bases.map(base => `星核${base}/6`) } });
    const result = await run(state, { upgrade: true, craft: true });
    assert.deepEqual(result.actions.filter(action => action.type === 'craft'), [{ type: 'craft', roomId: 1, tier }]);
    await result.stop();
  }
});

test('定向造服装携带款式，只按该款式图鉴选档并校验制作记录', async () => {
  // 其他款式 6 档齐全，但工装缺 6 档：定向工装应造 6 档，而不是跟着整体图鉴降到 5 档。
  const others = ['侦察斗篷', '白大褂', '演出服', '护甲', '幸运夹克', '轻行服'].map(base => `星核${base}/6`);
  const state = view([person(1, { roomId: 1 })], [room(1, 'tailor', { level: 3 })],
    { resources: { scrap: 10000, parts: 100 }, codex: { items: others } });
  const result = await run(state, { upgrade: true, craft: true, craftStat: 'str' });
  assert.deepEqual(result.actions.filter(action => action.type === 'craft'),
    [{ type: 'craft', roomId: 1, tier: 6, outfitStat: 'str' }]);
  assert.equal(plain(result.server.state.rooms[0].craft).outfitStat, 'str');
  await result.stop();
});

test('指定款式各档集齐后持续定向制作 6 档，不受其他款式缺口影响', async () => {
  const prefixes = ['破旧', '普通', '结实', '精良', '改装', '传奇', '星核'];
  const state = view([person(1, { roomId: 1 })], [room(1, 'tailor', { level: 3 })],
    { resources: { scrap: 10000, parts: 100 },
      codex: { items: prefixes.map((prefix, tier) => `${prefix}轻行服/${tier}`) } });
  const result = await run(state, { upgrade: true, craft: true, craftStat: 'agi' });
  assert.deepEqual(result.actions.filter(action => action.type === 'craft'),
    [{ type: 'craft', roomId: 1, tier: 6, outfitStat: 'agi' }]);
  await result.stop();
});

test('定向制作按更高成本检查资源，资源不足时等待', async () => {
  for (const [scrap, parts, crafted] of [[5880, 37, false], [5880, 38, true]]) {
    const state = view([person(1, { roomId: 1 })], [room(1, 'tailor', { level: 3 })],
      { resources: { scrap, parts }, codex: { items: [] } });
    const result = await run(state, { upgrade: true, craft: true, craftStat: 'lck' });
    assert.equal(result.actions.some(action => action.type === 'craft'), crafted);
    // 恰好够成本时开工并扣到 0；差 1 零件时不动资源。
    assert.equal(result.server.state.resources.scrap, crafted ? 0 : 5880);
    assert.equal(result.server.state.resources.parts, crafted ? 0 : 37);
    await result.stop();
  }
});

test('随机与定向制作同时计入改装台折扣，单工坊和多工坊均按预算开工', async () => {
  for (const craftMulti of [false, true]) for (const craftStat of ['', 'str']) for (const shortage of [false, true]) {
    const scrap = (craftStat ? 4998 : 3332) - Number(shortage);
    const parts = craftStat ? 32 : 20;
    const state = view([person(1, { roomId: 1 }), person(2, { roomId: 2 })],
      [room(1, 'tailor', { level: 3, floor: 1, col: 2 }), room(2, 'mod_bench', { floor: 1, col: 3 })],
      { resources: { scrap, parts }, codex: { items: [] } });
    const result = await run(state, { upgrade: true, craft: true, craftMulti, craftStat });
    try {
      assert.equal(result.actions.some(action => action.type === 'craft'), !shortage);
      assert.equal(result.server.state.resources.scrap, shortage ? scrap : 0);
      assert.equal(result.server.state.resources.parts, shortage ? parts : 0);
    } finally { await result.stop(); }
  }
});

test('多工坊定向制作时每间工坊都携带指定款式', async () => {
  const state = view([person(1, { roomId: 1 }), person(2, { roomId: 2 }), person(3, { roomId: 3 })],
    [room(1, 'tailor', { level: 3 }), room(2, 'tailor', { level: 3 }), room(3, 'tailor', { level: 3 })],
    { resources: { scrap: 30000, parts: 200 }, codex: { items: [] } });
  const result = await run(state, { upgrade: true, craft: true, craftMulti: true, craftStat: 'cha' });
  assert.deepEqual(result.actions.filter(action => action.type === 'craft'), [
    { type: 'craft', roomId: 1, tier: 6, outfitStat: 'cha' },
    { type: 'craft', roomId: 2, tier: 6, outfitStat: 'cha' },
    { type: 'craft', roomId: 3, tier: 6, outfitStat: 'cha' }]);
  assert.equal(result.server.state.rooms.filter(room => room.craft?.outfitStat === 'cha').length, 3);
  await result.stop();
});

test('自动定向按图鉴缺口选择缺失款式，不再随机', async () => {
  const bases = ['工装', '侦察斗篷', '白大褂', '演出服', '护甲', '幸运夹克'].map(base => `星核${base}/6`);
  const state = view([person(1, { roomId: 1 })], [room(1, 'tailor', { level: 3 })],
    { resources: { scrap: 10000, parts: 100 }, codex: { items: bases } });
  const result = await run(state, { upgrade: true, craft: true, craftStat: 'auto' });
  assert.deepEqual(result.actions.filter(action => action.type === 'craft'),
    [{ type: 'craft', roomId: 1, tier: 6, outfitStat: 'agi' }]);
  assert.equal(plain(result.server.state.rooms[0].craft).outfitStat, 'agi');
  await result.stop();
});

test('自动定向多工坊时同一档每种缺失款式只开一件', async () => {
  const state = view([person(1, { roomId: 1 }), person(2, { roomId: 2 }), person(3, { roomId: 3 })],
    [room(1, 'tailor', { level: 3 }), room(2, 'tailor', { level: 3 }), room(3, 'tailor', { level: 3 })],
    { resources: { scrap: 30000, parts: 200 }, codex: { items: [] } });
  const result = await run(state, { upgrade: true, craft: true, craftMulti: true, craftStat: 'auto' });
  assert.deepEqual(result.actions.filter(action => action.type === 'craft'), [
    { type: 'craft', roomId: 1, tier: 6, outfitStat: 'str' },
    { type: 'craft', roomId: 2, tier: 6, outfitStat: 'per' },
    { type: 'craft', roomId: 3, tier: 6, outfitStat: 'int' }]);
  await result.stop();
});

test('自动定向跳过已在制作的款式，该档缺口都在制作中时等待', async () => {
  const bases = ['工装', '侦察斗篷', '白大褂', '演出服', '护甲', '幸运夹克'].map(base => `星核${base}/6`);
  const state = view([person(1, { roomId: 1 }), person(2, { roomId: 2 }), person(3, { roomId: 3 })],
    [room(1, 'tailor', { level: 3, craft: { tier: 6, outfitStat: 'agi', doneAt: now + 3600000 } }),
      room(2, 'tailor', { level: 3 }), room(3, 'tailor', { level: 3 })],
    { resources: { scrap: 30000, parts: 200 }, codex: { items: bases } });
  const result = await run(state, { upgrade: true, craft: true, craftMulti: true, craftStat: 'auto' });
  assert.deepEqual(result.actions.filter(action => action.type === 'craft'), []);
  // 首次检查的静默日志会被节流，推进到下一轮后再确认等待提示。
  await result.tick(1900000);
  assert.match(result.task.logs.join('\n'), /均已在制作中/);
  await result.stop();
});

test('自动定向在图鉴集齐后恢复随机制作 6 档', async () => {
  const prefixes = ['破旧', '普通', '结实', '精良', '改装', '传奇', '星核'];
  const bases = ['工装', '侦察斗篷', '白大褂', '演出服', '护甲', '幸运夹克', '轻行服'];
  const state = view([person(1, { roomId: 1 })], [room(1, 'tailor', { level: 3 })],
    { resources: { scrap: 10000, parts: 100 },
      codex: { items: prefixes.flatMap((prefix, tier) => bases.map(base => `${prefix}${base}/${tier}`)) } });
  const result = await run(state, { upgrade: true, craft: true, craftStat: 'auto' });
  assert.deepEqual(result.actions.filter(action => action.type === 'craft'),
    [{ type: 'craft', roomId: 1, tier: 6 }]);
  await result.stop();
});

test('自动定向按定向成本检查资源，资源不足时等待', async () => {
  const bases = ['工装', '侦察斗篷', '白大褂', '演出服', '护甲', '幸运夹克'].map(base => `星核${base}/6`);
  for (const [scrap, parts, crafted] of [[5880, 37, false], [5880, 38, true]]) {
    const state = view([person(1, { roomId: 1 })], [room(1, 'tailor', { level: 3 })],
      { resources: { scrap, parts }, codex: { items: bases } });
    const result = await run(state, { upgrade: true, craft: true, craftStat: 'auto' });
    assert.equal(result.actions.some(action => action.type === 'craft'), crafted);
    assert.equal(result.server.state.resources.scrap, crafted ? 0 : 5880);
    assert.equal(result.server.state.resources.parts, crafted ? 0 : 37);
    await result.stop();
  }
});

test('多工坊同时制作默认关闭时仍只制作一件', async () => {
  const state = view([person(1, { roomId: 1 }), person(2, { roomId: 2 }), person(3, { roomId: 3 })],
    [room(1, 'tailor', { level: 3 }), room(2, 'tailor', { level: 3 }), room(3, 'tailor', { level: 3 })],
    { resources: { scrap: 20000, parts: 200 } });
  const result = await run(state, { upgrade: true, craft: true });
  assert.deepEqual(result.actions.filter(action => action.type === 'craft'), [
    { type: 'craft', roomId: 1, tier: 6 }]);
  assert.equal(result.actions.filter(action => action.type === 'assign').length, 0);
  await result.stop();
});

test('自动造服装让多间有居民的服装工坊同时制作', async () => {
  const state = view([person(1, { roomId: 1 }), person(2, { roomId: 2 }), person(3, { roomId: 3 })],
    [room(1, 'tailor', { level: 3 }), room(2, 'tailor', { level: 3 }), room(3, 'tailor', { level: 3 })],
    { resources: { scrap: 20000, parts: 200 } });
  const result = await run(state, { upgrade: true, craft: true, craftMulti: true });
  assert.deepEqual(result.actions.filter(action => action.type === 'craft'), [
    { type: 'craft', roomId: 1, tier: 6 }, { type: 'craft', roomId: 2, tier: 6 },
    { type: 'craft', roomId: 3, tier: 6 }]);
  assert.equal(result.actions.filter(action => action.type === 'assign').length, 0);
  assert.equal(result.server.state.rooms.filter(room => room.craft).length, 3);
  await result.stop();
});

test('自动造服装用一名居民依次给多间空工坊开工', async () => {
  const state = view([person(1, { roomId: 1 })],
    [room(1, 'tailor', { level: 3 }), room(2, 'tailor', { level: 3 }), room(3, 'tailor', { level: 3 })],
    { resources: { scrap: 20000, parts: 200 } });
  const result = await run(state, { upgrade: true, craft: true, craftMulti: true });
  assert.deepEqual(result.actions.filter(action => ['assign', 'craft'].includes(action.type))
    .map(action => [action.type, action.roomId]), [
      ['craft', 1], ['assign', 2], ['craft', 2], ['assign', 3], ['craft', 3]]);
  assert.equal(result.server.state.residents[0].roomId, 3);
  assert.equal(result.server.state.rooms.filter(room => room.craft).length, 3);
  await result.stop();
});

test('服装工坊无人且废料已堆满时从废料回收站临时借人，开工后立即回岗', async () => {
  const state = view([person(1, { roomId: 2, stats: stats(5, { end: 3 }) })],
    [room(1, 'tailor', { level: 3 }), room(2, 'scrap')],
    { resources: { scrap: 10000, parts: 100 } });
  const result = await run(state, { upgrade: true, craft: true });
  assert.deepEqual(result.actions.filter(action => ['assign', 'craft'].includes(action.type))
    .map(action => [action.type, action.roomId]), [['assign', 1], ['craft', 1], ['assign', 2]]);
  assert.equal(result.server.state.residents[0].roomId, 2);
  assert.equal(result.server.state.rooms.find(room => room.id === 1).craft.tier, 6);
  await result.stop();
});

test('多工坊同时制作时从废料回收站借人，每开一间立即回岗', async () => {
  const state = view([person(1, { roomId: 4 }), person(2, { roomId: 4 })],
    [room(1, 'tailor', { level: 3 }), room(2, 'tailor', { level: 3 }), room(3, 'tailor', { level: 3 }),
      room(4, 'scrap')],
    { resources: { scrap: 30000, parts: 200 } });
  const result = await run(state, { upgrade: true, craft: true, craftMulti: true });
  assert.deepEqual(result.actions.filter(action => ['assign', 'craft'].includes(action.type))
    .map(action => [action.type, action.roomId]), [
      ['assign', 1], ['craft', 1], ['assign', 4],
      ['assign', 2], ['craft', 2], ['assign', 4],
      ['assign', 3], ['craft', 3], ['assign', 4]]);
  assert.ok(result.server.state.residents.every(resident => resident.roomId === 4));
  assert.equal(result.server.state.rooms.filter(room => room.craft).length, 3);
  await result.stop();
});

test('服装工坊无人且没有可借调居民时等待，不提交制作', async () => {
  const state = view([person(1, { roomId: 2 }), person(2, { roomId: 2 })],
    [room(1, 'tailor', { level: 3 }), room(2, 'diner')],
    { resources: { scrap: 10000, parts: 100 } });
  const result = await run(state, { upgrade: true, craft: true });
  assert.deepEqual(result.actions.filter(action => ['assign', 'craft'].includes(action.type)), []);
  await result.tick(600000);
  await result.tick(600000);
  assert.match(result.task.logs.join('\n'), /没有可调用的待岗居民、服装工坊居民或废料回收站居民/);
  await result.stop();
});
// 正在挖层时，预计产出（净产率 × 剩余时间）事先算进“可用废料”：当前废料 + 预计产出 扣掉下一层预留后
// 够付本件成本，就提前借人开工；不够就等。挖第 3 层还剩 1 小时，废料站 1 人（3 级房 1 格、属性 10、心情 100）
// 时 25.2/时 → 预计产出 25.2；预留 = 挖完第 3 层后第 4 层费用 836；6 档随机一件 3920。
// 边界：3920 + 836 − 25.2 = 4730.8，所以 scrap = 4730 不足，4731 刚好够。
test('正在挖层时按“当前废料 + 预计产出 − 下一层预留”判断够不够借人开工', async () => {
  for (const [multi, scrap, crafted] of [[false, 4730, false], [true, 4730, false], [false, 4731, true], [true, 4731, true]]) {
    const state = view([person(1, { roomId: 2, stats: stats(10) })],
      [room(1, 'tailor', { level: 3 }), room(2, 'scrap', { level: 3, width: 1, floor: 2 }),
        room(3, 'storage', { level: 3, floor: 3, width: 6 })],
      { depth: 2, digging: { floor: 3, doneAt: at(12) + 3600000 }, resources: { scrap, parts: 200 } });
    state.serverTime = at(12);
    const result = await run(state, { upgrade: true, dig: true, craft: true, craftMulti: multi, digReserve: true });
    // 工坊没人时先取开工居民（借到人）再判断资源；被拦住后不提交制作，也不应留下借调动作。
    // 第一轮（挖层中）就应判断是否够；不够时它不会开工，多推进一轮也不会。
    const craftedNow = result.server.state.rooms.some(item => item.craft);
    assert.equal(craftedNow, crafted, `multi=${multi} scrap=${scrap} 动作=${result.actions.map(a => a.type).join(',')}`);
    assert.equal(result.actions.filter(action => action.type === 'craft').length, crafted ? 1 : 0);
    if (!crafted) await result.tick(60000);
    const log = result.task.logs.join('\n');
    if (!crafted) {
      assert.equal(result.server.state.rooms.some(item => item.craft), false, '推进一轮仍不应开工');
      assert.match(log, /正在挖第 3 层期间预计产出/, '拒绝借人时日志带上预计产量');
    } else {
      assert.match(log, /自动造服装：服装工坊/);
    }
    await result.stop();
  }
});
// 没有正在挖层时不做预计：当前废料就必须够。同样 4735，挖层已结束（无 digging）就不该借人开工。
test('没在挖层时不把未来产出算进来，废料不够本件成本仍等待', async () => {
  const state = view([person(1, { roomId: 2, stats: stats(10) })],
    [room(1, 'tailor', { level: 3 }), room(2, 'scrap', { level: 3, width: 1, floor: 2 }),
      room(3, 'storage', { level: 3, floor: 3, width: 6 })],
    { depth: 2, resources: { scrap: 4735, parts: 200 } });
  state.serverTime = at(12);
  const result = await run(state, { upgrade: true, dig: true, craft: true, digReserve: true });
  // 没在挖：先 dig 第 3 层（花费 560），之后剩余 4175 < 3920+836 同轮不造服装。
  assert.ok(result.actions.some(action => action.type === 'dig'));
  assert.ok(!result.actions.some(action => action.type === 'craft'));
  await result.stop();
});

// 预估不够所有任务时（升级 + 挖下一层 + 多件服装）优先挖下一层：服装只能花“可用废料 − 挖下一层预留 − 升级需求”。
// 场景一：正在挖第 3 层还剩 1 小时（预计产出 25.2），6 档随机一件 3920，挖完第 3 层后第 4 层需 836，
// 发电站 1→2 级需 250、排在升级顺序首位。合计需求 3920+836+250 = 5006，
// 可用 = 当前废料 + 25.2 ≥ 5006 → 当前废料 ≥ 4980.8，所以 4980 不够、4981 刚好够。
// 服装应等待（日志说明升级需 250、优先挖下一层）；废料到 4981 刚好够时才开工。
// 场景二：挖第 3 层期间开多工坊，3 间空的时装工坊（彼此独立）。每件都要扣掉“挖下一层预留 + 升级需求”后仍够：
// 第 1 件需 3920+836+250 = 5006 → 当前 ≥ 4980.8（4981 起）；第 2 件再需 3920 → 当前 ≥ 8900.8（8901 起）；
// 第 3 件再需 3920 → 当前 ≥ 12820.8（12821 起）。不够时只开够得着的件数，剩下的让位给挖下一层和升级。
test('预估不够所有任务时优先挖下一层，服装排在挖层和已开启的升级之后', async () => {
  const rooms = () => [room(1, 'tailor', { level: 3, floor: 1 }), room(2, 'scrap', { level: 3, width: 1, floor: 2 }),
    room(3, 'storage', { level: 3, floor: 3, width: 6 }), room(4, 'power', { level: 1, floor: 2 })];
  const state = scrap => {
    const value = view([person(1, { roomId: 2, stats: stats(10) })], rooms(),
      { depth: 2, digging: { floor: 3, doneAt: at(12) + 3600000 }, resources: { scrap, parts: 200 } });
    value.serverTime = at(12);
    return value;
  };
  for (const scrap of [4980, 4980.5]) {
    const result = await run(state(scrap), { upgrade: true, dig: true, craft: true, digReserve: true, upgradeOrder: ['power'] });
    assert.equal(result.actions.filter(action => action.type === 'craft').length, 0, `scrap=${scrap} 应等废料攒够所有任务`);
    const log = result.task.logs.join('\n');
    assert.match(log, /升级需 250/);
    assert.match(log, /预估不够所有任务时优先挖下一层/);
    await result.stop();
  }
  const enough = await run(state(4981), { upgrade: true, dig: true, craft: true, digReserve: true, upgradeOrder: ['power'] });
  assert.equal(enough.actions.filter(action => action.type === 'craft').length, 1, '够所有任务后才造服装');
  await enough.stop();
  // 多工坊：多开几间空工坊，只够一件时第二间也要让位给挖层和升级。
  // 相邻的同型同级工坊会按游戏规则自动合并，这里用 separate 模拟已经拆开的独立工坊。
  const multiRooms = () => [room(1, 'tailor', { level: 3, floor: 1 }), room(2, 'tailor', { level: 3, floor: 1, col: 1, separate: true }),
    room(3, 'tailor', { level: 3, floor: 1, col: 2, separate: true }), room(5, 'scrap', { level: 3, width: 1, floor: 2 }),
    room(6, 'storage', { level: 3, floor: 3, width: 6 }), room(4, 'power', { level: 1, floor: 2 })];
  const multiState = scrap => {
    const value = view([person(1, { roomId: 5, stats: stats(10) })], multiRooms(),
      { depth: 2, digging: { floor: 3, doneAt: at(12) + 3600000 }, resources: { scrap, parts: 200 } });
    value.serverTime = at(12);
    return value;
  };
  const one = await run(multiState(4981), { upgrade: true, dig: true, craft: true, digReserve: true, craftMulti: true, upgradeOrder: ['power'] });
  assert.equal(one.actions.filter(action => action.type === 'craft').length, 1, '多工坊也只开一件（够挖层+升级+一件）');
  await one.stop();
  const two = await run(multiState(12801), { upgrade: true, dig: true, craft: true, digReserve: true, craftMulti: true, upgradeOrder: ['power'] });
  assert.equal(two.actions.filter(action => action.type === 'craft').length, 2, '12801 只够两件加预留升级，第三间让位');
  await two.stop();
  const three = await run(multiState(12821), { upgrade: true, dig: true, craft: true, digReserve: true, craftMulti: true, upgradeOrder: ['power'] });
  assert.equal(three.actions.filter(action => action.type === 'craft').length, 3, '够挖层+升级+三件后才开满三间');
  await three.stop();
});
// 目标建造同样排在服装之前：正在挖第 3 层（预计 25.2），6 档随机 3920，第 4 层预留 836，目标建造下一格发电站需 100。
// 3920+836+100 = 4856，可用 = 当前 + 25.2 ≥ 4856 → 当前废料 ≥ 4830.8：4830 不够、4831 才够。
test('预估不够所有任务时目标建造也优先于服装', async () => {
  const rooms = () => [room(1, 'tailor', { level: 3, floor: 1 }), room(2, 'scrap', { level: 3, width: 1, floor: 2 }),
    room(3, 'storage', { level: 3, floor: 3, width: 6 }),
    room(4, 'elevator', { floor: 1, col: 1 }), room(5, 'elevator', { floor: 2, col: 1 }),
    room(6, 'elevator', { floor: 3, col: 1 }), room(7, 'elevator', { floor: 4, col: 1 })];
  for (const scrap of [4830, 4831]) {
    const state = view([person(1, { roomId: 2, stats: stats(10) })], rooms(),
      { depth: 4, digging: { floor: 3, doneAt: at(12) + 3600000 }, resources: { scrap, parts: 200 } });
    state.serverTime = at(12);
    const result = await run(state, { upgrade: true, dig: true, craft: true, digReserve: true,
      target: true, targetQueue: [{ room: 'power', count: 1, trainStat: null }] });
    assert.equal(result.actions.filter(action => action.type === 'craft').length, scrap === 4831 ? 1 : 0, `scrap=${scrap}`);
    await result.stop();
  }
});

// 新规则：开启“预留挖下一层废料”后，从废料回收站借人开工不再看“废料是否堆满”，
// 只看“废料 − 下一层预留”是否够付这一件成本；留够下一层就做。
// 场景：正在挖第 3 层（depth 2、digging.floor 3），第 3 层挖完后第 4 层需 836 废料（预留即 836），所以不会再有 dig 动作；
// 造 6 档随机需 3920 废料，两者合计 4756。废料回收站上限（3 级仓 ×6 格）远大于这些数，“没堆满”不再是理由。
test('开启预留后留够下一层和本件成本就从废料回收站借人开工，没留够就不借', async () => {
  for (const [multi, scrap, crafted] of [[false, 4755, false], [true, 4755, false], [false, 4756, true], [true, 4756, true]]) {
    const state = view([person(1, { roomId: 2, stats: stats(5, { end: 3 }) })],
      [room(1, 'tailor', { level: 3 }), room(2, 'scrap', { level: 3, floor: 2 }),
        room(3, 'storage', { level: 3, floor: 3, width: 6 })],
      { depth: 2, digging: { floor: 3 }, resources: { scrap, parts: 200 } });
    state.serverTime = at(12);
    const result = await run(state, { upgrade: true, dig: true, craft: true, craftMulti: multi, digReserve: true });
    for (let step = 0; step < 3; step++) await result.tick(600000);
    const craftedNow = result.server.state.rooms.some(item => item.craft);
    assert.equal(craftedNow, crafted, `multi=${multi} scrap=${scrap} 动作=${result.actions.map(a => a.type).join(',')}`);
    assert.equal(result.server.state.residents[0].roomId, 2, `multi=${multi} scrap=${scrap}`);
    await result.stop();
  }
});
test('自动造服装资源只够一件时不调居民也不开第二间', async () => {
  const state = view([person(1, { roomId: 1 })],
    [room(1, 'tailor', { level: 3 }), room(2, 'tailor', { level: 3 }), room(3, 'tailor', { level: 3 })],
    { resources: { scrap: 3920, parts: 24 } });
  const result = await run(state, { upgrade: true, craft: true, craftMulti: true });
  assert.deepEqual(result.actions.filter(action => ['assign', 'craft'].includes(action.type)), [
    { type: 'craft', roomId: 1, tier: 6 }]);
  assert.equal(result.server.state.residents[0].roomId, 1);
  await result.stop();
});

test('已有制作时仍给其他空工坊开工，并让制作中工坊的居民转场', async () => {
  const state = view([person(1, { roomId: 1 })],
    [room(1, 'tailor', { level: 3, craft: { tier: 6, doneAt: now + 3600000 } }),
      room(2, 'tailor', { level: 3 }), room(3, 'tailor', { level: 3 })],
    { resources: { scrap: 20000, parts: 200 } });
  const result = await run(state, { upgrade: true, craft: true, craftMulti: true });
  assert.deepEqual(result.actions.filter(action => ['assign', 'craft'].includes(action.type))
    .map(action => [action.type, action.roomId]), [
      ['assign', 2], ['craft', 2], ['assign', 3], ['craft', 3]]);
  assert.equal(result.server.state.rooms.filter(room => room.craft).length, 3);
  await result.stop();
});

test('自动造服装按装备仓库空位限制同时制作，穿戴中的装备不占仓库', async () => {
  const items = Array.from({ length: 20 }, (_, index) => ({ id: index + 1, slot: 'outfit', tier: 0 }));
  const state = view([person(1, { roomId: 1, outfitId: 1 }), person(2, { roomId: 2 }), person(3, { roomId: 3 })],
    [room(1, 'tailor', { level: 3 }), room(2, 'tailor', { level: 3 }), room(3, 'tailor', { level: 3 })],
    { resources: { scrap: 20000, parts: 200 }, items });
  const result = await run(state, { upgrade: true, craft: true, craftMulti: true });
  assert.deepEqual(result.actions.filter(action => action.type === 'craft'), [
    { type: 'craft', roomId: 1, tier: 6 }]);
  await result.stop();
});

test('事件不再阻塞自动升级，事件房间本身不升级', async () => {
  for (const [hour, kind] of [[1, 'raiders'], [9, 'raiders'], [1, 'fire']]) {
    const state = view([], [room(1, 'door', { incident: { kind, since: 1 } }), room(2, 'power')],
      { resources: { scrap: 10000, parts: 100 } });
    state.serverTime = at(hour);
    const result = await run(state, { upgrade: true });
    const upgrades = result.actions.filter(action => action.type === 'upgrade');
    assert.equal(upgrades.length, 1);
    assert.equal(upgrades[0].roomId, 2);
    await result.stop();
  }
});

test('专人救援可超过房间定员，使用第一间废料站且不重复救援同一事件', async () => {
  const state = view([person(1, { roomId: 1 }), person(2, { roomId: 1 }), person(3, { roomId: 2 }),
    person(4, { roomId: 3 }), person(5, { roomId: 4 }), person(6, { roomId: 4 })],
  [room(1, 'diner'), room(2, 'scrap'), room(3, 'scrap'), room(4, 'water', { incident: { kind: 'fire', since: 1 } })]);
  const result = await run(state, { rescue: true, mode: 'workers' });
  assert.deepEqual(result.actions.filter(action => action.type === 'assign').map(action => action.residentId), [1, 2, 3]);
  assert.equal(result.server.state.residents.filter(item => item.roomId === 4).length, 5);
  await result.tick(600000);
  assert.equal(result.actions.filter(action => action.type === 'assign').length, 3);
  result.server.state.rooms[3].incident = null;
  await result.tick(600000);
  assert.deepEqual(result.server.state.residents.map(item => item.roomId), [1, 1, 2, 3, 4, 4]);
  await result.stop();
});

test('一键救援记录实际调入居民，跨午夜回岗、08:00由本人重救且不追加原生呼叫', async () => {
  const state = view([person(1, { roomId: 1 })], [room(1, 'power'), room(2, 'door', { incident: { kind: 'raiders', since: 1 } })]);
  state.serverTime = at(23, 59);
  const result = await run(state, { rescue: true }, { before: ({ action, server }) => {
    if (action?.type !== 'rescue_incident') return;
    server.state.residents[0].roomId = 2;
    return { ok: true, status: 200, redirected: false, json: async () => ({ view: structuredClone(server) }) };
  } });
  assert.equal(result.task.incidentSnapshot[0].originalRoomId, 1);
  await result.tick(60000);
  assert.equal(result.server.state.residents[0].roomId, 1);
  assert.equal(result.task.incidentSnapshot[0].status, 'deferred');
  await result.tick(8 * 3600000);
  assert.equal(result.server.state.residents[0].roomId, 2);
  assert.equal(result.actions.filter(action => action.type === 'rescue_incident').length, 1);
  await result.stop();
});

test('同房同种新事件按发生时间重新支援，旧记录不重救新事件', async () => {
  const state = view([], [room(1, 'water', { incident: { kind: 'fire', since: 1 } })]);
  const result = await run(state, { rescue: true }, { before: ({ action, server }) => {
    if (action?.type !== 'rescue_incident') return;
    return { ok: true, status: 200, redirected: false, json: async () => ({ view: structuredClone(server) }) };
  } });
  await result.tick(600000);
  assert.equal(result.actions.filter(action => action.type === 'rescue_incident').length, 1);
  result.server.state.rooms[0].incident.since = 2;
  await result.tick(600000);
  assert.equal(result.actions.filter(action => action.type === 'rescue_incident').length, 2);
  await result.stop();
});

test('自动周常可从废料站补齐队伍，保护其他生产岗位和挂载居民', async () => {
  const state = view([person(1), person(2), person(3, { roomId: 1 }), person(4, { roomId: 2 })],
    [room(1, 'scrap'), room(2, 'power')]);
  state.env.quests = [{ id: 'q1', title: '任务一' }];
  const result = await run(state, { quest: true });
  assert.deepEqual(result.actions.filter(action => action.type === 'quest_start').map(action => action.team), [[1, 2, 3]]);
  await result.stop();
  const guarded = await run(state, { quest: true }, { globals: {
    __fengbaoDormAssignment: { monitoring: true, entries: [{ residentId: 3, originalRoomId: 1, status: 'waiting' }] }
  } });
  assert.ok(!guarded.actions.some(action => action.type === 'quest_start'));
  await guarded.stop();
});

test('自动升级脚本可随重复开启托管多次注入', () => {
  const context = load();
  assert.doesNotThrow(() => vm.runInContext(fs.readFileSync(path.join(__dirname, 'upgrade-plan.js'), 'utf8'), context));
  assert.doesNotThrow(() => vm.runInContext(fs.readFileSync(path.join(__dirname, 'target-plan.js'), 'utf8'), context));
});

test('目标建造从首个空楼层按格进行，未完成时暂停升级并遵守两个施工位', async () => {
  const state = view([], [room(1, 'elevator', { floor: 1, col: 1 }), room(2, 'scrap', { floor: 1, col: 2 }),
    room(3, 'elevator', { floor: 2, col: 1 })], { depth: 2, resources: { scrap: 10000, parts: 100 } });
  const result = await run(state, { target: true, targetRoom: 'power', targetCount: 3, upgrade: true });
  const builds = () => result.actions.filter(action => action.type === 'build');
  assert.deepEqual(builds().map(action => [action.floor, action.col]), [[2, 2], [2, 3]]);
  assert.ok(!result.actions.some(action => action.type === 'upgrade'));
  await result.tick();
  assert.equal(builds().length, 2);
  result.server.state.rooms.forEach(room => { room.builtAt = 0; });
  await result.tick();
  assert.deepEqual(builds().map(action => [action.floor, action.col]), [[2, 2], [2, 3], [2, 4]]);
  assert.ok(!result.actions.some(action => action.type === 'upgrade'));
  result.server.state.rooms.forEach(room => { room.builtAt = 0; });
  await result.tick();
  assert.equal(builds().length, 3);
  assert.ok(result.actions.some(action => action.type === 'upgrade'));
  await result.stop();
});

test('目标建造独立运行并保留训练属性，事件中继续建造', async () => {
  for (const kind of ['raiders', 'fire']) {
    const state = view([], [room(1, 'door', { floor: 0, incident: { kind, since: 1 } }),
      room(2, 'elevator', { floor: 1, col: 1 })], { depth: 1, resources: { scrap: 10000 } });
    state.serverTime = at(1);
    const result = await run(state, { target: true, targetRoom: 'training', targetCount: 1, targetStat: 'per' });
    assert.deepEqual(result.actions.filter(action => action.type === 'build'),
      [{ type: 'build', room: 'training', floor: 1, col: 2, trainStat: 'per' }]);
    await result.stop();
  }
});

test('目标进度从扩展存储恢复，重启后不从新的空楼层重算', async () => {
  const progress = { room: 'power', trainStat: null, startFloor: 2 };
  const state = view([], [room(1, 'elevator', { floor: 1, col: 1 }),
    room(2, 'elevator', { floor: 2, col: 1 }), room(3, 'power', { floor: 2, col: 2, width: 1 })],
  { depth: 2, resources: { scrap: 10000 } });
  const storage = {
    async get(keys) {
      const list = Array.isArray(keys) ? keys : [keys];
      return Object.fromEntries(list.map(key => [key, key === 'shelterTargetProgress' ? structuredClone(progress) : undefined]));
    },
    async set() {}, async remove() {}
  };
  const result = await run(state, { target: true, targetRoom: 'power', targetCount: 3, upgrade: true },
    { globals: { chrome: { storage: { local: storage } } } });
  assert.equal(result.task.targetProgress.startFloor, 2);
  const builds = result.actions.filter(action => action.type === 'build');
  assert.ok(builds.length >= 1);
  assert.deepEqual([builds[0].floor, builds[0].col], [2, 3]);
  assert.ok(!result.task.logs.some(line => line.includes('从第 1 层开始')));
  await result.stop();
});

test('目标完成后清除进度并不再自动重开，重新开启后按新空楼层开始', async () => {
  const removed = [];
  const storage = () => {
    const store = { value: null };
    return { store, api: {
      async get(keys) {
        const list = Array.isArray(keys) ? keys : [keys];
        return Object.fromEntries(list.map(key => [key, key === 'shelterTargetProgress' ? structuredClone(store.value) : undefined]));
      },
      async set(values) {
        if ('shelterTargetProgress' in values) store.value = structuredClone(values.shelterTargetProgress);
      },
      async remove(key) {
        if (key === 'shelterTargetProgress') { store.value = null; removed.push(key); }
      }
    } };
  };
  const { store, api } = storage();
  const globals = { chrome: { storage: { local: api } } };
  const first = await run(view([], [room(1, 'elevator', { floor: 1, col: 1 }),
    room(2, 'elevator', { floor: 2, col: 1 })], { depth: 2, resources: { scrap: 10000 } }),
  { target: true, targetRoom: 'power', targetCount: 1 }, { globals });
  assert.deepEqual(first.actions.filter(action => action.type === 'build').map(action => [action.floor, action.col]), [[1, 2]]);
  await first.tick(3600000);
  assert.equal(first.task.targetCompleted, true);
  assert.equal(first.task.targetProgress, null);
  assert.ok(removed.includes('shelterTargetProgress'));
  assert.equal(store.value, null);
  const built = first.actions.filter(action => action.type === 'build').length;
  await first.tick(30000);
  assert.equal(first.actions.filter(action => action.type === 'build').length, built, '完成后的本次托管不再自动开始下一轮');
  await first.stop();
  const second = await run(view([], [room(1, 'elevator', { floor: 1, col: 1 }),
    room(2, 'power', { floor: 1, col: 2 }), room(3, 'elevator', { floor: 2, col: 1 })],
  { depth: 2, resources: { scrap: 10000 } }),
  { target: true, targetRoom: 'power', targetCount: 1 }, { globals });
  assert.deepEqual(second.actions.filter(action => action.type === 'build').map(action => [action.floor, action.col]), [[2, 2]]);
  await second.stop();
});

test('启动时读取到已完成的目标进度会清除并开始新一轮', async () => {
  let stored = { room: 'storage', trainStat: null, startFloor: 1 };
  const removed = [];
  const storage = {
    async get(keys) {
      const list = Array.isArray(keys) ? keys : [keys];
      return Object.fromEntries(list.map(key => [key, key === 'shelterTargetProgress' ? structuredClone(stored) : undefined]));
    },
    async set(values) {
      if ('shelterTargetProgress' in values) stored = structuredClone(values.shelterTargetProgress);
    },
    async remove(key) {
      if (key === 'shelterTargetProgress') { stored = null; removed.push(key); }
    }
  };
  const state = view([], [room(1, 'elevator', { floor: 1, col: 1 }),
    room(2, 'storage', { floor: 1, col: 2 }), room(3, 'elevator', { floor: 2, col: 1 })],
  { depth: 2, resources: { scrap: 10000 } });
  const result = await run(state, { target: true, targetRoom: 'storage', targetCount: 1 },
    { globals: { chrome: { storage: { local: storage } } } });
  assert.deepEqual(result.actions.filter(action => action.type === 'build').map(action => [action.floor, action.col]), [[2, 2]]);
  assert.ok(removed.includes('shelterTargetProgress'));
  assert.equal(result.task.targetProgress.startFloor, 2);
  assert.ok(result.task.logs.some(line => line.includes('上次队列已完成')), result.task.logs.join('\n'));
  await result.stop();
});

test('目标建造队列逐项建造，一项建满后自动接着下一项', async () => {
  const state = view([], [room(1, 'elevator', { floor: 1, col: 1 }),
    room(2, 'elevator', { floor: 2, col: 1 })],
  { depth: 10, resources: { scrap: 100000 } });
  const result = await run(state, { target: true, targetQueue: [
    { room: 'power', count: 1, trainStat: null },
    { room: 'training', count: 2, trainStat: 'per' }
  ] });
  assert.equal(result.task.targetIndex, 0);
  // 第一项只有 1 格，本轮施工位未满也只建这一项。
  const builds = () => result.actions.filter(action => action.type === 'build');
  assert.deepEqual(builds().map(action => action.room), ['power']);
  await result.tick(3600000);
  assert.equal(result.task.targetIndex, 1);
  assert.ok(result.task.logs.some(line => line.includes('队列第 1/2 项')), result.task.logs.join('\n'));
  assert.deepEqual(builds().slice(1).map(action => [action.floor, action.room, action.trainStat]),
    [[2, 'training', 'per'], [2, 'training', 'per']]);
  await result.tick(3600000);
  assert.equal(result.task.targetCompleted, true);
  assert.ok(result.task.logs.some(line => line.includes('建造队列已全部完成')), result.task.logs.join('\n'));
  await result.stop();
});

test('目标建造队列暂无空楼层时，重启后从下一项继续', async () => {
  let stored = null;
  const storage = {
    async get(keys) {
      const list = Array.isArray(keys) ? keys : [keys];
      return Object.fromEntries(list.map(key => [key, key === 'shelterTargetProgress' ? structuredClone(stored) : undefined]));
    },
    async set(values) {
      if ('shelterTargetProgress' in values) stored = structuredClone(values.shelterTargetProgress);
    },
    async remove(key) { if (key === 'shelterTargetProgress') stored = null; }
  };
  const queue = [{ room: 'power', count: 1, trainStat: null }, { room: 'storage', count: 1, trainStat: null }];
  // 第 1 层已建好第一项且没有其他空楼层：队列推进到第二项后等待挖层。
  const state = view([], [room(1, 'elevator', { floor: 1, col: 1 }), room(2, 'power', { floor: 1, col: 2 })],
    { depth: 1, resources: { scrap: 10000 } });
  const first = await run(state, { target: true, targetQueue: queue,
    targetProgress: { room: 'power', trainStat: null, startFloor: 1, queueIndex: 0 } },
    { globals: { chrome: { storage: { local: storage } } } });
  assert.equal(first.task.targetIndex, 1);
  assert.equal(first.task.targetCompleted, false);
  assert.deepEqual(plain(stored), { queueIndex: 1 });
  assert.equal(first.actions.filter(action => action.type === 'build').length, 0);
  await first.stop();
  // 挖出新楼层后重开，直接从第二项（仓库）开始，不重复第一项。
  const second = await run(view([], [room(1, 'elevator', { floor: 1, col: 1 }), room(2, 'power', { floor: 1, col: 2 }),
    room(3, 'elevator', { floor: 2, col: 1 })], { depth: 2, resources: { scrap: 10000 } }),
  { target: true, targetQueue: queue }, { globals: { chrome: { storage: { local: storage } } } });
  assert.equal(second.task.targetIndex, 1);
  assert.deepEqual(second.actions.filter(action => action.type === 'build').map(action => [action.room, action.floor, action.col]),
    [['storage', 2, 2]]);
  assert.ok(!second.task.logs.some(line => line.includes('从第 1 层开始建 1 格发电站')), second.task.logs.join('\n'));
  await second.stop();
});

test('目标建造队列的全部完成进度重启后从头开始新一轮', async () => {
  let stored = { queueIndex: 2 };
  const storage = {
    async get(keys) {
      const list = Array.isArray(keys) ? keys : [keys];
      return Object.fromEntries(list.map(key => [key, key === 'shelterTargetProgress' ? structuredClone(stored) : undefined]));
    },
    async set(values) { if ('shelterTargetProgress' in values) stored = structuredClone(values.shelterTargetProgress); },
    async remove(key) { if (key === 'shelterTargetProgress') stored = null; }
  };
  const queue = [{ room: 'power', count: 1, trainStat: null }, { room: 'storage', count: 1, trainStat: null }];
  // 上次队列两项都已建好；这次重新开启后从第一项开始新一轮。
  const result = await run(view([], [room(1, 'elevator', { floor: 1, col: 1 }), room(2, 'power', { floor: 1, col: 2 }),
    room(3, 'storage', { floor: 1, col: 3 }), room(4, 'elevator', { floor: 2, col: 1 })],
  { depth: 2, resources: { scrap: 10000 } }),
  { target: true, targetQueue: queue }, { globals: { chrome: { storage: { local: storage } } } });
  assert.equal(result.task.targetIndex, 0);
  assert.deepEqual(result.actions.filter(action => action.type === 'build').map(action => [action.room, action.floor, action.col]),
    [['power', 2, 2]]);
  assert.ok(result.task.logs.some(line => line.includes('队列第 1/2 项，从第 2 层开始建 1 格发电站')), result.task.logs.join('\n'));
  await result.stop();
});

test('目标建造回包报错但游戏已开始施工时按成功记录，不再封锁五分钟', async () => {
  const state = view([], [room(1, 'elevator', { floor: 1, col: 1 })],
    { depth: 1, resources: { scrap: 10000 } });
  let rejected = false;
  const result = await run(state, { target: true, targetRoom: 'storage', targetCount: 2 }, {
    before: async ({ server, action }) => {
      if (action?.type !== 'build' || rejected) return;
      rejected = true;
      // 模拟施工已经提交成功，但接口回包是邻接错误（例如超时后重试拿到旧错误）。
      server.state.rooms.push(room(99, 'storage', {
        floor: action.floor, col: action.col, builtAt: server.serverTime + 600000
      }));
      return { ok: false, status: 409, redirected: false,
        json: async () => ({ error: '新房间要紧挨着电梯或已有房间' }) };
    }
  });
  const builds = result.actions.filter(action => action.type === 'build');
  assert.equal(builds.length, 1);
  assert.ok(result.task.logs.some(line => line.includes('已按游戏状态确认施工')), result.task.logs.join('\n'));
  assert.equal(result.task.targetBlockedUntil, 0);
  assert.ok(!result.task.logs.some(line => line.includes('5 分钟后再试')));
  await result.tick(30000);
  assert.equal(result.actions.filter(action => action.type === 'build').length, 2, '下一步应继续建造而不是等待五分钟');
  await result.stop();
});

test('目标建造真实失败只等待一分钟，并带出目标进度', async () => {
  const state = view([], [room(1, 'elevator', { floor: 1, col: 1 })],
    { depth: 1, resources: { scrap: 10000 } });
  const result = await run(state, { target: true, targetRoom: 'storage', targetCount: 2 }, {
    before: async ({ action }) => action?.type === 'build'
      ? { ok: false, status: 409, redirected: false,
        json: async () => ({ error: '新房间要紧挨着电梯或已有房间' }) }
      : undefined
  });
  assert.ok(result.task.logs.some(line => line.includes('1 分钟后再试')), result.task.logs.join('\n'));
  assert.ok(result.task.targetBlockedUntil - 1000000 <= 60000);
  await result.tick(30000);
  assert.equal(result.actions.filter(action => action.type === 'build').length, 1, '封锁期内不应重复提交');
  await result.tick(30000);
  assert.equal(result.actions.filter(action => action.type === 'build').length, 2);
  await result.stop();
});

test('注入环境没有 storage API 时通过日志桥接保存目标进度', async () => {
  const messages = [];
  const state = view([], [room(1, 'elevator', { floor: 1, col: 1 })], { depth: 1, resources: { scrap: 10000 } });
  const result = await run(state, { target: true, targetRoom: 'storage', targetCount: 2 },
    { globals: { window: { postMessage: (message, origin) => messages.push({ message, origin }) } } });
  const saved = messages.map(item => item.message).find(message => message?.type === 'target-progress');
  assert.ok(saved, '应向日志桥接发送目标进度');
  assert.deepEqual(plain(saved.progress), { room: 'storage', trainStat: null, startFloor: 1, queueIndex: 0 });
  assert.ok(messages.every(item => item.origin === 'https://game.arkengine.me'));
  await result.stop();
});

test('自动生育保留原生产与训练岗，确认家庭后回原岗，升级原岗等待恢复', async () => {
  const state = view([person(1, { roomId: 1, stats: stats(10) }), person(2, { roomId: 2, stats: stats(10) })],
    [room(1, 'power'), room(2, 'training', { trainStat: 'str' }), room(3, 'quarters')]);
  const result = await run(state, { birth: true });
  assert.deepEqual(result.server.state.residents.map(item => item.roomId), [3, 3], result.task.logs.join('\n'));
  assert.deepEqual(Array.from(result.task.parentReturns, entry => entry.originalRoomId), [1, 2]);
  result.server.state.residents.forEach(item => { item.familyCooldownUntil = now + 10000000; });
  result.server.state.rooms[0].upgradeAt = now + 1000000;
  await result.tick();
  assert.equal(result.server.state.residents[0].roomId, 3);
  assert.equal(result.server.state.residents[1].roomId, 2);
  assert.equal(result.task.parentReturns.length, 1);
  assert.match(result.task.parentReturns[0].note, /升级/);
  result.server.state.rooms[0].upgradeAt = null;
  await result.tick();
  assert.equal(result.server.state.residents[0].roomId, 1);
  assert.equal(result.task.parentReturns.length, 0);
  await result.stop();
});

test('自动生育不使用停电宿舍，人口无出生名额时不再配对', async () => {
  for (const changed of [{ unpowered: true }, { level: 1 }]) {
    const state = view([person(1, { stats: stats(10) }), person(2, { stats: stats(10) }), person(3), person(4)],
      [room(1, 'quarters', changed)]);
    const result = await run(state, { birth: true });
    assert.ok(!result.actions.some(action => action.type === 'assign' && action.roomId === 1));
    await result.stop();
  }
});

test('自动生育拒绝全9配全10及互补9和10属性', async () => {
  for (const [left, right] of [
    [stats(9), stats(10)],
    [stats(10, { str: 9, int: 9 }), stats(10, { per: 9, lck: 9 })]
  ]) {
    const state = view([person(1, { roomId: 1, stats: left }), person(2, { roomId: 2, stats: right })],
      [room(1, 'power'), room(2, 'training', { trainStat: 'str' }), room(3, 'quarters')]);
    const result = await run(state, { birth: true });
    assert.ok(!result.actions.some(action => action.type === 'assign' && action.roomId === 3), result.task.logs.join('\n'));
    await result.tick(90000);
    assert.ok(!result.actions.some(action => action.type === 'assign' && action.roomId === 3));
    assert.equal(result.task.autoPairs.length, 0);
    assert.equal(result.task.parentReturns.length, 0);
    await result.stop();
  }
});

test('任一项不足10或基础属性异常均不能自动配对，装备不补足门槛', async () => {
  for (const key of keys) {
    for (const [leftValue, rightValue] of [[9, 10], [10, 9], [9, 9], [8, 10], [11, 10], ['10', 10], [undefined, 10]]) {
      const state = view([person(1, { stats: stats(10, { [key]: leftValue }), outfitId: 1 }),
        person(2, { stats: stats(10, { [key]: rightValue }) })], [room(3, 'quarters')],
      { items: [{ id: 1, slot: 'outfit', bonus: { [key]: 7 } }] });
      const result = await run(state, { birth: true });
      assert.ok(!result.actions.some(action => action.type === 'assign' && action.roomId === 3), key);
      assert.equal(result.task.autoPairs.length, 0);
      await result.stop();
    }
  }
});

test('全10的亲子、共同父母、未成年、外出、冷却和低心情居民仍不参与新配对', async () => {
  for (const extra of [{ parents: [2] }, { parents: [90] }, { adultAt: now + 1 },
    { away: {} }, { familyCooldownUntil: now + 1 }, { happiness: 49 }]) {
    const state = view([person(1, { stats: stats(10), ...extra }),
      person(2, { stats: stats(10), parents: [90] })], [room(3, 'quarters')]);
    const result = await run(state, { birth: true });
    assert.ok(!result.actions.some(action => action.type === 'assign' && action.roomId === 3));
    await result.stop();
  }
});

test('已同房全10配对会被接管，9加10即使已有感情也调出', async () => {
  for (const qualified of [false, true]) {
    for (const romance of [false, true]) {
      const state = view([person(1, { roomId: 3, stats: stats(qualified ? 10 : 9),
        romance: romance ? { partnerId: 2, progress: 0.5 } : null }),
      person(2, { roomId: 3, stats: stats(10), romance: romance ? { partnerId: 1, progress: 0.5 } : null })],
      [room(1, 'training', { trainStat: 'str' }), room(3, 'quarters')]);
      const result = await run(state, { birth: true });
      await result.tick(90000);
      assert.equal(result.server.state.residents.filter(item => item.roomId === 3).length, qualified ? 2 : 0, result.task.logs.join('\n'));
      if (qualified) assert.equal(result.actions.filter(action => action.type === 'assign').length, 0);
      await result.stop();
    }
  }
});

test('9加10分居伴侣不再重聚，也不创建归岗占位', async () => {
  const state = view([person(1, { roomId: 1, stats: stats(10, { lck: 9 }), romance: { partnerId: 2, progress: 1 } }),
    person(2, { roomId: 2, stats: stats(10), romance: { partnerId: 1, progress: 1 } })],
  [room(1, 'power'), room(2, 'training', { trainStat: 'str' }), room(3, 'quarters')]);
  const result = await run(state, { birth: true });
  await result.tick(90000);
  assert.ok(!result.actions.some(action => action.type === 'assign' && action.roomId === 3), result.task.logs.join('\n'));
  assert.equal(result.task.parentReturns.length, 0);
  assert.equal(result.task.autoPairs.length, 0);
  await result.stop();
});

test('已有9加10待产保留出生记录，不被重新安排为合格配对', async () => {
  const birth = { id: 1, roomId: 3, parents: [1, 2], dueAt: now + 3600000 };
  const state = view([person(1, { roomId: 3, stats: stats(9), familyCooldownUntil: now + 7200000 }),
    person(2, { roomId: 3, stats: stats(10), familyCooldownUntil: now + 7200000 })],
  [room(3, 'quarters')], { births: [birth] });
  const result = await run(state, { birth: true });
  await result.tick(90000);
  assert.deepEqual(result.server.state.births, [birth]);
  assert.equal(result.task.autoPairs.length, 0);
  assert.ok(!result.actions.some(action => action.type === 'dismiss'));
  await result.stop();
});

test('全10分居伴侣可重聚，9加10即使感情满也不继续占宿舍', async () => {
  for (const qualify of [true, false]) {
    const state = view([person(1, { roomId: 3, stats: stats(qualify ? 10 : 9), romance: { partnerId: 2, progress: 1 } }),
      person(2, { roomId: qualify ? null : 3, stats: stats(10), romance: { partnerId: 1, progress: 1 } })],
    [room(3, 'quarters')]);
    const result = await run(state, { birth: true });
    assert.deepEqual(result.server.state.residents.map(item => item.roomId), qualify ? [3, 3] : [null, null],
      result.task.logs.join('\n'));
    await result.stop();
  }
});

test('门卫调度为全10单身和已有伴侣保留生育机会', async () => {
  for (const romance of [false, true]) {
    const state = view([person(1, { stats: stats(10), romance: romance ? { partnerId: 2, progress: 0.5 } : null }),
      person(2, { stats: stats(10), romance: romance ? { partnerId: 1, progress: 0.5 } : null }), person(3)],
    [room(1, 'door'), room(3, 'quarters', { level: 2 })]);
    const result = await run(state, { birth: true });
    assert.deepEqual(result.server.state.residents.map(item => item.roomId), [3, 3, 1], result.task.logs.join('\n'));
    await result.stop();
  }
});

test('两个全10和两个全9只安排全10的一组', async () => {
  const state = view([person(1, { stats: stats(10) }), person(2, { stats: stats(10) }),
    person(3, { stats: stats(9) }), person(4, { stats: stats(9) })], [room(3, 'quarters'), room(4, 'quarters')]);
  const result = await run(state, { birth: true });
  assert.equal(result.task.autoPairs.length, 1, result.task.logs.join('\n'));
  assert.deepEqual(Array.from(result.task.autoPairs[0].ids).sort((a, b) => a - b), [1, 2]);
  await result.stop();
});

test('合并宿舍不因跨组亲属关系放宽全10门槛', async () => {
  for (const relatives of [false, true]) {
    const state = view([person(1, { stats: stats(10) }), person(2, { stats: stats(10) }),
      person(3, { stats: stats(9), parents: relatives ? [90, 91] : [] }),
      person(4, { stats: stats(9), parents: relatives ? [90, 91] : [] })], [room(3, 'quarters', { width: 3 })]);
    const result = await run(state, { birth: true });
    assert.equal(result.task.autoPairs.length, 1, result.task.logs.join('\n'));
    assert.deepEqual(result.server.state.residents.filter(item => item.roomId === 3).map(item => item.id), [1, 2]);
    await result.stop();
  }
});

test('四名全10仍可在合并宿舍同时安排两组', async () => {
  const state = view([1, 2, 3, 4].map(id => person(id, { stats: stats(10) })), [room(3, 'quarters', { width: 3 })]);
  const result = await run(state, { birth: true });
  assert.equal(result.task.autoPairs.length, 2, result.task.logs.join('\n'));
  await result.stop();
});

test('已同房的全9成员即使互为亲属也撤出，只接管全10组合', async () => {
  for (const relatives of [false, true]) {
    const state = view([person(1, { roomId: 3, stats: stats(10) }), person(2, { roomId: 3, stats: stats(10) }),
      person(3, { roomId: 3, stats: stats(9), parents: relatives ? [90, 91] : [] }),
      person(4, { roomId: 3, stats: stats(9), parents: relatives ? [90, 91] : [] })],
    [room(3, 'quarters', { width: 3 })]);
    const result = await run(state, { birth: true });
    await result.tick(90000);
    assert.deepEqual(result.server.state.residents.filter(item => item.roomId === 3).map(item => item.id), [1, 2], result.task.logs.join('\n'));
    await result.stop();
  }
});

test('重复接管合并宿舍时，已有未建立感情的配对仍计入两组上限', async () => {
  const state = view([1, 2, 3, 4, 5, 6].map(id => person(id, { roomId: 3, stats: stats(10), happiness: id > 4 ? 40 : 100 })),
    [room(3, 'quarters', { width: 3 })]);
  const result = await run(state, { birth: true });
  assert.equal(result.task.autoPairs.length, 2);
  for (const resident of result.server.state.residents.slice(4)) {
    resident.happiness = 100;
    resident.roomId = 3;
    delete result.task.dormWorkHold[resident.id];
    delete result.task.recentMoves[resident.id];
  }
  await result.tick(90000);
  assert.equal(result.task.autoPairs.length, 2, result.task.logs.join('\n'));
  assert.equal(result.server.state.residents.filter(item => item.roomId === 3).length, 4);
  await result.stop();
});

test('提交前重新核对双方基础属性，一项降为9加10时不再调入并可归岗', async () => {
  for (const changeAfterFirst of [false, true]) {
    const state = view([person(1, { roomId: 1, stats: stats(10) }), person(2, { roomId: 2, stats: stats(10) })],
      [room(1, 'power'), room(2, 'training', { trainStat: 'str' }), room(3, 'quarters')]);
    let changed = false;
    const result = await run(state, { birth: true }, { before({ server, action, context, actions }) {
      if (!action && !changed && context.__fengbaoShelterAuto?.parentReturns.length === 2 &&
          (!changeAfterFirst || actions.some(item => item.type === 'assign' && item.roomId === 3))) {
        changed = true;
        server.state.residents[1].stats.lck = 9;
      }
    } });
    assert.ok(changed);
    assert.equal(result.actions.filter(action => action.type === 'assign' && action.roomId === 3).length, changeAfterFirst ? 1 : 0);
    result.task.birthEnabled = false;
    result.task.returnRequested = true;
    await result.tick();
    assert.deepEqual(result.server.state.residents.map(item => item.roomId), [1, 2]);
    await result.stop();
  }
});

test('自动周常只从休息区选三人，装备后派出最多两队，不抽工作居民', async () => {
  const residents = Array.from({ length: 8 }, (_, index) => person(index + 1, { xp: index * 30, parents: [90, 91] }));
  residents[7].roomId = 1;
  const state = view(residents, [room(1, 'power')], { items: [
    { id: 1, name: '强武器', slot: 'weapon', tier: 3, damage: [8, 12] },
    { id: 2, name: '任务服', slot: 'outfit', tier: 3, bonus: { str: 3, end: 3 } }
  ] });
  state.env.quests = [{ id: 'q1', title: '任务1' }, { id: 'q2', title: '任务2' }, { id: 'q3', title: '任务3' }];
  const result = await run(state, { quest: true });
  const starts = result.actions.filter(action => action.type === 'quest_start');
  assert.equal(starts.length, 2, result.task.logs.join('\n'));
  assert.equal(new Set(starts.flatMap(action => action.team)).size, 6);
  assert.ok(!starts.flatMap(action => action.team).includes(8));
  assert.ok(result.actions.some(action => action.type === 'equip'));
  await result.tick();
  assert.equal(result.actions.filter(action => action.type === 'quest_start').length, 2);
  await result.stop();
});

test('已完成周常只领取一次不重复派，失败优先原班人马重试', async () => {
  const state = view([person(1), person(2), person(3)], [], { quests: [
    { id: 1, questId: 'done', team: [1, 2, 3], status: 'complete', returnAt: now }
  ] });
  state.env.quests = [{ id: 'done' }];
  const result = await run(state, { quest: true });
  assert.equal(result.actions.filter(item => item.type === 'quest_claim').length, 1);
  assert.ok(!result.actions.some(item => item.type === 'quest_start'));
  await result.stop();
  state.state.quests[0].status = 'failed';
  const failed = await run(state, { quest: true });
  assert.deepEqual(failed.actions.find(item => item.type === 'quest_start')?.team, [1, 2, 3]);
  await failed.stop();
});

test('多处事件分别救援，结束后按原岗归位，升级中的原岗保留等待', async () => {
  const state = view([person(1, { roomId: 1 }), person(2, { roomId: 2 })], [room(1, 'diner'), room(2, 'power'),
    room(3, 'storage', { incident: { kind: 'fire' } }), room(4, 'storage', { incident: { kind: 'rats' } })]);
  const result = await run(state, { rescue: true, mode: 'workers' });
  assert.deepEqual(result.actions.filter(item => item.type === 'assign').map(item => item.roomId), [3, 4], result.task.logs.join('\n'));
  result.server.state.rooms[2].incident = result.server.state.rooms[3].incident = null;
  result.server.state.rooms[0].upgradeAt = now + 10000000;
  await result.tick(600000);
  assert.deepEqual(result.server.state.residents.map(item => item.roomId), [3, 2]);
  assert.equal(result.task.incidentSnapshot.length, 1);
  result.server.state.rooms[0].upgradeAt = null;
  await result.tick(600000);
  assert.deepEqual(result.server.state.residents.map(item => item.roomId), [1, 2]);
  assert.equal(result.task.incidentSnapshot, null);
  await result.stop();
});

test('原生救援每次复查，事件结束不重复调用，制作工坊不参与专人救援', async () => {
  const state = view([person(1, { roomId: 1 })], [room(1, 'armory', { craft: {} }), room(2, 'storage', { incident: { kind: 'rats' } })]);
  const result = await run(state, { rescue: true, rescues: 3 });
  assert.equal(result.actions.filter(item => item.type === 'rescue_incident').length, 1);
  await result.stop();
  const workers = await run(state, { rescue: true, mode: 'workers' });
  assert.equal(workers.actions.filter(item => item.type === 'assign').length, 0);
  await workers.stop();
});

test('23:50 派出的夜门救援午夜回原岗，08:00 由同一居民重救并在结束后归岗', async () => {
  const state = view([person(1, { roomId: 1 })], [room(1, 'power'),
    room(2, 'door', { incident: { kind: 'raiders' } })]);
  state.serverTime = at(23, 50);
  const result = await run(state, { rescue: true, mode: 'workers' });
  assert.deepEqual(result.actions.filter(item => item.type === 'assign').map(item => item.roomId), [2], result.task.logs.join('\n'));
  assert.equal(result.task.incidentSnapshot[0].status, 'waiting');

  await result.tick(10 * 60000);
  assert.equal(result.server.state.residents[0].roomId, 1);
  assert.equal(result.task.incidentSnapshot[0].status, 'deferred');
  assert.deepEqual(result.actions.filter(item => item.type === 'assign').map(item => item.roomId), [2, 1]);

  await result.tick(30000);
  assert.deepEqual(result.actions.filter(item => item.type === 'assign').map(item => item.roomId), [2, 1]);

  await result.tick(8 * 60 * 60000 - 30000);
  assert.equal(result.server.state.residents[0].roomId, 2);
  assert.equal(result.task.incidentSnapshot[0].status, 'waiting');
  assert.deepEqual(result.actions.filter(item => item.type === 'assign').map(item => item.roomId), [2, 1, 2]);

  result.server.state.rooms[1].incident = null;
  await result.tick(10 * 60000);
  assert.equal(result.server.state.residents[0].roomId, 1);
  assert.equal(result.task.incidentSnapshot, null);
  await result.stop();
});

test('午夜回岗时大门事件已结束会直接取消重救且不读取空事件', async () => {
  const state = view([person(1, { roomId: 1 })], [room(1, 'power'),
    room(2, 'door', { incident: { kind: 'raiders' } })]);
  state.serverTime = at(23, 50);
  const result = await run(state, { rescue: true, mode: 'workers' });
  result.server.state.rooms[1].incident = null;
  await result.tick(10 * 60000);
  assert.equal(result.server.state.residents[0].roomId, 1);
  assert.equal(result.task.incidentSnapshot, null);
  assert.deepEqual(result.actions.filter(item => item.type === 'assign').map(item => item.roomId), [2, 1]);
  await result.stop();
});

test('夜间大门回岗后手动改到第三岗位，08:00 不会拉去大门重救', async () => {
  const state = view([person(1, { roomId: 1 })], [room(1, 'power'),
    room(2, 'door', { incident: { kind: 'raiders' } }), room(3, 'water')]);
  state.serverTime = at(23, 50);
  const result = await run(state, { rescue: true, mode: 'workers' });
  await result.tick(10 * 60000);
  assert.equal(result.task.incidentSnapshot[0].status, 'deferred');
  result.server.state.residents[0].roomId = 3;
  await result.tick(8 * 60 * 60000);
  assert.equal(result.server.state.residents[0].roomId, 3);
  assert.equal(result.task.incidentSnapshot, null);
  assert.equal(result.actions.filter(item => item.type === 'assign' && item.roomId === 2).length, 1);
  await result.stop();
});

test('普通夜间事故仍由专人处理', async () => {
  const state = view([person(1, { roomId: 1 })], [room(1, 'diner'), room(2, 'storage', { incident: { kind: 'fire' } })]);
  state.serverTime = at(23, 50);
  const result = await run(state, { rescue: true, mode: 'workers' });
  assert.deepEqual(result.actions.filter(item => item.type === 'assign').map(item => item.roomId), [2]);
  await result.tick(10 * 60000);
  assert.equal(result.server.state.residents[0].roomId, 2);
  assert.equal(result.task.incidentSnapshot[0].status, 'waiting');
  await result.stop();
});

test('归岗期间手动调动居民后取消记录，不强行拉回', async () => {
  const state = view([person(1, { roomId: 1 })], [room(1, 'diner'), room(2, 'storage', { incident: { kind: 'fire' } }), room(3, 'power')]);
  const result = await run(state, { rescue: true, mode: 'workers' });
  result.server.state.residents[0].roomId = 3;
  result.server.state.rooms[1].incident = null;
  await result.tick(600000);
  assert.equal(result.server.state.residents[0].roomId, 3);
  assert.equal(result.task.incidentSnapshot, null);
  await result.stop();
});

test('事件结束后游戏把居民放回休息区，先恢复事件前站位再安排大门', async () => {
  const state = view([person(1, { roomId: 1 }), person(2, { roomId: 2 })],
    [room(1, 'diner'), room(2, 'power'), room(3, 'storage'), room(4, 'door')]);
  const result = await run(state, { rescue: true, mode: 'workers', god: true });
  // 无事件启动时已记录事件前站位；事件发生后由专人把居民 1 调入事件房。
  result.server.state.rooms[2].incident = { kind: 'fire', since: 1 };
  await result.tick(30000);
  assert.equal(result.server.state.residents[0].roomId, 3, result.task.logs.join('\n'));
  // 游戏在事件结束时把救援者和另一名居民都放进门外休息区。
  result.server.state.rooms[2].incident = null;
  result.server.state.residents[0].roomId = null;
  result.server.state.residents[1].roomId = null;
  const before = result.actions.length;
  await result.tick(30000);
  assert.deepEqual(result.server.state.residents.map(item => item.roomId), [1, 2], result.task.logs.join('\n'));
  assert.equal(result.task.incidentRestore, null);
  assert.ok(!result.actions.slice(before).some(action => action.type === 'assign' && action.roomId === 4),
    '归岗完成前不能把休息区居民安排到大门');
  await result.tick(30000);
  assert.deepEqual(result.server.state.residents.map(item => item.roomId), [1, 2], result.task.logs.join('\n'));
  assert.equal(result.task.incidentSnapshot, null);
  assert.ok(!result.actions.some(action => action.type === 'assign' && action.roomId === 4), result.task.logs.join('\n'));
  await result.stop();
});

test('提交前目标突然升级时不发送调动，快照和原岗预留保留', async () => {
  const state = view([person(1, { roomId: 1, name: '亲本★', stats: stats(10, { per: 9 }) })],
    [room(1, 'training', { trainStat: 'str' }), room(2, 'training', { trainStat: 'per' })]);
  let changed = false;
  const result = await run(state, { god: true }, { before({ action, gets, server }) {
    if (!action && gets >= 2 && !changed) { server.state.rooms[1].upgradeAt = now + 100000; changed = true; }
  } });
  assert.ok(!result.actions.some(item => item.type === 'assign' && item.roomId === 2));
  await result.stop();
});

test('网络重试复用幂等键，成功后继续托管，停止后不再提交', async () => {
  let attempts = 0;
  const result = await run(view(), {}, { globals: {
    setTimeout(callback, ms) { if (ms === 2000 || ms === 4000) queueMicrotask(callback); return 1; }, clearTimeout() {}
  }, before({ action }) {
    if (action?.type === 'collect_all' && ++attempts === 1) return { ok: false, status: 503, redirected: false, json: async () => ({}) };
  } });
  assert.equal(result.requests[0].idempotencyKey, result.requests[1]?.idempotencyKey);
  await result.stop();
});

test('门卫只补门外闲置成人，保护岗位、任务、挂载，被移出后不立即放回', async () => {
  const residents = [person(1, { stats: stats(10, { cha: 9, lck: 9 }) }), person(2, { stats: stats(10, { cha: 9, lck: 9 }) }),
    person(3, { roomId: 2 }), person(4, { roomId: 3 }), person(5), person(6)];
  const result = await run(view(residents, [room(1, 'door'), room(2, 'power'), room(3, 'training', { trainStat: 'str' })],
    { quests: [{ id: 1, questId: 'q', team: [5], status: 'active', returnAt: null }] }), { god: true }, { globals: {
      __fengbaoDormAssignment: { entries: [{ residentId: 6, status: 'waiting', originalRoomId: null }] }
    } });
  assert.deepEqual(result.actions.filter(item => item.type === 'assign' && item.roomId === 1).map(item => item.residentId), [1, 2], result.task.logs.join('\n'));
  result.server.state.residents[0].roomId = result.server.state.residents[1].roomId = null;
  await result.tick();
  assert.equal(result.actions.filter(item => item.type === 'assign' && item.roomId === 1).length, 2);
  await result.stop();
});

test('门外待岗先补生产空位，大门只拿剩下的人，废料没满时先填废料回收站', async () => {
  // 三间门外待岗居民，废料没堆满、废料回收站有一格空位，大门有 2 个名额。
  const state = view([person(1), person(2), person(3)],
    [room(1, 'door'), room(2, 'scrap', { width: 3 }), room(3, 'power')], { resources: { scrap: 0 } });
  const result = await run(state, { god: true });
  const assigned = id => result.actions.filter(item => item.type === 'assign' && item.residentId === id).map(item => item.roomId);
  // 先补产出为负的电力，再填补满废料回收站的空位，剩下 1 人进大门，不把人都放进大门。
  assert.deepEqual(assigned(1), [3], result.task.logs.join('\n'));
  assert.deepEqual(assigned(2), [2], result.task.logs.join('\n'));
  assert.deepEqual(assigned(3), [2], result.task.logs.join('\n'));
  assert.equal(result.actions.filter(item => item.type === 'assign' && item.roomId === 1).length, 0, result.task.logs.join('\n'));
  await result.stop();
});

test('新人保留星标姓名并安排空位，单属性仅遣散本次新增且严格低于阈值者', async () => {
  const result = await run(view([person(1, { name: '亲本★', stats: stats(3, { str: 9 }) })],
    [room(1, 'radio'), room(2, 'power', { width: 3 })]), { dismissStat: true });
  assert.equal(result.server.state.residents[0].name, '亲本★');
  assert.equal(result.server.state.residents[0].roomId, 2);
  assert.ok(!result.actions.some(item => item.type === 'dismiss' || item.type === 'rename_resident'));
  result.server.state.residents.push(person(2, { name: '新居民甲', stats: stats(5, { end: 3 }) }),
    person(3, { name: '新居民乙', stats: stats(5, { end: 4, str: 9 }) }));
  await result.tick(600000);
  assert.deepEqual(result.actions.filter(item => item.type === 'dismiss').map(item => item.residentId), [2]);
  assert.equal(result.server.state.residents.find(item => item.id === 3).roomId, 2);
  assert.match(result.server.state.residents.find(item => item.id === 3).name, /^力-/);
  await result.stop();
});

test('归来先治疗一次再按原配置派出，治疗针不足保留等待且不参与周常', async () => {
  for (const needles of [0, 10]) {
    const state = view([person(1, { hp: 20, away: {} }), person(2), person(3)], [], {
      resources: { stimpak: needles }, explorers: [{ id: 5, residentId: 1, tier: 2,
        stimpaks: 0, startedAt: now - 10, abyss: false, returnAt: now, recalledAt: now - 1, events: 6,
        log: [{ at: now - 10, text: '带着 2 支治疗针出发' }] }]
    });
    state.env.quests = [{ id: 'q1' }];
    const result = await run(state, { quest: true }, { after({ server, action }) {
      if (action?.type === 'explore_claim') { server.state.explorers = []; server.state.residents[0].away = null; }
      if (action?.type === 'stimpak') { server.state.residents[0].hp = 80; server.state.resources.stimpak--; }
      if (action?.type === 'explore_start') {
        server.state.explorers = [{ id: 6, residentId: 1 }]; server.state.residents[0].away = {};
      }
    } });
    assert.equal(result.actions.filter(item => item.type === 'stimpak').length, needles ? 1 : 0, result.task.logs.join('\n'));
    assert.equal(result.actions.filter(item => item.type === 'explore_start').length, needles ? 1 : 0, result.task.logs.join('\n'));
    assert.ok(!result.actions.some(item => item.type === 'quest_start'));
    if (!needles) assert.ok(result.task.pendingDispatch[1], result.task.logs.join('\n'));
    else assert.deepEqual(result.actions.find(item => item.type === 'explore_start'), { type: 'explore_start', residentId: 1, tier: 2, abyss: false, stimpaks: 2 });
    await result.stop();
  }
});

test('结束自动配对后造神仍开启时继续归岗，并保护手动挂载居民', async () => {
  const state = view([person(1, { roomId: 1, stats: stats(10) }), person(2, { roomId: 2, stats: stats(10) }), person(3, { roomId: 3 })],
    [room(1, 'power'), room(2, 'water'), room(3, 'quarters'), room(4, 'quarters')]);
  const result = await run(state, { god: true, birth: true }, { globals: {
    __fengbaoDormAssignment: { entries: [{ residentId: 3, status: 'waiting', originalRoomId: null }] }
  } });
  assert.equal(result.task.parentReturns.length, 2, result.task.logs.join('\n'));
  result.task.birthEnabled = false;
  result.task.returnRequested = true;
  await result.tick();
  assert.deepEqual(result.server.state.residents.map(item => item.roomId), [1, 2, 3]);
  assert.equal(result.task.parentReturns.length, 0);
  await result.stop();
});

test('周常提交前队数或完成状态变化时不再派出', async () => {
  for (const change of ['cap', 'done']) {
    let changed = false;
    const state = view([person(1), person(2), person(3)]);
    state.env.quests = [{ id: 'q' }];
    const result = await run(state, { quest: true }, { before({ server, action, gets }) {
      if (!action && gets >= 2 && !changed) {
        changed = true;
        if (change === 'done') server.state.weekly.completed = ['q'];
        else server.state.quests = [1, 2].map(id => ({ id, questId: 'busy' + id, status: 'active', team: [], returnAt: null }));
      }
    } });
    assert.ok(changed);
    assert.ok(!result.actions.some(item => item.type === 'quest_start'));
    await result.stop();
  }
});

test('停止托管后待归岗记录仍阻止整理房间，不提交拆分移动', async () => {
  for (const field of ['parentReturns', 'incidentSnapshot']) {
    let requests = 0;
    const context = vm.createContext({ __fengbaoShelterAuto: { running: false, [field]: [{ residentId: 1, status: 'waiting' }] },
      fetch() { requests++; throw new Error('不应发请求'); } });
    vm.runInContext(fs.readFileSync(path.join(root, 'workforce/room-runner.js'), 'utf8'), context);
    await settle();
    assert.equal(requests, 0);
    assert.match(context.__fengbaoWorkAssignment.message, /托管仍有待归岗/);
    assert.equal(context.__fengbaoWorkAssignment.running, false);
  }
});

test('夜间已回原岗的 deferred 记录不阻塞自动整理房间', async () => {
  let requests = 0;
  const context = vm.createContext({ AbortSignal, __fengbaoShelterAuto: { running: false,
    incidentSnapshot: [{ residentId: 1, status: 'deferred', incidentRoomType: 'door', incidentKind: 'raiders' }] },
  location: { origin: 'https://game.arkengine.me', pathname: '/shelter' },
  fetch() { requests++; throw new Error('已进入读取阶段'); } });
  vm.runInContext(fs.readFileSync(path.join(root, 'workforce/room-runner.js'), 'utf8'), context);
  await settle();
  assert.equal(requests, 1);
  assert.doesNotMatch(context.__fengbaoWorkAssignment.message, /托管仍有待归岗/);
  assert.equal(context.__fengbaoWorkAssignment.running, false);
});

test('日志最多2000条，清空丢弃在途旧批次，结束日志仍写入', async () => {
  const store = { shelterLogs: Array.from({ length: 2100 }, (_, i) => '历史' + i) };
  let block, release;
  const local = { async get(key) { if (block) await block; return { [key]: structuredClone(store[key]) }; },
    async set(values) { Object.assign(store, structuredClone(values)); }, async remove(key) { delete store[key]; } };
  const result = await run(view(), {}, { globals: { chrome: { storage: { local } } } });
  const flush = () => { const timer = [...result.timers.values()].find(item => item.ms === 400); assert.ok(timer); timer.callback(); };
  flush(); await settle();
  assert.equal(store.shelterLogs.length, 2000);
  // 先产生一批新日志，并让其读取停在清空操作之前。
  await result.tick(600000);
  block = new Promise(resolve => { release = resolve; });
  flush(); await settle();
  const clearing = result.task.clearLogs();
  release(); await clearing; block = null;
  assert.equal(store.shelterLogs, undefined);
  assert.equal(result.task.logs.length, 0);
  await result.stop();
  await settle();
  assert.equal(store.shelterLogs.length, 1);
  assert.match(store.shelterLogs[0], /托管已关闭/);
});

test('自动配对只入住一方就遇升级，结束按钮仍可恢复双方原岗', async () => {
  const state = view([person(1, { roomId: 1, stats: stats(10) }), person(2, { roomId: 2, stats: stats(10) })],
    [room(1, 'power'), room(2, 'water'), room(3, 'quarters')]);
  let changed = false;
  const result = await run(state, { birth: true }, { after({ action, server }) {
    if (!changed && action?.type === 'assign' && action.roomId === 3) {
      changed = true; server.state.rooms[2].upgradeAt = now + 1000000;
    }
  } });
  assert.deepEqual(result.server.state.residents.map(item => item.roomId), [3, 2]);
  assert.equal(result.task.parentReturns.length, 2);
  result.task.birthEnabled = false; result.task.returnRequested = true;
  await result.tick();
  assert.deepEqual(result.server.state.residents.map(item => item.roomId), [1, 2]);
  assert.equal(result.task.parentReturns.length, 0);
  await result.stop();
});

test('分居伴侣自动同房也记录原岗，家庭确认后恢复', async () => {
  const state = view([person(1, { roomId: 3, stats: stats(10), romance: { partnerId: 2, progress: 0.5 } }),
    person(2, { roomId: 2, stats: stats(10), romance: { partnerId: 1, progress: 0.5 } })],
    [room(1, 'power'), room(2, 'water'), room(3, 'quarters')]);
  const result = await run(state, { birth: true });
  assert.equal(result.task.parentReturns.length, 2, result.task.logs.join('\n'));
  assert.deepEqual(result.server.state.residents.map(item => item.roomId), [3, 3]);
  result.server.state.residents.forEach(item => { item.familyCooldownUntil = now + 10000000; });
  await result.tick();
  assert.deepEqual(result.server.state.residents.map(item => item.roomId), [3, 2]);
  await result.stop();
});

test('日常服装不给训练和电台专配，也不取儿童装备，优先供生产使用', () => {
  const state = view([person(1, { roomId: 1 }), person(2, { roomId: 2 }), person(3, { roomId: 3 }),
    person(4, { adultAt: now + 1, outfitId: 2 })],
    [room(1, 'training', { trainStat: 'str' }), room(2, 'radio'), room(3, 'power')], {
      items: [{ id: 1, name: '力量服', slot: 'outfit', bonus: { str: 5, cha: 5 } },
        { id: 2, name: '儿童服', slot: 'outfit', bonus: { str: 7 } }]
    });
  assert.deepEqual(plain(load().planOutfits(state).changes).map(item => [item.residentId, item.itemId]), [[3, 1]]);
});

test('六格合并房间不会中断托管或提示房间数据已变化', async () => {
  const state = view([person(1, { roomId: 1 }), person(2)], [room(1, 'power', { width: 6 })]);
  const result = await run(state, { god: true });
  await result.tick(30000);
  assert.ok(!result.task.logs.some(line => line.includes('房间数据已变化')), result.task.logs.join('\n'));
  assert.equal(result.task.running, true);
  await result.stop();
});

test('布局改造：6 格废料层拆成 3 格废料，并从别处搬闲置冷却塔补右侧值班', async () => {
  const state = view([
    person(1, { roomId: 2 }), person(2, { roomId: 2 }), person(3, { roomId: 2 }), person(10), person(11)
  ], [room(1, 'elevator', { floor: 1, col: 1 }),
    room(2, 'scrap', { floor: 1, col: 2, width: 6, level: 2 }),
    room(3, 'elevator', { floor: 2, col: 1 }),
    room(4, 'elevator', { floor: 3, col: 1 }), room(5, 'cooling_tower', { floor: 3, col: 2, width: 3 })],
  { depth: 3, resources: { scrap: 3000, parts: 100 } });
  const result = await run(state, { layout: true });
  for (let round = 0; round < 20; round++) await result.tick(3600000);
  const rooms = result.server.state.rooms.filter(item => item.type !== 'elevator' && item.floor === 1).sort((a, b) => a.col - b.col);
  const forDebug = result.task.logs.join('\n');
  assert.equal(result.server.state.rooms.some(item => item.id === 2 && item.width === 6), false, '拆分后不应残留房间 2');
  assert.deepEqual(rooms.map(item => [item.type, item.col, item.width]), [['scrap', 2, 3], ['cooling_tower', 5, 3]], forDebug);
  assert.ok(rooms.every(item => item.builtAt <= result.server.serverTime), '搬来的冷却塔已建好');
  const tower = rooms[1];
  assert.ok(result.server.state.residents.some(resident => resident.roomId === tower.id), '冷却塔有居民值班');
  const logs = result.task.logs.join('\n');
  assert.ok(!logs.includes('布局改造：第 1 层操作失败'), logs);
  assert.match(logs, /布局改造：第 1 层改造完成/);
  assert.equal(result.task.layoutFloor, null, '改造完成后清除断点');
  assert.ok(result.actions.some(action => action.type === 'split_room' && action.roomId === 2), '先把 6 格拆成单格');
  // 下面已有电梯空层：右侧 3 格整间移到空层末尾，不再拆掉（拆房只退一半投入并降低废料上限）。

  assert.equal(result.actions.filter(action => action.type === 'move_room').length, 4, '3 格废料搬到空层 + 1 间闲置冷却塔搬回来');
  assert.ok(result.actions.some(action => action.type === 'move_room' && action.roomId === 5 && action.floor === 1),
    '冷却塔从第 3 层搬到第 1 层');
  assert.equal(result.actions.filter(action => action.type === 'build').length, 0, '只搬不建');
  assert.equal(result.actions.filter(action => action.type === 'demolish').length, 0, '改造不拆废料房');
  assert.equal(result.actions.filter(action => action.type === 'auto_merge').length, 3, '3 个分离单格逐个恢复自动合并');
  const moved = result.server.state.rooms.filter(item => item.floor === 2 && item.type === 'scrap').sort((a, b) => a.col - b.col);
  assert.deepEqual(moved.map(item => item.width), [3], '移到第 2 层的 3 格废料并成一间');
  assert.equal(result.server.state.rooms.some(item => item.id === 5), true, '冷却塔保留原房间号');
  assert.equal(result.server.state.rooms.find(item => item.id === 5).floor, 1, '冷却塔已离开原楼层');
  await result.stop();
});

test('布局改造：没有闲置冷却塔时不拆，等待', async () => {
  const state = view([person(1, { roomId: 2 }), person(2, { roomId: 2 })], [room(1, 'elevator', { floor: 1, col: 1 }),
    room(2, 'scrap', { floor: 1, col: 2, width: 6 })], { depth: 1, resources: { scrap: 100 } });
  // 用真实时间戳，避免节流日志把首次提示吞掉。
  state.serverTime = at(12);
  const result = await run(state, { layout: true });
  await result.tick(10000);
  assert.equal(result.actions.filter(action => action.type === 'split_room' || action.type === 'demolish').length, 0);
  assert.equal(result.task.layoutFloor, null);
  assert.match(result.task.logs.join('\n'), /闲置冷却塔/, result.task.logs.join('\n'));
  await result.stop();
});

test('布局改造：3 格废料层右侧留空后，别处出现闲置冷却塔会补搬过去', async () => {
  const state = view([person(1, { roomId: 2 }), person(10)], [room(1, 'elevator', { floor: 1, col: 1 }),
    room(2, 'scrap', { floor: 1, col: 2, width: 3 }), room(3, 'elevator', { floor: 2, col: 1 })],
    { depth: 2, resources: { scrap: 100 } });
  state.serverTime = at(12);
  const result = await run(state, { layout: true });
  await result.tick(10000);
  assert.equal(result.actions.some(action => action.type === 'move_room'), false, '没有闲置塔时先不搬');
  // 等别处出现一间闲置冷却塔（塔和同层岗位都没人），下一轮补搬过来并安排值班。
  result.server.state.rooms.push(room(4, 'cooling_tower', { floor: 2, col: 2, width: 3 }));
  await result.tick(600000);
  const tower = result.server.state.rooms.find(item => item.id === 4);
  assert.ok(tower, '冷却塔保留原房间');
  assert.equal(tower.floor, 1, result.task.logs.join('\n'));
  assert.deepEqual([tower.type, tower.col, tower.width], ['cooling_tower', 5, 3]);
  assert.ok(result.server.state.residents.some(resident => resident.roomId === 4), '补搬后安排值班');
  await result.stop();
});

test('目标建造地热冷却塔不依赖布局改造脚本，改造断点不污染普通建造', async () => {
  const state = view([], [room(1, 'elevator', { floor: 1, col: 1 })],
    { depth: 70, resources: { scrap: 10000, parts: 100 }, progress: { level: 20 } });
  const result = await run(state, { target: true, targetRoom: 'cooling_tower', targetCount: 3 });
  // 改造中途的断点被测试辅助当作上次运行的 task 继承；未开启布局改造时不能恢复它。
  result.task.layoutFloor = 70;
  for (let round = 0; round < 3; round++) await result.tick();
  assert.equal(result.actions.filter(action => action.type === 'build' && action.room === 'cooling_tower').length, 3,
    result.task.logs.join('\n'));
  assert.ok(!result.task.logs.join('\n').includes('shelterLayoutBuildSpot'), result.task.logs.join('\n'));
  await result.stop();
});

test('布局改造：已有 3 废料 + 3 冷却塔但无人值班时只从门外待岗补人，不动同层废料回收站', async () => {
  const state = view([person(1, { roomId: 2 }), person(2, { roomId: 2 }), person(10)], [room(1, 'elevator', { floor: 1, col: 1 }),
    room(2, 'scrap', { floor: 1, col: 2, width: 3 }), room(3, 'cooling_tower', { floor: 1, col: 5, width: 3 }),
    room(4, 'elevator', { floor: 2, col: 1 }), room(5, 'diner', { floor: 2, col: 2 })], { depth: 2, resources: { scrap: 20000 } });
  state.serverTime = at(12);
  const result = await run(state, { layout: true });
  await result.tick(10000);
  assert.equal(result.actions.filter(action => action.type === 'assign' && action.roomId === 3).length, 1);
  // 只调门外待岗的 10；同层废料回收站的人留在原地，否则塔加成会加在 0 产出上。
  assert.equal(result.server.state.residents.find(resident => resident.id === 10).roomId, 3);
  assert.equal(result.server.state.residents.find(resident => resident.id === 1).roomId, 2);
  assert.equal(result.server.state.residents.find(resident => resident.id === 2).roomId, 2);
  assert.equal(result.actions.filter(action => action.type === 'split_room' || action.type === 'demolish' || action.type === 'build').length, 0);
  await result.stop();
});

test('布局改造：多间冷却塔补值班时不会把已值班的人从另一间塔调走', async () => {
  // 两间塔各有人、第三间空着；同层废料有人、门外没人：不能把废料房的人抽上塔，
  // 也不能把已经值班的人从另一间塔调走，否则会互相抢人、无限轮换。
  // 等级不同，游戏不会自动合并成整间。
  const state = view([person(1, { roomId: 3 }), person(2, { roomId: 4 }), person(3, { roomId: 2 })],
    [room(1, 'elevator', { floor: 1, col: 1 }), room(2, 'scrap', { floor: 1, col: 2, width: 3 }),
      room(3, 'cooling_tower', { floor: 1, col: 5, level: 1 }), room(4, 'cooling_tower', { floor: 1, col: 6, level: 2 }),
      room(5, 'cooling_tower', { floor: 1, col: 7, level: 3 })], { depth: 1, resources: { scrap: 20000 } });
  state.serverTime = at(12);
  const result = await run(state, { layout: true });
  await result.tick(10000);
  assert.equal(result.actions.filter(action => action.type === 'assign').length, 0, result.task.logs.join('\n'));
  assert.equal(result.server.state.residents.find(resident => resident.id === 1).roomId, 3);
  assert.equal(result.server.state.residents.find(resident => resident.id === 2).roomId, 4);
  assert.equal(result.server.state.residents.find(resident => resident.id === 3).roomId, 2, '废料房的人留在原地');
  assert.match(result.task.logs.join('\n'), /门外没有待岗居民/, result.task.logs.join('\n'));
  await result.stop();
});

test('布局改造：废料房 0 人干活、人却都在冷却塔时，把塔里的人调回废料房', async () => {
  // 同层 3 格废料 0 人、三间 1 格塔各 1 人：塔加成乘在 0 产出上没有意义。
  const state = view([person(1, { roomId: 3 }), person(2, { roomId: 4 }), person(3, { roomId: 5 })],
    [room(1, 'elevator', { floor: 1, col: 1 }), room(2, 'scrap', { floor: 1, col: 2, width: 3 }),
      room(3, 'cooling_tower', { floor: 1, col: 5, separate: true }),
      room(4, 'cooling_tower', { floor: 1, col: 6, separate: true }),
      room(5, 'cooling_tower', { floor: 1, col: 7, separate: true })], { depth: 1, resources: { scrap: 20000 } });
  state.serverTime = at(12);
  const result = await run(state, { layout: true });
  await result.tick(10000);
  const logs = result.task.logs.join('\n');
  const assigns = result.actions.filter(action => action.type === 'assign');
  assert.equal(assigns.length, 3, logs);
  assert.ok(assigns.every(action => action.roomId === 2), logs);
  assert.equal(result.server.state.residents.filter(resident => resident.roomId === 2).length, 3);
  assert.equal(result.server.state.residents.filter(resident => [3, 4, 5].includes(resident.roomId)).length, 0);
  assert.match(logs, /塔加成没有产出可加/, logs);
  // 修好后不再从废料房反抽人上塔；门外没人待岗就等待。
  await result.tick(600000);
  assert.equal(result.actions.filter(action => action.type === 'assign').length, 3, logs);
  await result.stop();
});

test('布局改造：并排的同级空冷却塔会恢复自动合并，值班只需要 1 人', async () => {
  // 三间 1 格塔分开摆着要 3 个人值班；合并成一间 3 格塔后只要 1 个人就能吃满 +24%。
  const state = view([person(1, { roomId: 2 })], [room(1, 'elevator', { floor: 1, col: 1 }),
    room(2, 'scrap', { floor: 1, col: 5, width: 3 }),
    room(3, 'cooling_tower', { floor: 1, col: 2, separate: true }),
    room(4, 'cooling_tower', { floor: 1, col: 3, separate: true }),
    room(5, 'cooling_tower', { floor: 1, col: 4, separate: true })], { depth: 1, resources: { scrap: 20000 } });
  state.serverTime = at(12);
  const result = await run(state, { layout: true });
  for (let round = 0; round < 3; round++) await result.tick(600000);
  const towers = result.server.state.rooms.filter(room => room.type === 'cooling_tower');
  assert.equal(towers.length, 1, result.task.logs.join('\n'));
  assert.equal(towers[0].width, 3);
  assert.equal(result.actions.filter(action => action.type === 'auto_merge' && [3, 4, 5].includes(action.roomId)).length, 3);
  await result.stop();
});

test('布局改造：没有楼层放得下右侧废料时只等待不拆除，绝不发 demolish', async () => {
  // 第 2 层被 6 格闲置塔占满：右侧废料格无处可移。新策略要求只允许移动、不许拆除，
  // 所以必须等待空位，不能 demolish；拆成单格/拆分闲置塔可以继续，但房间一个都不能少。
  const state = view([person(1, { roomId: 2 }), person(2, { roomId: 2 }), person(3, { roomId: 2 }), person(10)],
    [room(1, 'elevator', { floor: 1, col: 1 }), room(2, 'scrap', { floor: 1, col: 2, width: 6, level: 2 }),
      room(3, 'elevator', { floor: 2, col: 1 }), room(4, 'cooling_tower', { floor: 2, col: 2, width: 6 })],
    { depth: 2, resources: { scrap: 100, parts: 100 } });
  const result = await run(state, { layout: true });
  for (let round = 0; round < 20; round++) await result.tick(3600000);
  const logs = result.task.logs.join('\n');
  assert.equal(result.actions.filter(action => action.type === 'demolish').length, 0, '绝不拆除建筑');
  assert.equal(result.actions.filter(action => action.type === 'build').length, 0, '不新建冷却塔');
  assert.ok(result.actions.some(action => action.type === 'split_room' && action.roomId === 2), '仍会拆 6 格废料为单格');
  // 没有任何房间被删掉：总格数不减少（拆成单格只改宽度归属）。
  const total = result.server.state.rooms.filter(item => item.type !== 'elevator')
    .reduce((sum, item) => sum + item.width, 0);
  assert.equal(total, 12, '废料 6 格 + 冷却塔 6 格都还在');
  assert.match(logs, /没有楼层放得下/, logs);
  assert.equal(result.task.layoutFloor, 1, '停在改造断点等待空位');
  await result.stop();
});
