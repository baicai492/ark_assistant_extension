const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const root = path.resolve(__dirname, '..');
const source = ['shared/shelter-rules.js', 'workforce/planner.js', 'workforce/room-planner.js',
  'workforce/gear.js', 'equipment/planner.js', 'stewardship/upgrade-plan.js', 'stewardship/target-plan.js', 'stewardship/god-plan.js']
  .map(file => fs.readFileSync(path.join(root, file), 'utf8')).join('\n');
const load = () => { const context = vm.createContext({}); vm.runInContext(source, context); return context; };
const keys = ['str', 'per', 'end', 'cha', 'int', 'agi', 'lck'];
const person = (id, extra = {}) => ({ id, name: '居民' + id, roomId: null, adultAt: 0, away: null, deadAt: null,
  xp: 0, happiness: 100, stats: Object.fromEntries(keys.map(key => [key, 10])), outfitId: null,
  weaponId: null, familyCooldownUntil: null, parents: [], ...extra });
const room = (id, type, extra = {}) => ({ id, type, floor: id, col: 2, width: 1, level: 1,
  builtAt: 0, upgradeAt: null, incident: null, unpowered: false, trainStat: type === 'training' ? 'str' : null, ...extra });
const view = (rooms = [], residents = []) => ({ serverTime: 1000000, env: { events: [] },
  state: { rooms, residents, items: [], births: [], depth: 10, legacy: { perks: {} }, resources: { food: 100, water: 100 } } });
const plain = value => JSON.parse(JSON.stringify(value));
const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-8, actual + ' != ' + expected);
function layout(spec, level = 3) {
  let col = 2;
  return spec.map(([type, width], i) => { const result = room(i + 1, type, { floor: 1, col, width, level }); col += width; return result; });
}

test('v1.41.0 全28类房间可建模、显示、升级和换装；无岗位设施不参与安排', () => {
  const c = load(), types = Object.keys(c.shelterRoomTypes);
  assert.equal(types.length, 28);
  const state = view(types.map((type, i) => room(i + 1, type)));
  const model = c.workforceModel(state);
  assert.ok(!model.rooms.some(room => ['battery_bank', 'storage', 'elevator'].includes(room.type)));
  for (const type of ['smelter', 'hydroponics', 'fusion_reactor', 'cooling_tower', 'air_scrubber']) {
    assert.ok(model.rooms.some(room => room.type === type));
    assert.ok(c.shelterUpgradeLabels[type]);
    assert.ok(c.shelterRoomOrder().some(item => item.key === type + ':'));
  }
  assert.equal(c.shelterEquipmentModel(state).production.fusion_reactor, 'int');
  assert.equal(c.shelterEquipmentModel(state).production.smelter, 'str');
  state.state.rooms.push(room(100, 'unknown'));
  assert.throws(() => c.workforceModel(state), /房间数据已变化/);
});

test('休眠零耗电零生产，受损七折仍可上岗；升级排队仍生产但不重复升级', () => {
  const c = load();
  const state = view([room(1, 'power', { sleeping: true }), room(2, 'diner', { sleeping: true }),
    room(3, 'power', { damaged: true }), room(4, 'power', { upgradeQueuedAt: 0 })],
    [person(1, { roomId: 1 }), person(2, { roomId: 3 }), person(3, { roomId: 4 })]);
  const model = c.workforceModel(state);
  close(model.net().power, 12.6 + 18);
  close(model.demand.power, 0);
  assert.ok(model.unavailableRooms[0].reasons.includes('休眠中'));
  assert.ok(model.rooms.some(room => room.id === 3));
  assert.ok(!c.planRoomUpgrades(state).some(item => item.room.id === 4));
});

