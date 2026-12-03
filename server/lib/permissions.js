// 权限体系。
//
// 角色（users.role / wall_members.wall_role）在这里降级为「名号」：它本身不再是
// 鉴权依据，只用来带出一组默认权限。实际判定一律走 can()。
//
// 设计要点：
//   1. 数据库里只存「覆盖项」(user_permissions)，角色的默认集留在本文件。
//      这样调整某个名号的默认权限对所有持有者立即生效，表也不随用户数膨胀。
//   2. 覆盖分 grant / deny 两种，越具体的作用域优先（墙级 > 全局 > 角色默认）。
//   3. 默认集刻意与重构前的行为逐条对齐，见下方每组的注释。
//      重构后所有人能做的事应当和以前完全一致，只是判定路径变了。

// ===== 权限目录 =====
// scope: 'global' 只能在全局授予；'wall' 可全局授予（对所有墙生效）也可限定某墙。
const PERMISSIONS = {
  // ---- 全局 ----
  'global.moderate':          { label: '全局审核',        scope: 'global', group: '全局' },
  'global.user.manage':       { label: '全局用户管理',    scope: 'global', group: '全局' },
  'global.user.role':         { label: '设置全局角色',    scope: 'global', group: '全局' },
  'global.user.ban':          { label: '全局封禁',        scope: 'global', group: '全局' },
  'global.user.delete':       { label: '删除账号',        scope: 'global', group: '全局' },
  'global.report.handle':     { label: '用户举报处理',    scope: 'global', group: '全局' },
  'global.safety.handle':     { label: '安全举报处理',    scope: 'global', group: '全局' },
  'global.wall.approve':      { label: '建墙申请审批',    scope: 'global', group: '全局' },
  'global.wall.manage':       { label: '校园墙管理',      scope: 'global', group: '全局' },
  'global.bug.handle':        { label: 'Bug 反馈处理',    scope: 'global', group: '全局' },
  'global.announcement':      { label: '发布全局公告',    scope: 'global', group: '全局' },
  'global.permission.manage': { label: '分配他人权限',    scope: 'global', group: '全局' },
  'global.dashboard':         { label: '运行看板',        scope: 'global', group: '全局' },
  'global.db.manage':         { label: '数据库管理（备份/删库/白名单）', scope: 'global', group: '全局' },
  // 以下能力先进入权限目录，默认不授予任何角色；接入业务路由后再启用。
  'global.message.manage':    { label: '消息管理',        scope: 'global', group: '消息' },
  'global.data.export':       { label: '数据导出',        scope: 'global', group: '数据' },
  'global.theme.manage':      { label: '主题管理',        scope: 'global', group: '外观' },

  // ---- 墙级 ----
  'wall.edit':           { label: '编辑墙资料',      scope: 'wall', group: '校园墙' },
  'wall.stats.view':     { label: '查看本墙概况',    scope: 'wall', group: '校园墙' },
  'wall.member.view':    { label: '查看成员名单',    scope: 'wall', group: '成员' },
  'wall.member.approve': { label: '审批进墙申请',    scope: 'wall', group: '成员' },
  'wall.member.remove':  { label: '移除成员',        scope: 'wall', group: '成员' },
  'wall.member.ban':     { label: '墙内封禁',        scope: 'wall', group: '成员' },
  'wall.member.role':    { label: '分配墙内角色',    scope: 'wall', group: '成员' },
  'wall.transfer':       { label: '转让墙主',        scope: 'wall', group: '成员' },
  'wall.ban_log.view':   { label: '查看封禁日志',    scope: 'wall', group: '成员' },
  'wall.post.delete':    { label: '删除帖子/评论',   scope: 'wall', group: '内容' },
  'wall.post.publish':   { label: '发布内容',        scope: 'wall', group: '内容' },
  'wall.post.report':    { label: '处理帖子举报',    scope: 'wall', group: '内容' },
  'wall.safety.report':  { label: '处理安全举报',    scope: 'wall', group: '内容' },
  'wall.announcement':   { label: '本墙公告管理',    scope: 'wall', group: '内容' },
  'wall.category':       { label: '分类管理',        scope: 'wall', group: '内容' },
  'wall.tree_hole':      { label: '树洞响应',        scope: 'wall', group: '内容' },
};

