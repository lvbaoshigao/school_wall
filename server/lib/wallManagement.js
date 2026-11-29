'use strict';

const { settleWallBan } = require('../middleware/auth');
const { canIssueWallInvitation } = require('./wallInvitations');

const WALL_VISIBILITIES = ['public', 'searchable', 'invite_only', 'hidden'];
const INVITE_PERMISSIONS = ['owner', 'all_members', 'managers'];

function wallMembership(req, wallId) {
  return req.db.prepare('SELECT wall_role, status, wall_ban_until, wall_ban_reason FROM wall_members WHERE wall_id=? AND user_id=?')
    .get(wallId, req.user.id);
}

function canManageWallSettings(req, wall, membership) {
  if (req.can('wall.edit', wall.id)) return true;
  // Wall admins gain settings access without bypassing explicit permission denials.
  if (membership?.status !== 'active' || membership.wall_role !== 'admin') return false;
  const override = req.db.prepare("SELECT effect FROM user_permissions WHERE user_id=? AND perm='wall.edit' AND wall_id IN (0,?) ORDER BY wall_id DESC LIMIT 1")
    .get(req.user.id, wall.id);
  return override?.effect !== 'deny';
}

function wallPermissions(req, wall, membership = wallMembership(req, wall.id)) {
  const activeMember = membership?.status === 'active';
  const isOwner = activeMember && wall.owner_id === req.user.id;
  const designated = activeMember && !!req.db.prepare('SELECT user_id FROM wall_invite_managers WHERE wall_id=? AND user_id=?')
    .get(wall.id, req.user.id);
  const canManageSettings = canManageWallSettings(req, wall, membership);
  const canManagePolicy = isOwner || designated;
  return {
    is_owner: !!isOwner,
    can_manage_settings: canManageSettings,
    can_manage_wall: canManageSettings || canManagePolicy || req.can('wall.stats.view', wall.id),
    can_manage_invite_policy: !!canManagePolicy,
    can_generate_invites: canIssueWallInvitation(req.db, wall, req.user.id),
  };
}

function inviteStatistics(db, wallId, creatorId) {
  const where = 'i.wall_id=?' + (creatorId === undefined ? '' : ' AND i.creator_id=?');
  const scope = creatorId === undefined ? [wallId] : [wallId, creatorId];
  const totals = db.prepare(
    'SELECT COUNT(*) AS total_invites, COALESCE(SUM(i.use_count),0) AS use_count, ' +
    'COALESCE(MIN(CASE WHEN i.statistics_complete=1 AND i.use_count=(SELECT COUNT(*) FROM wall_invite_redemptions r WHERE r.invite_id=i.id) ' +
    'AND NOT EXISTS (SELECT 1 FROM wall_invite_redemptions r WHERE r.invite_id=i.id AND r.user_id IS NULL) THEN 1 ELSE 0 END),1) AS statistics_complete, ' +
    'COALESCE(SUM(CASE WHEN i.active=1 AND i.invalidated_at IS NULL AND (i.expires_at IS NULL OR i.expires_at>?) ' +
    'AND (i.remaining_uses IS NULL OR i.remaining_uses>0) THEN 1 ELSE 0 END),0) AS active_invites ' +
    'FROM wall_invites i WHERE ' + where
  ).get(new Date().toISOString(), ...scope);
  const trackedUsers = db.prepare('SELECT COUNT(DISTINCT r.user_id) AS c FROM wall_invite_redemptions r JOIN wall_invites i ON i.id=r.invite_id WHERE ' + where)
    .get(...scope).c;
  const complete = !!totals.statistics_complete;
  return { ...totals, statistics_complete: complete, tracked_users: trackedUsers, used_users: complete ? trackedUsers : null };
}

function managementError(status, code, message, wallId) {
  const error = new Error(message);
  error.status = status;
  error.code = code;
  if (wallId !== undefined) error.wallId = wallId;
  return error;
}

// This context is independent of the currently browsed X-Wall-Id and preserves
// wallPathContext's global moderation bypass for wall bans and non-members.
function managementContext(req, wall) {
  if (!wall || wall.status !== 'active') return null;
  const membership = wallMembership(req, wall.id);
  const previousStatus = membership?.status;
  const ban = settleWallBan(req.db, wall.id, req.user.id, membership);
  if (previousStatus !== membership?.status) req.resetPermCache();
  const globalModerator = req.can('global.moderate', 0);
  if (ban.banned && !globalModerator) return null;
  if (membership?.status !== 'active' && !globalModerator) return null;
  const hiddenManager = wall.owner_id === req.user.id || !!req.db.prepare('SELECT 1 FROM wall_invite_managers WHERE wall_id=? AND user_id=?')
    .get(wall.id, req.user.id);
  if (wall.visibility === 'hidden' && !hiddenManager && !req.can('global.moderate', 0) &&
      !req.can('wall.edit', wall.id) && !req.can('wall.member.view', wall.id) && !req.can('wall.stats.view', wall.id)) return null;
  const permissions = wallPermissions(req, wall, membership);
  return permissions.can_manage_wall ? { membership, permissions } : null;
}

