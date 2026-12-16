// 布局改造规划：把整层 6 格废料回收站改成 3 格废料 + 3 格地热冷却塔。
// 冷却塔只搬不建：从别处闲置（塔和同层岗位都没人）的楼层搬塔过来，
// 整间比空位宽时先拆成单格再搬需要的格数；搬不满时右侧留空，不为凑塔消耗废料和施工位。
// 只做校验和规划，不直接发出游戏操作。
// 改造顺序：先把合并的 6 格拆成单格，调走右侧 3 格里的居民，再拆掉或移走右侧 3 格，
// 恢复左侧 3 格的自动合并（合并成一个 3 格废料房），最后把闲置冷却塔搬进右侧并安排值班。
var shelterLayoutScrapType = 'scrap';
var shelterLayoutTowerType = 'cooling_tower';

// 与游戏 C() 一致：房间等级产能系数。
function shelterLayoutLevelFactor(level) {
  return [0, 1, 1.5, 2.1][Number(level)] ?? 0;
}

// 与游戏 eh() 一致：废料存储上限 = (1500 + 1200×仓库格数×等级 + 600×Σ废料房格数×C(等级)) ×(1+5%×仓储传承)。
// excludeRoomIds 用于预览拆除后的上限。
function shelterLayoutScrapCapacity(state, now, options = {}) {
  const excluded = options.excludeRoomIds ?? new Set();
  const rooms = Array.isArray(state?.rooms) ? state.rooms.filter(room =>
    Number(room.builtAt) <= now && !excluded.has(room.id)) : [];
  const storage = rooms.filter(room => room.type === 'storage')
    .reduce((sum, room) => sum + Number(room.width) * Number(room.level), 0);
  const scrap = rooms.filter(room => room.type === shelterLayoutScrapType)
    .reduce((sum, room) => sum + Number(room.width) * shelterLayoutLevelFactor(room.level), 0);
  const perk = Number(state?.legacy?.perks?.storage) || 0;
  return Math.floor((1500 + 1200 * storage + 600 * Math.max(0, scrap)) * (1 + 0.05 * perk));
}

// 读取一层除电梯外的房间；通道必须从第 2 列连续排到右侧才符合游戏建造规则。
function shelterLayoutFloorInfo(view, floor) {
  const state = view?.state;
  const now = view?.serverTime;
  const depth = Math.floor(Number(state?.depth));
  if (!Number.isInteger(floor) || floor < 1 || floor > depth || !Number.isFinite(now)) return null;
  const all = Array.isArray(state?.rooms) ? state.rooms.filter(room => Number(room.floor) === Number(floor)) : [];
  if (!all.some(room => room.type === 'elevator' && Number(room.col) === 1)) return null;
  const rooms = all.filter(room => room.type !== 'elevator')
    .sort((left, right) => Number(left.col) - Number(right.col) || Number(left.id) - Number(right.id));
  let col = 2;
  let contiguous = true;
  for (const room of rooms) {
    if (Number(room.col) !== col) { contiguous = false; break; }
    col += Math.max(1, Math.floor(Number(room.width) || 1));
  }
  const other = rooms.filter(room => room.type !== shelterLayoutScrapType && room.type !== shelterLayoutTowerType);
  const scrapRooms = rooms.filter(room => room.type === shelterLayoutScrapType);
  const towerRooms = rooms.filter(room => room.type === shelterLayoutTowerType);
  // 施工、升级、升级排队、事件和制作都会让拆改结果不可预测，统一等待。
  // pendingXxxAt 是删除房间后残留的等待标记，拆出的新单格会带着它一小段时间，不算“正在施工”。
  const busy = rooms.filter(room => room.upgradeAt !== null || room.upgradeQueuedAt != null ||
    room.incident || room.craft || Number(room.builtAt) > now);
  const pending = rooms.some(room => room.pendingSplitAt != null || room.pendingDemolishAt != null);
  if (pending) busy.push({ floor });
  const scrapWidth = scrapRooms.reduce((sum, room) => sum + Math.max(1, Number(room.width) || 1), 0);
  const towerWidth = towerRooms.reduce((sum, room) => sum + Math.max(1, Number(room.width) || 1), 0);
  return { floor, rooms, contiguous, other, scrapRooms, towerRooms, busy, scrapWidth, towerWidth };
}

