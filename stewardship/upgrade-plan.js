// 自动升级与挖层只做规划和费用计算，不直接发出游戏操作。
// 按用户调整后的房间类型顺序排序，同类型先升低等级（1 级 → 2 级，再 2 级 → 3 级）。
// 面板每次启动都会重新注入，var 允许在同一隔离环境中再次加载。
var shelterUpgradeGroups = [
  'power', 'scrap', 'workshop', 'diner', 'water',
  'quarters', 'storage', 'training', 'armory', 'tailor', 'door',
  'medbay', 'radio', 'sorter'
];
var shelterUpgradeLabels = {
  power: '发电站', scrap: '废料回收站', workshop: '零件工坊', diner: '餐厅', water: '净水站',
  quarters: '宿舍', storage: '仓库', training: '训练室', armory: '武器工坊', tailor: '服装工坊', door: '大门',
  medbay: '医务室', radio: '电台', sorter: '垃圾分拣站'
};
for (const type of Object.keys(shelterRoomTypes)) {
  if (!['door', 'elevator'].includes(type) && !shelterUpgradeGroups.includes(type)) shelterUpgradeGroups.push(type);
  shelterUpgradeLabels[type] = shelterRoomTypes[type].name;
}
var shelterUpgradeBaseCost = Object.fromEntries(Object.entries(shelterRoomTypes).filter(([type]) => type !== 'elevator').map(([type, d]) => [type, d.cost]));

function shelterConstructionLimit(view) {
  const drone = view.state.rooms.some(room => room.type === 'drone_bay' && shelterRoomOperating(room, view.serverTime) &&
    view.state.residents.some(resident => resident.roomId === room.id && resident.away === null && resident.deadAt === null && resident.adultAt <= view.serverTime));
  return Math.min(4, (Number(view?.state?.depth) >= 10 ? 3 : 2) + Number(drone));
}

function normalizeShelterUpgradeOrder(order) {
  const result = [];
  for (const key of Array.isArray(order) ? order : []) {
    if (shelterUpgradeGroups.includes(key) && !result.includes(key)) result.push(key);
  }
  for (const key of shelterUpgradeGroups) if (!result.includes(key)) result.push(key);
  return result;
}

// 与游戏面板一致：1→2 级按基础造价 × 宽度 ×2.5，2→3 级 ×6，另加每格 15 零件。
function shelterUpgradeCost(room) {
  const next = Number(room?.level) + 1;
  const width = Number(room?.width);
  const base = shelterUpgradeBaseCost[room?.type];
  if (!Number.isFinite(next) || next < 2 || next > 3 || !Number.isFinite(width) || width < 1 || !base) return null;
  return {
    level: next,
    scrap: Math.ceil(base * width * (next === 2 ? 2.5 : 6)),
    parts: next >= 3 ? 15 * width : 0
  };
}

// 升级期间辅助设施停机，完成后热源升温；两种状态都不得新造过热或加重原有过热。
function shelterUpgradeThermallySafe(view, room) {
  const definition = shelterRoomTypes[room.type];
  if (!definition?.heat && room.type !== 'cooling_tower') return true;
  const counts = shelterAdultCounts(view);
  const before = shelterRoomEnvironment(view, counts).floors.get(room.floor)?.overload ?? 0;
  for (const patch of [{ upgradeAt: view.serverTime + 1 }, { level: room.level + 1 }]) {
    const next = { ...view, state: { ...view.state,
      rooms: view.state.rooms.map(item => item.id === room.id ? { ...item, ...patch } : item) } };
    const overload = shelterRoomEnvironment(next, counts).floors.get(room.floor)?.overload ?? 0;
    if (overload > before) return false;
  }
  return true;
}

// 列出当前可升级的房间并按优先级排序。施工、升级中、事件、制作和电梯都不参与。
function planRoomUpgrades(view, order, blockedIds = new Set()) {
  const now = view?.serverTime;
  const orderIndex = new Map(normalizeShelterUpgradeOrder(order).map((key, index) => [key, index]));
  const rank = room => (orderIndex.get(room.type) ?? shelterUpgradeGroups.length) * 100;
  const rooms = (Array.isArray(view?.state?.rooms) ? view.state.rooms : []).filter(room =>
    room && room.type !== 'elevator' && Number.isFinite(room.level) && room.level >= 1 && room.level < 3 &&
    Number.isFinite(room.width) && room.builtAt <= now && room.upgradeAt === null &&
    room.upgradeQueuedAt === undefined && !room.sleeping && !room.incident && !room.craft && !blockedIds.has(room.id));
  return rooms.map(room => ({ room, cost: shelterUpgradeCost(room), group: room.type }))
    .filter(item => item.cost && shelterUpgradeThermallySafe(view, item.room) &&
      // 升级唯一值班无人机港会立即减少施工位，不能依赖它提供的额外位来升级它自己。
      (item.room.type !== 'drone_bay' ||
        view.state.rooms.filter(room => room.type !== 'elevator' && (room.upgradeAt !== null || room.builtAt > now)).length <
        shelterConstructionLimit({ ...view, state: { ...view.state,
          rooms: view.state.rooms.map(room => room.id === item.room.id ? { ...room, upgradeAt: now + 1 } : room) } })))
    .sort((left, right) =>
      rank(left.room) - rank(right.room) ||
      left.room.level - right.room.level ||
      left.room.floor - right.room.floor ||
      left.room.col - right.room.col ||
      left.room.id - right.room.id);
}

function shelterUpgradeAffordable(candidates, resources) {
  const scrap = Number(resources?.scrap) || 0;
  const parts = Number(resources?.parts) || 0;
  return candidates.find(({ cost }) => scrap >= cost.scrap && parts >= cost.parts) ?? null;
}

// 与游戏按钮一致：挖第 depth+1 层需要 ceil(120 × (depth+1)^1.4) 废料。
function shelterDigCost(depth) {
  const value = Number(depth);
  if (!Number.isFinite(value) || value < 0) return null;
  return Math.ceil(120 * Math.pow(value + 1, 1.4));
}