function managementWall(req, wall, context = managementContext(req, wall)) {
  if (!context) return null;
  const counts = req.db.prepare(
    "SELECT COUNT(CASE WHEN status='active' THEN 1 END) AS member_count, " +
    "COUNT(CASE WHEN status='pending' THEN 1 END) AS pending_members FROM wall_members WHERE wall_id=?"
  ).get(wall.id);
  const statistics = inviteStatistics(req.db, wall.id);
  return {
    ...wall,
    wall_role: context.membership?.status === 'active' ? context.membership.wall_role : null,
    ...counts,
    post_count: req.db.prepare('SELECT COUNT(*) AS c FROM posts WHERE wall_id=?').get(wall.id).c,
    active_invites: statistics.active_invites,
    invite_use_count: statistics.use_count,
    invite_used_users: statistics.used_users,
    invite_statistics_complete: statistics.statistics_complete,
    permissions: context.permissions,
  };
}

function listManagedWalls(req, query = '') {
  const candidates = req.db.prepare("SELECT * FROM walls WHERE status='active' AND (?='' OR instr(lower(name),lower(?))>0) ORDER BY id")
    .all(query, query);
  const walls = [];
  let total = 0;
  for (const wall of candidates) {
    const context = managementContext(req, wall);
    if (!context) continue;
    total++;
    if (walls.length < 500) walls.push(managementWall(req, wall, context));
  }
  return { walls, total, truncated: total > walls.length };
}

function validateBatch(body) {
  const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
  const invalid = message => { throw managementError(400, 'INVALID_BATCH_SETTINGS', message); };
  if (!object(body) || Object.keys(body).some(key => !['wall_ids', 'settings', 'confirm_hidden'].includes(key))) invalid('批量设置参数无效或包含未知字段');
  if (!Array.isArray(body.wall_ids) || !body.wall_ids.length || body.wall_ids.length > 50 ||
      body.wall_ids.some(id => !Number.isSafeInteger(id) || id <= 0) || new Set(body.wall_ids).size !== body.wall_ids.length) invalid('校园墙ID必须为1至50个不重复的正整数');
  const settings = body.settings;
  if (!object(settings) || !Object.keys(settings).length || Object.keys(settings).some(key => !['visibility', 'require_join_approval', 'invite_permission'].includes(key))) invalid('请选择有效的批量设置，不能包含未知字段');
  if (Object.hasOwn(settings, 'visibility') && !WALL_VISIBILITIES.includes(settings.visibility)) invalid('校园墙可见性无效');
  if (Object.hasOwn(settings, 'require_join_approval') && typeof settings.require_join_approval !== 'boolean') invalid('审批开关必须为布尔值');
  if (Object.hasOwn(settings, 'invite_permission') && !INVITE_PERMISSIONS.includes(settings.invite_permission)) invalid('邀请码生成权限无效');
  if (Object.hasOwn(body, 'confirm_hidden') && typeof body.confirm_hidden !== 'boolean') invalid('隐藏确认参数必须为布尔值');
  if (settings.visibility === 'hidden' && body.confirm_hidden !== true) throw managementError(400, 'HIDDEN_CONFIRMATION_REQUIRED', '批量隐藏校园墙需要明确确认');
  return { wallIds: body.wall_ids, settings };
}

function batchUpdateWalls(req, body) {
  const { wallIds, settings } = validateBatch(body);
  req.db.exec('BEGIN IMMEDIATE');
  let walls;
  const contexts = new Map();
  try {
    // Validate the entire selection before the first settings write. Ban expiry
    // settlement is included in the same transaction and rolls back on failure.
    for (const id of wallIds) {
      const wall = req.db.prepare("SELECT * FROM walls WHERE id=? AND status='active'").get(id);
      const context = managementContext(req, wall);
      if (!context) throw managementError(403, 'WALL_MANAGEMENT_DENIED', '校园墙不存在、不可访问或没有管理权限', id);
      contexts.set(id, context);
      const permissions = context.permissions;
      if ((Object.hasOwn(settings, 'visibility') || Object.hasOwn(settings, 'require_join_approval')) && !permissions.can_manage_settings) {
        throw managementError(403, 'PERMISSION_DENIED', '没有修改该校园墙设置的权限', id);
      }
      if (Object.hasOwn(settings, 'invite_permission') && (!permissions.can_manage_invite_policy ||
          (!permissions.is_owner && settings.invite_permission !== 'all_members'))) {
        throw managementError(403, 'PERMISSION_DENIED', '只有墙主可任意修改邀请权限，指定管理者仅可向全体成员开放', id);
      }
    }
    const keys = Object.keys(settings);
    const values = keys.map(key => key === 'require_join_approval' ? Number(settings[key]) : settings[key]);
    const update = req.db.prepare('UPDATE walls SET ' + keys.map(key => key + '=?').join(', ') + ' WHERE id=?');
    for (const id of wallIds) update.run(...values, id);
    walls = wallIds.map(id => {
      const wall = req.db.prepare('SELECT * FROM walls WHERE id=?').get(id);
      const { membership } = contexts.get(id);
      return managementWall(req, wall, { membership, permissions: wallPermissions(req, wall, membership) });
    });
    req.db.exec('COMMIT');
  } catch (error) {
    req.db.exec('ROLLBACK');
    req.resetPermCache();
    throw error;
  }
  req.db.markDirty?.();
  return { message: '校园墙批量设置已更新', updated_count: wallIds.length, wall_ids: wallIds, walls };
}

module.exports = {
  WALL_VISIBILITIES, INVITE_PERMISSIONS, wallMembership, canManageWallSettings, wallPermissions,
  inviteStatistics, listManagedWalls, batchUpdateWalls,
};
