const express = require('express');
const { randomInt } = require('crypto');
const { authRequired, requirePerm, wallPathContext, settleWallBan } = require('../middleware/auth');
const { parseDuration, banUntilFrom, formatUntil, logBan, banNotice, unbanNotice } = require('../lib/ban');
const { verifyPassword, isPasswordInput } = require('../lib/password');
const { deletionPlan, deleteWallData } = require('../lib/wallDeletion');
const { canIssueWallInvitation } = require('../lib/wallInvitations');

const router = express.Router();

const MAX_WALL_ADMINS = 5;
const WALL_VISIBILITIES = ['public', 'searchable', 'invite_only', 'hidden'];
const INVITE_PERMISSIONS = ['owner', 'all_members', 'managers'];
const INVITE_EXPIRIES = ['8h', '24h', '7d', '14d', '1m', '6m', '1y', 'permanent'];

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

function managedWall(req) {
  return req.db.prepare('SELECT id, name, description, owner_id, status, require_join_approval, visibility, invite_permission, created_at FROM walls WHERE id=?')
    .get(req.wallId);
}

function wallSettingsResponse(req, wall = managedWall(req)) {
  const inviteManagerIds = req.db.prepare('SELECT user_id FROM wall_invite_managers WHERE wall_id=? ORDER BY user_id').all(wall.id).map(row => row.user_id);
  const permissions = wallPermissions(req, wall);
  return { wall: { ...wall, invite_manager_ids: inviteManagerIds }, permissions, ...permissions };
}

function requireWallSettingsView(req, res, next) {
  const wall = managedWall(req);
  const permissions = wallPermissions(req, wall);
  if (permissions.can_manage_wall || permissions.can_generate_invites) return next();
  return requirePerm('wall.edit')(req, res, next);
}

function inviteStatus(invite, now = Date.now()) {
  if (invite.invalidated_at) return 'invalidated';
  if (invite.expires_at && !(Date.parse(invite.expires_at) > now)) return 'expired';
  if (invite.remaining_uses !== null && invite.remaining_uses <= 0) return 'exhausted';
  return invite.active ? 'active' : 'invalidated';
}

function inviteResponse(req, invite, permissions) {
  const status = inviteStatus(invite);
  return {
    ...invite, status, active: status === 'active',
    can_invalidate: permissions.can_manage_settings || permissions.can_manage_invite_policy || invite.creator_id === req.user.id,
  };
}

function readInvite(db, id, wallId) {
  return db.prepare('SELECT i.*, u.nickname AS creator_name FROM wall_invites i LEFT JOIN users u ON u.id=i.creator_id WHERE i.id=? AND i.wall_id=?')
    .get(id, wallId);
}

function inviteExpiryDate(expiry, now) {
  if (expiry === 'permanent') return null;
  const hours = { '8h': 8, '24h': 24, '7d': 168, '14d': 336 }[expiry];
  if (hours) return new Date(now.getTime() + hours * 3600000).toISOString();
  const months = { '1m': 1, '6m': 6, '1y': 12 }[expiry];
  const date = new Date(now);
  const day = date.getUTCDate();
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() + months);
  const lastDay = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
  date.setUTCDate(Math.min(day, lastDay));
  return date.toISOString();
}

function noStore(req, res, next) {
  res.setHeader('Cache-Control', 'no-store');
  next();
}

function wallDeletionId(raw) {
  if (typeof raw !== 'string' || !/^[1-9]\d*$/.test(raw)) return 0;
  const id = Number(raw);
  return Number.isSafeInteger(id) ? id : 0;
}

function deletionError(res, status, code, message) {
  return res.status(status).json({ error: message, code });
}

function requireWallManage(req, res) {
  if (req.can('global.wall.manage', 0)) return true;
  deletionError(res, 403, 'PERMISSION_DENIED', '权限不足');
  return false;
}

function recheckSession(req, res) {
  let authenticated = false;
  authRequired(req, res, () => { authenticated = true; });
  return authenticated;
}

function positiveId(raw) {
  if (typeof raw !== 'string' && typeof raw !== 'number') return 0;
  if (!/^[1-9]\d*$/.test(String(raw))) return 0;
  const id = Number(raw);
  return Number.isSafeInteger(id) ? id : 0;
}
router.use('/admin/:wallId', noStore);
router.param('wallId', (req, res, next, value) => {
  if (!wallDeletionId(value)) return deletionError(res, 400, 'INVALID_WALL_ID', '校园墙ID无效');
  next();
});

router.get('/admin/:wallId/deletion-preview', authRequired, (req, res) => {
  if (!requireWallManage(req, res)) return;
  const plan = deletionPlan(req.db, Number(req.params.wallId));
  if (!plan) return deletionError(res, 404, 'WALL_NOT_FOUND', '校园墙不存在');
  delete plan._internal;
  return res.json(plan);
});

