// 自动升级与挖层只做规划和费用计算，不直接发出游戏操作。
// 按用户调整后的房间类型顺序排序，同类型先升低等级（1 级 → 2 级，再 2 级 → 3 级）。
// 面板每次启动都会重新注入，var 允许在同一隔离环境中再次加载。
var shelterUpgradeGroups = [
  'power', 'scrap', 'workshop', 'diner', 'water',
  'quarters', 'storage', 'training', 'armory', 'tailor', 'door',
  'medbay', 'radio', 'sorter',
  'smelter', 'hydroponics', 'fusion_reactor', 'battery_bank', 'cooling_tower',
  'air_scrubber', 'drone_bay', 'mod_bench', 'munitions_plant', 'surface_turret',
  'radar_station', 'freight_hub', 'awakening_pod'
];
var shelterUpgradeLabels = {
  power: '发电站', scrap: '废料回收站', workshop: '零件工坊', diner: '餐厅', water: '净水站',
  quarters: '宿舍', storage: '仓库', training: '训练室', armory: '武器工坊', tailor: '服装工坊', door: '大门',
  medbay: '医务室', radio: '电台', sorter: '垃圾分拣站',
  smelter: '精密冶炼炉', hydroponics: '水培温室', fusion_reactor: '核聚变堆', battery_bank: '蓄电阵列',
  cooling_tower: '地热冷却塔', air_scrubber: '空气净化穹顶', drone_bay: '无人机港', mod_bench: '装备改装台',
  munitions_plant: '弹药与军械厂', surface_turret: '地表哨塔', radar_station: '深空雷达站',
  freight_hub: '跨界货运站', awakening_pod: '基因觉醒舱'
};
// 游戏房间的基础造价；大门升级固定按 400 计算，电梯不能升级。
var shelterUpgradeBaseCost = {
  door: 400, power: 100, diner: 100, water: 100, scrap: 80, quarters: 120,
  storage: 80, medbay: 300, training: 400, workshop: 500, armory: 600, tailor: 600, radio: 800, sorter: 450,
  freight_hub: 550, battery_bank: 500, smelter: 700, cooling_tower: 650, hydroponics: 750,
  air_scrubber: 800, radar_station: 650, fusion_reactor: 1100, mod_bench: 900, munitions_plant: 950,
  drone_bay: 1000, surface_turret: 950, awakening_pod: 1500
};
// 开局建造等级不够时，新建造面板会提示“需要玩法等级 N 解锁”；与站点建造面板一致（电梯不可建）。
var shelterUpgradeUnlockLevel = {
  storage: 2, medbay: 3, training: 4, sorter: 5, workshop: 5, armory: 6, tailor: 6,
  freight_hub: 6, battery_bank: 7, radio: 8, smelter: 8, cooling_tower: 8, radar_station: 8,
  hydroponics: 9, air_scrubber: 9, fusion_reactor: 10, munitions_plant: 10, mod_bench: 10,
  surface_turret: 10, drone_bay: 11, awakening_pod: 12
};
// 进阶建筑还要在方舟大世界科技树研发对应科技后才能在建造面板选择。
var shelterUpgradeTech = {
  radar_station: { key: 'tech_deep_radar', name: '深空灾变遥感' },
  fusion_reactor: { key: 'tech_fusion_core', name: '受控核聚变腔' },
  munitions_plant: { key: 'tech_munitions', name: '精密军械流水线' },
  mod_bench: { key: 'tech_mod_bench', name: '星核装备精工' },
  drone_bay: { key: 'tech_drone_network', name: '自主巡检机群' },
  surface_turret: { key: 'tech_surface_defense', name: '自动防卫炮塔' },
  awakening_pod: { key: 'tech_awakening_lab', name: '星核基因觉醒' }
};

// 无人机港有人正常值班（未外出、未倒下、已成年）且正常供电时同时施工上限 +1，至多 4 项。
function shelterDroneBayActive(view) {
  const now = view?.serverTime;
  const residents = Array.isArray(view?.state?.residents) ? view.state.residents : [];
  return (Array.isArray(view?.state?.rooms) ? view.state.rooms : []).some(room => room?.type === 'drone_bay' &&
    shelterRoomOperating(room, now) &&
    residents.some(resident => resident.roomId === room.id && resident.away == null &&
      resident.deadAt == null && resident.adultAt <= now));
}

function shelterConstructionLimit(view) {
  return Math.min(4, (Number(view?.state?.depth) >= 10 ? 3 : 2) + (shelterDroneBayActive(view) ? 1 : 0));
}

// 新建筑需要先在建造面板满足玩法等级和科技解锁，满足前不要提交建造，避免反复失败。
function shelterBuildUnlockReason(view, roomType) {
  // 玩法等级按游戏字段读取；取不到等级时不做等级拦截，交给游戏建造面板自己校验。
  const level = Number(view?.progress?.level ?? view?.state?.progress?.level);
  // 垃圾分拣站另有站点开关；玩家关闭后也不再提交。
  if (roomType === 'sorter' && view?.switches?.sorterBuild === false) return '站点已关闭垃圾分拣站建造';
  const required = shelterUpgradeUnlockLevel[roomType] ?? 0;
  if (Number.isFinite(level) && level < required) return `需要玩法等级 ${required}，当前 ${level}`;
  const tech = shelterUpgradeTech[roomType];
  const unlocked = Array.isArray(view?.env?.unlockedTechs) ? view.env.unlockedTechs : [];
  if (tech && !unlocked.includes(tech.key)) return `需要先在方舟大世界研发「${tech.name}」`;
  return '';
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

function shelterUpgradeAffordable(candidates, resources, reserveScrap = 0) {
  const scrap = (Number(resources?.scrap) || 0) - (Number(reserveScrap) || 0);
  const parts = Number(resources?.parts) || 0;
  return candidates.find(({ cost }) => scrap >= cost.scrap && parts >= cost.parts) ?? null;
}

// 与游戏按钮一致：挖第 depth+1 层需要 ceil(120 × (depth+1)^1.4) 废料。
function shelterDigCost(depth) {
  const value = Number(depth);
  if (!Number.isFinite(value) || value < 0) return null;
  return Math.ceil(120 * Math.pow(value + 1, 1.4));
}

// 开启“预留挖层废料”时，本层挖好后要花多少废料挖下一层：
// 已挖开（depth 层）要留 depth+1 层的费用；正在挖 floor 层时，留 floor+1 层的费用。
// 其他消耗废料的动作（房间升级、目标建造、造服装）不能把废料花到这笔预留以下。
function shelterDigReserve(reserveEnabled, diggingEnabled, depth, digging = null) {
  if (!reserveEnabled || !diggingEnabled) return 0;
  const floor = digging && digging.floor !== null && digging.floor !== undefined ? Number(digging.floor) : Number(depth);
  if (!Number.isFinite(floor)) return 0;
  return shelterDigCost(floor) || 0;
}