// 同层最后一间房间右侧的空位；只在连续、且整层都是废料/冷却塔时有效。
function shelterLayoutBuildSpot(view, floor, roomType) {
  const info = shelterLayoutFloorInfo(view, floor);
  if (!info || !info.contiguous || info.other.length || info.busy.length) return null;
  if (roomType !== shelterLayoutTowerType || info.scrapWidth !== 3) return null;
  let col = 2;
  for (const room of info.rooms) col += Math.max(1, Math.floor(Number(room.width) || 1));
  return col <= 7 ? col : null;
}

// 与游戏 el() 只认在家成人一致：冷却塔是否已有成人值班。
function shelterLayoutTowerStaffed(view, room) {
  const now = view?.serverTime;
  return (Array.isArray(view?.state?.residents) ? view.state.residents : []).some(resident =>
    resident.roomId === room.id && resident.deadAt === null && resident.away === null &&
    Number(resident.adultAt) <= now);
}

// 一层除电梯外的废料、冷却塔总格数。
function shelterLayoutFloorWidths(view, floor) {
  const rooms = (Array.isArray(view?.state?.rooms) ? view.state.rooms : [])
    .filter(room => Number(room.floor) === Number(floor) && room.type !== 'elevator');
  const width = type => rooms.filter(room => room.type === type)
    .reduce((sum, room) => sum + Math.max(1, Number(room.width) || 1), 0);
  return { scrap: width(shelterLayoutScrapType), tower: width(shelterLayoutTowerType) };
}

// 楼层上没有任何占岗的成年居民：冷却塔和同层其他岗位都空着，才算闲置。
// 外出居民仍保留岗位，按占用处理，避免搬走他们回岗后要用的冷却塔。
function shelterLayoutFloorIdle(view, floor) {
  const now = view?.serverTime;
  if (!Number.isFinite(now)) return false;
  const ids = new Set((Array.isArray(view?.state?.rooms) ? view.state.rooms : [])
    .filter(room => Number(room.floor) === Number(floor)).map(room => room.id));
  return !(Array.isArray(view?.state?.residents) ? view.state.residents : []).some(resident =>
    resident.deadAt === null && Number(resident.adultAt) <= now && ids.has(resident.roomId));
}

// 找别处能搬进目标层右侧的闲置冷却塔。
// 只认那层冷却塔没人、同层其他岗位也没人，且不是已经成型的 3 格废料 + 3 格冷却塔。
// need 是目标层还差的格数：优先整间搬放得下的塔；没有时把较宽的闲置塔拆成单格再搬。
// preview 为 true 时只检查来源楼层和可用总格数，不检查目标层空位
// （改造开始前目标层还占满 6 格，右侧空位是拆完之后才有的）。
// 返回 { action: 'move', picks } / { action: 'split', room } / { action: 'plan' } / null。
function shelterLayoutIdleTowerStep(view, floor, need, options = {}) {
  const now = view?.serverTime;
  const targetFloor = Number(floor);
  if (!Number.isFinite(now) || !Number.isInteger(need) || need <= 0) return null;
  const rooms = Array.isArray(view?.state?.rooms) ? view.state.rooms : [];
  // 与游戏 tr() 一致：移动涉及的两层都不能有施工、升级、事件或制作。
  const busy = room => Number(room.builtAt) > now || room.upgradeAt !== null ||
    room.upgradeQueuedAt != null || room.incident || room.craft;
  const candidates = [];
  for (const room of rooms) {
    if (room.type !== shelterLayoutTowerType) continue;
    const sourceFloor = Number(room.floor);
    const width = Math.max(1, Number(room.width) || 1);
    if (!Number.isInteger(sourceFloor) || sourceFloor === targetFloor) continue;
    if (rooms.some(item => Number(item.floor) === sourceFloor && busy(item))) continue;
    if (!shelterLayoutFloorIdle(view, sourceFloor)) continue;
    const widths = shelterLayoutFloorWidths(view, sourceFloor);
    if (widths.scrap === 3 && widths.tower === 3) continue;
    if (options.preview) {
      candidates.push({ room, width, col: null });
      continue;
    }
    const col = shelterLayoutMoveTarget(view, sourceFloor, targetFloor, Number(room.col));
    // 整间放不下时可以拆成单格再搬；只有连单格都放不下（目标层没有空位）才跳过。
    if (col === null && width <= need) continue;
    candidates.push({ room, width, col });
  }
  if (options.preview) {
    // 塔可以拆成单格，任意一间闲置塔都能提供最多自身宽度的格数。
    return candidates.reduce((sum, item) => sum + item.width, 0) >= need ? { action: 'plan' } : null;
  }
  // 先整间搬宽度不超过剩余格数、目标层也放得下的塔；宽度大的优先。
  const whole = candidates.filter(item => item.width <= need && item.col !== null)
    .sort((left, right) => right.width - left.width ||
      Math.abs(Number(left.room.floor) - targetFloor) - Math.abs(Number(right.room.floor) - targetFloor) ||
      Number(left.room.id) - Number(right.room.id));
  if (whole.length) return { action: 'move', picks: [whole[0]] };
  // 没有整间放得下的：拆宽度最接近 need 的闲置塔，下一轮就能按单格搬。
  const split = candidates.filter(item => item.width > need)
    .sort((left, right) => left.width - right.width ||
      Math.abs(Number(left.room.floor) - targetFloor) - Math.abs(Number(right.room.floor) - targetFloor) ||
      Number(left.room.id) - Number(right.room.id));
  if (split.length) return { action: 'split', room: split[0].room };
  return null;
}