router.delete('/admin/:wallId', authRequired, (req, res) => {
  if (!requireWallManage(req, res)) return;
  const { confirm_name, password } = req.body || {};
  if (typeof confirm_name !== 'string' || !confirm_name || confirm_name.length > 256 || !isPasswordInput(password)) {
    return deletionError(res, 400, 'INVALID_CONFIRMATION', '确认信息无效');
  }

  const wall = req.db.prepare('SELECT id, name FROM walls WHERE id=?').get(Number(req.params.wallId));
  if (!wall) return deletionError(res, 404, 'WALL_NOT_FOUND', '校园墙不存在');
  if (confirm_name !== wall.name) return deletionError(res, 400, 'INVALID_CONFIRMATION', '校园墙名称确认不匹配');
  const credential = req.db.prepare("SELECT password_hash FROM users WHERE id=? AND status='active'").get(req.user.id);
  if (!credential) return deletionError(res, 403, 'PERMISSION_DENIED', '当前账号不可执行此操作');

  Promise.resolve().then(async () => {
    const verified = await verifyPassword(password, credential.password_hash);
    if (!verified.ok) return deletionError(res, 403, 'PASSWORD_INVALID', '当前密码不正确');

    // Password verification yields to other requests; refresh token, account,
    // permission and credential state before starting the synchronous transaction.
    if (!recheckSession(req, res)) return;
    if (!requireWallManage(req, res)) return;
    const current = req.db.prepare("SELECT password_hash FROM users WHERE id=? AND status='active'").get(req.user.id);
    if (!current || current.password_hash !== credential.password_hash) {
      return deletionError(res, 403, 'PASSWORD_INVALID', '账号凭据已变更，请重新输入当前密码');
    }
    const plan = deletionPlan(req.db, Number(req.params.wallId));
    if (!plan) return deletionError(res, 404, 'WALL_NOT_FOUND', '校园墙不存在');
    if (plan.wall.name !== confirm_name) return deletionError(res, 400, 'INVALID_CONFIRMATION', '校园墙名称确认不匹配');
    const deletedWallId = plan.wall.id;
    const result = deleteWallData(req.db, plan);
    req.db.markDirty?.();
    return res.json({
      message: '校园墙及其关联数据已永久删除',
      deleted_wall_id: deletedWallId,
      counts: result.counts,
      warnings: result.warnings,
    });
  }).catch(error => {
    if (error.code === 'WALL_REFERENCE_CONFLICT') {
      return deletionError(res, 409, 'WALL_REFERENCE_CONFLICT', '存在跨墙关联数据，已取消删除');
    }
    console.error('[Wall deletion] Transaction failed:', error.message);
    if (!res.headersSent) res.status(500).json({ error: '删除失败，数据库未更改' });
  });
});

for (const name of ['id', 'uid']) {
  router.param(name, (req, res, next, value) => {
    if (!positiveId(value)) return res.status(400).json({ error: 'ID 无效' });
    next();
  });
}

// link 是收件箱里这条通知的跳转目标（前端路径），留空则该消息不可点击。
// wallId 让前端在跳转前先切到对应的墙 —— /admin 的墙内面板都按当前墙加载，
// 不带这个的话管理员点进去看到的是自己当前所在墙的列表，而不是申请所属的墙。
function notify(db, userIds, title, content, link = '', wallId = 0) {
  const ins = db.prepare("INSERT INTO messages (sender_id, receiver_id, wall_id, type, title, content, link) VALUES (NULL,?,?,'system',?,?,?)");
  userIds.forEach(id => ins.run(id, wallId, title, content, link));
}

// 该墙的管理者（墙主+墙管理员）+ 全局超管，用于审批通知
function wallApprovers(db, wallId) {
  const wallMods = db.prepare(
    "SELECT user_id FROM wall_members WHERE wall_id=? AND status='active' AND wall_role IN ('owner','admin')"
  ).all(wallId).map(r => r.user_id);
  const supers = db.prepare("SELECT id FROM users WHERE role='super_admin' AND status='active'").all().map(r => r.id);
  return [...new Set([...wallMods, ...supers])];
}

// ===== 我加入的墙 =====
router.get('/', authRequired, (req, res) => {
  const walls = req.db.prepare(`
    SELECT w.id, w.name, w.description, w.owner_id, w.require_join_approval, w.status, w.visibility, w.invite_permission,
           wm.wall_role, wm.status as member_status
    FROM wall_members wm
    JOIN walls w ON wm.wall_id = w.id
    WHERE wm.user_id = ? AND w.status = 'active'
    ORDER BY wm.created_at ASC
  `).all(req.user.id);
  res.json(walls.map(wall => ({
    ...wall, is_hidden: wall.visibility === 'hidden',
    ...wallPermissions(req, wall, { wall_role: wall.wall_role, status: wall.member_status }),
  })));
});

// ===== 发现可加入的墙 =====
router.get('/discover', authRequired, (req, res) => {
  if (req.query.q !== undefined && (typeof req.query.q !== 'string' || req.query.q.length > 100)) return res.status(400).json({ error: '搜索关键词无效' });
  const q = (req.query.q || '').trim();
  const like = `%${q}%`;
  const walls = req.db.prepare(`
    SELECT w.id, w.name, w.description, w.require_join_approval, w.visibility,
      (SELECT COUNT(*) FROM wall_members m WHERE m.wall_id=w.id AND m.status='active') as member_count,
      (SELECT status FROM wall_members m2 WHERE m2.wall_id=w.id AND m2.user_id=?) as my_status
    FROM walls w
    WHERE w.status='active' AND (w.visibility='public' OR (w.visibility='searchable' AND ? <> ''))
      AND (? = '' OR w.name LIKE ? OR CAST(w.id AS TEXT) LIKE ?)
    ORDER BY member_count DESC LIMIT 50
  `).all(req.user.id, q, q, like, like);
  res.json(walls);
});

