// 游戏 v1.41.0 公开房间定义及规则。var 支持面板在同一页面重复注入。
var shelterRoomTypes = {
  "door": {
    "name": "大门",
    "stat": "str",
    "resource": null,
    "base": 0,
    "batch": 0,
    "cost": 400,
    "slots": 2,
    "unlockLevel": 1,
    "heat": 0,
    "assignable": false,
    "support": false
  },
  "elevator": {
    "name": "电梯",
    "stat": null,
    "resource": null,
    "base": 0,
    "batch": 0,
    "cost": 0,
    "slots": 0,
    "unlockLevel": 1,
    "heat": 0,
    "assignable": false,
    "support": false
  },
  "power": {
    "name": "发电站",
    "stat": "str",
    "resource": "power",
    "base": 12,
    "batch": 30,
    "cost": 100,
    "slots": 2,
    "unlockLevel": 1,
    "heat": 0,
    "assignable": true,
    "support": false
  },
  "diner": {
    "name": "餐厅",
    "stat": "agi",
    "resource": "food",
    "base": 8,
    "batch": 25,
    "cost": 100,
    "slots": 2,
    "unlockLevel": 1,
    "heat": 0,
    "assignable": true,
    "support": false
  },
  "water": {
    "name": "净水站",
    "stat": "per",
    "resource": "water",
    "base": 8,
    "batch": 25,
    "cost": 100,
    "slots": 2,
    "unlockLevel": 1,
    "heat": 0,
    "assignable": true,
    "support": false
  },
  "scrap": {
    "name": "废料回收站",
    "stat": "end",
    "resource": "scrap",
    "base": 8,
    "batch": 30,
    "cost": 80,
    "slots": 2,
    "unlockLevel": 1,
    "heat": 0,
    "assignable": true,
    "support": false
  },
  "quarters": {
    "name": "宿舍",
    "stat": "cha",
    "resource": null,
    "base": 0,
    "batch": 0,
    "cost": 120,
    "slots": 2,
    "unlockLevel": 1,
    "heat": 0,
    "assignable": false,
    "support": false
  },
  "storage": {
    "name": "仓库",
    "stat": "end",
    "resource": null,
    "base": 0,
    "batch": 0,
    "cost": 80,
    "slots": 0,
    "unlockLevel": 2,
    "heat": 0,
    "assignable": false,
    "support": false
  },
  "medbay": {
    "name": "医务室",
    "stat": "int",
    "resource": "stimpak",
    "base": 0.5,
    "batch": 2,
    "cost": 300,
    "slots": 2,
    "unlockLevel": 3,
    "heat": 0,
    "assignable": true,
    "support": false
  },
  "training": {
    "name": "训练室",
    "stat": null,
    "resource": null,
    "base": 0,
    "batch": 0,
    "cost": 400,
    "slots": 2,
    "unlockLevel": 4,
    "heat": 0,
    "assignable": true,
    "support": false
  },
  "sorter": {
    "name": "垃圾分拣站",
    "stat": "lck",
    "resource": null,
    "base": 8,
    "batch": 30,
    "cost": 450,
    "slots": 2,
    "unlockLevel": 5,
    "heat": 0,
    "assignable": true,
    "support": false
  },
  "workshop": {
    "name": "工坊",
    "stat": "int",
    "resource": "parts",
    "base": 0.6,
    "batch": 3,
    "cost": 500,
    "slots": 2,
    "unlockLevel": 5,
    "heat": 0,
    "assignable": true,
    "support": false
  },
  "armory": {
    "name": "武器工坊",
    "stat": "str",
    "resource": null,
    "base": 0,
    "batch": 0,
    "cost": 600,
    "slots": 2,
    "unlockLevel": 6,
    "heat": 0,
    "assignable": false,
    "support": false
  },
  "tailor": {
    "name": "服装工坊",
    "stat": "cha",
    "resource": null,
    "base": 0,
    "batch": 0,
    "cost": 600,
    "slots": 2,
    "unlockLevel": 6,
    "heat": 0,
    "assignable": false,
    "support": false
  },
  "radio": {
    "name": "电台",
    "stat": "cha",
    "resource": null,
    "base": 0,
    "batch": 0,
    "cost": 800,
    "slots": 2,
    "unlockLevel": 8,
    "heat": 0,
    "assignable": true,
    "support": false
  },
  "freight_hub": {
    "name": "跨界货运站",
    "stat": "cha",
    "resource": null,
    "base": 0,
    "batch": 0,
    "cost": 550,
    "slots": 2,
    "unlockLevel": 6,
    "heat": 0,
    "assignable": true,
    "support": true
  },
  "battery_bank": {
    "name": "蓄电阵列",
    "stat": "int",
    "resource": null,
    "base": 0,
    "batch": 0,
    "cost": 500,
    "slots": 0,
    "unlockLevel": 7,
    "heat": 0,
    "assignable": false,
    "support": false
  },
  "smelter": {
    "name": "精密冶炼炉",
    "stat": "str",
    "resource": "parts",
    "base": 1,
    "batch": 4,
    "cost": 700,
    "slots": 2,
    "unlockLevel": 8,
    "heat": 3,
    "assignable": true,
    "support": false
  },
  "cooling_tower": {
    "name": "地热冷却塔",
    "stat": "end",
    "resource": null,
    "base": 0,
    "batch": 0,
    "cost": 650,
    "slots": 2,
    "unlockLevel": 8,
    "heat": 0,
    "assignable": true,
    "support": true
  },
  "hydroponics": {
    "name": "水培温室",
    "stat": "per",
    "resource": "food",
    "base": 10,
    "batch": 30,
    "cost": 750,
    "slots": 2,
    "unlockLevel": 9,
    "heat": 0,
    "assignable": true,
    "support": false
  },
  "air_scrubber": {
    "name": "空气净化穹顶",
    "stat": "int",
    "resource": null,
    "base": 0,
    "batch": 0,
    "cost": 800,
    "slots": 2,
    "unlockLevel": 9,
    "heat": 0,
    "assignable": true,
    "support": true
  },
  "radar_station": {
    "name": "深空雷达站",
    "stat": "per",
    "resource": null,
    "base": 0,
    "batch": 0,
    "cost": 650,
    "slots": 2,
    "unlockLevel": 8,
    "heat": 0,
    "assignable": true,
    "support": true
  },
  "fusion_reactor": {
    "name": "核聚变堆",
    "stat": "int",
    "resource": "power",
    "base": 28,
    "batch": 60,
    "cost": 1100,
    "slots": 2,
    "unlockLevel": 10,
    "heat": 4,
    "assignable": true,
    "support": false
  },
  "munitions_plant": {
    "name": "弹药与军械厂",
    "stat": "str",
    "resource": null,
    "base": 0,
    "batch": 0,
    "cost": 950,
    "slots": 2,
    "unlockLevel": 10,
    "heat": 4,
    "assignable": true,
    "support": true
  },
  "mod_bench": {
    "name": "装备改装台",
    "stat": "int",
    "resource": null,
    "base": 0,
    "batch": 0,
    "cost": 900,
    "slots": 2,
    "unlockLevel": 10,
    "heat": 2,
    "assignable": true,
    "support": true
  },
  "drone_bay": {
    "name": "无人机港",
    "stat": "agi",
    "resource": null,
    "base": 0,
    "batch": 0,
    "cost": 1000,
    "slots": 2,
    "unlockLevel": 11,
    "heat": 0,
    "assignable": true,
    "support": true
  },
  "surface_turret": {
    "name": "地表哨塔",
    "stat": "str",
    "resource": null,
    "base": 0,
    "batch": 0,
    "cost": 950,
    "slots": 2,
    "unlockLevel": 10,
    "heat": 0,
    "assignable": true,
    "support": true
  },
  "awakening_pod": {
    "name": "基因觉醒舱",
    "stat": "int",
    "resource": null,
    "base": 0,
    "batch": 0,
    "cost": 1500,
    "slots": 2,
    "unlockLevel": 12,
    "heat": 3,
    "assignable": true,
    "support": true
  }
};

