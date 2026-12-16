const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const root = path.resolve(__dirname, '..');
const now = 1000000;
const keys = ['str', 'per', 'end', 'cha', 'int', 'agi', 'lck'];
const stats = (value = 5) => Object.fromEntries(keys.map(key => [key, value]));
function load() {
  const context = vm.createContext({});
  vm.runInContext(fs.readFileSync(path.join(root, 'stewardship/upgrade-plan.js'), 'utf8'), context);
  vm.runInContext(fs.readFileSync(path.join(root, 'stewardship/layout-plan.js'), 'utf8'), context);
  return context;
}
const context = load();
const room = (id, type, extra = {}) => ({ id, type, level: 1, width: 1, floor: 1, col: 2,
  builtAt: 0, upgradeAt: null, incident: null, unpowered: false, craft: null, trainStat: null, ...extra });
const person = (id, roomId = null) => ({ id, name: `居民-${id}`, roomId, adultAt: 0, away: null,
  deadAt: null, stats: stats() });
// 第 1 层：电梯 + 6 格废料；房间 id 用 100 起，避免楼层号与房间号混淆。
function floorView({ residents = [], extraRooms = [], level = 1, resources = { scrap: 3300 } } = {}) {
  return { serverTime: now, state: { depth: 1, resources, legacy: { perks: {} },
    rooms: [room(1, 'elevator', { col: 1 }), room(100, 'scrap', { width: 6, col: 2, level }), ...extraRooms],
    residents } };
}

test('整层 6 格废料先拆成单格，移走右侧 3 格、恢复合并后从别处搬闲置冷却塔', () => {
  const view = floorView();
  assert.equal(context.shelterLayoutPlan(view, 1).action, 'split');
  // 没有闲置冷却塔时不动这一层。
  assert.match(context.shelterLayoutStartReason(view, 1), /闲置冷却塔/);
  // 别的楼层有闲置的 3 格冷却塔（塔和同层岗位都没人）才允许开始。
  const withTower = floorView({ resources: { scrap: 0 } });
  withTower.state.depth = 2;
  withTower.state.rooms.push(room(30, 'elevator', { floor: 2, col: 1 }),
    room(31, 'cooling_tower', { floor: 2, col: 2, width: 3 }));
  assert.equal(context.shelterLayoutStartReason(withTower, 1), '');
  // 已经拆成 6 个单格，第 6 列有人（拆到右侧单格时最右边两格是空的）。
  const split = floorView();
  split.state.residents = [person(10, 105), person(11, 105)];
  split.state.rooms = [room(1, 'elevator', { col: 1 }),
    room(100, 'scrap', { col: 2, separate: true }), room(101, 'scrap', { col: 3, separate: true }),
    room(102, 'scrap', { col: 4, separate: true }), room(103, 'scrap', { col: 5, separate: true }),
    room(104, 'scrap', { col: 6, separate: true }), room(105, 'scrap', { col: 7, separate: true })];
  const plan = context.shelterLayoutPlan(split, 1);
  assert.equal(plan.action, 'clear');
  assert.deepEqual(plan.residents.map(item => item.id), [10, 11]);
  // 最右一格调空后移走最右一格；没有别的楼层能放时只等待，绝不拆除。
  split.state.residents = [];
  const cannotMove = context.shelterLayoutPlan(split, 1);
  assert.equal(cannotMove.action, 'blocked');
  assert.equal(cannotMove.room.id, 105);
  // 下面还有已接入通道的空层：不拆废料房，直接移到那层末尾，拆房会损失投入并降低上限。
  split.state.depth = 2;
  split.state.rooms.push(room(2, 'elevator', { floor: 2, col: 1 }), room(6, 'diner', { floor: 2, col: 2, width: 5 }));
  const move = context.shelterLayoutPlan(split, 1);
  assert.equal(move.action, 'move');
  assert.equal(move.room.id, 105);
  assert.equal(move.floor, 2);
  // 第 2 层已放 5 格，搬来 1 格后正好 6 格。
  assert.equal(move.col, 7);
  // 拆到只剩 3 格分离单格后，逐个恢复自动合并：每拆掉一格独立状态，相邻同型同级格就并回来。
  split.state.rooms = split.state.rooms.filter(item => item.type !== 'scrap' || item.col < 5);
  assert.equal(context.shelterLayoutPlan(split, 1).action, 'merge');
  assert.equal(context.shelterLayoutPlan(split, 1).room.id, 100);
  // 前两格恢复自动合并后并成 2 格，最后一格再恢复合并，并回一间 3 格废料房。
  split.state.rooms = [room(1, 'elevator', { col: 1 }), room(100, 'scrap', { col: 2, width: 2 }),
    room(102, 'scrap', { col: 4, separate: true })];
  const merge = context.shelterLayoutPlan(split, 1);
  assert.equal(merge.action, 'merge');
  assert.equal(merge.room.id, 102);
  split.state.rooms = [room(1, 'elevator', { col: 1 }), room(100, 'scrap', { col: 2, width: 3 })];
  // 别处没有能凑满 3 格的闲置冷却塔：右侧留空结束，不新建。
  const noTower = context.shelterLayoutPlan(split, 1);
  assert.equal(noTower.action, 'done');
  assert.equal(noTower.partial, true);
  assert.equal(noTower.towerWidth, 0);
  assert.equal(context.shelterLayoutBuildSpot(split, 1, 'cooling_tower'), 5);
  // 第 3 层有闲置的 3 格冷却塔：整间搬到目标层右侧第 5 列，不新建。
  split.state.depth = 3;
  split.state.rooms.push(room(30, 'elevator', { floor: 3, col: 1 }),
    room(31, 'cooling_tower', { floor: 3, col: 2, width: 3 }));
  const moveTower = context.shelterLayoutPlan(split, 1);
  assert.equal(moveTower.action, 'move-tower');
  assert.equal(moveTower.room.id, 31);
  assert.equal(moveTower.floor, 1);
  assert.equal(moveTower.sourceFloor, 3);
  assert.equal(moveTower.col, 5);
});