// ===== 校园墙管理与邀请码 =====
router.get('/:id/manage', noStore, authRequired, wallPathContext, requireWallSettingsView, (req, res) => {
  const result = wallSettingsResponse(req);
  const count = sql => req.db.prepare(sql).get(req.wallId).c;
  result.counts = {
    members: count("SELECT COUNT(*) AS c FROM wall_members WHERE wall_id=? AND status='active'"),
    pending_members: count("SELECT COUNT(*) AS c FROM wall_members WHERE wall_id=? AND status='pending'"),
    banned_members: count("SELECT COUNT(*) AS c FROM wall_members WHERE wall_id=? AND status='banned'"),
    posts: count('SELECT COUNT(*) AS c FROM posts WHERE wall_id=?'),
    invites: count('SELECT COUNT(*) AS c FROM wall_invites WHERE wall_id=?'),
    active_invites: req.db.prepare("SELECT COUNT(*) AS c FROM wall_invites WHERE wall_id=? AND active=1 AND invalidated_at IS NULL AND (expires_at IS NULL OR expires_at>?) AND (remaining_uses IS NULL OR remaining_uses>0)")
      .get(req.wallId, new Date().toISOString()).c,
  };
  res.json(result);
});

router.get('/:id/settings', noStore, authRequired, wallPathContext, requireWallSettingsView, (req, res) => {
  res.json(wallSettingsResponse(req));
});

function updateWallSettings(req, res) {
  const wall = managedWall(req);
  const permissions = wallPermissions(req, wall);
  const { description, require_join_approval, visibility, invite_permission, invite_manager_ids } = req.body || {};
  const ordinaryFields = [description, require_join_approval, visibility].some(value => value !== undefined);
  if (ordinaryFields && !permissions.can_manage_settings) return deletionError(res, 403, 'PERMISSION_DENIED', '没有修改校园墙设置的权限');
  if (invite_permission !== undefined && !permissions.can_manage_invite_policy) return deletionError(res, 403, 'PERMISSION_DENIED', '只有墙主或指定管理者可以修改邀请权限');
  if (invite_manager_ids !== undefined && !permissions.is_owner) return deletionError(res, 403, 'PERMISSION_DENIED', '只有墙主可以指定邀请管理者');
  const sets = [];
  const params = [];
  if (description !== undefined) {
    if (typeof description !== 'string' || description.trim().length > 500) return res.status(400).json({ error: '墙介绍必须为500字以内的文本' });
    sets.push('description=?'); params.push(description.trim());
  }
  if (require_join_approval !== undefined) {
    if (![true, false, 0, 1].includes(require_join_approval)) return res.status(400).json({ error: '审批开关无效' });
    sets.push('require_join_approval=?'); params.push(require_join_approval ? 1 : 0);
  }
  if (visibility !== undefined) {
    if (!WALL_VISIBILITIES.includes(visibility)) return res.status(400).json({ error: '校园墙可见性无效' });
    sets.push('visibility=?'); params.push(visibility);
  }
  if (invite_permission !== undefined) {
    if (!INVITE_PERMISSIONS.includes(invite_permission)) return res.status(400).json({ error: '邀请码生成权限无效' });
    sets.push('invite_permission=?'); params.push(invite_permission);
  }
  let managerIds;
  if (invite_manager_ids !== undefined) {
    if (!Array.isArray(invite_manager_ids) || invite_manager_ids.length > 100 || invite_manager_ids.some(id => !positiveId(id))) return res.status(400).json({ error: '邀请管理者列表无效（最多100人）' });
    managerIds = [...new Set(invite_manager_ids.map(Number))];
    const activeMember = req.db.prepare("SELECT m.user_id FROM wall_members m JOIN users u ON u.id=m.user_id WHERE m.wall_id=? AND m.user_id=? AND m.status='active' AND u.status='active'");
    if (managerIds.some(id => !activeMember.get(req.wallId, id))) return res.status(400).json({ error: '邀请管理者必须是该墙的有效成员' });
  }
  if (!sets.length && managerIds === undefined) return res.status(400).json({ error: '没有要修改的内容' });
  req.db.exec('BEGIN IMMEDIATE');
  try {
    if (sets.length) req.db.prepare('UPDATE walls SET ' + sets.join(', ') + ' WHERE id=?').run(...params, req.wallId);
    if (managerIds !== undefined) {
      req.db.prepare('DELETE FROM wall_invite_managers WHERE wall_id=?').run(req.wallId);
      const insert = req.db.prepare('INSERT INTO wall_invite_managers (wall_id,user_id) VALUES (?,?)');
      managerIds.forEach(id => insert.run(req.wallId, id));
    }
    req.db.exec('COMMIT');
  } catch (error) {
    req.db.exec('ROLLBACK');
    throw error;
  }
  req.db.markDirty?.();
  res.json({ message: '校园墙资料已更新', ...wallSettingsResponse(req) });
}

