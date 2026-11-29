'use strict';

const { settleBan, settleWallBan } = require('../middleware/auth');

function migrateWallInvitations(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS wall_invitations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    wall_id INTEGER NOT NULL REFERENCES walls(id) ON DELETE CASCADE,
    issuer_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    recipient_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','accepted','declined','invalidated')),
    created_at TEXT NOT NULL,
    decided_at TEXT
  );
  CREATE UNIQUE INDEX IF NOT EXISTS idx_wall_invitations_pending
    ON wall_invitations(wall_id,recipient_id) WHERE status='pending';
  CREATE INDEX IF NOT EXISTS idx_wall_invitations_recipient ON wall_invitations(recipient_id,status,id);
  CREATE INDEX IF NOT EXISTS idx_wall_invitations_wall ON wall_invitations(wall_id,id);`);
  db.markDirty?.();
}

function activeAccount(db, userId) {
  const user = db.prepare('SELECT id,status,ban_until,ban_reason,ban_level FROM users WHERE id=?').get(userId);
  if (!user || settleBan(db, user).banned) return false;
  return user.status === 'active';
}

function membership(db, wallId, userId) {
  const member = db.prepare('SELECT id,wall_role,status,wall_ban_until,wall_ban_reason FROM wall_members WHERE wall_id=? AND user_id=?')
    .get(wallId, userId);
  const ban = settleWallBan(db, wallId, userId, member);
  return { member, banned: ban.banned };
}

// Shared by station letters and invitation-code generation. Station letters
// also recheck this current account/membership/manager policy at acceptance.
function canIssueWallInvitation(db, wall, userId) {
  if (!wall || wall.status !== 'active' || wall.visibility === 'hidden' || !activeAccount(db, userId)) return false;
  const { member, banned } = membership(db, wall.id, userId);
  if (banned || member?.status !== 'active') return false;
  if (wall.owner_id === userId) return true;
  if (wall.invite_permission === 'all_members') return true;
  return wall.invite_permission === 'managers' && !!db.prepare('SELECT 1 FROM wall_invite_managers WHERE wall_id=? AND user_id=?')
    .get(wall.id, userId);
}

function transaction(db, action) {
  db.exec('SAVEPOINT wall_invitation_action');
  let changed = false;
  try {
    const result = action(() => { changed = true; });
    db.exec('RELEASE SAVEPOINT wall_invitation_action');
    if (changed) db.markDirty?.();
    return result;
  } catch (error) {
    db.exec('ROLLBACK TO SAVEPOINT wall_invitation_action');
    db.exec('RELEASE SAVEPOINT wall_invitation_action');
    throw error;
  }
}

const error = (status, code, message) => ({ status, body: { error: message, code } });
const ok = (body, status = 200) => ({ status, body });
const unavailable = () => error(409, 'INVITATION_UNAVAILABLE', '邀请已失效或不可使用');
const recipientUnavailable = () => error(400, 'RECIPIENT_UNAVAILABLE', '无法邀请该账号，请确认准确的用户名或用户ID');

function loadWall(db, wallId) {
  return db.prepare('SELECT id,name,owner_id,status,visibility,invite_permission FROM walls WHERE id=?').get(wallId);
}

function availableWall(wall) {
  return !!wall && wall.status === 'active' && wall.visibility !== 'hidden';
}

const invitationSelect = `SELECT i.id,i.wall_id,i.issuer_id,i.recipient_id,i.status,i.created_at,i.decided_at,
  w.name AS wall_name,issuer.nickname AS issuer_nickname,recipient.nickname AS recipient_nickname
  FROM wall_invitations i JOIN walls w ON w.id=i.wall_id
  LEFT JOIN users issuer ON issuer.id=i.issuer_id LEFT JOIN users recipient ON recipient.id=i.recipient_id`;

function summary(invitation, sent = false) {
  const output = {
    id: invitation.id,
    wall_id: invitation.wall_id,
    wall_name: invitation.wall_name,
    issuer_id: invitation.issuer_id,
    issuer_nickname: invitation.issuer_nickname || '用户',
    status: invitation.status,
    created_at: invitation.created_at,
    decided_at: invitation.decided_at,
  };
  if (sent) {
    output.recipient_id = invitation.recipient_id;
    output.recipient_nickname = invitation.recipient_nickname || '用户';
  }
  return output;
}

function blocked(db, issuerId, recipientId) {
  return !!db.prepare("SELECT 1 FROM friends WHERE status='blocked' AND ((user_id=? AND friend_id=?) OR (user_id=? AND friend_id=?)) LIMIT 1")
    .get(issuerId, recipientId, recipientId, issuerId);
}

// Invalidation is permanent once observed. Restoring a hidden wall or granting
// an issuer authority again requires a fresh invitation and fresh notification.
function currentInvitation(db, invitation, changed) {
  const wall = loadWall(db, invitation.wall_id);
  if (!availableWall(wall) || !canIssueWallInvitation(db, wall, invitation.issuer_id) ||
      !activeAccount(db, invitation.recipient_id) || blocked(db, invitation.issuer_id, invitation.recipient_id)) {
    db.prepare("UPDATE wall_invitations SET status='invalidated',decided_at=? WHERE id=? AND status='pending'")
      .run(new Date().toISOString(), invitation.id);
    changed();
    invitation.status = 'invalidated';
    return null;
  }
  return wall;
}

function requireActor(db, actorId) {
  return activeAccount(db, actorId) ? null : error(403, 'ACCOUNT_UNAVAILABLE', '账号当前不可用');
}

function canManage(db, wall, userId) {
  const { member, banned } = membership(db, wall.id, userId);
  if (banned || member?.status !== 'active') return false;
  return wall.owner_id === userId || !!db.prepare('SELECT 1 FROM wall_invite_managers WHERE wall_id=? AND user_id=?').get(wall.id, userId);
}

function sendWallInvitation(db, wallId, actorId, target) {
  return transaction(db, changed => {
    const actorError = requireActor(db, actorId);
    if (actorError) return actorError;
    const wall = loadWall(db, wallId);
    if (!availableWall(wall)) return error(404, 'WALL_NOT_FOUND', '校园墙不存在或不可用');
    if (!canIssueWallInvitation(db, wall, actorId)) return error(403, 'PERMISSION_DENIED', '你没有邀请权限');
    // Exact equality only: this endpoint never searches or lists global users.
    const recipient = target.recipient_id
      ? db.prepare('SELECT id FROM users WHERE id=?').get(target.recipient_id)
      : db.prepare('SELECT id FROM users WHERE username=? COLLATE BINARY').get(target.username);
    if (!recipient || recipient.id === actorId || !activeAccount(db, recipient.id) || blocked(db, actorId, recipient.id)) return recipientUnavailable();
    const recipientMembership = membership(db, wall.id, recipient.id);
    if (recipientMembership.banned || (recipientMembership.member && !['pending', 'active'].includes(recipientMembership.member.status))) return recipientUnavailable();
    if (recipientMembership.member?.status === 'active') return error(409, 'ALREADY_MEMBER', '该账号已是校园墙成员');
    const existing = db.prepare("SELECT * FROM wall_invitations WHERE wall_id=? AND recipient_id=? AND status='pending'").get(wallId, recipient.id);
    if (existing && currentInvitation(db, existing, changed)) return error(409, 'INVITATION_PENDING', '该账号已有待处理的邀请');
    const invitationId = db.prepare("INSERT INTO wall_invitations (wall_id,issuer_id,recipient_id,created_at) VALUES (?,?,?,?)")
      .run(wallId, actorId, recipient.id, new Date().toISOString()).lastInsertRowid;
    db.prepare("INSERT INTO messages (sender_id,receiver_id,wall_id,type,title,content,link) VALUES (NULL,?,?,'system',?,?,?)")
      .run(recipient.id, wallId, '校园墙邀请', '你收到了一份校园墙加入邀请，请前往校园墙邀请列表查看并决定是否加入。', '/walls?tab=invitations');
    changed();
    return ok({ invitation: summary(db.prepare(invitationSelect + ' WHERE i.id=?').get(invitationId), true) });
  });
}

function receivedWallInvitations(db, actorId) {
  return transaction(db, changed => {
    const actorError = requireActor(db, actorId);
    if (actorError) return actorError;
    const rows = db.prepare(invitationSelect + " WHERE i.recipient_id=? AND i.status='pending' ORDER BY i.id DESC LIMIT 100").all(actorId);
    const invitations = [];
    for (const row of rows) {
      if (!currentInvitation(db, row, changed)) continue;
      const current = membership(db, row.wall_id, actorId);
      if (!current.banned) invitations.push(summary(row));
    }
    return ok({ invitations });
  });
}

function sentWallInvitations(db, wallId, actorId) {
  return transaction(db, changed => {
    const actorError = requireActor(db, actorId);
    if (actorError) return actorError;
    const wall = loadWall(db, wallId);
    if (!availableWall(wall)) return error(404, 'WALL_NOT_FOUND', '校园墙不存在或不可用');
    const all = canManage(db, wall, actorId);
    const current = membership(db, wallId, actorId);
    if (!all && (current.banned || current.member?.status !== 'active')) return error(403, 'PERMISSION_DENIED', '你没有查看邀请的权限');
    const rows = db.prepare(invitationSelect + ' WHERE i.wall_id=?' + (all ? '' : ' AND i.issuer_id=?') + ' ORDER BY i.id DESC LIMIT 100')
      .all(...(all ? [wallId] : [wallId, actorId]));
    for (const row of rows) {
      if (row.status === 'pending' && !currentInvitation(db, row, changed)) {
        row.decided_at = db.prepare('SELECT decided_at FROM wall_invitations WHERE id=?').get(row.id).decided_at;
      }
    }
    return ok({ invitations: rows.map(row => summary(row, true)) });
  });
}

function decideWallInvitation(db, invitationId, actorId, decision) {
  return transaction(db, changed => {
    const actorError = requireActor(db, actorId);
    if (actorError) return actorError;
    // Binding the recipient in the query prevents invitation-ID probes from
    // revealing the wall, participants, state or whether an invitation exists.
    const invitation = db.prepare(invitationSelect + ' WHERE i.id=? AND i.recipient_id=?').get(invitationId, actorId);
    if (!invitation) return error(404, 'INVITATION_NOT_FOUND', '邀请不存在');
    if (invitation.status !== 'pending') return unavailable();
    if (decision === 'decline') {
      db.prepare("UPDATE wall_invitations SET status='declined',decided_at=? WHERE id=? AND status='pending'")
        .run(new Date().toISOString(), invitationId);
      changed();
      return ok({ message: '已拒绝邀请', status: 'declined' });
    }
    const wall = currentInvitation(db, invitation, changed);
    if (!wall) return unavailable();
    const current = membership(db, wall.id, actorId);
    if (current.banned) return error(403, 'BANNED', '你已被该校园墙封禁');
    if (current.member && !['pending', 'active'].includes(current.member.status)) return unavailable();
    if (!current.member) {
      db.prepare("INSERT INTO wall_members (wall_id,user_id,wall_role,status) VALUES (?,?,'member','active')").run(wall.id, actorId);
    } else if (current.member.status === 'pending') {
      // A pending request cannot retain a privileged role from malformed data.
      db.prepare("UPDATE wall_members SET status='active',wall_role='member',wall_ban_until='',wall_ban_reason='' WHERE id=? AND status='pending'")
        .run(current.member.id);
    }
    db.prepare("UPDATE wall_invitations SET status='accepted',decided_at=? WHERE id=? AND status='pending'")
      .run(new Date().toISOString(), invitationId);
    changed();
    return ok({ message: '已加入校园墙', status: 'active', wall: { id: wall.id, name: wall.name } });
  });
}

module.exports = {
  migrateWallInvitations, canIssueWallInvitation,
  sendWallInvitation, receivedWallInvitations, sentWallInvitations, decideWallInvitation,
};