// 目录元数据与鉴权键分开维护，避免描述、风险等级被误当成授权条件。
// enforcement='enforced' 表示已有服务端路由守卫；reserved 表示仅进入目录，
// 尚未接入业务守卫，因而默认不会授予任何角色。
const PERMISSION_METADATA = Object.freeze({
  'global.moderate':          { description: '访问并处理跨墙审核数据。', risk: 'high', dangerous: true, enforcement: 'enforced' },
  'global.user.manage':       { description: '查看并管理全局用户账号。', risk: 'high', dangerous: true, enforcement: 'enforced' },
  'global.user.role':         { description: '设置用户的全局角色。', risk: 'critical', dangerous: true, enforcement: 'enforced' },
  'global.user.ban':          { description: '封禁或解封全局用户账号。', risk: 'high', dangerous: true, enforcement: 'enforced' },
  'global.user.delete':       { description: '永久删除用户账号及其数据。', risk: 'critical', dangerous: true, enforcement: 'enforced' },
  'global.report.handle':     { description: '处理用户举报并作出审核决定。', risk: 'high', dangerous: true, enforcement: 'enforced' },
  'global.safety.handle':     { description: '处理安全举报及相关处置。', risk: 'high', dangerous: true, enforcement: 'enforced' },
  'global.wall.approve':      { description: '审批校园墙创建申请。', risk: 'medium', dangerous: true, enforcement: 'enforced' },
  'global.wall.manage':       { description: '管理校园墙状态和全局墙设置。', risk: 'high', dangerous: true, enforcement: 'enforced' },
  'global.bug.handle':        { description: '查看并处理 Bug 反馈。', risk: 'medium', dangerous: false, enforcement: 'enforced' },
  'global.announcement':      { description: '发布、编辑或删除全局公告。', risk: 'medium', dangerous: true, enforcement: 'enforced' },
  'global.permission.manage': { description: '为其他用户分配或撤销权限覆盖。', risk: 'critical', dangerous: true, enforcement: 'enforced' },
  'global.dashboard':         { description: '访问全局运行看板和运营概览。', risk: 'medium', dangerous: false, enforcement: 'enforced' },
  'global.db.manage':         { description: '执行数据库备份、删除和白名单管理。', risk: 'critical', dangerous: true, enforcement: 'enforced' },
  'global.message.manage':    { description: '管理跨用户消息及消息处置能力。', risk: 'high', dangerous: true, enforcement: 'reserved' },
  'global.data.export':       { description: '导出受保护的运营或用户数据。', risk: 'high', dangerous: true, enforcement: 'reserved' },
  'global.theme.manage':      { description: '管理全局主题和外观配置。', risk: 'medium', dangerous: false, enforcement: 'reserved' },
  'wall.edit':                { description: '编辑指定校园墙的资料和可见性。', risk: 'medium', dangerous: true, enforcement: 'enforced' },
  'wall.stats.view':          { description: '查看指定校园墙的统计概况。', risk: 'low', dangerous: false, enforcement: 'enforced' },
  'wall.member.view':         { description: '查看指定校园墙的成员名单。', risk: 'low', dangerous: false, enforcement: 'enforced' },
  'wall.member.approve':      { description: '审批加入指定校园墙的申请。', risk: 'medium', dangerous: true, enforcement: 'enforced' },
  'wall.member.remove':       { description: '从指定校园墙移除成员。', risk: 'high', dangerous: true, enforcement: 'enforced' },
  'wall.member.ban':          { description: '封禁或解封指定校园墙成员。', risk: 'high', dangerous: true, enforcement: 'enforced' },
  'wall.member.role':         { description: '分配指定校园墙的成员角色。', risk: 'critical', dangerous: true, enforcement: 'enforced' },
  'wall.transfer':            { description: '转让指定校园墙的所有权。', risk: 'critical', dangerous: true, enforcement: 'enforced' },
  'wall.ban_log.view':        { description: '查看指定校园墙的封禁日志。', risk: 'medium', dangerous: false, enforcement: 'enforced' },
  'wall.post.delete':         { description: '删除指定校园墙的帖子或评论。', risk: 'high', dangerous: true, enforcement: 'enforced' },
  'wall.post.publish':        { description: '在指定校园墙发布帖子或评论。', risk: 'medium', dangerous: false, enforcement: 'reserved' },
  'wall.post.report':         { description: '处理指定校园墙的帖子举报。', risk: 'medium', dangerous: true, enforcement: 'enforced' },
  'wall.safety.report':       { description: '处理指定校园墙的安全举报。', risk: 'high', dangerous: true, enforcement: 'enforced' },
  'wall.announcement':        { description: '管理指定校园墙的公告。', risk: 'medium', dangerous: true, enforcement: 'enforced' },
  'wall.category':            { description: '管理指定校园墙的内容分类。', risk: 'medium', dangerous: true, enforcement: 'enforced' },
  'wall.tree_hole':           { description: '响应指定校园墙的树洞消息。', risk: 'high', dangerous: true, enforcement: 'enforced' },
});

