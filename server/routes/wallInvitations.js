'use strict';

const express = require('express');
const { authRequired } = require('../middleware/auth');
const {
  sendWallInvitation, receivedWallInvitations, sentWallInvitations, decideWallInvitation,
} = require('../lib/wallInvitations');

const router = express.Router();

function positiveId(raw) {
  if (!['string', 'number'].includes(typeof raw) || !/^[1-9][0-9]*$/.test(String(raw))) return 0;
  const id = Number(raw);
  return Number.isSafeInteger(id) ? id : 0;
}

function respond(action) {
  return (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const result = action(req);
      return res.status(result.status).json(result.body);
    } catch (error) { return next(error); }
  };
}

function invalidId() {
  return { status: 400, body: { error: 'ID 无效', code: 'INVALID_ID' } };
}

// Registered before walls.js so its /:id route cannot capture "invitations".
router.get('/invitations', authRequired, respond(req => receivedWallInvitations(req.db, req.user.id)));

router.post('/:id/invitations', authRequired, respond(req => {
  const wallId = positiveId(req.params.id);
  if (!wallId) return invalidId();
  const body = req.body;
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { status: 400, body: { error: '请提供一个准确的用户名或用户ID', code: 'INVALID_RECIPIENT' } };
  }
  const hasId = body.recipient_id !== undefined;
  const hasUsername = body.username !== undefined;
  const recipientId = hasId ? positiveId(body.recipient_id) : 0;
  const username = typeof body.username === 'string' ? body.username.trim() : '';
  if (hasId === hasUsername || (hasId && !recipientId) || (hasUsername && (!username || username.length > 64))) {
    return { status: 400, body: { error: '请提供一个准确的用户名或用户ID', code: 'INVALID_RECIPIENT' } };
  }
  return sendWallInvitation(req.db, wallId, req.user.id, hasId ? { recipient_id: recipientId } : { username });
}));

router.get('/:id/invitations', authRequired, respond(req => {
  const wallId = positiveId(req.params.id);
  return wallId ? sentWallInvitations(req.db, wallId, req.user.id) : invalidId();
}));

for (const decision of ['accept', 'decline']) {
  router.post('/invitations/:inviteId/' + decision, authRequired, respond(req => {
    const id = positiveId(req.params.inviteId);
    return id ? decideWallInvitation(req.db, id, req.user.id, decision) : invalidId();
  }));
}

module.exports = router;