router.put('/:id/settings', noStore, authRequired, wallPathContext, requireWallSettingsView, updateWallSettings);

router.get('/:id/invites', noStore, authRequired, wallPathContext, (req, res) => {
  const permissions = wallPermissions(req, managedWall(req));
  const manageAll = permissions.can_manage_settings || permissions.can_manage_invite_policy;
  const invites = req.db.prepare('SELECT i.*, u.nickname AS creator_name FROM wall_invites i LEFT JOIN users u ON u.id=i.creator_id WHERE i.wall_id=?' +
    (manageAll ? '' : ' AND i.creator_id=?') + ' ORDER BY i.id DESC LIMIT 200').all(...(manageAll ? [req.wallId] : [req.wallId, req.user.id]));
  if (!manageAll && !permissions.can_generate_invites && !invites.length) return deletionError(res, 403, 'PERMISSION_DENIED', '没有查看邀请码的权限');
  res.json({ invites: invites.map(invite => inviteResponse(req, invite, permissions)), permissions, ...permissions });
});

router.post('/:id/invites', noStore, authRequired, wallPathContext, (req, res) => {
  const wall = managedWall(req);
  const permissions = wallPermissions(req, wall);
  if (wall.visibility === 'hidden') return deletionError(res, 403, 'WALL_HIDDEN', '隐藏的校园墙不能生成邀请码');
  if (!permissions.can_generate_invites) return deletionError(res, 403, 'PERMISSION_DENIED', '没有生成邀请码的权限');
  const body = req.body || {};
  if (body.expiry !== undefined && body.duration !== undefined && body.expiry !== body.duration) return res.status(400).json({ error: '邀请码有效期参数不一致' });
  const expiry = body.expiry !== undefined ? body.expiry : (body.duration !== undefined ? body.duration : '24h');
  if (!INVITE_EXPIRIES.includes(expiry)) return res.status(400).json({ error: '邀请码有效期无效' });
  const maxUses = body.max_uses === null || body.max_uses === 'unlimited' ? null : (body.max_uses === undefined ? 1 : body.max_uses);
  if (maxUses !== null && (!Number.isSafeInteger(maxUses) || maxUses <= 0)) return res.status(400).json({ error: '使用次数必须为正整数或不限次数' });
  let code;
  for (let attempt = 0; attempt < 10; attempt++) {
    const letters = Array.from({ length: 10 }, () => String.fromCharCode(65 + randomInt(26))).join('');
    code = letters.slice(0, 5) + '-' + letters.slice(5);
    if (!req.db.prepare('SELECT id FROM wall_invites WHERE code=?').get(code)) break;
    code = null;
  }
  if (!code) return deletionError(res, 503, 'INVITE_GENERATION_FAILED', '邀请码生成失败，请重试');
  const now = new Date();
  const result = req.db.prepare('INSERT INTO wall_invites (wall_id,code,creator_id,expiry,expires_at,max_uses,remaining_uses,created_at) VALUES (?,?,?,?,?,?,?,?)')
    .run(req.wallId, code, req.user.id, expiry, inviteExpiryDate(expiry, now), maxUses, maxUses, now.toISOString());
  req.db.markDirty?.();
  res.json({ message: '邀请码已生成', invite: inviteResponse(req, readInvite(req.db, result.lastInsertRowid, req.wallId), permissions) });
});

function invalidateInvite(req, res) {
  const inviteId = positiveId(req.params.inviteId);
  if (!inviteId) return deletionError(res, 400, 'INVALID_INVITE_ID', '邀请码ID无效');
  const invite = readInvite(req.db, inviteId, req.wallId);
  if (!invite) return deletionError(res, 404, 'INVITE_NOT_FOUND', '邀请码不存在');
  const permissions = wallPermissions(req, managedWall(req));
  if (!permissions.can_manage_settings && !permissions.can_manage_invite_policy && invite.creator_id !== req.user.id) return deletionError(res, 403, 'PERMISSION_DENIED', '没有作废该邀请码的权限');
  req.db.prepare('UPDATE wall_invites SET active=0, invalidated_at=COALESCE(invalidated_at,?), invalidated_by=COALESCE(invalidated_by,?) WHERE id=? AND wall_id=?')
    .run(new Date().toISOString(), req.user.id, inviteId, req.wallId);
  req.db.markDirty?.();
  res.json({ message: '邀请码已作废', invite: inviteResponse(req, readInvite(req.db, inviteId, req.wallId), permissions) });
}
router.post('/:id/invites/:inviteId/invalidate', noStore, authRequired, wallPathContext, invalidateInvite);
router.delete('/:id/invites/:inviteId', noStore, authRequired, wallPathContext, invalidateInvite);