for (const [perm, metadata] of Object.entries(PERMISSION_METADATA)) {
  if (PERMISSIONS[perm]) Object.assign(PERMISSIONS[perm], metadata);
}

// 目录中的预留能力可供前端展示和后续路由接入，但不能因为新增目录项而
// 悄悄改变任何角色的既有能力。它们只能通过显式覆盖项进入 effective 集合。
const RESERVED_PERMS = Object.freeze([
  'wall.post.publish',
  'global.message.manage',
  'global.data.export',
  'global.theme.manage',
]);
const ALL_PERMS = Object.keys(PERMISSIONS);
const WALL_PERMS = ALL_PERMS.filter(p => PERMISSIONS[p].scope === 'wall');
const DEFAULT_WALL_PERMS = WALL_PERMS.filter(p => !RESERVED_PERMS.includes(p));

// 超级管理员的默认集：全部权限，**但不含 wall.tree_hole**。
// 树洞是「被指派的志愿者」身份而不是管理权限 —— 重构前判据是 wall_members.wall_role，
// 超管不在墙里就不是志愿者。匿名倾诉的可见范围不该因为这次重构被放大。
// 超管若确实要做志愿者，加入该墙拿 tree_hole 名号，或单独授予即可。
const SUPER_ADMIN_PERMS = ALL_PERMS.filter(p => p !== 'wall.tree_hole' && !RESERVED_PERMS.includes(p));

// 不可被 deny 的权限。只保留「把权限改回来」所必需的两条：
// 否则给唯一的超级管理员 deny 掉分配权限的能力，系统就再也没人能恢复了。
// 其余权限（含超管的）都允许被剥夺 —— 那是可逆的管理动作。
const UNDENIABLE = ['global.permission.manage', 'global.user.role'];

// 重构前 wallModRequired（= canModerateWall）覆盖的墙级操作。
// 全局管理员当时靠 isGlobalAdmin 直接命中这一组，所以它同时是全局 admin 的默认墙级权限。
const WALL_MOD_PERMS = [
  'wall.stats.view', 'wall.member.view', 'wall.member.approve', 'wall.member.ban',
  'wall.ban_log.view', 'wall.post.delete', 'wall.post.report',
  'wall.announcement', 'wall.category',
];

// ===== 名号 → 默认权限 =====