// 已建冷却塔的总格数；建造费用随同类总格数上涨。
function shelterLayoutTowerWidth(view) {
  return (Array.isArray(view?.state?.rooms) ? view.state.rooms : []).filter(room => room?.type === shelterLayoutTowerType)
    .reduce((sum, room) => sum + (Number(room.width) || 0), 0);
}

// 与游戏建造面板一致：基础造价 ×(1 + 0.2 × 该建筑当前总格数)，连续建 count 格的合计。
function shelterLayoutTowerCost(view, count = 1) {
  const base = typeof shelterUpgradeBaseCost === 'object' && shelterUpgradeBaseCost
    ? shelterUpgradeBaseCost[shelterLayoutTowerType] : null;
  if (!Number.isFinite(base)) return null;
  const width = shelterLayoutTowerWidth(view);
  let total = 0;
  for (let index = 0; index < count; index++) total += Math.ceil(base * (1 + 0.2 * (width + index)));
  return total;
}

// 一层已建好房间（不含电梯）按列排列；宽度大于 1 的房间覆盖多列。走廊从第 2 列起连续。
function shelterLayoutFloorRooms(view, floor) {
  const rooms = Array.isArray(view?.state?.rooms) ? view.state.rooms
    .filter(room => Number(room.floor) === Number(floor)) : [];
  const columns = new Map();
  for (const room of rooms) {
    if (room.type === 'elevator') continue;
    const width = Math.max(1, Number(room.width) || 1);
    for (let index = 0; index < width; index++) columns.set(Number(room.col) + index, room);
  }
  return columns;
}

// 一层已建好的房间类型（不含电梯）。
function shelterLayoutFloorRoomTypes(view, floor) {
  return (Array.isArray(view?.state?.rooms) ? view.state.rooms : [])
    .filter(room => Number(room.floor) === floor && room.type !== 'elevator' && Number(room.builtAt) <= view.serverTime)
    .map(room => room.type);
}