router.post('/join-by-code', noStore, authRequired, (req, res) => {
  const code = req.body?.code;
  if (typeof code !== 'string' || !/^[A-Z]{5}-[A-Z]{5}$/.test(code)) return deletionError(res, 400, 'INVALID_INVITE_CODE', '邀请码格式应为 XXXXX-XXXXX（大写英文字母）');
  const invite = req.db.prepare('SELECT * FROM wall_invites WHERE code=?').get(code);
  const wall = invite && req.db.prepare('SELECT id, name, description, owner_id, status, require_join_approval, visibility, invite_permission FROM walls WHERE id=?').get(invite.wall_id);
  if (!wall || wall.status !== 'active' || wall.visibility === 'hidden' || inviteStatus(invite) !== 'active') return deletionError(res, 404, 'INVITE_UNAVAILABLE', '邀请码无效、已过期或已不可用');
  const membership = wallMembership(req, wall.id);
  if (settleWallBan(req.db, wall.id, req.user.id, membership).banned) return res.status(403).json({ error: '你已被该校园墙封禁', code: 'BANNED', scope: 'wall' });
  if (membership?.status === 'active') return deletionError(res, 400, 'ALREADY_MEMBER', '你已是该墙成员');
  if (membership && membership.status !== 'pending') return deletionError(res, 403, 'PERMISSION_DENIED', '当前成员状态不能使用邀请码');
  req.db.exec('BEGIN IMMEDIATE');
  try {
    const consumed = req.db.prepare('UPDATE wall_invites SET remaining_uses=CASE WHEN remaining_uses IS NULL THEN NULL ELSE remaining_uses-1 END, use_count=use_count+1, active=CASE WHEN remaining_uses=1 THEN 0 ELSE active END WHERE id=? AND active=1 AND invalidated_at IS NULL AND (expires_at IS NULL OR expires_at>?) AND (remaining_uses IS NULL OR remaining_uses>0)')
      .run(invite.id, new Date().toISOString());
    if (!consumed.changes) {
      req.db.exec('ROLLBACK');
      return deletionError(res, 404, 'INVITE_UNAVAILABLE', '邀请码无效、已过期或已不可用');
    }
    if (membership) {
      req.db.prepare("UPDATE wall_members SET status='active', wall_role='member', wall_ban_until='', wall_ban_reason='' WHERE wall_id=? AND user_id=? AND status='pending'").run(wall.id, req.user.id);
    } else {
      req.db.prepare("INSERT INTO wall_members (wall_id,user_id,wall_role,status) VALUES (?,?,'member','active')").run(wall.id, req.user.id);
    }
    req.db.exec('COMMIT');
  } catch (error) {
    req.db.exec('ROLLBACK');
    throw error;
  }
  req.db.markDirty?.();
  res.json({ message: '已加入「' + wall.name + '」', status: 'active', wall_id: wall.id, wall: { ...wall, my_role: 'member', my_status: 'active' } });
});

// ===== 单个墙信息 =====
router.get('/:id', authRequired, (req, res) => {
  const wall = req.db.prepare(`
    SELECT w.*, u.nickname as owner_name,
      (SELECT COUNT(*) FROM wall_members m WHERE m.wall_id=w.id AND m.status='active') as member_count
    FROM walls w LEFT JOIN users u ON w.owner_id=u.id WHERE w.id=? AND w.status='active'
  `).get(parseInt(req.params.id));
  if (!wall) return res.status(404).json({ error: '校园墙不存在' });
  const m = wallMembership(req, wall.id);
  if (wall.visibility === 'hidden' && m?.status !== 'active') return res.status(404).json({ error: '校园墙不存在' });
  wall.my_role = m?.status === 'active' ? m.wall_role : null;
  wall.my_status = m?.status || null;
  res.json({ ...wall, is_hidden: wall.visibility === 'hidden', ...wallPermissions(req, wall, m) });
});

// 保留旧资料更新接口，与设置接口共用验证、权限和事务。
// 墙名被大量历史通知引用，仍不开放改名。
router.put('/:id', noStore, authRequired, wallPathContext, requireWallSettingsView, updateWallSettings);

// ===== 申请创建新墙（发给超级管理员审批） =====
router.post('/apply-create', authRequired, (req, res) => {
  const { wall_name, description } = req.body;
  if (typeof wall_name !== 'string' || (description !== undefined && (typeof description !== 'string' || description.length > 500))) return res.status(400).json({ error: '墙名称或介绍无效' });
  const name = wall_name.trim();
  if (name.length < 2 || name.length > 30) return res.status(400).json({ error: '墙名称长度2-30个字符' });

  const exists = req.db.prepare('SELECT id FROM walls WHERE name=?').get(name);
  if (exists) return res.status(400).json({ error: '该校园墙名称已存在' });
  const dupApp = req.db.prepare("SELECT id FROM wall_applications WHERE wall_name=? AND status='pending'").get(name);
  if (dupApp) return res.status(400).json({ error: '已有同名的待审批申请' });

  req.db.prepare(`
    INSERT INTO wall_applications (applicant_id, wall_name, description) VALUES (?,?,?)
  `).run(req.user.id, name, (description || '').trim());

  const applicant = req.db.prepare('SELECT nickname FROM users WHERE id=?').get(req.user.id);
  const supers = req.db.prepare("SELECT id FROM users WHERE role='super_admin' AND status='active'").all().map(r => r.id);
  notify(req.db, supers, '新建墙申请', `${applicant?.nickname || '用户'} 申请创建校园墙「${name}」，请前往管理后台审批`, '/admin?panel=wallApps');

  res.json({ message: '建墙申请已提交，请等待超级管理员审批' });
});