const GLOBAL_ROLE_PERMS = {
  super_admin: SUPER_ADMIN_PERMS,

  // 全局管理员。严格对齐重构前 isGlobalAdmin 能做到的事：
  //   - adminRequired 守卫的全部全局后台功能
  //   - canModerateWall 放行的墙级操作（WALL_MOD_PERMS）
  // 刻意**不含**：
  //   - wall.member.remove / wall.member.role / wall.transfer
  //     （原 wallOwnerRequired 只放行 super_admin 与本墙 owner，全局管理员进不去）
  //   - wall.safety.report（reports.js 里判的是 super_admin 或本墙 owner/admin，同样不含全局管理员）
  //   - wall.tree_hole（树洞按 wall_members.wall_role 判定，全局管理员不是成员就没有）
  //   - wall.edit（新增能力，按需求只给墙主与超管）
  //   - global.wall.approve / global.wall.manage / global.user.role / global.user.delete
  //     / global.permission.manage（原 superAdminRequired）
  admin: [
    'global.moderate', 'global.user.manage', 'global.user.ban',
    'global.report.handle', 'global.bug.handle', 'global.dashboard',
    ...WALL_MOD_PERMS,
  ],

  user: [],
};

const WALL_ROLE_PERMS = {
  // 墙主：本墙既有墙级权限。目录中的预留能力不改变历史默认集。
  owner: DEFAULT_WALL_PERMS,

  // 墙管理员：原 wallModRequired 的那一组，外加安全举报
  //（reports.js 判的是本墙 owner/admin，所以墙管理员有）。
  // 不含 transfer / member.remove / member.role / wall.edit —— 那些原本是 wallOwnerRequired。
  admin: [...WALL_MOD_PERMS, 'wall.safety.report', 'wall.tree_hole'],

  tree_hole: ['wall.tree_hole'],
  member: [],
};

// ===== 解析 =====

// 纯函数：给定名号与覆盖项，算出某个作用域下的有效权限集合。
//
// overrides 形如 [{ wall_id, perm, effect }]，effect 为 'grant' | 'deny'。
// wallId 传 0 表示只问全局权限。
//
// 优先级（越具体越先）：
//   1. 墙级覆盖（wall_id === wallId，仅当 wallId > 0）
//   2. 全局覆盖（wall_id === 0）
//   3. 墙内名号默认集（仅当 wallId > 0）
//   4. 全局名号默认集
function effectivePerms({ globalRole, wallRole, overrides = [], wallId = 0 }) {
  const base = new Set(Object.prototype.hasOwnProperty.call(GLOBAL_ROLE_PERMS, globalRole) ? GLOBAL_ROLE_PERMS[globalRole] : []);
  if (wallId > 0) {
    (Object.prototype.hasOwnProperty.call(WALL_ROLE_PERMS, wallRole) ? WALL_ROLE_PERMS[wallRole] : []).forEach(p => base.add(p));
  }

  const apply = (scopeId) => {
    for (const o of overrides) {
      if (o.wall_id !== scopeId || !isKnownPerm(o.perm) || (scopeId > 0 && !isWallPerm(o.perm))) continue;
      // 全局作用域下不处理墙级权限的授予结果之外的事：wall.* 在 wall_id=0 授予时
      // 表示「对所有墙生效」，这里照常并入即可。
      if (o.effect === 'grant') base.add(o.perm);
      else if (o.effect === 'deny') base.delete(o.perm);
    }
  };

  // 先全局后墙级：墙级覆盖后写，于是更具体的一层胜出
  apply(0);
  if (wallId > 0) apply(wallId);

  // 恢复通道不可被剥夺，最后无条件补回。这条是硬性不变量，不要改成「约定」。
  if (globalRole === 'super_admin') UNDENIABLE.forEach(p => base.add(p));

  return base;
}

// 读取某人的全部覆盖项（一次请求查一次，挂到 req 上复用）
function loadOverrides(db, userId) {
  // 查询失败必须拒绝访问；回退到角色默认权限会恢复已被 deny 的管理能力。
  return db.prepare(
    'SELECT wall_id, perm, effect FROM user_permissions WHERE user_id = ?'
  ).all(userId);
}