test('拆分后最右侧是合并房时先拆最右的合并房', () => {
  const view = floorView();
  view.state.rooms = [room(1, 'elevator', { col: 1 }),
    room(100, 'scrap', { col: 2, width: 4 }), room(101, 'scrap', { col: 6, width: 2 })];
  const plan = context.shelterLayoutPlan(view, 1);
  assert.equal(plan.action, 'split');
  assert.equal(plan.room.id, 101);
});

test('左侧 2 格已恢复合并、右侧分离单格待并回时，拆右侧并带人调回左侧', () => {
  const view = floorView({ residents: [person(12, 103)] });
  view.state.rooms = [room(1, 'elevator', { col: 1 }), room(100, 'scrap', { col: 2, width: 2 }),
    room(102, 'scrap', { col: 4, separate: true }), room(103, 'scrap', { col: 5, separate: true })];
  const clear = context.shelterLayoutPlan(view, 1);
  assert.equal(clear.action, 'clear');
  assert.deepEqual(clear.residents.map(item => item.id), [12]);
  // vm 与测试所在的 realm 不同，数组先转成本 realm 的普通数组再比较。
  assert.deepEqual([...clear.rooms].map(item => item.id), [100, 102]);
  view.state.residents = [];
  // 没有楼层能放下最右侧单格时只等待，无论废料库存多少都不拆除，也不改写房间。
  view.state.resources.scrap = 5000;
  const blockedFull = context.shelterLayoutPlan(view, 1);
  assert.equal(blockedFull.action, 'blocked');
  assert.equal(blockedFull.room.id, 103);
  view.state.resources.scrap = 2000;
  const blocked = context.shelterLayoutPlan(view, 1);
  assert.equal(blocked.action, 'blocked');
  assert.equal(blocked.room.id, 103);
  assert.equal(view.state.rooms.length, 4);
  // 拆到 3 格后，最后一格恢复自动合并并回左侧 2 格。
  view.state.rooms = [room(1, 'elevator', { col: 1 }), room(100, 'scrap', { col: 2, width: 2 }),
    room(102, 'scrap', { col: 4, separate: true })];
  const merge = context.shelterLayoutPlan(view, 1);
  assert.equal(merge.action, 'merge');
  assert.equal(merge.room.id, 102);
});