// ===== 申请加入墙 =====
router.post('/:id/join', authRequired, (req, res) => {
  const wallId = parseInt(req.params.id);
  const wall = req.db.prepare('SELECT id, name, require_join_approval, status, visibility FROM walls WHERE id=?').get(wallId);
  if (!wall || wall.status !== 'active' || wall.visibility === 'hidden') return res.status(404).json({ error: '校园墙不存在或已停用' });
  if (wall.visibility === 'invite_only') return deletionError(res, 403, 'INVITE_REQUIRED', '该校园墙仅可通过邀请加入');

  const existing = req.db.prepare("SELECT id, status, wall_ban_until, wall_ban_reason FROM wall_members WHERE wall_id=? AND user_id=?").get(wallId, req.user.id);
  if (existing) {
    const ban = settleWallBan(req.db, wallId, req.user.id, existing);
    if (ban.banned) return res.status(403).json({ error: '你已被该校园墙封禁', code: 'BANNED', scope: 'wall' });
    if (existing.status === 'active') return res.status(400).json({ error: '你已是该墙成员' });
    return res.status(400).json({ error: '你的加入申请正在审批中' });
  }

  const autoJoin = wall.require_join_approval === 0;
  const status = autoJoin ? 'active' : 'pending';
  req.db.prepare(
    "INSERT INTO wall_members (wall_id, user_id, wall_role, status) VALUES (?,?, 'member', ?)"
  ).run(wallId, req.user.id, status);

  if (autoJoin) {
    return res.json({ message: `已加入「${wall.name}」`, status: 'active' });
  }

  const applicant = req.db.prepare('SELECT nickname FROM users WHERE id=?').get(req.user.id);
  notify(req.db, wallApprovers(req.db, wallId), '新的进墙申请', `${applicant?.nickname || '用户'} 申请加入「${wall.name}」，请前往管理后台审批`, '/admin?panel=members', wallId);
  res.json({ message: '进墙申请已提交，请等待审批', status: 'pending' });
});

// ===== 退出墙 =====
router.post('/:id/leave', authRequired, (req, res) => {
  const wallId = parseInt(req.params.id);
  const m = req.db.prepare("SELECT wall_role, status, wall_ban_until, wall_ban_reason FROM wall_members WHERE wall_id=? AND user_id=?").get(wallId, req.user.id);
  if (!m) return res.status(404).json({ error: '你不是该墙成员' });
  const ban = settleWallBan(req.db, wallId, req.user.id, m);
  if (ban.banned) return res.status(403).json({ error: '封禁期间不能退出校园墙', code: 'BANNED', scope: 'wall' });
  if (m.wall_role === 'owner') return res.status(400).json({ error: '墙主不能退出，请先转让墙主' });
  req.db.prepare("DELETE FROM wall_members WHERE wall_id=? AND user_id=?").run(wallId, req.user.id);
  res.json({ message: '已退出该校园墙' });
});

// ===== 墙成员列表（墙管理者可见） =====
router.get('/:id/members', authRequired, wallPathContext, requirePerm('wall.member.view'), (req, res) => {
  const status = req.query.status;
  if (status !== undefined && !['pending', 'active', 'banned'].includes(status)) return res.status(400).json({ error: '成员状态无效' });
  let where = 'WHERE wm.wall_id = ?';
  const params = [req.wallId];
  if (status && ['pending', 'active', 'banned'].includes(status)) { where += ' AND wm.status=?'; params.push(status); }

  const members = req.db.prepare(`
    SELECT wm.id, wm.user_id, wm.wall_role, wm.status, wm.created_at,
           wm.wall_ban_until, wm.wall_ban_reason,
           u.username, u.nickname, u.avatar, u.real_name, u.show_real_name
    FROM wall_members wm JOIN users u ON wm.user_id=u.id
    ${where}
    ORDER BY CASE wm.wall_role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 WHEN 'tree_hole' THEN 2 ELSE 3 END, wm.created_at ASC
  `).all(...params);
  members.forEach(m => { if (!m.show_real_name) m.real_name = ''; });
  res.json(members);
});

// ===== 审批进墙申请 =====
router.post('/:id/members/:uid/approve', authRequired, wallPathContext, requirePerm('wall.member.approve'), (req, res) => {
  const uid = parseInt(req.params.uid);
  const m = req.db.prepare("SELECT id, status FROM wall_members WHERE wall_id=? AND user_id=?").get(req.wallId, uid);
  if (!m || m.status !== 'pending') return res.status(404).json({ error: '没有待审批的申请' });

  if (!req.db.prepare("SELECT id FROM users WHERE id=? AND status='active'").get(uid)) return res.status(400).json({ error: '申请人账号不可用' });
  req.db.prepare("UPDATE wall_members SET status='active' WHERE id=?").run(m.id);
  const wall = req.db.prepare("SELECT name FROM walls WHERE id=?").get(req.wallId);
  notify(req.db, [uid], '进墙申请已通过', `你加入「${wall?.name || '校园墙'}」的申请已通过`, '/walls');
  res.json({ message: '已通过' });
});