test('三级重工层热量42散热56，冷却和冶炼相邻效果只在正常值班时生效', () => {
  const c = load();
  const state = view(layout([['cooling_tower', 2], ['fusion_reactor', 2], ['smelter', 2]]),
    [person(1, { roomId: 1 }), person(2, { roomId: 2 }), person(3, { roomId: 3 })]);
  let model = c.workforceModel(state), env = model.environmentAt();
  assert.equal(env.floors.get(1).heat, 42);
  assert.equal(env.floors.get(1).cooling, 56);
  close(model.net().parts, 1 * 2.1 * 1.5 * 1.16 * 1.2);
  const assignments = [{ residentId: 1, roomId: null }];
  close(model.environmentAt(assignments).floors.get(1).efficiencyFactor, 0.55);
  close(model.net(assignments).parts, 1 * 2.1 * 1.5 * 0.55 * 1.2);
  state.state.residents[1].away = {};
  model = c.workforceModel(state);
  close(model.net().parts, 1 * 2.1 * 1.5 * 1.16);
});

test('冷却直冷要求贴热源，无人热源仍产热，休眠热源不产热', () => {
  const c = load();
  const state = view(layout([['cooling_tower', 1], ['power', 1], ['smelter', 4]]), [person(1, { roomId: 1 })]);
  let floor = c.workforceModel(state).environmentAt().floors.get(1);
  assert.equal(floor.heat, 36); assert.equal(floor.cooling, 26);
  close(floor.efficiencyFactor, 1 - 10 / 26 * 0.35);
  state.state.rooms[2].sleeping = true;
  floor = c.workforceModel(state).environmentAt().floors.get(1);
  assert.equal(floor.heat, 0);
});

test('水培两侧协同不叠加；冶炼四废料与普通工坊六废料分别累计', () => {
  const c = load();
  const state = view(layout([['water', 1], ['hydroponics', 1], ['diner', 1]], 1),
    [person(1, { roomId: 1 }), person(2, { roomId: 2 }), person(3, { roomId: 3 })]);
  close(c.workforceModel(state).net().food, 10 * 1.5 * 1.15 + 8 * 1.5 - 3);
  const parts = view([room(1, 'workshop'), room(2, 'smelter')], [person(1, { roomId: 1 }), person(2, { roomId: 2 })]);
  close(c.workforceModel(parts).net().scrap, -(0.6 * 1.5 * 6 + 1 * 1.5 * 4));
});

test('电台净化与同层水培心情动态开关，不重复叠加且封顶100', () => {
  const c = load();
  const state = view([room(1, 'radio'), room(2, 'air_scrubber'), room(3, 'hydroponics', { floor: 3 }),
    room(4, 'power', { floor: 3 }), room(5, 'air_scrubber')],
    [person(1, { roomId: 1 }), person(2, { roomId: 2 }), person(3, { roomId: 3 }),
      person(4, { roomId: 4, stats: { ...person(1).stats, str: 1 } }), person(5, { roomId: 5 })]);
  const model = c.workforceModel(state);
  assert.equal(model.happiness().residents.find(r => r.residentId === 4).target, 93);
  assert.equal(model.happiness().residents.find(r => r.residentId === 3).target, 100);
  const moved = [{ residentId: 2, roomId: null }, { residentId: 5, roomId: null }, { residentId: 3, roomId: null }];
  assert.equal(model.happiness(moved).residents.find(r => r.residentId === 4).target, 80);
  assert.ok(model.longTermNet(moved).power < model.longTermNet().power);
});

test('灾变倍率仅在峰值生效，电网科技降耗，跨阶段提交快照失效', () => {
  const c = load();
  const state = view([room(1, 'diner')], [person(1)]);
  state.env.disaster = { type: 'deep_freeze', prepEndsAt: 0, peakEndsAt: state.serverTime + 1 };
  close(c.workforceModel(state).demand.power, 1.6);
  state.env.unlockedTechs = ['tech_grid_stabilizer'];
  close(c.workforceModel(state).demand.power, 1.35);
  const snapshot = c.workforceContext(state);
  state.serverTime++;
  close(c.workforceModel(state).demand.power, 1);
  assert.notEqual(c.workforceContext(state), snapshot);
  state.env.disaster = { type: 'acid_rain', prepEndsAt: 0, peakEndsAt: state.serverTime + 1 };
  close(c.workforceModel(state).demand.water, 1.8);
});