test('没有别的楼层能放时只等待不拆除；有废料楼层时优先移到那里；合并房和目标层在忙时不移', () => {
  const split = floorView();
  split.state.depth = 3;
  // 最右侧仍是合并房 100：先拆成单格，不能整间移动。
  split.state.rooms = [room(1, 'elevator', { col: 1 }), room(100, 'scrap', { col: 2, width: 6 })];
  const merged = context.shelterLayoutPlan(split, 1);
  assert.equal(merged.action, 'split');
  assert.equal(merged.room.id, 100);
  // 拆成单格后再规划；空层也能移入（游戏只校验已用格数），优先最近的第 2 层。
  split.state.rooms = [room(1, 'elevator', { col: 1 }),
    room(100, 'scrap', { col: 2, separate: true }), room(101, 'scrap', { col: 3, separate: true }),
    room(102, 'scrap', { col: 4, separate: true }), room(103, 'scrap', { col: 5, separate: true }),
    room(2, 'elevator', { floor: 2, col: 1 }), room(4, 'elevator', { floor: 3, col: 1 })];
  const emptyFloors = context.shelterLayoutPlan(split, 1);
  assert.equal(emptyFloors.action, 'move');
  assert.equal(emptyFloors.floor, 2);
  assert.equal(emptyFloors.col, 2);
  // 第 2 层放满 6 格：放不下，改移到同样放得下的空层第 3 层。
  split.state.rooms.push(room(5, 'scrap', { floor: 2, col: 2, width: 6 }));
  const fullFloor = context.shelterLayoutPlan(split, 1);
  assert.equal(fullFloor.action, 'move');
  assert.equal(fullFloor.floor, 3);
  assert.equal(fullFloor.col, 2);
  // 第 2 层保留 1 格空位：移过去后正好 6 格。
  split.state.rooms.find(item => item.id === 5).width = 5;
  const plan = context.shelterLayoutPlan(split, 1);
  assert.equal(plan.action, 'move');
  assert.equal(plan.room.id, 103);
  assert.equal(plan.floor, 2);
  assert.equal(plan.col, 7);
  // 第 2 层的废料格挪到第 3 层：第 3 层也有废料房时优先移过去。
  const floorTwoScrap = split.state.rooms.find(item => item.id === 5);
  floorTwoScrap.floor = 3;
  floorTwoScrap.width = 4;
  const intoScrap = context.shelterLayoutPlan(split, 1);
  assert.equal(intoScrap.action, 'move');
  assert.equal(intoScrap.floor, 3);
  assert.equal(intoScrap.col, 6);
  // 废料层房间正在升级：不能移入，改移到放得下的空层第 2 层。
  floorTwoScrap.upgradeAt = now + 1000;
  floorTwoScrap.width = 5;
  const busyScrap = context.shelterLayoutPlan(split, 1);
  assert.equal(busyScrap.action, 'move');
  assert.equal(busyScrap.floor, 2);
  assert.equal(busyScrap.col, 2);
  floorTwoScrap.upgradeAt = null;
  // 第 2 层改成 3 格废料房、第 3 层是 5 格废料房：都放得下时优先还没建塔的 3 格废料层。
  split.state.rooms.push(room(7, 'scrap', { floor: 2, col: 2, width: 3 }));
  floorTwoScrap.width = 5;
  const scrapeFloor = context.shelterLayoutPlan(split, 1);
  assert.equal(scrapeFloor.action, 'move');
  assert.equal(scrapeFloor.floor, 2);
  assert.equal(scrapeFloor.col, 5);
});

test('已有 3 格废料房时优先搬闲置冷却塔；闲置塔不够时先搬能搬的，剩余格留空', () => {
  const view = floorView();
  view.state.depth = 2;
  view.state.rooms = [room(1, 'elevator', { col: 1 }), room(100, 'scrap', { col: 2, width: 3, separate: true }),
    room(2, 'elevator', { floor: 2, col: 1 }), room(200, 'cooling_tower', { floor: 2, col: 2, width: 2 })];
  // 直接推进已有的 3 格废料层时，能搬多少先搬多少（2 格整间放得下）。
  const partial = context.shelterLayoutPlan(view, 1);
  assert.equal(partial.action, 'move-tower');
  assert.equal(partial.room.id, 200);
  assert.equal(partial.sourceFloor, 2);
  assert.equal(partial.col, 5);
  // 搬完后还差 1 格，别处没有塔：右侧留空结束。
  view.state.rooms = [room(1, 'elevator', { col: 1 }), room(100, 'scrap', { col: 2, width: 3, separate: true }),
    room(2, 'elevator', { floor: 2, col: 1 }), room(200, 'cooling_tower', { col: 5, width: 2 })];
  const full = context.shelterLayoutPlan(view, 1);
  assert.equal(full.action, 'done');
  assert.equal(full.partial, true);
  assert.equal(full.towerWidth, 2);
  // 再补一间 1 格闲置塔：整间优先搬 2 格的（宽度大优先）。
  view.state.depth = 3;
  view.state.rooms = [room(1, 'elevator', { col: 1 }), room(100, 'scrap', { col: 2, width: 3, separate: true }),
    room(2, 'elevator', { floor: 2, col: 1 }), room(200, 'cooling_tower', { floor: 2, col: 2, width: 2 }),
    room(3, 'elevator', { floor: 3, col: 1 }), room(300, 'cooling_tower', { floor: 3, col: 2, width: 1 })];
  const plan = context.shelterLayoutPlan(view, 1);
  assert.equal(plan.action, 'move-tower');
  assert.equal(plan.room.id, 200);
  assert.equal(plan.sourceFloor, 2);
  assert.equal(plan.col, 5);
  assert.deepEqual([...plan.moves].map(item => item.room.id), [200]);
});