router.post('/:id/members/:uid/reject', authRequired, wallPathContext, requirePerm('wall.member.approve'), (req, res) => {
  const uid = parseInt(req.params.uid);
  const m = req.db.prepare("SELECT id, status FROM wall_members WHERE wall_id=? AND user_id=?").get(req.wallId, uid);
  if (!m || m.status !== 'pending') return res.status(404).json({ error: '没有待审批的申请' });

  req.db.prepare("DELETE FROM wall_members WHERE id=?").run(m.id);
  const wall = req.db.prepare("SELECT name FROM walls WHERE id=?").get(req.wallId);
  notify(req.db, [uid], '进墙申请未通过', `你加入「${wall?.name || '校园墙'}」的申请未通过`, '/walls');
  res.json({ message: '已拒绝' });
});

// ===== 移除成员（墙主/超管） =====
router.post('/:id/members/:uid/remove', authRequired, wallPathContext, requirePerm('wall.member.remove'), (req, res) => {
  const uid = parseInt(req.params.uid);
  const m = req.db.prepare("SELECT id, wall_role FROM wall_members WHERE wall_id=? AND user_id=?").get(req.wallId, uid);
  if (!m) return res.status(404).json({ error: '该用户不是墙成员' });
  if (m.wall_role === 'owner') return res.status(400).json({ error: '不能移除墙主' });
  req.db.prepare("DELETE FROM wall_members WHERE id=?").run(m.id);
  const wall = req.db.prepare("SELECT name FROM walls WHERE id=?").get(req.wallId);
  notify(req.db, [uid], '已被移出校园墙', `你已被移出「${wall?.name || '校园墙'}」`, '/walls');
  res.json({ message: '已移除' });
});

// ===== 墙内封禁（墙主/墙管理员/全局管理员） =====
// 与全局封禁相互独立：被墙内封禁的人在其它校园墙照常使用。
router.post('/:id/members/:uid/ban', authRequired, wallPathContext, requirePerm('wall.member.ban'), (req, res) => {
  const uid = parseInt(req.params.uid);
  const { duration, reason } = req.body;

  if (uid === req.user.id) return res.status(403).json({ error: '不能封禁自己' });

  const m = req.db.prepare("SELECT id, wall_role, status FROM wall_members WHERE wall_id=? AND user_id=?").get(req.wallId, uid);
  if (!m) return res.status(404).json({ error: '该用户不是墙成员' });
  if (m.wall_role === 'owner') return res.status(403).json({ error: '不能封禁墙主' });
  // 墙管理员之间不能互封，只有墙主/超管可以处理管理员
  // 封禁墙内管理员比封禁普通成员高一级：原判据是「墙主或超级管理员」，
  // 对应到权限就是持有分配墙内角色的能力（墙管理员默认没有）。
  if (m.wall_role === 'admin' && !req.can('wall.member.role')) {
    return res.status(403).json({ error: '只有墙主或超级管理员才能封禁墙内管理员' });
  }

  const d = parseDuration(duration);
  if (!d.ok) return res.status(400).json({ error: d.error });

  if (reason !== undefined && (typeof reason !== 'string' || reason.length > 1000)) return res.status(400).json({ error: '封禁原因无效（最多1000字）' });
  const cleanReason = (reason || '').trim();
  const until = banUntilFrom(d.minutes);
  req.db.prepare("UPDATE wall_members SET status='banned', wall_ban_until=?, wall_ban_reason=? WHERE id=?")
    .run(until, cleanReason, m.id);

  const wall = req.db.prepare("SELECT name FROM walls WHERE id=?").get(req.wallId);
  logBan(req.db, {
    scope: 'wall', wallId: req.wallId, targetUserId: uid, operatorId: req.user.id,
    action: 'ban', durationMinutes: d.minutes, reason: cleanReason,
  });
  const note = banNotice({ scope: 'wall', wallName: wall?.name || '校园墙', minutes: d.minutes, until, reason: cleanReason });
  notify(req.db, [uid], note.title, note.content);

  res.json({ message: until ? `已封禁至 ${formatUntil(until)}` : '已永久封禁' });
});

// ===== 解除墙内封禁 =====
router.post('/:id/members/:uid/unban', authRequired, wallPathContext, requirePerm('wall.member.ban'), (req, res) => {
  const uid = parseInt(req.params.uid);
  const m = req.db.prepare("SELECT id, wall_role, status FROM wall_members WHERE wall_id=? AND user_id=?").get(req.wallId, uid);
  if (!m) return res.status(404).json({ error: '该用户不是墙成员' });
  if (m.wall_role === 'admin' && !req.can('wall.member.role')) return res.status(403).json({ error: '只有墙主或超级管理员才能解除管理员封禁' });
  if (m.status !== 'banned') return res.status(400).json({ error: '该成员当前未被封禁' });

  req.db.prepare("UPDATE wall_members SET status='active', wall_ban_until='', wall_ban_reason='' WHERE id=?").run(m.id);
  const wall = req.db.prepare("SELECT name FROM walls WHERE id=?").get(req.wallId);
  logBan(req.db, {
    scope: 'wall', wallId: req.wallId, targetUserId: uid, operatorId: req.user.id, action: 'unban',
  });
  const note = unbanNotice({ scope: 'wall', wallName: wall?.name || '校园墙' });
  notify(req.db, [uid], note.title, note.content);

  res.json({ message: '已解除封禁' });
});