test('无人机港一名在家成人增加施工位，失效及离岗恢复原上限', () => {
  const c = load();
  const state = view([room(1, 'drone_bay')], [person(1, { roomId: 1 })]);
  assert.equal(c.shelterConstructionLimit(state), 4);
  state.state.depth = 9; assert.equal(c.shelterConstructionLimit(state), 3);
  state.state.depth = 10;
  for (const patch of [{ sleeping: true }, { unpowered: true }, { incident: {} }, { upgradeAt: state.serverTime + 1 }]) {
    const changed = structuredClone(state); Object.assign(changed.state.rooms[0], patch);
    assert.equal(c.shelterConstructionLimit(changed), 3);
  }
  state.state.residents[0].away = {};
  assert.equal(c.shelterConstructionLimit(state), 3);
});

test('升级不新增过热，冷却停机散热不足时等待，已排队不重排', () => {
  const c = load();
  const state = view(layout([['cooling_tower', 1], ['fusion_reactor', 3]], 2), [person(1, { roomId: 1 })]);
  const candidates = c.planRoomUpgrades(state);
  assert.ok(!candidates.some(item => item.room.type === 'fusion_reactor'));
  assert.ok(!candidates.some(item => item.room.type === 'cooling_tower'));
  state.state.rooms[1].upgradeQueuedAt = 0;
  assert.ok(!c.planRoomUpgrades(state).some(item => item.room.id === 2));
});

test('新版协同布局整理保留原位，升级排队阻止编辑', () => {
  const c = load();
  const rooms = [room(10, 'elevator', { floor: 1, col: 1 }), ...layout([['cooling_tower', 2], ['fusion_reactor', 2], ['smelter', 2]])];
  const state = view(rooms); state.state.depth = 1;
  const result = c.planShelterRooms(state);
  assert.equal(result.preserved, true); assert.equal(result.steps.length, 0);
  assert.equal(result.finalLayout, c.shelterRoomLayout(rooms));
  rooms[1].upgradeQueuedAt = 0;
  assert.throws(() => c.planShelterRooms(state), /升级排队/);
});

test('新房间建造遵守科技解锁，改装台按相邻正常值班生效', () => {
  const c = load();
  const state = view(layout([['armory', 2], ['mod_bench', 1], ['tailor', 3]]), [person(1, { roomId: 2 })]);
  assert.equal(c.shelterRoomBuildUnlocked(state, 'fusion_reactor'), false);
  state.env.unlockedTechs = ['tech_fusion_core'];
  assert.equal(c.shelterRoomBuildUnlocked(state, 'fusion_reactor'), true);
  for (const room of [state.state.rooms[0], state.state.rooms[2]]) assert.equal(c.shelterCraftModifiers(state, room).cost, 0.85);
  state.state.rooms[1].sleeping = true;
  assert.equal(c.shelterCraftModifiers(state, state.state.rooms[0]).cost, 1);
});

test('新版安排保底辅助值班、不塞满辅助房、无岗位设施不调人，重复安排稳定', () => {
  const c = load();
  const rooms = [room(1, 'power', { width: 6 }), room(2, 'hydroponics', { width: 3 }), room(3, 'water', { width: 3 }),
    room(4, 'air_scrubber', { width: 6 }), room(5, 'drone_bay', { width: 6 }), room(6, 'battery_bank'), room(7, 'storage')];
  const state = view(rooms, Array.from({ length: 12 }, (_, i) => person(i + 1)));
  const result = c.planWorkforce(state);
  for (const id of [4, 5]) assert.equal(result.assignments.filter(item => item.roomId === id).length, 1);
  assert.ok(!result.assignments.some(item => [6, 7].includes(item.roomId)));
  assert.ok(['power', 'food', 'water'].every(key => result.expected[key] >= 0));
  for (const item of result.assignments) state.state.residents.find(r => r.id === item.residentId).roomId = item.roomId;
  assert.equal(c.planWorkforce(state).changed, 0);
});

test('冷却只保留有效值班，不为没有产线热源的楼层派人', () => {
  const c = load();
  const state = view(layout([['cooling_tower', 1], ['fusion_reactor', 3], ['smelter', 2]]),
    Array.from({ length: 12 }, (_, i) => person(i + 1)));
  state.state.rooms.push(room(4, 'cooling_tower', { floor: 2 }));
  const result = c.planWorkforce(state);
  assert.equal(result.assignments.filter(item => item.roomId === 1).length, 1);
  assert.ok(!result.assignments.some(item => item.roomId === 4));
});