test('闲置冷却塔比右侧空位宽时先拆成单格，再搬需要的 3 格', () => {
  const view = floorView();
  view.state.depth = 2;
  view.state.rooms = [room(1, 'elevator', { col: 1 }), room(100, 'scrap', { col: 2, width: 3, separate: true }),
    room(2, 'elevator', { floor: 2, col: 1 }), room(200, 'cooling_tower', { floor: 2, col: 2, width: 6 })];
  // 6 格闲置塔总宽足够：允许开工，整间放不下时走拆单格。
  assert.equal(context.shelterLayoutStartReason(view, 1), '');
  const split = context.shelterLayoutPlan(view, 1);
  assert.equal(split.action, 'split-tower');
  assert.equal(split.room.id, 200);
  assert.equal(split.sourceFloor, 2);
  // 拆成 6 个单格后，逐个搬到右侧第 5 列起。
  view.state.rooms = [room(1, 'elevator', { col: 1 }), room(100, 'scrap', { col: 2, width: 3, separate: true }),
    room(2, 'elevator', { floor: 2, col: 1 }),
    ...Array.from({ length: 6 }, (_, index) =>
      room(200 + index, 'cooling_tower', { floor: 2, col: 2 + index, separate: true }))];
  const move = context.shelterLayoutPlan(view, 1);
  assert.equal(move.action, 'move-tower');
  assert.equal(move.room.id, 200);
  assert.equal(move.floor, 1);
  assert.equal(move.col, 5);
  // 搬走 3 格后右侧正好 3 格冷却塔；别处剩下的 3 个单格不影响这一层完成。
  view.state.rooms = [room(1, 'elevator', { col: 1 }), room(100, 'scrap', { col: 2, width: 3 }),
    room(200, 'cooling_tower', { col: 5, width: 3 }), room(2, 'elevator', { floor: 2, col: 1 }),
    ...Array.from({ length: 3 }, (_, index) =>
      room(203 + index, 'cooling_tower', { floor: 2, col: 2 + index, separate: true }))];
  assert.equal(context.shelterLayoutPlan(view, 1).action, 'staff');
});

test('3 格废料 + 3 格冷却塔无人值班时安排值班，有人值班即完成', () => {
  const view = floorView({ residents: [person(20, 200)] });
  view.state.rooms = [room(1, 'elevator', { col: 1 }), room(100, 'scrap', { width: 3, col: 2 }),
    room(200, 'cooling_tower', { width: 3, col: 5 })];
  assert.equal(context.shelterLayoutPlan(view, 1).action, 'done');
  view.state.residents = [];
  const plan = context.shelterLayoutPlan(view, 1);
  assert.equal(plan.action, 'staff');
  assert.equal(plan.towerRooms[0].id, 200);
  // 搬来的塔等级不同时不会合并成整间：每一间都要有人，格数加成才会全部生效。
  const split = floorView({ residents: [person(20, 200)] });
  split.state.rooms = [room(1, 'elevator', { col: 1 }), room(100, 'scrap', { width: 3, col: 2 }),
    room(200, 'cooling_tower', { width: 2, col: 5, level: 2 }),
    room(201, 'cooling_tower', { width: 1, col: 7, level: 1 })];
  const partial = context.shelterLayoutPlan(split, 1);
  assert.equal(partial.action, 'staff');
  assert.deepEqual([...partial.towerRooms].map(item => item.id), [201]);
  split.state.residents.push(person(21, 201));
  assert.equal(context.shelterLayoutPlan(split, 1).action, 'done');
});