const isWallPerm = (perm) => PERMISSIONS[perm]?.scope === 'wall';
const isKnownPerm = (perm) => Object.prototype.hasOwnProperty.call(PERMISSIONS, perm);

// 判断**任意**用户是否拥有某权限（不是当前请求者）。
// 用于「谁是这个墙的树洞志愿者」这类要按权限筛人的场景 —— 光查 wall_role 会漏掉
// 通过覆盖项单独授予的人，也不会剔除被 deny 掉的人。
//
// 每次调用要查 2~3 条，只适合在小集合上循环（一个墙的成员量级）。
// 如果将来要在大列表上按权限过滤，应改成批量取 overrides 后在内存里算。
function userCan(db, userId, perm, wallId = 0) {
  if (!isKnownPerm(perm)) return false;
  const u = db.prepare('SELECT role, status FROM users WHERE id=?').get(userId);
  if (!u || u.status !== 'active') return false;
  let wallRole = null;
  if (wallId > 0) {
    const m = db.prepare(
      "SELECT wall_role FROM wall_members WHERE wall_id=? AND user_id=? AND status='active'"
    ).get(wallId, userId);
    wallRole = m ? m.wall_role : null;
  }
  return effectivePerms({
    globalRole: u.role, wallRole, overrides: loadOverrides(db, userId), wallId,
  }).has(perm);
}

const PERMISSION_CATALOG_VERSION = 2;

function uniqueKnownPerms(perms) {
  return [...new Set(Array.isArray(perms) ? perms : [])].filter(isKnownPerm);
}

// 汇总有效权限时只统计已知目录项，避免数据库中的历史脏数据影响响应元数据。
function summarizePermissions(perms) {
  const keys = uniqueKnownPerms(perms);
  const summary = {
    total: keys.length,
    dangerous: 0,
    scopes: { global: 0, wall: 0 },
    groups: {},
    risks: { low: 0, medium: 0, high: 0, critical: 0 },
    enforcement: { enforced: 0, reserved: 0 },
  };
  for (const perm of keys) {
    const metadata = PERMISSIONS[perm];
    summary.scopes[metadata.scope] = (summary.scopes[metadata.scope] || 0) + 1;
    summary.groups[metadata.group] = (summary.groups[metadata.group] || 0) + 1;
    summary.risks[metadata.risk] = (summary.risks[metadata.risk] || 0) + 1;
    summary.enforcement[metadata.enforcement] = (summary.enforcement[metadata.enforcement] || 0) + 1;
    if (metadata.dangerous) summary.dangerous += 1;
  }
  return summary;
}

// 目录级分组明细供管理界面展示；权限数组仍保持原有格式，另加字段不破坏旧客户端。
function permissionGroupStats(perms = ALL_PERMS) {
  const groups = {};
  for (const perm of uniqueKnownPerms(perms)) {
    const metadata = PERMISSIONS[perm];
    const group = groups[metadata.group] || (groups[metadata.group] = {
      total: 0, dangerous: 0, permissions: [],
      scopes: { global: 0, wall: 0 },
      risks: { low: 0, medium: 0, high: 0, critical: 0 },
      enforcement: { enforced: 0, reserved: 0 },
    });
    group.total += 1;
    group.permissions.push(perm);
    group.scopes[metadata.scope] = (group.scopes[metadata.scope] || 0) + 1;
    group.risks[metadata.risk] = (group.risks[metadata.risk] || 0) + 1;
    group.enforcement[metadata.enforcement] = (group.enforcement[metadata.enforcement] || 0) + 1;
    if (metadata.dangerous) group.dangerous += 1;
  }
  return groups;
}

module.exports = {
  PERMISSIONS, ALL_PERMS, WALL_PERMS, RESERVED_PERMS,
  GLOBAL_ROLE_PERMS, WALL_ROLE_PERMS,
  PERMISSION_CATALOG_VERSION, summarizePermissions, permissionGroupStats,
  effectivePerms, loadOverrides, isWallPerm, isKnownPerm, userCan,
};