test('新版大规模安排分片结果一致且可取消，静态状态变化使执行快照失效', async () => {
  const c = load();
  const state = view([room(1, 'fusion_reactor', { width: 4 }), room(2, 'hydroponics', { width: 6 }),
    room(3, 'water', { width: 6 }), room(4, 'air_scrubber')], Array.from({ length: 40 }, (_, i) => person(i + 1)));
  const start = performance.now();
  const sync = c.planWorkforce(state);
  assert.ok(performance.now() - start < 5000);
  let yields = 0;
  const chunked = await c.planWorkforceChunked(state, {}, { budget: 0, defer: async () => { yields++; } });
  assert.ok(yields > 0); assert.deepEqual(plain(chunked), plain(sync));
  await assert.rejects(c.planWorkforceChunked(state, {}, { stopped: () => true }), /停止/);
  for (const patch of [{ sleeping: true }, { damaged: true }, { upgradeQueuedAt: 0 }]) {
    const next = structuredClone(state); Object.assign(next.state.rooms[0], patch);
    assert.notEqual(c.workforceContext(state), c.workforceContext(next));
  }
});

test('官方纯函数对照：不同楼层、状态、装备和活动的产量散热施工位一致', () => {
  const c = load(), official = vm.createContext({});
  vm.runInContext(fs.readFileSync(path.join(__dirname, 'fixtures/game-v1.41.0.cjs'), 'utf8'), official);
  let seed = 1410;
  const random = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  const pick = list => list[Math.floor(random() * list.length)];
  const types = Object.keys(c.shelterRoomTypes).filter(type => !['door', 'elevator'].includes(type));
  for (let scenario = 0; scenario < 60; scenario++) {
    const rooms = Array.from({ length: 24 }, (_, i) => room(i + 1, pick(types), {
      floor: Math.floor(i / 6) + 1, col: i % 6 + 2, level: pick([1, 2, 3]), sleeping: random() < 0.12,
      unpowered: random() < 0.08, incident: random() < 0.08 ? { kind: 'fire' } : null,
      upgradeAt: random() < 0.08 ? 2000000 : null, damaged: random() < 0.3, trainStat: 'str'
    }));
    const residents = Array.from({ length: 40 }, (_, i) => person(i + 1, { roomId: pick(rooms).id,
      happiness: random() * 100, xp: Math.floor(random() * 8000), away: random() < 0.08 ? {} : null,
      stats: Object.fromEntries(keys.map(key => [key, 1 + Math.floor(random() * 10)])), outfitId: 1 }));
    const state = view(rooms, residents);
    state.state.items = [{ id: 1, slot: 'outfit', bonus: { str: 7, int: 9, per: 3 } }];
    state.state.legacy.perks.production = scenario % 4;
    state.env.events = [{ kind: 'production', percent: 120, startsAt: 0, endsAt: 2000000 }];
    const model = c.workforceModel(state), environment = model.environmentAt();
    for (let floor = 1; floor <= 4; floor++) {
      const expected = official.eW(state.state, floor, state.serverTime), actual = environment.floors.get(floor);
      for (const key of ['heat', 'cooling', 'overload', 'efficiencyFactor']) close(actual[key], expected[key]);
    }
    const totals = { power: 0, food: 0, water: 0, scrap: 0, parts: 0, stimpak: 0 };
    for (const room of rooms) {
      const resource = official._[room.type].produces;
      if (!resource) continue;
      const rate = official.tl(state.state, room, state.serverTime, state.env);
      totals[resource] += rate;
      if (room.type === 'workshop') totals.scrap -= rate * 6;
      if (room.type === 'smelter') totals.scrap -= rate * 4;
    }
    const net = model.net();
    for (const key of Object.keys(totals)) close(net[key], totals[key] - model.demand[key]);
    assert.equal(c.shelterConstructionLimit(state), official.eZ(state.state, state.serverTime));
  }
});
