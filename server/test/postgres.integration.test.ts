import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { test } from 'node:test';
import { PostgresStore } from '../src/postgresStore.js';
import { hashOpaqueToken } from '../src/crypto.js';

const connectionString = process.env.TEST_DATABASE_URL;

test('PostgreSQL persists auth, roles, reporting, RSVPs, audited management, and redemptions', {
  skip: !connectionString,
}, async () => {
  const pool = new Pool({ connectionString });
  const store = new PostgresStore(pool);
  const userId = randomUUID();
  const adminId = randomUUID();
  const socialUserId = randomUUID();
  const lateUserId = randomUUID();
  const email = `integration-${userId}@example.test`;
  const adminEmail = `integration-admin-${adminId}@example.test`;
  const eventId = `integration-${userId.slice(0, 8)}`;
  const pastEventId = `past-${userId.slice(0, 8)}`;
  const monthlyEventId = `monthly-${userId.slice(0, 8)}`;
  const bracketEventId = `bracket-${userId.slice(0, 8)}`;
  const expiredBracketEventId = `expired-bracket-${userId.slice(0, 8)}`;
  const reminderEventId = `reminder-${userId.slice(0, 8)}`;
  const checkInEventId = `checkin-${userId.slice(0, 8)}`;
  const rewardId = `integration-${userId.slice(0, 8)}`;
  const socialNonceHashes: string[] = [];
  const tokenHash = () => randomBytes(32).toString('hex');

  try {
    const user = await store.createUser(userId, 'Integration Member', email, 'argon2-hash');
    assert.ok(user);
    assert.equal(user.role, 'member');
    const admin = await store.createUser(adminId, 'Integration Admin', adminEmail, 'argon2-hash');
    assert.ok(admin);
    await pool.query('UPDATE users SET role = $2 WHERE id = $1', [adminId, 'admin']);
    assert.deepEqual(await store.getNotificationPreferences(userId), {
      rsvpUpdatesEnabled: true,
      eventChangesEnabled: true,
      rewardsEnabled: true,
      announcementsEnabled: true,
      pushEnabled: true,
      reminderSchedule: '24h',
    });
    const idea = await store.submitEventIdea(
      userId,
      'Community garden picnic',
      'A neighborhood meal with locally grown ingredients.',
    );
    assert.equal(idea.status, 'pending');
    assert.deepEqual((await store.listEventIdeas(userId)).ideas, []);
    assert.equal((await store.listEventIdeas(userId)).mySubmissions[0].id, idea.id);
    await store.publishEventIdea(adminId, idea.id);
    assert.ok((await store.listUserBadges(userId))
      .find(badge => badge.id === 'community-voice')?.earnedAt);
    await Promise.all([
      store.castEventIdeaVote(userId, idea.id),
      store.castEventIdeaVote(userId, idea.id),
      store.castEventIdeaVote(adminId, idea.id),
    ]);
    let ideasBoard = await store.listEventIdeas(userId);
    assert.equal(ideasBoard.ideas[0].voteCount, 2);
    assert.equal(ideasBoard.ideas[0].hasVoted, true);
    const staffIdeas = await store.listStaffEventIdeas();
    assert.equal(staffIdeas.find(item => item.id === idea.id)?.submitter.email, email);
    assert.equal('voters' in staffIdeas[0], false);
    await store.removeEventIdeaVote(userId, idea.id);
    ideasBoard = await store.listEventIdeas(userId);
    assert.equal(ideasBoard.ideas[0].voteCount, 1);
    assert.equal(ideasBoard.ideas[0].hasVoted, false);
    for (let index = 0; index < 5; index += 1) {
      const ballotIdea = await store.submitEventIdea(
        userId,
        `Integration Ballot Idea ${index + 1}`,
        'A distinct published idea for testing community voting progress.',
      );
      await store.publishEventIdea(adminId, ballotIdea.id);
      await store.castEventIdeaVote(userId, ballotIdea.id);
      if (index === 0) await store.castEventIdeaVote(userId, ballotIdea.id);
      const badge = (await store.listUserBadges(userId))
        .find(item => item.id === 'community-ballot');
      assert.equal(badge?.progress, index + 1);
      assert.equal(Boolean(badge?.earnedAt), index === 4);
    }
    await store.closeEventIdeaVoting(adminId, idea.id);
    ideasBoard = await store.listEventIdeas(userId);
    assert.equal(ideasBoard.ideas[0].status, 'closed');
    assert.equal(ideasBoard.ideas[0].voteCount, 1);
    await assert.rejects(() => store.castEventIdeaVote(userId, idea.id), /Voting is closed/);
    const rejectedIdea = await store.submitEventIdea(adminId, 'Seasonal cooking workshop', 'A practical cooking class.');
    await store.rejectEventIdea(adminId, rejectedIdea.id);
    assert.equal((await store.listEventIdeas(adminId)).mySubmissions[0].status, 'rejected');

    const expoToken = `ExponentPushToken[${randomUUID()}]`;
    await store.registerPushToken(userId, expoToken, 'ios');
    assert.equal(await store.createUser(randomUUID(), 'Duplicate', email.toUpperCase(), 'hash'), null);
    assert.equal((await store.findUserByEmail(email))?.id, userId);

    const verificationHash = tokenHash();
    await store.issueEmailToken(userId, 'verify_email', verificationHash, new Date(Date.now() + 60_000));
    assert.equal(await store.verifyEmail(email, verificationHash), true);
    assert.ok((await store.findUserByEmail(email))?.emailVerifiedAt);

    const socialNonce = randomBytes(32).toString('base64url');
    const socialNonceHash = hashOpaqueToken(socialNonce);
    socialNonceHashes.push(socialNonceHash);
    await store.issueSocialNonce('google', socialNonceHash, new Date(Date.now() + 5 * 60_000));
    const missingSocialName = await store.resolveSocialIdentity({
      id: socialUserId,
      provider: 'google',
      subject: `google-${socialUserId}`,
      email: `social-${socialUserId}@example.test`,
      emailVerified: true,
      name: null,
      nonceHash: socialNonceHash,
    });
    assert.deepEqual(missingSocialName, { kind: 'profile_required' });
    const socialUser = await store.resolveSocialIdentity({
      id: socialUserId,
      provider: 'google',
      subject: `google-${socialUserId}`,
      email: `social-${socialUserId}@example.test`,
      emailVerified: true,
      name: 'Social Integration Member',
      nonceHash: socialNonceHash,
    });
    assert.equal(socialUser.kind, 'authenticated');
    if (socialUser.kind !== 'authenticated') return;
    assert.equal(socialUser.user.passwordHash, null);
    assert.equal(socialUser.user.role, 'member');
    assert.ok(socialUser.user.emailVerifiedAt);

    const linkedNonceHash = hashOpaqueToken(randomBytes(32).toString('base64url'));
    socialNonceHashes.push(linkedNonceHash);
    await store.issueSocialNonce('apple', linkedNonceHash, new Date(Date.now() + 5 * 60_000));
    const linkedIdentity = await store.resolveSocialIdentity({
      id: randomUUID(),
      provider: 'apple',
      subject: `apple-${userId}`,
      email: email.toUpperCase(),
      emailVerified: true,
      name: null,
      nonceHash: linkedNonceHash,
    });
    assert.equal(linkedIdentity.kind, 'authenticated');
    if (linkedIdentity.kind !== 'authenticated') return;
    assert.equal(linkedIdentity.user.id, userId);
    const conflictingAppleNonceHash = hashOpaqueToken(randomBytes(32).toString('base64url'));
    socialNonceHashes.push(conflictingAppleNonceHash);
    await store.issueSocialNonce('apple', conflictingAppleNonceHash, new Date(Date.now() + 5 * 60_000));
    await assert.rejects(
      () => store.resolveSocialIdentity({
        id: randomUUID(),
        provider: 'apple',
        subject: `different-apple-${userId}`,
        email,
        emailVerified: true,
        name: null,
        nonceHash: conflictingAppleNonceHash,
      }),
      { code: 'social_identity_conflict' },
    );
    const returningAppleNonceHash = hashOpaqueToken(randomBytes(32).toString('base64url'));
    socialNonceHashes.push(returningAppleNonceHash);
    await store.issueSocialNonce('apple', returningAppleNonceHash, new Date(Date.now() + 5 * 60_000));
    const returningAppleIdentity = await store.resolveSocialIdentity({
      id: randomUUID(),
      provider: 'apple',
      subject: `apple-${userId}`,
      email: null,
      emailVerified: false,
      name: null,
      nonceHash: returningAppleNonceHash,
    });
    assert.equal(returningAppleIdentity.kind, 'authenticated');
    if (returningAppleIdentity.kind !== 'authenticated') return;
    assert.equal(returningAppleIdentity.user.id, userId);

    const accessHash = tokenHash();
    const refreshHash = tokenHash();
    const account = await store.createSession(
      randomUUID(),
      userId,
      accessHash,
      refreshHash,
      new Date(Date.now() + 15 * 60_000),
      new Date(Date.now() + 30 * 24 * 60 * 60_000),
    );
    assert.equal(account.rewardPoints, 0);
    assert.equal(account.role, 'member');
    assert.equal((await store.findAccountByAccessTokenHash(accessHash))?.id, userId);

    const resetHash = tokenHash();
    await store.issueEmailToken(userId, 'reset_password', resetHash, new Date(Date.now() + 60_000));
    assert.equal(await store.resetPassword(email, resetHash, 'new-argon2-hash'), true);
    assert.equal(await store.findAccountByAccessTokenHash(accessHash), null);

    await pool.query(
      `INSERT INTO points_ledger (id, user_id, delta, entry_type)
       VALUES ($1, $2, $3, 'admin_credit')`,
      [randomUUID(), userId, 250],
    );
    const pointsNotifications = await store.listNotifications(userId, 10, 0);
    assert.ok(pointsNotifications.items.some(item => item.type === 'points_earned'));
    assert.ok(pointsNotifications.unreadCount > 0);
    const queuedPointPushes = await store.claimPushDeliveries(10);
    assert.ok(queuedPointPushes.some(item => item.token === expoToken));
    if (queuedPointPushes[0]) {
      await store.markPushDeliverySubmitted(queuedPointPushes[0].id, `test-ticket-${randomUUID()}`);
    }
    const initialSummary = await store.getPointsSummary();
    assert.ok(initialSummary.totalUsers >= 2);
    assert.ok(initialSummary.totalPoints >= 250);
    assert.equal((await store.getUserPoints(userId, 10, 0)).balance, 250);

    const coffee = await store.redeem(userId, 'coffee', 'integration-coffee');
    assert.equal(coffee.kind, 'redeemed');
    if (coffee.kind !== 'redeemed') return;
    assert.equal(coffee.balance, 150);
    assert.equal(coffee.alreadyApplied, false);

    const duplicateCoffee = await store.redeem(userId, 'coffee', 'integration-coffee');
    assert.equal(duplicateCoffee.kind, 'redeemed');
    if (duplicateCoffee.kind !== 'redeemed') return;
    assert.equal(duplicateCoffee.redemptionId, coffee.redemptionId);
    assert.equal(duplicateCoffee.balance, 150);
    assert.equal(duplicateCoffee.alreadyApplied, true);

    const pastry = await store.redeem(userId, 'pastry', 'integration-pastry');
    assert.equal(pastry.kind, 'redeemed');
    if (pastry.kind !== 'redeemed') return;
    assert.equal(pastry.balance, 0);
    assert.ok((await store.listNotifications(userId, 10, 0)).items.some(item => item.type === 'reward_redeemed'));

    assert.deepEqual(await store.redeem(userId, 'lunch', 'integration-lunch'), {
      kind: 'insufficient_points',
      balance: 0,
    });
    assert.deepEqual(await store.redeem(userId, 'unknown', 'integration-unknown'), {
      kind: 'reward_unavailable',
    });

    await store.createEvent(adminId, {
      id: eventId,
      title: 'Integration Event',
      startsAt: '2027-03-07T16:30:00.000Z',
      description: 'Capacity and attendee test.',
      tag: 'TEST',
      capacity: 1,
      attendancePoints: 10,
      rsvpOpen: true,
      bracketEnabled: false,
      recurrence: 'weekly',
      recurrenceUntil: null,
    });
    const reminderStart = new Date(Date.now() + 30 * 60_000).toISOString();
    await store.createEvent(adminId, {
      id: reminderEventId,
      title: 'Integration Reminder Event',
      startsAt: reminderStart,
      description: 'Reminder scheduling test.',
      tag: 'TEST',
      capacity: null,
      attendancePoints: 10,
      rsvpOpen: true,
      bracketEnabled: false,
      recurrence: 'none',
      recurrenceUntil: null,
    });
    const checkInStart = new Date(Date.now() + 5 * 60_000).toISOString();
    await store.createEvent(adminId, {
      id: checkInEventId,
      title: 'Integration Check-in Event',
      startsAt: checkInStart,
      description: 'QR check-in, points, and badge persistence test.',
      tag: 'CHECKIN',
      capacity: null,
      attendancePoints: 37,
      rsvpOpen: true,
      bracketEnabled: false,
      recurrence: 'none',
      recurrenceUntil: null,
    });
    await pool.query(
      `INSERT INTO event_checkins (id, event_id, occurrence_start, user_id, points_awarded)
       SELECT gen_random_uuid(), $1, occurrence_start, $2, 0
       FROM (
         SELECT (DATE_TRUNC('week', $3::TIMESTAMPTZ AT TIME ZONE 'America/New_York')
                 - INTERVAL '2 weeks' + INTERVAL '2 days' + INTERVAL '12 hours')
                AT TIME ZONE 'America/New_York' AS occurrence_start
         UNION
         SELECT (DATE_TRUNC('week', $3::TIMESTAMPTZ AT TIME ZONE 'America/New_York')
                 - INTERVAL '1 week' + INTERVAL '2 days' + INTERVAL '12 hours')
                AT TIME ZONE 'America/New_York'
         UNION
         SELECT (DATE_TRUNC('month', $3::TIMESTAMPTZ AT TIME ZONE 'America/New_York')
                 - INTERVAL '2 months' + INTERVAL '15 days' + INTERVAL '12 hours')
                AT TIME ZONE 'America/New_York'
         UNION
         SELECT (DATE_TRUNC('month', $3::TIMESTAMPTZ AT TIME ZONE 'America/New_York')
                 - INTERVAL '1 month' + INTERVAL '15 days' + INTERVAL '12 hours')
                AT TIME ZONE 'America/New_York'
       ) history` ,
      [checkInEventId, userId, checkInStart],
    );
    const visibleCheckInEvent = (await store.listEvents(userId))
      .find(event => event.id === checkInEventId);
    assert.equal(visibleCheckInEvent?.attendancePoints, 37);
    const checkInCode = await store.createEventCheckInCode(adminId, checkInEventId, checkInStart);
    assert.equal(checkInCode.attendancePoints, 37);
    const checkInResult = await store.checkInEvent(userId, checkInCode.token);
    assert.equal(checkInResult.attendancePoints, 37);
    assert.equal(checkInResult.alreadyApplied, false);
    assert.ok(checkInResult.badgesAwarded.some(badge => badge.id === 'first-event'));
    assert.ok(checkInResult.badgesAwarded.some(badge => badge.id === 'weekly-roots'));
    assert.ok(checkInResult.badgesAwarded.some(badge => badge.id === 'steady-roots'));
    const repeatedCheckIn = await store.checkInEvent(userId, checkInCode.token);
    assert.equal(repeatedCheckIn.attendancePoints, 0);
    assert.equal(repeatedCheckIn.alreadyApplied, true);
    assert.equal(repeatedCheckIn.balance, 37);
    assert.ok((await store.listUserBadges(userId)).find(badge => badge.id === 'first-event')?.earnedAt);
    const checkInBadges = await store.listUserBadges(userId);
    assert.equal(checkInBadges.find(badge => badge.id === 'weekly-roots')?.progress, 3);
    assert.equal(checkInBadges.find(badge => badge.id === 'steady-roots')?.progress, 3);
    assert.ok((await store.listNotifications(userId, 50, 0)).items.some(
      item => item.type === 'points_earned' && item.body.includes('Integration Check-in Event'),
    ));
    await store.updateNotificationPreferences(userId, {
      rsvpUpdatesEnabled: true,
      eventChangesEnabled: true,
      rewardsEnabled: true,
      announcementsEnabled: true,
      pushEnabled: true,
      reminderSchedule: '1h',
    });
    await store.rsvpToEvent(userId, reminderEventId, reminderStart);
    await store.enqueueDueEventReminders();
    await store.enqueueDueEventReminders();
    const reminderNotifications = (await store.listNotifications(userId, 50, 0)).items
      .filter(item => item.type === 'event_reminder');
    assert.equal(reminderNotifications.length, 1);

    const firstOccurrence = '2027-03-07T16:30:00.000Z';
    const secondOccurrence = '2027-03-14T15:30:00.000Z';
    const rsvpAttempts = await Promise.allSettled([
      store.rsvpToEvent(userId, eventId, firstOccurrence),
      store.rsvpToEvent(adminId, eventId, firstOccurrence),
    ]);
    assert.equal(
      rsvpAttempts.filter(result => result.status === 'fulfilled' && result.value === 'rsvped').length,
      1,
    );
    assert.equal(
      rsvpAttempts.filter(result => result.status === 'rejected' && result.reason.code === 'event_full').length,
      1,
    );
    const firstOccurrenceWinner = rsvpAttempts[0].status === 'fulfilled' ? userId : adminId;
    const secondOccurrenceUser = firstOccurrenceWinner === userId ? adminId : userId;
    assert.equal(await store.rsvpToEvent(secondOccurrenceUser, eventId, secondOccurrence), 'rsvped');
    const eventList = await store.listEvents(userId);
    const event = eventList.find(item => item.id === eventId && item.occurrenceStart === firstOccurrence);
    assert.equal(event?.reserved, firstOccurrenceWinner === userId);
    assert.ok(eventList.some(item => item.id === eventId && item.occurrenceStart === secondOccurrence));
    const attendees = await store.listEventAttendees(eventId, firstOccurrence, 10, 0);
    assert.equal(attendees.total, 1);
    assert.ok(['Integration Member', 'Integration Admin'].includes(attendees.attendees[0].name));
    assert.equal('email' in attendees.attendees[0], false);

    const publishedAnnouncement = await store.createAnnouncement(
      adminId,
      'Integration announcement',
      'This update is for the event attendees.',
      { type: 'event', eventId, occurrenceStart: firstOccurrence },
      'integration-announcement-key',
    );
    assert.deepEqual(publishedAnnouncement, { recipients: 1, alreadyApplied: false });
    assert.deepEqual(await store.createAnnouncement(
      adminId,
      'Integration announcement',
      'This update is for the event attendees.',
      { type: 'event', eventId, occurrenceStart: firstOccurrence },
      'integration-announcement-key',
    ), { recipients: 1, alreadyApplied: true });
    const secondAttendees = await store.listEventAttendees(eventId, secondOccurrence, 10, 0);
    assert.equal(secondAttendees.total, 1);

    await store.createEvent(adminId, {
      id: pastEventId,
      title: 'Past Integration Event',
      startsAt: '2026-03-07T16:30:00.000Z',
      description: 'Past calendar occurrence and RSVP cutoff test.',
      tag: 'TEST',
      capacity: null,
      attendancePoints: 10,
      rsvpOpen: true,
      bracketEnabled: false,
      recurrence: 'none',
      recurrenceUntil: null,
    });
    const pastMonthEvents = await store.listEventsForMonth(userId, '2026-03-01');
    assert.ok(pastMonthEvents.some(item => item.id === pastEventId));
    await assert.rejects(
      () => store.rsvpToEvent(userId, pastEventId, '2026-03-07T16:30:00.000Z'),
      { code: 'rsvp_closed' },
    );

    await assert.rejects(
      () => store.updateEvent(adminId, eventId, {
        id: eventId,
        title: 'Updated Integration Event',
        startsAt: '2027-03-07T17:30:00.000Z',
        description: 'Updated capacity and attendee test.',
        tag: 'TEST',
        capacity: 1,
        attendancePoints: 10,
        rsvpOpen: true,
        bracketEnabled: false,
        recurrence: 'weekly',
        recurrenceUntil: null,
      }),
      { code: 'event_schedule_conflict' },
    );

    await store.updateEvent(adminId, eventId, {
      id: eventId,
      title: 'Updated Integration Event',
      startsAt: '2027-03-07T16:30:00.000Z',
      description: 'Updated capacity and attendee test.',
      tag: 'TEST',
      capacity: 1,
      attendancePoints: 10,
      rsvpOpen: false,
      bracketEnabled: false,
      recurrence: 'weekly',
      recurrenceUntil: null,
    });
    assert.equal((await store.listAdminEvents()).find(item => item.id === eventId)?.rsvpOpen, false);
    await store.archiveEvent(adminId, eventId);
    assert.equal((await store.listAdminEvents()).find(item => item.id === eventId)?.active, false);

    await store.createUser(lateUserId, 'Late Bracket Member', `late-bracket-${lateUserId}@example.test`, 'argon2-hash');
    let bracketOccurrence = new Date(Date.now() + 60 * 60_000).toISOString();
    await store.createEvent(adminId, {
      id: bracketEventId,
      title: 'Weekly Pool Tournament',
      startsAt: bracketOccurrence,
      description: 'Occurrence-specific pool bracket test.',
      tag: 'POOL',
      capacity: 4,
      attendancePoints: 10,
      rsvpOpen: false,
      bracketEnabled: true,
      recurrence: 'weekly',
      recurrenceUntil: null,
    });
    await Promise.all([
      store.rsvpToEvent(userId, bracketEventId, bracketOccurrence),
      store.rsvpToEvent(adminId, bracketEventId, bracketOccurrence),
      store.rsvpToEvent(socialUserId, bracketEventId, bracketOccurrence),
    ]);
    const guest = await store.addBracketGuest(adminId, bracketEventId, bracketOccurrence, 'App-less Guest');
    await assert.rejects(
      () => store.addBracketGuest(adminId, bracketEventId, bracketOccurrence, 'Over-capacity Guest'),
      { code: 'event_full' },
    );
    const beforeDraw = await store.getEventBracket(bracketEventId, bracketOccurrence);
    assert.equal(beforeDraw.status, 'not_started');
    assert.equal(beforeDraw.participantCount, 4);
    assert.equal(beforeDraw.entrants.length, 0);
    assert.equal((await store.listBracketGuests(bracketEventId, bracketOccurrence))[0].id, guest.id);

    const closedOccurrence = new Date(Date.now() - 1_000).toISOString();
    await pool.query('UPDATE events SET starts_at = $1 WHERE id = $2', [closedOccurrence, bracketEventId]);
    await pool.query(
      'UPDATE event_rsvps SET occurrence_start = $1 WHERE event_id = $2 AND occurrence_start = $3',
      [closedOccurrence, bracketEventId, bracketOccurrence],
    );
    await pool.query(
      'UPDATE event_bracket_guests SET occurrence_start = $1 WHERE event_id = $2 AND occurrence_start = $3',
      [closedOccurrence, bracketEventId, bracketOccurrence],
    );
    bracketOccurrence = closedOccurrence;
    await assert.rejects(
      () => store.rsvpToEvent(lateUserId, bracketEventId, bracketOccurrence),
      { code: 'rsvp_closed' },
    );

    await Promise.all([store.finalizeDueBrackets(), store.finalizeDueBrackets()]);
    const firstDraw = await store.getEventBracket(bracketEventId, bracketOccurrence);
    assert.equal(firstDraw.status, 'drawn');
    assert.equal(firstDraw.participantCount, 4);
    assert.ok(firstDraw.entrants.some(entrant => entrant.entrantId === guest.id && entrant.userId === null));
    const activeOccurrence = (await store.listEvents(userId))
      .find(item => item.id === bracketEventId && item.occurrenceStart === bracketOccurrence);
    assert.equal(activeOccurrence?.bracketStatus, 'drawn');
    assert.equal(activeOccurrence?.bracketParticipantCount, 4);
    assert.deepEqual(firstDraw.rounds.map(round => round.length), [2, 1]);
    assert.ok(firstDraw.rounds[0].every(match => match.playerOne && match.playerTwo));

    const guestMatch = firstDraw.rounds[0].find(match =>
      match.playerOne?.entrantId === guest.id || match.playerTwo?.entrantId === guest.id);
    assert.ok(guestMatch);
    const afterGuestWin = await store.recordBracketWinner(
      adminId, bracketEventId, bracketOccurrence, guestMatch.id, guest.id,
    );
    assert.ok(afterGuestWin.rounds[1][0].playerOne?.entrantId === guest.id ||
      afterGuestWin.rounds[1][0].playerTwo?.entrantId === guest.id);

    const otherMatch = firstDraw.rounds[0].find(match => match.id !== guestMatch.id);
    assert.ok(otherMatch?.playerOne);
    const afterOtherWin = await store.recordBracketWinner(
      adminId, bracketEventId, bracketOccurrence, otherMatch.id, otherMatch.playerOne.entrantId,
    );
    const finalMatch = afterOtherWin.rounds[1][0];
    assert.ok(finalMatch.playerOne);
    assert.ok(finalMatch.playerTwo);
    const completed = await store.recordBracketWinner(
      adminId, bracketEventId, bracketOccurrence, finalMatch.id, finalMatch.playerTwo.entrantId,
    );
    assert.equal(completed.status, 'drawn');
    assert.equal(completed.championEntrantId, finalMatch.playerTwo.entrantId);
    const correctedFinal = await store.recordBracketWinner(
      adminId, bracketEventId, bracketOccurrence, finalMatch.id, finalMatch.playerOne.entrantId,
    );
    assert.equal(correctedFinal.status, 'drawn');
    assert.equal(correctedFinal.championEntrantId, finalMatch.playerOne.entrantId);

    const alternateGuestWinner = guestMatch.playerOne?.entrantId === guest.id
      ? guestMatch.playerTwo?.entrantId
      : guestMatch.playerOne?.entrantId;
    assert.ok(alternateGuestWinner);
    const correctedSemifinal = await store.recordBracketWinner(
      adminId, bracketEventId, bracketOccurrence, guestMatch.id, alternateGuestWinner,
    );
    assert.equal(correctedSemifinal.status, 'drawn');
    assert.equal(correctedSemifinal.rounds[1][0].winnerEntrantId, null);
    assert.equal(correctedSemifinal.championEntrantId, null);
    const repickedFinal = correctedSemifinal.rounds[1][0];
    assert.ok(repickedFinal.playerOne);
    const correctedAgain = await store.recordBracketWinner(
      adminId, bracketEventId, bracketOccurrence, repickedFinal.id, repickedFinal.playerOne.entrantId,
    );
    assert.equal(correctedAgain.status, 'drawn');
    assert.equal(correctedAgain.championEntrantId, repickedFinal.playerOne.entrantId);
    assert.equal((await store.drawEventBracket(adminId, bracketEventId, bracketOccurrence)).status, 'drawn');
    assert.equal((await store.listEvents(userId)).some(item =>
      item.id === bracketEventId && item.occurrenceStart === bracketOccurrence && item.bracketStatus === 'drawn'), true);

    const expiredOccurrence = new Date(Date.now() - 48 * 60 * 60_000).toISOString();
    await store.createEvent(adminId, {
      id: expiredBracketEventId,
      title: 'Expired Integration Bracket',
      startsAt: expiredOccurrence,
      description: 'Following-day bracket closure test.',
      tag: 'TEST',
      capacity: null,
      attendancePoints: 10,
      rsvpOpen: true,
      bracketEnabled: true,
      recurrence: 'none',
      recurrenceUntil: null,
    });
    await pool.query(
      `INSERT INTO event_rsvps (event_id, occurrence_start, user_id)
       VALUES ($1, $2, $3)`,
      [expiredBracketEventId, expiredOccurrence, userId],
    );
    await store.finalizeDueBrackets();
    const expiredBracket = await store.getEventBracket(expiredBracketEventId, expiredOccurrence);
    assert.equal(expiredBracket.status, 'completed');
    await assert.rejects(
      () => store.recordBracketWinner(
        adminId,
        expiredBracketEventId,
        expiredOccurrence,
        randomUUID(),
        userId,
      ),
      { code: 'bracket_completed_conflict' },
    );

    const nextOccurrenceResult = await pool.query<{ occurrence_start: Date }>(
      `SELECT (
         (($1::TIMESTAMPTZ AT TIME ZONE 'America/New_York') + INTERVAL '1 week')
         AT TIME ZONE 'America/New_York'
       ) AS occurrence_start`,
      [bracketOccurrence],
    );
    const nextBracketOccurrence = nextOccurrenceResult.rows[0].occurrence_start.toISOString();
    await store.rsvpToEvent(userId, bracketEventId, nextBracketOccurrence);
    const independentOccurrence = await store.getEventBracket(bracketEventId, nextBracketOccurrence);
    assert.equal(independentOccurrence.status, 'not_started');
    assert.equal(independentOccurrence.participantCount, 1);
    assert.equal(independentOccurrence.entrants.length, 0);

    await store.createEvent(adminId, {
      id: monthlyEventId,
      title: 'Integration Monthly Event',
      startsAt: '2027-01-31T16:00:00.000Z',
      description: 'Monthly recurrence end-of-month test.',
      tag: 'TEST',
      capacity: null,
      attendancePoints: 10,
      rsvpOpen: true,
      bracketEnabled: false,
      recurrence: 'monthly',
      recurrenceUntil: '2027-04-30',
    });
    assert.equal(
      (await store.listAdminEvents()).find(item => item.id === monthlyEventId)?.recurrenceUntil,
      '2027-04-30',
    );
    const monthlyOccurrences = (await store.listEvents(userId))
      .filter(item => item.id === monthlyEventId)
      .map(item => item.occurrenceStart);
    assert.deepEqual(monthlyOccurrences, [
      '2027-01-31T16:00:00.000Z',
      '2027-02-28T16:00:00.000Z',
      '2027-03-31T15:00:00.000Z',
      '2027-04-30T15:00:00.000Z',
    ]);
    assert.equal(
      await store.rsvpToEvent(userId, monthlyEventId, '2027-02-28T16:00:00.000Z'),
      'rsvped',
    );
    await assert.rejects(
      () => store.rsvpToEvent(userId, monthlyEventId, '2027-04-29T16:00:00.000Z'),
      { code: 'event_occurrence_not_found' },
    );

    await store.assignUserRole(adminId, userId, 'staff');
    assert.equal((await store.findUserByEmail(email))?.role, 'staff');
    const search = await store.searchUsers('integration-', 10, 0);
    assert.ok(search.users.some(item => item.id === userId && item.role === 'staff'));
    assert.equal((await store.getUserPoints(userId, 10, 0)).balance, 0);

    const createdReward = await store.createReward(adminId, {
      id: rewardId,
      name: 'Integration Reward',
      pointsCost: 50,
      icon: '🎁',
    });
    assert.equal(createdReward.active, true);
    const updatedReward = await store.updateReward(adminId, rewardId, {
      name: 'Updated Integration Reward',
      pointsCost: 75,
      icon: '🎁',
    });
    assert.equal(updatedReward.pointsCost, 75);
    await store.archiveReward(adminId, rewardId);
    assert.equal((await store.listAdminRewards()).find(item => item.id === rewardId)?.active, false);

    const audit = await pool.query<{ total: string }>(
      'SELECT COUNT(*)::TEXT AS total FROM admin_audit_log WHERE actor_user_id = $1',
      [adminId],
    );
    assert.ok(Number(audit.rows[0].total) >= 7);
  } finally {
    await pool.query('DELETE FROM admin_audit_log WHERE actor_user_id = ANY($1::UUID[])', [[userId, adminId]]);
    await pool.query('DELETE FROM staff_announcements WHERE actor_id = ANY($1::UUID[])', [[userId, adminId]]);
    await pool.query(
      'DELETE FROM admin_audit_log WHERE target_type = $1 AND target_id LIKE $2',
      ['event_occurrence', `${bracketEventId}:%`],
    );
    await pool.query(
      'DELETE FROM admin_audit_log WHERE target_type = $1 AND target_id LIKE $2',
      ['event_occurrence', `${expiredBracketEventId}:%`],
    );
    await pool.query('DELETE FROM tournament_brackets WHERE event_id = $1', [bracketEventId]);
    await pool.query('DELETE FROM tournament_brackets WHERE event_id = $1', [expiredBracketEventId]);
    await pool.query('DELETE FROM event_bracket_guests WHERE event_id = $1', [bracketEventId]);
    await pool.query('DELETE FROM event_rsvps WHERE event_id = $1', [bracketEventId]);
    await pool.query('DELETE FROM event_rsvps WHERE event_id = $1', [expiredBracketEventId]);
    await pool.query('DELETE FROM events WHERE id = $1', [bracketEventId]);
    await pool.query('DELETE FROM events WHERE id = $1', [expiredBracketEventId]);
    await pool.query('DELETE FROM event_rsvps WHERE event_id = $1', [eventId]);
    await pool.query('DELETE FROM events WHERE id = $1', [eventId]);
    await pool.query('DELETE FROM event_rsvps WHERE event_id = $1', [reminderEventId]);
    await pool.query('DELETE FROM events WHERE id = $1', [reminderEventId]);
    await pool.query('DELETE FROM events WHERE id = $1', [pastEventId]);
    await pool.query('DELETE FROM event_rsvps WHERE event_id = $1', [monthlyEventId]);
    await pool.query('DELETE FROM events WHERE id = $1', [monthlyEventId]);
    await pool.query('DELETE FROM rewards WHERE id = $1', [rewardId]);
    await pool.query('DELETE FROM auth_provider_nonces WHERE nonce_hash = ANY($1::TEXT[])', [socialNonceHashes]);
    await pool.query('DELETE FROM users WHERE id = ANY($1::UUID[])', [[userId, adminId, socialUserId, lateUserId]]);
    await pool.end();
  }
});