// ===== 本墙封禁日志（墙主/墙管理员可查） =====
router.get('/:id/ban-logs', authRequired, wallPathContext, requirePerm('wall.ban_log.view'), (req, res) => {
  const logs = req.db.prepare(`
    SELECT b.*, t.username AS target_username, t.nickname AS target_nickname,
           o.username AS operator_username, o.nickname AS operator_nickname
    FROM ban_logs b
    LEFT JOIN users t ON t.id = b.target_user_id
    LEFT JOIN users o ON o.id = b.operator_id
    WHERE b.scope='wall' AND b.wall_id = ?
    ORDER BY b.created_at DESC, b.id DESC
    LIMIT 200
  `).all(req.wallId);
  res.json(logs);
});

// ===== 分配墙内角色（墙主/超管） =====
// wall_role: admin | tree_hole | member  （owner 通过 transfer-owner 转让）
router.put('/:id/members/:uid/role', authRequired, wallPathContext, requirePerm('wall.member.role'), (req, res) => {
  const { wall_role } = req.body;
  if (!['admin', 'tree_hole', 'member'].includes(wall_role)) return res.status(400).json({ error: '无效的墙内角色' });

  const uid = parseInt(req.params.uid);
  const m = req.db.prepare("SELECT id, wall_role, status FROM wall_members WHERE wall_id=? AND user_id=?").get(req.wallId, uid);
  if (!m || m.status !== 'active') return res.status(404).json({ error: '该用户不是有效墙成员' });
  if (m.wall_role === 'owner') return res.status(400).json({ error: '不能修改墙主的角色，请使用转让墙主' });

  if (wall_role === 'admin' && m.wall_role !== 'admin') {
    const adminCount = req.db.prepare("SELECT COUNT(*) as c FROM wall_members WHERE wall_id=? AND wall_role='admin' AND status='active'").get(req.wallId).c;
    if (adminCount >= MAX_WALL_ADMINS) return res.status(400).json({ error: `校园墙管理员已达上限(${MAX_WALL_ADMINS}人)` });
  }

  req.db.prepare("UPDATE wall_members SET wall_role=? WHERE id=?").run(wall_role, m.id);
  const wall = req.db.prepare("SELECT name FROM walls WHERE id=?").get(req.wallId);
  const labels = { admin: `${wall?.name || ''}校园墙管理员`, tree_hole: '树洞志愿者', member: '成员' };
  notify(req.db, [uid], '墙内角色变更', `你在「${wall?.name || '校园墙'}」的身份已变更为：${labels[wall_role]}`);
  res.json({ message: '墙内角色已更新' });
});

// ===== 转让墙主（现任墙主或超级管理员） =====
router.put('/:id/transfer-owner', authRequired, wallPathContext, requirePerm('wall.transfer'), (req, res) => {
  const newOwnerId = positiveId(req.body.new_owner_id);
  if (!newOwnerId) return res.status(400).json({ error: '请指定新墙主' });

  const target = req.db.prepare("SELECT id, status FROM wall_members WHERE wall_id=? AND user_id=?").get(req.wallId, newOwnerId);
  if (!target || target.status !== 'active' || !req.db.prepare("SELECT id FROM users WHERE id=? AND status='active'").get(newOwnerId)) return res.status(400).json({ error: '新墙主必须是该墙的有效成员' });
  const wallOwner = req.db.prepare('SELECT owner_id FROM walls WHERE id=?').get(req.wallId);
  if (wallOwner?.owner_id === newOwnerId) return res.status(400).json({ error: '该用户已经是墙主' });

  // 墙内权限、墙主记录与成功通知必须一并提交，失败时不能留下已转移的管理权。
  req.db.exec('BEGIN');
  try {
    const currentOwner = req.db.prepare("SELECT user_id FROM wall_members WHERE wall_id=? AND wall_role='owner'").get(req.wallId);
    // 旧墙主降为墙管理员（若名额已满则降为成员）
    if (currentOwner) {
      const adminCount = req.db.prepare("SELECT COUNT(*) as c FROM wall_members WHERE wall_id=? AND wall_role='admin' AND status='active'").get(req.wallId).c;
      const demoteRole = adminCount < MAX_WALL_ADMINS ? 'admin' : 'member';
      req.db.prepare("UPDATE wall_members SET wall_role=? WHERE wall_id=? AND user_id=?").run(demoteRole, req.wallId, currentOwner.user_id);
    }
    req.db.prepare("UPDATE wall_members SET wall_role='owner' WHERE wall_id=? AND user_id=?").run(req.wallId, newOwnerId);
    req.db.prepare("UPDATE walls SET owner_id=? WHERE id=?").run(newOwnerId, req.wallId);

    const wall = req.db.prepare("SELECT name FROM walls WHERE id=?").get(req.wallId);
    notify(req.db, [newOwnerId], '你已成为墙主', `你已成为「${wall?.name || '校园墙'}」的墙主`, '/admin', req.wallId);
    req.db.exec('COMMIT');
  } catch (error) {
    req.db.exec('ROLLBACK');
    throw error;
  }
  res.json({ message: '墙主已转让' });
});


module.exports = router;