// 把整间房间移到另一层末尾（游戏 move_room，beforeRoomId 为空表示放到该层末尾）。
// 废料必须先拆成单格再移动；冷却塔等整间房间可以直接搬。
// 目标层已挖开（有电梯）且放得下（不超过 6 格），两层都不能在施工、升级、制作或处理事件。
// 目标层可以是空层：游戏只按目标层已用格数校验，不要求已有房间接通通道。
// 返回移入的列号；不能移动时返回 null。
function shelterLayoutMoveTarget(view, floor, targetFloor, col) {
  const now = view?.serverTime;
  const depth = Math.floor(Number(view?.state?.depth));
  if (!Number.isInteger(targetFloor) || targetFloor < 1 || targetFloor > depth || targetFloor === floor) return null;
  const rooms = view?.state?.rooms ?? [];
  if (!rooms.some(room => Number(room.floor) === targetFloor && room.type === 'elevator')) return null;
  // 目标层已占用的列（空层为空 Map，移到第 2 列）。
  const columns = shelterLayoutFloorRooms(view, targetFloor);
  // 移动的是整间房间，不是单列：源房间宽度决定占用目标层几格。
  const sourceRoom = rooms.find(room => Number(room.floor) === floor &&
    Number(room.col) <= col && col < Number(room.col) + Number(room.width));
  if (!sourceRoom) return null;
  if (sourceRoom.type !== shelterLayoutTowerType && sourceRoom.separate !== true) return null;
  // 与游戏 tr() 一致：源层和目标层的所有房间都必须建好，且不能有施工、升级、事件或制作。
  const busy = room => Number(room.builtAt) > now || room.upgradeAt !== null ||
    room.upgradeQueuedAt != null || room.incident || room.craft;
  if (rooms.some(room => (Number(room.floor) === Number(floor) || Number(room.floor) === Number(targetFloor)) && busy(room))) return null;
  // 与游戏移动面板一致：目标层已有房间宽度加搬来的宽度不能超过 6 格。
  const used = rooms.filter(room => Number(room.floor) === Number(targetFloor) && room.type !== 'elevator' && room.id !== sourceRoom.id)
    .reduce((sum, room) => sum + Math.max(1, Number(room.width) || 1), 0);
  if (used + Math.max(1, Number(sourceRoom.width) || 1) > 6) return null;
  return columns.size + 2;
}