test('有其他房间、通道不连续、房间在忙时不改造', () => {
  // 废料 5 格 + 餐厅 1 格：整层不全是废料，不改。
  const mixed = floorView({ extraRooms: [room(5, 'diner', { col: 7 })] });
  mixed.state.rooms[1].width = 5;
  assert.equal(context.shelterLayoutPlan(mixed, 1).action, 'abort');
  // 废料 4 格 + 升级第 6 格：还在拆格阶段，等升级结束。
  const busy = floorView({ extraRooms: [room(5, 'scrap', { col: 6, upgradeAt: now + 1000 })] });
  busy.state.rooms[1].width = 4;
  assert.equal(context.shelterLayoutPlan(busy, 1).action, 'wait');
  // 通道中断（第 3 列空着）：不改。
  const gap = floorView();
  gap.state.rooms = [room(1, 'elevator', { col: 1 }), room(2, 'scrap', { col: 2, width: 1 }),
    room(5, 'scrap', { col: 4, width: 3 })];
  assert.equal(context.shelterLayoutPlan(gap, 1).action, 'abort');
  // 整层没有废料、只剩冷却塔：不是改造对象，也不报错。
  const towerOnly = floorView();
  towerOnly.state.rooms = [room(1, 'elevator', { col: 1 }), room(9, 'cooling_tower', { col: 2, width: 3 })];
  assert.equal(context.shelterLayoutPlan(towerOnly, 1).action, 'abort');
});

test('开始改造前要求别处有足够的闲置冷却塔，不再检查建塔资源或解锁', () => {
  assert.match(context.shelterLayoutStartReason(floorView({ resources: { scrap: 10 } }), 1), /闲置冷却塔/);
  // 塔没人但同层岗位有人：这一层不算闲置，不能搬塔。
  const busyFloor = floorView({ residents: [person(10, 202)] });
  busyFloor.state.depth = 2;
  busyFloor.state.rooms.push(room(2, 'elevator', { floor: 2, col: 1 }),
    room(201, 'cooling_tower', { floor: 2, col: 2, width: 3 }), room(202, 'diner', { floor: 2, col: 5 }));
  assert.match(context.shelterLayoutStartReason(busyFloor, 1), /闲置冷却塔/);
  // 已经成型的 3 格废料 + 3 格冷却塔楼层不拆：即使没人值班，也留给补值班。
  const finished = floorView();
  finished.state.depth = 2;
  finished.state.rooms.push(room(2, 'elevator', { floor: 2, col: 1 }),
    room(201, 'scrap', { floor: 2, col: 2, width: 3 }), room(202, 'cooling_tower', { floor: 2, col: 5, width: 3 }));
  assert.match(context.shelterLayoutStartReason(finished, 1), /闲置冷却塔/);
  // 空层里 3 格闲置塔：满足条件，即使没有废料、没到玩法等级 8 也能开始（只搬不建）。
  const idle = floorView({ resources: { scrap: 0 } });
  idle.state.depth = 2;
  idle.state.progress = { level: 7 };
  idle.state.rooms.push(room(2, 'elevator', { floor: 2, col: 1 }),
    room(201, 'cooling_tower', { floor: 2, col: 2, width: 3 }));
  assert.equal(context.shelterLayoutStartReason(idle, 1), '');
  // 一间 6 格闲置塔比右侧空位宽，但可以拆成单格，也允许开工。
  const wide = floorView({ resources: { scrap: 0 } });
  wide.state.depth = 2;
  wide.state.rooms.push(room(2, 'elevator', { floor: 2, col: 1 }),
    room(201, 'cooling_tower', { floor: 2, col: 2, width: 6 }));
  assert.equal(context.shelterLayoutStartReason(wide, 1), '');
  // 两间 2 格闲置塔总宽 4 格，可拆一间取需要的格数。
  const twoWide = floorView({ resources: { scrap: 0 } });
  twoWide.state.depth = 3;
  twoWide.state.rooms.push(room(2, 'elevator', { floor: 2, col: 1 }),
    room(201, 'cooling_tower', { floor: 2, col: 2, width: 2 }),
    room(3, 'elevator', { floor: 3, col: 1 }), room(301, 'cooling_tower', { floor: 3, col: 2, width: 2 }));
  assert.equal(context.shelterLayoutStartReason(twoWide, 1), '');
  const cap = context.shelterLayoutScrapCapacity({ rooms: [room(100, 'scrap', { width: 6, level: 2 })], legacy: { perks: {} } }, now);
  assert.equal(cap, 1500 + 600 * 9);
  assert.equal(context.shelterLayoutScrapCapacity({ rooms: [room(100, 'scrap', { width: 6, level: 3 })], legacy: { perks: {} } }, now), 1500 + 600 * 12.6);
});

test('冷却塔造价随同类总格数上涨', () => {
  const view = floorView();
  assert.equal(context.shelterLayoutTowerCost(view, 1), 650);
  assert.equal(context.shelterLayoutTowerCost(view, 3), Math.ceil(650 * 1) + Math.ceil(650 * 1.2) + Math.ceil(650 * 1.4));
  view.state.rooms.push(room(9, 'cooling_tower', { width: 3, col: 5 }));
  assert.equal(context.shelterLayoutTowerCost(view, 1), Math.ceil(650 * 1.6));
});