// 排队不等于正在升级：排队期间仍可生产、归岗，但不能重复升级或编辑布局。
function shelterRoomOperating(room, now) {
  return Boolean(room && room.builtAt <= now && room.upgradeAt === null &&
    !room.sleeping && !room.unpowered && !room.incident);
}
function shelterRoomsAdjacent(a, b) {
  return a.id !== b.id && a.floor === b.floor &&
    (a.col + a.width === b.col || b.col + b.width === a.col);
}
function shelterRoomPower(room, now) {
  if (room.builtAt > now || room.sleeping || ['door', 'elevator', 'power', 'battery_bank', 'fusion_reactor'].includes(room.type)) return 0;
  const definition = shelterRoomTypes[room.type];
  if (!definition) throw new Error('未知房间，无法计算耗电：' + room.type);
  return (definition.batch ? 1 : 0.5) * room.width * room.level;
}
function shelterClimate(view) {
  const world = view.env ?? {};
  const disaster = world.disaster;
  const phase = !disaster ? 'none' : view.serverTime < disaster.prepEndsAt ? 'prep' :
    view.serverTime < disaster.peakEndsAt ? 'peak' : 'end';
  return { phase, type: disaster?.type ?? null,
    power: phase === 'peak' && disaster.type === 'deep_freeze' ?
      (world.unlockedTechs?.includes('tech_grid_stabilizer') ? 1.35 : 1.6) : 1,
    water: phase === 'peak' && disaster.type === 'acid_rain' ? 1.8 : 1 };
}
// counts 只包含在家成人；外出居民仍占岗位，但不能激活辅助效果。
function shelterRoomEnvironment(view, counts) {
  const now = view.serverTime, rooms = view.state.rooms;
  const active = room => shelterRoomOperating(room, now) &&
    (shelterRoomTypes[room.type]?.slots === 0 || (counts.get(room.id) ?? 0) > 0);
  const heatOf = room => room.builtAt <= now && room.upgradeAt === null && !room.sleeping && !room.unpowered ?
    (shelterRoomTypes[room.type]?.heat ?? 0) * room.width * room.level : 0;
  const floors = new Map();
  for (const room of rooms) {
    if (!floors.has(room.floor)) floors.set(room.floor, { heat: 0, cooling: 8, coolingWidth: 0, hydroponics: false });
    const floor = floors.get(room.floor);
    floor.heat += heatOf(room);
    if (room.type === 'cooling_tower' && active(room)) {
      floor.cooling += 6 * room.width * room.level +
        (rooms.some(other => heatOf(other) > 0 && shelterRoomsAdjacent(room, other)) ? 4 * room.level : 0);
      floor.coolingWidth += room.width;
    }
    if (room.type === 'hydroponics' && active(room)) floor.hydroponics = true;
  }
  for (const floor of floors.values()) {
    floor.overload = Math.max(0, floor.heat - floor.cooling);
    floor.efficiencyFactor = floor.overload ? Math.max(0.55, 1 - floor.overload / floor.cooling * 0.35) : 1;
    floor.productionMultiplier = (1 + Math.min(0.24, floor.coolingWidth * 0.08)) * floor.efficiencyFactor;
  }
  const multipliers = new Map();
  for (const room of rooms) {
    const neighbors = rooms.filter(other => shelterRoomsAdjacent(room, other) && active(other));
    const synergy = room.type === 'smelter' && neighbors.some(other => ['power', 'fusion_reactor'].includes(other.type)) ? 1.2 :
      room.type === 'hydroponics' && neighbors.some(other => ['water', 'diner'].includes(other.type)) ? 1.15 : 1;
    multipliers.set(room.id, shelterRoomOperating(room, now) ?
      floors.get(room.floor).productionMultiplier * synergy * (room.damaged ? 0.7 : 1) : 0);
  }
  return { floors, multipliers, active,
    radioActive: rooms.some(room => room.type === 'radio' && active(room)),
    scrubberActive: rooms.some(room => room.type === 'air_scrubber' && active(room)) };
}
function shelterAdultCounts(view, assignments = []) {
  const positions = new Map(assignments.map(item => [item.residentId, item.roomId]));
  const result = new Map();
  for (const resident of view.state.residents) {
    if (resident.away !== null || resident.deadAt !== null || resident.adultAt > view.serverTime) continue;
    const id = positions.has(resident.id) ? positions.get(resident.id) : resident.roomId;
    if (id !== null) result.set(id, (result.get(id) ?? 0) + 1);
  }
  return result;
}
function shelterCraftModifiers(view, room) {
  const counts = shelterAdultCounts(view);
  const enabled = view.state.rooms.some(other => other.type === 'mod_bench' &&
    shelterRoomsAdjacent(room, other) && shelterRoomOperating(other, view.serverTime) && (counts.get(other.id) ?? 0) > 0);
  return { cost: enabled ? 0.85 : 1, time: enabled ? 0.9 : 1 };
}
function shelterRoomBuildUnlocked(view, type) {
  const definition = shelterRoomTypes[type];
  if (!definition || ['door', 'elevator'].includes(type)) return false;
  if (Number.isFinite(view.progress?.level) && view.progress.level < definition.unlockLevel) return false;
  const tech = { radar_station: 'tech_deep_radar', fusion_reactor: 'tech_fusion_core',
    munitions_plant: 'tech_munitions', mod_bench: 'tech_mod_bench', drone_bay: 'tech_drone_network',
    surface_turret: 'tech_surface_defense', awakening_pod: 'tech_awakening_lab' }[type];
  return !tech || view.env?.unlockedTechs?.includes(tech) === true;
}
// 首人值班的运营/防卫设施保底；与产线竞争时仍先补电粮水缺口。
function shelterSupportVacancy(view, assignments = []) {
  const counts = shelterAdultCounts(view, assignments);
  const rooms = view.state.rooms.filter(room => shelterRoomOperating(room, view.serverTime));
  const priorities = ['cooling_tower', 'air_scrubber', 'radio', 'drone_bay', 'surface_turret',
    'munitions_plant', 'awakening_pod', 'radar_station', 'mod_bench', 'freight_hub'];
  for (const type of priorities) {
    const group = rooms.filter(room => room.type === type);
    if (type !== 'cooling_tower' && group.some(room => (counts.get(room.id) ?? 0) > 0)) continue;
    const room = group.find(room => (counts.get(room.id) ?? 0) === 0 &&
      shelterRoomOccupancy(view, room.id, assignments) < room.width * 2 &&
      (type !== 'cooling_tower' || rooms.some(other => other.floor === room.floor &&
        (shelterRoomTypes[other.type]?.base > 0 || shelterRoomTypes[other.type]?.heat > 0))) &&
      (type !== 'mod_bench' || rooms.some(other => ['armory', 'tailor'].includes(other.type) && shelterRoomsAdjacent(room, other))));
    if (room) return room;
  }
  return null;
}