// 判断一层下一步该做什么。返回 action：
// split 拆成单格；clear 调走右侧居民；demolish 拆最右边一格（清理有居民或不能移动的格子）；
// move 把最右侧废料单格移到别的楼层（不拆废料建筑）；merge 恢复自动合并（游戏 auto_merge），
// 让分离的废料单格并回整间；move-tower 从别处搬闲置冷却塔进来；split-tower 把过宽的闲置塔拆成单格；
// staff 安排值班；
// done 已完成（partial 表示闲置塔不够、右侧留空）；wait 暂时等待；
// abort 楼层已不符合改造形态。
function shelterLayoutPlan(view, floor) {
  const info = shelterLayoutFloorInfo(view, floor);
  if (!info) return { action: 'abort', reason: '楼层不存在或没有电梯' };
  if (!info.contiguous) return { action: 'abort', reason: '楼层通道不连续' };
  if (info.other.length) return { action: 'abort', reason: '楼层出现了废料回收站、冷却塔以外的房间' };
  if (info.busy.length) return { action: 'wait', reason: '房间正在施工、升级、制作或处理事件' };
  const { scrapRooms, towerRooms, scrapWidth, towerWidth } = info;
  // 从最右边一格开始，移走超过 3 格的废料格；冷却塔补在右侧空位。
  if (!towerWidth && scrapWidth > 3) {
    const rightmost = scrapRooms.reduce((left, right) => Number(right.col) > Number(left.col) ? right : left);
    // 右侧那格有人：先全调走，免得反复“移一格、移不动、再调人”。
    // 可去的是右侧以外的同层废料格；没有可用格位时先到门外。
    const occupants = (Array.isArray(view.state.residents) ? view.state.residents : [])
      .filter(resident => resident.deadAt === null && resident.roomId === rightmost.id);
    const spareRooms = scrapRooms.filter(room => room.id !== rightmost.id && Number(room.col) < 5);
    // 从右侧到左侧依次尝试移到别的楼层；同一层优先，其次按楼层从下到上。
    // 优先移到也有废料回收站、只放得下一格的楼层，方便以后并成一间；
    // 其次任意已挖开、放得下的楼层；都没有时才退回拆掉（会退还一半投入并降低废料上限）。
    const targets = [];
    for (let targetFloor = 1; targetFloor <= Math.floor(Number(view.state.depth)); targetFloor++) {
      if (targetFloor !== floor) targets.push(targetFloor);
    }
    targets.sort((left, right) => Math.abs(left - floor) - Math.abs(right - floor) || left - right);
    const moves = targets.map(targetFloor => ({ floor: targetFloor, col: shelterLayoutMoveTarget(view, floor, targetFloor, Number(rightmost.col)) }))
      .filter(item => item.col !== null)
      .map(item => ({ ...item, scrap: shelterLayoutFloorRoomTypes(view, item.floor).includes(shelterLayoutScrapType) }));
    const move = moves.find(item => item.scrap) ?? moves[0];
    // 最右侧是合并房：先拆成单格，拆开后再走上面的“移最右侧单格”。
    if (Number(rightmost.width) > 1) return { action: 'split', room: rightmost, moves };
    if (occupants.length) return { action: 'clear', residents: occupants, rooms: spareRooms, moves };
    // 还有别的楼层能放：直接移走，不拆掉原来的废料房，拆房会损失一半投入并降低废料上限。
    if (move) return { action: 'move', room: rightmost, floor: move.floor, col: move.col };
    // 没有可移动的楼层时，整层保留 3 格废料的上限约束：继续拆除会让上限下降，
    // 库存超过拆除后的上限时先等待消耗，避免溢出浪费。
    const cap = shelterLayoutScrapCapacity(view.state, view.serverTime, { excludeRoomIds: new Set([rightmost.id]) });
    if ((Number(view.state?.resources?.scrap) || 0) > cap) return { action: 'full', cap, reason: '废料已超过拆除后的存储上限' };
    return { action: 'demolish', room: rightmost, moves };
  }
  // 只剩 3 格废料时，先把分离的单格恢复自动合并、并回一间 3 格废料房，
  // 再把别处闲置的冷却塔搬进右侧空位；只搬不建，整间塔比空位宽时先拆成单格。
  if (scrapWidth === 3 && towerWidth < 3) {
    if (scrapRooms.length > 1) {
      const separate = scrapRooms.find(room => room.separate === true);
      if (separate) return { action: 'merge', room: separate };
      // 未关闭自动合并的单格会在游戏读取时自动并回整间；等下一次视图。
      return { action: 'wait', reason: '等待废料格自动合并成整间' };
    }
    const step = shelterLayoutIdleTowerStep(view, floor, 3 - towerWidth);
    if (step?.action === 'move') {
      return { action: 'move-tower', room: step.picks[0].room, floor, col: step.picks[0].col,
        sourceFloor: Number(step.picks[0].room.floor), moves: step.picks };
    }
    if (step?.action === 'split') {
      return { action: 'split-tower', room: step.room, sourceFloor: Number(step.room.floor) };
    }
    // 没有足够的闲置冷却塔：右侧留空，不新建，避免为凑塔消耗废料和施工位。
    return { action: 'done', partial: true, towerWidth, towerRooms, scrapRooms };
  }
  // 3 格废料 + 3 格冷却塔：每间冷却塔都要有人值班，格数加成才会全部生效。
  if (scrapWidth === 3 && towerWidth === 3) {
    const unstaffed = towerRooms.filter(room => !shelterLayoutTowerStaffed(view, room));
    if (!unstaffed.length) return { action: 'done', partial: false, towerWidth, towerRooms, scrapRooms };
    return { action: 'staff', towerRooms: unstaffed, scrapRooms };
  }
  return { action: 'abort', reason: '不是 6 格废料回收站的楼层布局' };
}

// 开始改造前的预检；返回空字符串表示可以开始。
// 改造只搬不建，别处凑不齐需要的闲置冷却塔时不动这一层。
function shelterLayoutStartReason(view, floor) {
  const plan = shelterLayoutPlan(view, floor);
  // 右侧居民调走（clear）、拆成单格（split）、拆除右侧单格（demolish）都是改造起点的合法动作。
  if (!['split', 'clear', 'demolish'].includes(plan.action)) return '';
  const info = shelterLayoutFloorInfo(view, floor);
  const need = 3 - (Number(info?.towerWidth) || 0);
  if (!shelterLayoutIdleTowerStep(view, floor, need, { preview: true })) {
    return `别处没有能搬来的闲置冷却塔（右侧还差 ${need} 格，要求那层塔和岗位都没人）`;
  }
  return '';
}
