import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { createApp } from '../src/app.js';
import type {
  Account, AdminReward, AdminUser, AnnouncementAudience, AppNotification, BadgeAward, BadgeProgress, BoardEventIdea, BracketGuest,
  EventCheckInCode, EventCheckInResult,
  EventAttendee, EventIdeasBoard, EventInput, EventRecord, EventIdeaStatus, ExpoReceipt, MemberEvent, MemberEventIdea, NotificationPage,
  NotificationPreferences, PushDelivery, PushPlatform, TournamentBracket, PointsLedgerEntry,
  PointsSummary, RedemptionResult, Reward, SocialIdentityInput, SocialIdentityProvider,
  SocialIdentityResult, StaffEventIdea, UserRecord, UserRole,
} from '../src/domain.js';
import { StoreError } from '../src/domain.js';
import type { AppConfig } from '../src/config.js';
import type { EmailSender } from '../src/email.js';
import type { EmailTokenPurpose, Store } from '../src/store.js';
import { hashEmailCode, hashOpaqueToken, normalizeEmail } from '../src/crypto.js';
import { InvalidSocialTokenError } from '../src/socialAuth.js';
import type { SocialTokenVerifier, VerifiedSocialIdentity } from '../src/socialAuth.js';

type EmailToken = {
  userId: string;
  purpose: EmailTokenPurpose;
  hash: string;
  expiresAt: Date;
  consumed: boolean;
};

type MemorySession = {
  userId: string;
  accessHash: string;
  refreshHash: string;
  accessExpiresAt: Date;
  refreshExpiresAt: Date;
};

type MemoryCheckInCode = EventCheckInCode & { revoked: boolean };
type MemoryCheckIn = {
  eventId: string;
  occurrenceStart: string;
  userId: string;
  pointsAwarded: number;
  checkedInAt: string;
};

const memoryBadges = [
  { id: 'first-event', name: 'First Gathering', description: 'Check in at your first Kava Grove event.', icon: '🌱', target: 1 },
  { id: 'regular-5', name: 'House Regular', description: 'Check in at five Kava Grove events.', icon: '🥥', target: 5 },
  { id: 'regular-10', name: 'Community Pillar', description: 'Check in at ten Kava Grove events.', icon: '✨', target: 10 },
  { id: 'event-explorer', name: 'Event Explorer', description: 'Attend events across three different event types.', icon: '🌺', target: 3 },
  { id: 'community-voice', name: 'Community Voice', description: 'Have an event idea published for community voting.', icon: '💡', target: 1 },
  { id: 'weekly-roots', name: 'Weekly Roots', description: 'Check in at least once during three consecutive Monday-start weeks.', icon: '🌿', target: 3 },
  { id: 'steady-roots', name: 'Steady Roots', description: 'Check in at least once during three consecutive calendar months.', icon: '🪴', target: 3 },
  { id: 'community-ballot', name: 'Community Ballot', description: 'Vote on five different event ideas that have been published.', icon: '🗳️', target: 5 },
] as const;

const easternCalendarFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

function easternDateParts(date: Date): Record<string, number> {
  return Object.fromEntries(
    easternCalendarFormatter.formatToParts(date).map(part => [part.type, Number(part.value)]),
  ) as Record<string, number>;
}

function checkInStreak(checkIns: MemoryCheckIn[], unit: 'week' | 'month'): number {
  const periods = [...new Set(checkIns.map(checkIn => {
    const localDate = easternDateParts(new Date(checkIn.occurrenceStart));
    if (unit === 'month') return localDate.year * 12 + localDate.month - 1;
    const localDay = Date.UTC(localDate.year, localDate.month - 1, localDate.day) / 86_400_000;
    return Math.floor((localDay + 3) / 7);
  }))].sort((left, right) => left - right);
  let streak = 0;
  for (let index = periods.length - 1; index >= 0; index -= 1) {
    if (index < periods.length - 1 && periods[index] !== periods[index + 1] - 1) break;
    streak += 1;
  }
  return streak;
}

function easternBracketCloseAt(occurrenceStart: string): number {
  const eventDate = easternDateParts(new Date(occurrenceStart));
  const closeDate = new Date(Date.UTC(eventDate.year, eventDate.month - 1, eventDate.day + 1));
  const year = closeDate.getUTCFullYear();
  const month = closeDate.getUTCMonth() + 1;
  const day = closeDate.getUTCDate();
  const localCloseAsUtc = Date.UTC(year, month - 1, day, 2);
  const noonUtc = Date.UTC(year, month - 1, day, 12);
  const noonLocal = easternDateParts(new Date(noonUtc));
  const noonAsUtc = Date.UTC(
    noonLocal.year,
    noonLocal.month - 1,
    noonLocal.day,
    noonLocal.hour,
    noonLocal.minute,
    noonLocal.second,
  );
  const candidate = localCloseAsUtc - (noonAsUtc - noonUtc);
  const candidateLocal = easternDateParts(new Date(candidate));
  const candidateAsUtc = Date.UTC(
    candidateLocal.year,
    candidateLocal.month - 1,
    candidateLocal.day,
    candidateLocal.hour,
    candidateLocal.minute,
    candidateLocal.second,
  );
  return candidate + localCloseAsUtc - candidateAsUtc;
}

class MemoryStore implements Store {
  readonly users = new Map<string, UserRecord>();
  readonly socialNonces = new Map<string, { expiresAt: Date; consumed: boolean }>();
  readonly socialIdentities = new Map<string, string>();
  readonly socialProviderByUser = new Map<string, string>();
  readonly emailTokens = new Map<string, EmailToken>();
  readonly sessions = new Map<string, MemorySession>();
  readonly balances = new Map<string, number>();
  readonly eventCheckInCodes = new Map<string, MemoryCheckInCode>();
  readonly eventCheckIns = new Map<string, MemoryCheckIn>();
  readonly userBadges = new Map<string, Map<string, string>>();
  readonly redemptions = new Map<string, Extract<RedemptionResult, { kind: 'redeemed' }>>();
  readonly rsvps = new Map<string, Set<string>>();
  readonly guests = new Map<string, BracketGuest[]>();
  readonly brackets = new Map<string, TournamentBracket>();
  readonly notifications = new Map<string, AppNotification[]>();
  readonly notificationPreferences = new Map<string, NotificationPreferences>();
  readonly pushTokens = new Map<string, { userId: string; platform: PushPlatform }>();
  readonly announcements = new Map<string, number>();
  readonly eventIdeas = new Map<string, MemberEventIdea & { submitterId: string }>();
  readonly eventIdeaVotes = new Map<string, Set<string>>();
  readonly audit: Array<{ actorId: string | null; action: string; targetId: string }> = [];
  readonly events: EventRecord[] = [
    {
      id: 'tasting',
      title: 'A taste of the season',
      startsAt: new Date(Date.now() + 3_600_000).toISOString(),
      description: 'Meet our seasonal favorites with a tasting made for our members.',
      tag: 'MEMBER EXCLUSIVE',
      capacity: null,
      attendancePoints: 10,
      rsvpOpen: true,
      bracketEnabled: true,
      recurrence: 'none',
      recurrenceUntil: null,
      active: true,
    },
  ];
  readonly adminRewards = new Map<string, AdminReward>(
    [
      { id: 'coffee', name: 'Noble Kava Shell', pointsCost: 100, icon: '🥥', active: true },
      { id: 'pastry', name: 'Kava Flight', pointsCost: 150, icon: '🥥', active: true },
      { id: 'lunch', name: 'Kava & Bites Pairing', pointsCost: 250, icon: '🍌', active: true },
    ].map(reward => [reward.id, reward]),
  );
  readonly rewards: Reward[] = [
    { id: 'coffee', name: 'Noble Kava Shell', pointsCost: 100, icon: '🥥' },
    { id: 'pastry', name: 'Kava Flight', pointsCost: 150, icon: '🥥' },
    { id: 'lunch', name: 'Kava & Bites Pairing', pointsCost: 250, icon: '🍌' },
  ];

  async createUser(id: string, name: string, email: string, passwordHash: string): Promise<UserRecord | null> {
    if (this.users.has(email)) return null;
    const user = { id, name, email, passwordHash, emailVerifiedAt: null, role: 'member' as UserRole };
    this.users.set(email, user);
    this.balances.set(id, 0);
    return user;
  }

  async findUserByEmail(email: string): Promise<UserRecord | null> {
    return this.users.get(email) ?? null;
  }

  async issueSocialNonce(
    provider: SocialIdentityProvider,
    nonceHash: string,
    expiresAt: Date,
  ): Promise<void> {
    this.socialNonces.set(`${provider}:${nonceHash}`, { expiresAt, consumed: false });
  }

  async resolveSocialIdentity(input: SocialIdentityInput): Promise<SocialIdentityResult> {
    const nonceKey = `${input.provider}:${input.nonceHash}`;
    const challenge = this.socialNonces.get(nonceKey);
    if (!challenge || challenge.consumed || challenge.expiresAt <= new Date()) {
      throw new StoreError('social_nonce_invalid', 'Sign-in request expired. Please try again.');
    }

    const identityKey = `${input.provider}:${input.subject}`;
    const existingId = this.socialIdentities.get(identityKey);
    if (existingId) {
      challenge.consumed = true;
      const user = [...this.users.values()].find(item => item.id === existingId);
      if (!user) throw new Error('Memory store social identity user not found.');
      return { kind: 'authenticated', user };
    }
    if (!input.email || !input.emailVerified) {
      throw new StoreError('social_email_unverified', 'A verified email address is required for this sign-in method.');
    }

    const email = normalizeEmail(input.email);
    let user = this.users.get(email);
    if (user) {
      user.emailVerifiedAt ??= new Date();
    } else {
      const name = input.name?.trim();
      if (!name) return { kind: 'profile_required' };
      user = {
        id: input.id,
        name,
        email,
        passwordHash: null,
        emailVerifiedAt: new Date(),
        role: 'member',
      };
      this.users.set(email, user);
      this.balances.set(user.id, 0);
    }

    const providerKey = `${user.id}:${input.provider}`;
    const linkedIdentity = this.socialProviderByUser.get(providerKey);
    if (linkedIdentity && linkedIdentity !== identityKey) {
      throw new StoreError('social_identity_conflict', 'This sign-in method is already linked to another account.');
    }
    this.socialIdentities.set(identityKey, user.id);
    this.socialProviderByUser.set(providerKey, identityKey);
    challenge.consumed = true;
    return { kind: 'authenticated', user };
  }

  async issueEmailToken(userId: string, purpose: EmailTokenPurpose, tokenHash: string, expiresAt: Date): Promise<void> {
    const key = `${userId}:${purpose}`;
    this.emailTokens.set(key, { userId, purpose, hash: tokenHash, expiresAt, consumed: false });
  }

  async verifyEmail(email: string, tokenHash: string): Promise<boolean> {
    const user = this.users.get(email);
    const token = user && this.emailTokens.get(`${user.id}:verify_email`);
    if (!user || !token || token.hash !== tokenHash || token.expiresAt <= new Date() || token.consumed) return false;
    token.consumed = true;
    user.emailVerifiedAt = new Date();
    return true;
  }

  async resetPassword(email: string, tokenHash: string, passwordHash: string): Promise<boolean> {
    const user = this.users.get(email);
    const token = user && this.emailTokens.get(`${user.id}:reset_password`);
    if (!user || !token || token.hash !== tokenHash || token.expiresAt <= new Date() || token.consumed) return false;
    token.consumed = true;
    user.passwordHash = passwordHash;
    for (const [key, session] of this.sessions) {
      if (session.userId === user.id) this.sessions.delete(key);
    }
    return true;
  }

  async createSession(
    _id: string,
    userId: string,
    accessTokenHash: string,
    refreshTokenHash: string,
    accessExpiresAt: Date,
    refreshExpiresAt: Date,
  ): Promise<Account> {
    this.sessions.set(refreshTokenHash, {
      userId,
      accessHash: accessTokenHash,
      refreshHash: refreshTokenHash,
      accessExpiresAt,
      refreshExpiresAt,
    });
    return this.account(userId);
  }

  async findAccountByAccessTokenHash(accessTokenHash: string): Promise<Account | null> {
    const session = [...this.sessions.values()].find(item =>
      item.accessHash === accessTokenHash && item.accessExpiresAt > new Date());
    return session ? this.account(session.userId) : null;
  }

  async rotateSession(
    oldRefreshTokenHash: string,
    accessTokenHash: string,
    refreshTokenHash: string,
    accessExpiresAt: Date,
    refreshExpiresAt: Date,
  ): Promise<Account | null> {
    const session = this.sessions.get(oldRefreshTokenHash);
    if (!session || session.refreshExpiresAt <= new Date()) return null;
    this.sessions.delete(oldRefreshTokenHash);
    session.accessHash = accessTokenHash;
    session.refreshHash = refreshTokenHash;
    session.accessExpiresAt = accessExpiresAt;
    session.refreshExpiresAt = refreshExpiresAt;
    this.sessions.set(refreshTokenHash, session);
    return this.account(session.userId);
  }

  async revokeSession(refreshTokenHash: string): Promise<void> {
    this.sessions.delete(refreshTokenHash);
  }

  async listRewards(): Promise<Reward[]> {
    return [...this.adminRewards.values()].filter(reward => reward.active);
  }

  private addNotification(
    userId: string,
    type: AppNotification['type'],
    title: string,
    body: string,
    data: Record<string, string>,
  ): void {
    const items = this.notifications.get(userId) ?? [];
    items.unshift({
      id: randomUUID(),
      type,
      title,
      body,
      data,
      createdAt: new Date().toISOString(),
      readAt: null,
    });
    this.notifications.set(userId, items);
  }

  async redeem(userId: string, rewardId: string, idempotencyKey: string): Promise<RedemptionResult> {
    const key = `${userId}:${idempotencyKey}`;
    const existing = this.redemptions.get(key);
    if (existing) return { ...existing, alreadyApplied: true };
    const reward = this.rewards.find(item => item.id === rewardId);
    if (!reward) return { kind: 'reward_unavailable' };
    const balance = this.balances.get(userId) ?? 0;
    if (balance < reward.pointsCost) return { kind: 'insufficient_points', balance };
    const result = {
      kind: 'redeemed' as const,
      redemptionId: `redemption-${this.redemptions.size + 1}`,
      reward,
      balance: balance - reward.pointsCost,
      alreadyApplied: false,
    };
    this.balances.set(userId, result.balance);
    this.redemptions.set(key, result);
    this.addNotification(
      userId,
      'reward_redeemed',
      'Reward redeemed',
      `${reward.name} was redeemed. Your updated balance is ${result.balance} points.`,
      { screen: 'Rewards', redemptionId: result.redemptionId },
    );
    return result;
  }

  async listNotifications(userId: string, limit: number, offset: number): Promise<NotificationPage> {
    const items = this.notifications.get(userId) ?? [];
    return {
      items: items.slice(offset, offset + limit),
      total: items.length,
      unreadCount: items.filter(item => item.readAt === null).length,
    };
  }

  async markNotificationRead(userId: string, notificationId: string): Promise<boolean> {
    const item = (this.notifications.get(userId) ?? []).find(notification => notification.id === notificationId);
    if (!item) return false;
    item.readAt ??= new Date().toISOString();
    return true;
  }

  async markAllNotificationsRead(userId: string): Promise<number> {
    const items = this.notifications.get(userId) ?? [];
    let updated = 0;
    for (const item of items) {
      if (item.readAt === null) {
        item.readAt = new Date().toISOString();
        updated += 1;
      }
    }
    return updated;
  }

  async getNotificationPreferences(userId: string): Promise<NotificationPreferences> {
    return this.notificationPreferences.get(userId) ?? {
      rsvpUpdatesEnabled: true,
      eventChangesEnabled: true,
      rewardsEnabled: true,
      announcementsEnabled: true,
      pushEnabled: true,
      reminderSchedule: '24h',
    };
  }

  async updateNotificationPreferences(
    userId: string,
    preferences: NotificationPreferences,
  ): Promise<NotificationPreferences> {
    this.notificationPreferences.set(userId, preferences);
    return preferences;
  }

  async registerPushToken(userId: string, token: string, platform: PushPlatform): Promise<void> {
    this.pushTokens.set(token, { userId, platform });
  }

  async revokePushToken(userId: string, token: string): Promise<void> {
    if (this.pushTokens.get(token)?.userId === userId) this.pushTokens.delete(token);
  }

  async createAnnouncement(
    _actorId: string,
    title: string,
    body: string,
    audience: AnnouncementAudience,
    idempotencyKey: string,
  ): Promise<{ recipients: number; alreadyApplied: boolean }> {
    const previous = this.announcements.get(idempotencyKey);
    if (previous !== undefined) return { recipients: previous, alreadyApplied: true };
    let recipientIds: string[];
    if (audience.type === 'all') {
      recipientIds = [...this.users.values()].filter(user => user.role === 'member').map(user => user.id);
    } else {
      if (!this.events.some(event => event.id === audience.eventId && event.active)) {
        throw new StoreError('event_not_found', 'Event not found.');
      }
      recipientIds = [...(this.rsvps.get(`${audience.eventId}:${audience.occurrenceStart}`) ?? [])];
    }
    for (const userId of recipientIds) {
      this.addNotification(userId, 'announcement', title, body,
        audience.type === 'event'
          ? { screen: 'Events', eventId: audience.eventId, occurrenceStart: audience.occurrenceStart }
          : { screen: 'Events' });
    }
    this.announcements.set(idempotencyKey, recipientIds.length);
    return { recipients: recipientIds.length, alreadyApplied: false };
  }

  async submitEventIdea(userId: string, title: string, description: string): Promise<MemberEventIdea> {
    const idea: MemberEventIdea & { submitterId: string } = {
      id: randomUUID(),
      title,
      description,
      status: 'pending',
      submittedAt: new Date().toISOString(),
      reviewedAt: null,
      publishedAt: null,
      closedAt: null,
      submitterId: userId,
    };
    this.eventIdeas.set(idea.id, idea);
    return this.toMemberEventIdea(idea);
  }

  async listEventIdeas(userId: string): Promise<EventIdeasBoard> {
    const ideas: BoardEventIdea[] = [...this.eventIdeas.values()]
      .filter(idea => idea.status === 'published' || idea.status === 'closed')
      .map(idea => ({
        ...this.toMemberEventIdea(idea),
        status: idea.status as BoardEventIdea['status'],
        voteCount: this.eventIdeaVotes.get(idea.id)?.size ?? 0,
        hasVoted: this.eventIdeaVotes.get(idea.id)?.has(userId) ?? false,
      }))
      .sort((left, right) => Number(left.status === 'closed') - Number(right.status === 'closed') ||
        right.voteCount - left.voteCount);
    const mySubmissions = [...this.eventIdeas.values()]
      .filter(idea => idea.submitterId === userId)
      .sort((left, right) => right.submittedAt.localeCompare(left.submittedAt))
      .map(idea => this.toMemberEventIdea(idea));
    return { ideas, mySubmissions };
  }

  async listStaffEventIdeas(): Promise<StaffEventIdea[]> {
    return [...this.eventIdeas.values()]
      .map(idea => {
        const submitter = [...this.users.values()].find(user => user.id === idea.submitterId);
        if (!submitter) return null;
        return {
          ...this.toMemberEventIdea(idea),
          submitter: { id: submitter.id, name: submitter.name, email: submitter.email },
          voteCount: this.eventIdeaVotes.get(idea.id)?.size ?? 0,
        };
      })
      .filter((idea): idea is StaffEventIdea => idea !== null)
      .sort((left, right) => left.submittedAt.localeCompare(right.submittedAt));
  }

  async castEventIdeaVote(userId: string, ideaId: string): Promise<void> {
    const idea = this.eventIdeas.get(ideaId);
    if (!idea) throw new StoreError('event_idea_not_found', 'Event idea not found.');
    if (idea.status === 'closed') {
      throw new StoreError('event_idea_voting_closed_conflict', 'Voting is closed for this idea.');
    }
    if (idea.status !== 'published') throw new StoreError('event_idea_not_found', 'Event idea not found.');
    const votes = this.eventIdeaVotes.get(ideaId) ?? new Set<string>();
    votes.add(userId);
    this.eventIdeaVotes.set(ideaId, votes);
    const publishedVoteCount = [...this.eventIdeaVotes.entries()].filter(([votedIdeaId, voters]) =>
      voters.has(userId) && Boolean(this.eventIdeas.get(votedIdeaId)?.publishedAt)).length;
    if (publishedVoteCount >= 5) this.awardBadge(userId, 'community-ballot');
  }

  async removeEventIdeaVote(userId: string, ideaId: string): Promise<void> {
    const idea = this.eventIdeas.get(ideaId);
    if (!idea) throw new StoreError('event_idea_not_found', 'Event idea not found.');
    if (idea.status === 'closed') {
      throw new StoreError('event_idea_voting_closed_conflict', 'Voting is closed for this idea.');
    }
    if (idea.status !== 'published') throw new StoreError('event_idea_not_found', 'Event idea not found.');
    this.eventIdeaVotes.get(ideaId)?.delete(userId);
  }

  async publishEventIdea(actorId: string, ideaId: string): Promise<void> {
    this.reviewEventIdea(actorId, ideaId, 'publish');
  }

  async rejectEventIdea(actorId: string, ideaId: string): Promise<void> {
    this.reviewEventIdea(actorId, ideaId, 'reject');
  }

  async closeEventIdeaVoting(actorId: string, ideaId: string): Promise<void> {
    const idea = this.eventIdeas.get(ideaId);
    if (!idea) throw new StoreError('event_idea_not_found', 'Event idea not found.');
    if (idea.status !== 'published') {
      throw new StoreError('event_idea_not_published_conflict', 'Only an open voting idea can be closed.');
    }
    idea.status = 'closed';
    idea.closedAt = new Date().toISOString();
    this.audit.push({ actorId, action: 'event_idea.close_voting', targetId: ideaId });
  }

  private reviewEventIdea(actorId: string, ideaId: string, action: 'publish' | 'reject'): void {
    const idea = this.eventIdeas.get(ideaId);
    if (!idea) throw new StoreError('event_idea_not_found', 'Event idea not found.');
    if (idea.status !== 'pending') {
      throw new StoreError('event_idea_not_pending_conflict', 'Only pending ideas can be reviewed.');
    }
    idea.status = action === 'publish' ? 'published' : 'rejected';
    idea.reviewedAt = new Date().toISOString();
    if (action === 'publish') {
      idea.publishedAt = idea.reviewedAt;
      this.awardBadge(idea.submitterId, 'community-voice');
    }
    this.audit.push({ actorId, action: `event_idea.${action}`, targetId: ideaId });
  }

  private toMemberEventIdea(idea: MemberEventIdea & { submitterId?: string }): MemberEventIdea {
    const { submitterId: _submitterId, ...memberIdea } = idea;
    return memberIdea;
  }

  async enqueueDueEventReminders(): Promise<void> {}
  async claimPushDeliveries(_limit: number): Promise<PushDelivery[]> { return []; }
  async markPushDeliverySubmitted(_deliveryId: string, _ticketId: string): Promise<void> {}
  async retryPushDelivery(_deliveryId: string, _error: string, _delaySeconds: number): Promise<void> {}
  async failPushDelivery(_deliveryId: string, _error: string, _deactivateToken: boolean): Promise<void> {}
  async listDueExpoReceipts(_limit: number): Promise<ExpoReceipt[]> { return []; }
  async markExpoReceiptDelivered(_deliveryId: string): Promise<void> {}
  async markExpoReceiptFailed(_deliveryId: string, _error: string, _deactivateToken: boolean): Promise<void> {}
  async cleanupNotifications(): Promise<void> {}

  async listEvents(userId: string): Promise<MemberEvent[]> {
    return this.events.filter(event => event.active).map(event => ({
      ...event,
      occurrenceStart: event.startsAt,
      attendeeCount: this.rsvps.get(`${event.id}:${event.startsAt}`)?.size ?? 0,
      bracketParticipantCount: (this.rsvps.get(`${event.id}:${event.startsAt}`)?.size ?? 0) +
        (this.guests.get(`${event.id}:${event.startsAt}`)?.length ?? 0),
      reserved: this.rsvps.get(`${event.id}:${event.startsAt}`)?.has(userId) ?? false,
      bracketStatus: this.brackets.get(`${event.id}:${event.startsAt}`)?.status === 'drawn'
        ? 'drawn'
        : this.brackets.get(`${event.id}:${event.startsAt}`)?.status === 'completed'
          ? 'completed'
          : null,
    }));
  }

  async listEventsForMonth(userId: string, monthStart: string): Promise<MemberEvent[]> {
    const month = monthStart.slice(0, 7);
    return (await this.listEvents(userId)).filter(event => event.occurrenceStart.slice(0, 7) === month);
  }

  async createEventCheckInCode(
    actorId: string,
    eventId: string,
    occurrenceStart: string,
  ): Promise<EventCheckInCode> {
    const event = this.events.find(item => item.id === eventId && item.active);
    if (!event) throw new StoreError('event_not_found', 'Event not found.');
    if (event.recurrence === 'none' && Date.parse(event.startsAt) !== Date.parse(occurrenceStart)) {
      throw new StoreError('event_occurrence_not_found', 'The requested occurrence is not part of this event.');
    }
    const start = Date.parse(occurrenceStart);
    if (start < Date.now() - 6 * 60 * 60 * 1000 || start > Date.now() + 30 * 60 * 1000) {
      throw new StoreError('event_checkin_window_conflict', 'Check-in QR codes are not available yet.');
    }
    for (const code of this.eventCheckInCodes.values()) {
      if (code.eventId === eventId && code.occurrenceStart === occurrenceStart) code.revoked = true;
    }
    const code: MemoryCheckInCode = {
      token: `${randomUUID()}${randomUUID()}`,
      eventId,
      eventTitle: event.title,
      occurrenceStart,
      attendancePoints: event.attendancePoints,
      expiresAt: new Date(Date.now() + 2 * 60 * 1000).toISOString(),
      revoked: false,
    };
    this.eventCheckInCodes.set(code.token, code);
    this.audit.push({ actorId, action: 'event.checkin_code.issue', targetId: eventId });
    return code;
  }

  async checkInEvent(userId: string, token: string): Promise<EventCheckInResult> {
    const code = this.eventCheckInCodes.get(token);
    if (!code || code.revoked || Date.parse(code.expiresAt) <= Date.now()) {
      throw new StoreError('event_checkin_code_invalid', 'This check-in code has expired or is no longer active.');
    }
    const start = Date.parse(code.occurrenceStart);
    if (start < Date.now() - 6 * 60 * 60 * 1000 || start > Date.now() + 30 * 60 * 1000) {
      throw new StoreError('event_checkin_code_invalid', 'This check-in code is outside the event check-in window.');
    }
    const key = `${code.eventId}:${code.occurrenceStart}:${userId}`;
    const existing = this.eventCheckIns.get(key);
    if (existing) {
      return {
        eventTitle: code.eventTitle,
        occurrenceStart: code.occurrenceStart,
        attendancePoints: 0,
        balance: this.balances.get(userId) ?? 0,
        alreadyApplied: true,
        badgesAwarded: [],
      };
    }
    this.eventCheckIns.set(key, {
      eventId: code.eventId,
      occurrenceStart: code.occurrenceStart,
      userId,
      pointsAwarded: code.attendancePoints,
      checkedInAt: new Date().toISOString(),
    });
    this.balances.set(userId, (this.balances.get(userId) ?? 0) + code.attendancePoints);
    return {
      eventTitle: code.eventTitle,
      occurrenceStart: code.occurrenceStart,
      attendancePoints: code.attendancePoints,
      balance: this.balances.get(userId) ?? 0,
      alreadyApplied: false,
      badgesAwarded: this.awardCheckInBadges(userId),
    };
  }

  async listUserBadges(userId: string): Promise<BadgeProgress[]> {
    const checkIns = [...this.eventCheckIns.values()].filter(item => item.userId === userId);
    const eventTypes = new Set(checkIns.map(item =>
      this.events.find(event => event.id === item.eventId)?.tag.toLowerCase()).filter(Boolean));
    const publishedIdeas = [...this.eventIdeas.values()]
      .filter(idea => idea.submitterId === userId && idea.status === 'published').length;
    const publishedVotes = [...this.eventIdeaVotes.entries()].filter(([ideaId, voters]) =>
      voters.has(userId) && Boolean(this.eventIdeas.get(ideaId)?.publishedAt)).length;
    const weeklyStreak = checkInStreak(checkIns, 'week');
    const monthlyStreak = checkInStreak(checkIns, 'month');
    const earned = this.userBadges.get(userId);
    return memoryBadges.map(badge => ({
      ...badge,
      progress: Math.min(
        badge.id === 'first-event' ? checkIns.length
          : badge.id === 'regular-5' || badge.id === 'regular-10' ? checkIns.length
            : badge.id === 'event-explorer' ? eventTypes.size
              : badge.id === 'community-voice' ? publishedIdeas
                : badge.id === 'weekly-roots' ? weeklyStreak
                  : badge.id === 'steady-roots' ? monthlyStreak
                    : badge.id === 'community-ballot' ? publishedVotes
                      : 0,
        badge.target,
      ),
      earnedAt: earned?.get(badge.id) ?? null,
    }));
  }

  private awardBadge(userId: string, badgeId: string): boolean {
    const earned = this.userBadges.get(userId) ?? new Map<string, string>();
    if (earned.has(badgeId)) return false;
    earned.set(badgeId, new Date().toISOString());
    this.userBadges.set(userId, earned);
    return true;
  }

  private awardCheckInBadges(userId: string): BadgeAward[] {
    const checkIns = [...this.eventCheckIns.values()].filter(item => item.userId === userId);
    const eventTypes = new Set(checkIns.map(item =>
      this.events.find(event => event.id === item.eventId)?.tag.toLowerCase()).filter(Boolean));
    const weeklyStreak = checkInStreak(checkIns, 'week');
    const monthlyStreak = checkInStreak(checkIns, 'month');
    const candidates = [
      ...(checkIns.length >= 1 ? ['first-event'] : []),
      ...(checkIns.length >= 5 ? ['regular-5'] : []),
      ...(checkIns.length >= 10 ? ['regular-10'] : []),
      ...(eventTypes.size >= 3 ? ['event-explorer'] : []),
      ...(weeklyStreak >= 3 ? ['weekly-roots'] : []),
      ...(monthlyStreak >= 3 ? ['steady-roots'] : []),
    ];
    return candidates
      .filter(id => this.awardBadge(userId, id))
      .map(id => {
        const badge = memoryBadges.find(item => item.id === id);
        if (!badge) throw new Error(`Unknown badge ${id}.`);
        return { id: badge.id, name: badge.name, icon: badge.icon };
      });
  }

  async rsvpToEvent(userId: string, eventId: string, occurrenceStart: string): Promise<'rsvped' | 'already_rsvped'> {
    const event = this.events.find(item => item.id === eventId && item.active);
    if (!event) throw new StoreError('event_not_found', 'Event not found.');
    if (Date.parse(occurrenceStart) <= Date.now()) {
      throw new StoreError('rsvp_closed', 'RSVPs are closed for this event occurrence.');
    }
    const key = `${eventId}:${occurrenceStart}`;
    const attendees = this.rsvps.get(key) ?? new Set<string>();
    if (attendees.has(userId)) return 'already_rsvped';
    if (!event.bracketEnabled && !event.rsvpOpen) {
      throw new StoreError('rsvp_closed', 'RSVPs are closed for this event.');
    }
    const guestCount = this.guests.get(key)?.length ?? 0;
    if (event.capacity !== null && attendees.size + guestCount >= event.capacity) {
      throw new StoreError('event_full', 'This event has reached capacity.');
    }
    attendees.add(userId);
    this.rsvps.set(key, attendees);
    this.addNotification(userId, 'rsvp_confirmed', 'RSVP confirmed',
      `You're on the guest list for ${event.title}.`,
      { screen: 'Events', eventId, occurrenceStart });
    return 'rsvped';
  }

  async cancelEventRsvp(userId: string, eventId: string, occurrenceStart: string): Promise<boolean> {
    const event = this.events.find(item => item.id === eventId);
    if (event?.bracketEnabled && Date.parse(occurrenceStart) <= Date.now()) {
      throw new StoreError('rsvp_closed', 'RSVPs are closed for this event occurrence.');
    }
    const attendees = this.rsvps.get(`${eventId}:${occurrenceStart}`);
    const cancelled = attendees?.delete(userId) ?? false;
    if (cancelled && event) {
      this.addNotification(userId, 'rsvp_cancelled', 'RSVP canceled',
        `Your RSVP for ${event.title} was canceled.`,
        { screen: 'Events', eventId, occurrenceStart });
    }
    return cancelled;
  }

  async getEventBracket(eventId: string, occurrenceStart: string): Promise<TournamentBracket> {
    const key = `${eventId}:${occurrenceStart}`;
    const event = this.events.find(item => item.id === eventId);
    if (!event) throw new StoreError('event_not_found', 'Event not found.');
    if (!event.bracketEnabled) throw new StoreError('bracket_disabled_conflict', 'Tournament brackets are disabled.');
    const bracket = this.brackets.get(key);
    if (bracket) return bracket;
    const participantCount = (this.rsvps.get(key)?.size ?? 0) + (this.guests.get(key)?.length ?? 0);
    return {
      eventId,
      occurrenceStart,
      cutoffAt: occurrenceStart,
      participantCount,
      status: 'not_started',
      randomizedAt: null,
      entrants: [],
      rounds: [],
      championEntrantId: null,
    };
  }

  async finalizeDueBrackets(): Promise<void> {
    for (const event of this.events.filter(item => item.active && item.bracketEnabled)) {
      const occurrenceStart = event.startsAt;
      if (Date.parse(occurrenceStart) > Date.now()) continue;
      const key = `${event.id}:${occurrenceStart}`;
      if ((this.rsvps.get(key)?.size ?? 0) + (this.guests.get(key)?.length ?? 0) === 0) continue;
      if (!this.brackets.has(key)) await this.drawEventBracket(null, event.id, occurrenceStart);
    }
    for (const [key, bracket] of this.brackets) {
      if (bracket.status === 'drawn' && Date.now() >= easternBracketCloseAt(bracket.occurrenceStart)) {
        this.brackets.set(key, { ...bracket, status: 'completed' });
      }
    }
  }

  async drawEventBracket(
    actorId: string | null,
    eventId: string,
    occurrenceStart: string,
  ): Promise<TournamentBracket> {
    const current = await this.getEventBracket(eventId, occurrenceStart);
    if (Date.parse(occurrenceStart) > Date.now()) {
      throw new StoreError('bracket_cutoff_open_conflict', 'The bracket is randomized at event start.');
    }
    if (current.status !== 'not_started') return current;
    const key = `${eventId}:${occurrenceStart}`;
    const userEntrants = [...(this.rsvps.get(key) ?? [])]
      .map(userId => [...this.users.values()].find(user => user.id === userId))
      .filter((user): user is UserRecord => Boolean(user))
      .map(user => ({ entrantId: user.id, userId: user.id, name: user.name, status: 'active' as const }));
    const guestEntrants = (this.guests.get(key) ?? []).map(guest => ({
      entrantId: guest.id,
      userId: null,
      name: guest.name,
      status: 'active' as const,
    }));
    const entrants = [...userEntrants, ...guestEntrants];
    if (entrants.length === 0) {
      throw new StoreError('bracket_empty_conflict', 'At least one participant is required.');
    }
    const bracket: TournamentBracket = {
      ...current,
      participantCount: entrants.length,
      status: 'drawn',
      randomizedAt: new Date().toISOString(),
      entrants,
      championEntrantId: entrants.length === 1 ? entrants[0].entrantId : null,
    };
    this.brackets.set(key, bracket);
    this.audit.push({ actorId, action: 'tournament.bracket_draw', targetId: `${eventId}:${occurrenceStart}` });
    return bracket;
  }

  async listBracketGuests(eventId: string, occurrenceStart: string): Promise<BracketGuest[]> {
    return [...(this.guests.get(`${eventId}:${occurrenceStart}`) ?? [])];
  }

  async addBracketGuest(
    actorId: string,
    eventId: string,
    occurrenceStart: string,
    name: string,
  ): Promise<BracketGuest> {
    const event = this.events.find(item => item.id === eventId && item.active);
    if (!event) throw new StoreError('event_not_found', 'Event not found.');
    if (!event.bracketEnabled) throw new StoreError('bracket_disabled_conflict', 'Tournament brackets are disabled.');
    if (Date.parse(occurrenceStart) <= Date.now()) {
      throw new StoreError('rsvp_closed', 'Guest entries are closed for this event occurrence.');
    }
    const key = `${eventId}:${occurrenceStart}`;
    const current = this.guests.get(key) ?? [];
    if (event.capacity !== null && current.length + (this.rsvps.get(key)?.size ?? 0) >= event.capacity) {
      throw new StoreError('event_full', 'This event has reached capacity.');
    }
    const guest = { id: randomUUID(), name, createdAt: new Date().toISOString() };
    current.push(guest);
    this.guests.set(key, current);
    this.audit.push({ actorId, action: 'tournament.guest_add', targetId: `${eventId}:${occurrenceStart}` });
    return guest;
  }

  async removeBracketGuest(
    actorId: string,
    eventId: string,
    occurrenceStart: string,
    guestId: string,
  ): Promise<void> {
    if (Date.parse(occurrenceStart) <= Date.now()) {
      throw new StoreError('rsvp_closed', 'Guest entries are closed for this event occurrence.');
    }
    const key = `${eventId}:${occurrenceStart}`;
    const guests = this.guests.get(key) ?? [];
    const index = guests.findIndex(guest => guest.id === guestId);
    if (index < 0) throw new StoreError('bracket_guest_not_found', 'Guest entry not found.');
    guests.splice(index, 1);
    this.audit.push({ actorId, action: 'tournament.guest_remove', targetId: `${eventId}:${occurrenceStart}` });
  }

  async recordBracketWinner(
    actorId: string,
    eventId: string,
    occurrenceStart: string,
    _matchId: string,
    winnerEntrantId: string,
  ): Promise<TournamentBracket> {
    const current = await this.getEventBracket(eventId, occurrenceStart);
    if (current.status === 'completed' || Date.now() >= easternBracketCloseAt(occurrenceStart)) {
      throw new StoreError('bracket_completed_conflict', 'The bracket is already closed.');
    }
    const bracket = { ...current, status: 'drawn' as const, championEntrantId: winnerEntrantId };
    this.brackets.set(`${eventId}:${occurrenceStart}`, bracket);
    this.audit.push({ actorId, action: 'tournament.match_winner', targetId: `${eventId}:${occurrenceStart}` });
    return bracket;
  }

  async listEventAttendees(
    eventId: string,
    occurrenceStart: string,
    limit: number,
    offset: number,
  ): Promise<{ event: EventRecord; total: number; attendees: EventAttendee[] }> {
    const event = this.events.find(item => item.id === eventId);
    if (!event) throw new StoreError('event_not_found', 'Event not found.');
    const attendees = [...(this.rsvps.get(`${eventId}:${occurrenceStart}`) ?? [])]
      .map(userId => [...this.users.values()].find(user => user.id === userId))
      .filter((user): user is UserRecord => Boolean(user))
      .map(user => ({ userId: user.id, name: user.name, rsvpAt: new Date().toISOString() }));
    return { event, total: attendees.length, attendees: attendees.slice(offset, offset + limit) };
  }

  async searchUsers(query: string, limit: number, offset: number): Promise<{ users: AdminUser[]; total: number }> {
    const matches = [...this.users.values()]
      .filter(user => user.name.toLowerCase().includes(query.toLowerCase()) ||
        user.email.toLowerCase().includes(query.toLowerCase()))
      .sort((left, right) => left.email.localeCompare(right.email));
    return {
      users: matches.slice(offset, offset + limit).map(user => ({
        ...this.account(user.id),
        emailVerifiedAt: user.emailVerifiedAt?.toISOString() ?? null,
      })),
      total: matches.length,
    };
  }

  async getPointsSummary(): Promise<PointsSummary> {
    const values = [...this.users.values()].map(user => this.balances.get(user.id) ?? 0);
    return {
      totalUsers: values.length,
      usersWithPoints: values.filter(value => value > 0).length,
      totalPoints: values.reduce((sum, value) => sum + value, 0),
    };
  }

  async getUserPoints(
    userId: string,
    _limit: number,
    _offset: number,
  ): Promise<{ balance: number; entries: PointsLedgerEntry[]; total: number }> {
    return { balance: this.account(userId).rewardPoints, entries: [], total: 0 };
  }

  async listAdminEvents(): Promise<EventRecord[]> {
    return this.events;
  }

  async listAdminRewards(): Promise<AdminReward[]> {
    return [...this.adminRewards.values()];
  }

  async createEvent(actorId: string, input: EventInput): Promise<EventRecord> {
    if (this.events.some(event => event.id === input.id)) {
      throw new StoreError('event_conflict', 'An event with this ID already exists.');
    }
    const event = { ...input, active: true };
    this.events.push(event);
    this.audit.push({ actorId, action: 'event.create', targetId: event.id });
    return event;
  }

  async updateEvent(actorId: string, eventId: string, input: EventInput): Promise<EventRecord> {
    const index = this.events.findIndex(event => event.id === eventId);
    if (index < 0) throw new StoreError('event_not_found', 'Event not found.');
    const event = { ...input, active: this.events[index].active };
    this.events[index] = event;
    this.audit.push({ actorId, action: 'event.update', targetId: eventId });
    return event;
  }

  async archiveEvent(actorId: string, eventId: string): Promise<void> {
    const event = this.events.find(item => item.id === eventId && item.active);
    if (!event) throw new StoreError('event_not_found', 'Event not found or already archived.');
    event.active = false;
    event.rsvpOpen = false;
    this.audit.push({ actorId, action: 'event.archive', targetId: eventId });
  }

  async createReward(actorId: string, reward: Reward): Promise<AdminReward> {
    if (this.adminRewards.has(reward.id)) {
      throw new StoreError('reward_conflict', 'A reward with this ID already exists.');
    }
    const created = { ...reward, active: true };
    this.adminRewards.set(created.id, created);
    this.audit.push({ actorId, action: 'reward.create', targetId: created.id });
    return created;
  }

  async updateReward(actorId: string, rewardId: string, reward: Omit<Reward, 'id'>): Promise<AdminReward> {
    const current = this.adminRewards.get(rewardId);
    if (!current) throw new StoreError('reward_not_found', 'Reward not found.');
    const updated = { id: rewardId, ...reward, active: current.active };
    this.adminRewards.set(rewardId, updated);
    this.audit.push({ actorId, action: 'reward.update', targetId: rewardId });
    return updated;
  }

  async archiveReward(actorId: string, rewardId: string): Promise<void> {
    const reward = this.adminRewards.get(rewardId);
    if (!reward || !reward.active) throw new StoreError('reward_not_found', 'Reward not found or already archived.');
    reward.active = false;
    this.audit.push({ actorId, action: 'reward.archive', targetId: rewardId });
  }

  async assignUserRole(actorId: string, userId: string, role: UserRole): Promise<void> {
    if (actorId === userId) throw new StoreError('self_role_change', 'Admins cannot change their own role.');
    const user = [...this.users.values()].find(item => item.id === userId);
    if (!user) throw new StoreError('user_not_found', 'User not found.');
    if (user.role === 'admin' && role !== 'admin' &&
      [...this.users.values()].filter(item => item.role === 'admin').length <= 1) {
      throw new StoreError('last_admin', 'The last admin cannot be demoted.');
    }
    const previousRole = user.role;
    user.role = role;
    if (previousRole !== role) this.audit.push({ actorId, action: 'user.role_change', targetId: userId });
  }

  private account(userId: string): Account {
    const user = [...this.users.values()].find(item => item.id === userId);
    if (!user) throw new Error('Memory store user not found.');
    return {
      id: user.id,
      name: user.name,
      email: user.email,
      rewardPoints: this.balances.get(userId) ?? 0,
      role: user.role,
    };
  }
}

const config: AppConfig = {
  nodeEnv: 'test',
  port: 3000,
  databaseUrl: 'postgres://unused',
  tokenHashSecret: 'test-token-hash-secret-at-least-32-characters',
  allowedOrigins: ['http://localhost:8081'],
  accessTokenMinutes: 15,
  refreshTokenDays: 30,
  smtpHost: '',
  smtpPort: 587,
  smtpSecure: false,
  smtpUser: '',
  smtpPassword: '',
  emailFrom: 'test@example.com',
  sessionCookieName: 'gf_refresh',
  googleClientIds: ['green-fork-google-client-id'],
  appleBundleId: 'com.greenfork.rewards',
  expoAccessToken: '',
};

const store = new MemoryStore();
const sentCodes = new Map<'verify_email' | 'reset_password', string>();
const emailSender: EmailSender = {
  async sendVerificationCode(_email, code) {
    sentCodes.set('verify_email', code);
  },
  async sendPasswordResetCode(_email, code) {
    sentCodes.set('reset_password', code);
  },
};
const socialProfiles = new Map<string, VerifiedSocialIdentity>();
const socialTokenVerifier: SocialTokenVerifier = {
  async verify(provider, token) {
    if (token === 'invalid-token') throw new InvalidSocialTokenError();
    const profile = socialProfiles.get(`${provider}:${token}`);
    if (!profile) throw new InvalidSocialTokenError();
    return profile;
  },
};
const app = createApp({ config, store, emailSender, socialTokenVerifier });

async function createAuthenticatedUser(name: string, email: string, role: UserRole = 'member') {
  const user = await store.createUser(randomUUID(), name, email, 'test-password-hash');
  if (!user) throw new Error('Test user could not be created.');
  user.role = role;
  const accessToken = `test-access-${randomUUID()}`;
  const refreshToken = `test-refresh-${randomUUID()}`;
  await store.createSession(
    randomUUID(),
    user.id,
    hashOpaqueToken(accessToken),
    hashOpaqueToken(refreshToken),
    new Date(Date.now() + 15 * 60_000),
    new Date(Date.now() + 24 * 60 * 60_000),
  );
  return { user, headers: { authorization: `Bearer ${accessToken}` } };
}

before(async () => {
  await app.ready();
});

after(async () => {
  await app.close();
});

test('account verification, login, reset, and session revocation work', async () => {
  const registration = await app.inject({
    method: 'POST',
    url: '/api/auth/register',
    payload: { name: 'Member', email: 'member@example.com', password: 'StrongPass!123' },
  });
  assert.equal(registration.statusCode, 202);
  assert.ok(sentCodes.get('verify_email'));
  assert.equal(store.users.size, 1);
  const memberPasswordHash = [...store.users.values()][0].passwordHash;
  assert.ok(memberPasswordHash);
  assert.equal(memberPasswordHash.includes('StrongPass!123'), false);

  const wrongCredentials = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { email: 'member@example.com', password: 'WrongPass!123' },
  });
  assert.equal(wrongCredentials.statusCode, 401);

  const verification = await app.inject({
    method: 'POST',
    url: '/api/auth/verify-email',
    payload: { email: 'member@example.com', code: sentCodes.get('verify_email') },
  });
  assert.equal(verification.statusCode, 200);

  const login = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    headers: { 'x-session-transport': 'native' },
    payload: { email: 'member@example.com', password: 'StrongPass!123' },
  });
  assert.equal(login.statusCode, 200);
  const session = login.json<{ accessToken: string; refreshToken: string; account: Account }>();
  assert.equal(session.account.rewardPoints, 0);
  assert.ok(session.refreshToken);
  assert.equal(JSON.stringify(session).includes('passwordHash'), false);

  const profile = await app.inject({
    method: 'GET',
    url: '/api/me',
    headers: { authorization: `Bearer ${session.accessToken}` },
  });
  assert.equal(profile.statusCode, 200);

  store.balances.set(session.account.id, 400);
  const redemption = await app.inject({
    method: 'POST',
    url: '/api/redemptions',
    headers: {
      authorization: `Bearer ${session.accessToken}`,
      'idempotency-key': 'member-lunch-001',
    },
    payload: { rewardId: 'lunch' },
  });
  assert.equal(redemption.statusCode, 201);
  assert.equal(redemption.json<{ rewardPoints: number }>().rewardPoints, 150);

  const repeatedRedemption = await app.inject({
    method: 'POST',
    url: '/api/redemptions',
    headers: {
      authorization: `Bearer ${session.accessToken}`,
      'idempotency-key': 'member-lunch-001',
    },
    payload: { rewardId: 'lunch' },
  });
  assert.equal(repeatedRedemption.statusCode, 200);
  assert.equal(repeatedRedemption.json<{ rewardPoints: number }>().rewardPoints, 150);

  const resetRequest = await app.inject({
    method: 'POST',
    url: '/api/auth/password-reset/request',
    payload: { email: 'member@example.com' },
  });
  assert.equal(resetRequest.statusCode, 200);
  const reset = await app.inject({
    method: 'POST',
    url: '/api/auth/password-reset/confirm',
    payload: {
      email: 'member@example.com',
      code: sentCodes.get('reset_password'),
      newPassword: 'EvenStronger!456',
    },
  });
  assert.equal(reset.statusCode, 200);
  const revokedProfile = await app.inject({
    method: 'GET',
    url: '/api/me',
    headers: { authorization: `Bearer ${session.accessToken}` },
  });
  assert.equal(revokedProfile.statusCode, 401);
});

test('social sign-in creates accounts, links verified emails, and consumes nonces once', async () => {
  const googleToken = 'google-new-member-token';
  socialProfiles.set('google:google-new-member-token', {
    subject: 'google-subject-new-member',
    email: 'social-member@example.com',
    emailVerified: true,
    name: null,
  });
  const nonceResponse = await app.inject({
    method: 'POST',
    url: '/api/auth/social/nonce',
    payload: { provider: 'google' },
  });
  assert.equal(nonceResponse.statusCode, 200);
  const nonce = nonceResponse.json<{ nonce: string }>().nonce;

  const needsName = await app.inject({
    method: 'POST',
    url: '/api/auth/social/login',
    headers: { 'x-session-transport': 'native' },
    payload: { provider: 'google', idToken: googleToken, nonce },
  });
  assert.equal(needsName.statusCode, 428);
  assert.equal(needsName.json<{ error: { code: string } }>().error.code, 'display_name_required');

  const login = await app.inject({
    method: 'POST',
    url: '/api/auth/social/login',
    headers: { 'x-session-transport': 'native' },
    payload: { provider: 'google', idToken: googleToken, nonce, name: 'Social Member' },
  });
  assert.equal(login.statusCode, 200);
  const firstSession = login.json<{ account: Account; refreshToken: string }>();
  assert.equal(firstSession.account.email, 'social-member@example.com');
  assert.equal(firstSession.account.role, 'member');
  assert.ok(firstSession.refreshToken);
  assert.equal(store.users.get('social-member@example.com')?.passwordHash, null);
  const passwordLogin = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { email: 'social-member@example.com', password: 'StrongPass!123' },
  });
  assert.equal(passwordLogin.statusCode, 401);

  const replay = await app.inject({
    method: 'POST',
    url: '/api/auth/social/login',
    headers: { 'x-session-transport': 'native' },
    payload: { provider: 'google', idToken: googleToken, nonce, name: 'Social Member' },
  });
  assert.equal(replay.statusCode, 400);
  assert.equal(replay.json<{ error: { code: string } }>().error.code, 'social_nonce_invalid');

  const repeatNonce = await app.inject({
    method: 'POST',
    url: '/api/auth/social/nonce',
    payload: { provider: 'google' },
  });
  const repeatLogin = await app.inject({
    method: 'POST',
    url: '/api/auth/social/login',
    headers: { 'x-session-transport': 'native' },
    payload: {
      provider: 'google',
      idToken: googleToken,
      nonce: repeatNonce.json<{ nonce: string }>().nonce,
    },
  });
  assert.equal(repeatLogin.statusCode, 200);
  assert.equal(repeatLogin.json<{ account: Account }>().account.id, firstSession.account.id);

  const existing = await store.createUser(
    randomUUID(),
    'Existing Member',
    'existing-social@example.com',
    'existing-password-hash',
  );
  assert.ok(existing);
  existing.emailVerifiedAt = new Date();
  socialProfiles.set('apple:apple-existing-member-token', {
    subject: 'apple-subject-existing-member',
    email: 'EXISTING-SOCIAL@EXAMPLE.COM',
    emailVerified: true,
    name: null,
  });
  const appleNonce = await app.inject({
    method: 'POST',
    url: '/api/auth/social/nonce',
    payload: { provider: 'apple' },
  });
  const appleLogin = await app.inject({
    method: 'POST',
    url: '/api/auth/social/login',
    headers: { 'x-session-transport': 'native' },
    payload: {
      provider: 'apple',
      idToken: 'apple-existing-member-token',
      nonce: appleNonce.json<{ nonce: string }>().nonce,
    },
  });
  assert.equal(appleLogin.statusCode, 200);
  assert.equal(appleLogin.json<{ account: Account }>().account.id, existing.id);
  assert.equal(existing.passwordHash, 'existing-password-hash');

  socialProfiles.set('google:google-unverified-token', {
    subject: 'google-subject-unverified',
    email: 'unverified-social@example.com',
    emailVerified: false,
    name: 'Unverified',
  });
  const unverifiedNonce = await app.inject({
    method: 'POST',
    url: '/api/auth/social/nonce',
    payload: { provider: 'google' },
  });
  const unverified = await app.inject({
    method: 'POST',
    url: '/api/auth/social/login',
    payload: {
      provider: 'google',
      idToken: 'google-unverified-token',
      nonce: unverifiedNonce.json<{ nonce: string }>().nonce,
    },
  });
  assert.equal(unverified.statusCode, 400);
  assert.equal(store.users.has('unverified-social@example.com'), false);

  const invalidNonce = await app.inject({
    method: 'POST',
    url: '/api/auth/social/nonce',
    payload: { provider: 'google' },
  });
  const invalid = await app.inject({
    method: 'POST',
    url: '/api/auth/social/login',
    payload: {
      provider: 'google',
      idToken: 'invalid-token',
      nonce: invalidNonce.json<{ nonce: string }>().nonce,
    },
  });
  assert.equal(invalid.statusCode, 401);
  assert.equal(invalid.json<{ error: { code: string } }>().error.code, 'invalid_social_credential');
});

test('cookie session transport requires an allowed browser origin', async () => {
  const rejected = await app.inject({
    method: 'POST',
    url: '/api/auth/refresh',
    headers: { 'x-session-transport': 'cookie', origin: 'https://attacker.example' },
  });
  assert.equal(rejected.statusCode, 403);
});

test('CORS allows DELETE requests from configured browser origins', async () => {
  const preflight = await app.inject({
    method: 'OPTIONS',
    url: '/api/ideas/00000000-0000-4000-8000-000000000000/vote',
    headers: {
      origin: 'http://localhost:8081',
      'access-control-request-method': 'DELETE',
      'access-control-request-headers': 'authorization,content-type',
    },
  });
  assert.equal(preflight.statusCode, 204);
  assert.match(preflight.headers['access-control-allow-methods'] ?? '', /\bDELETE\b/);
});

test('token hashes are not the raw session token', () => {
  assert.notEqual(hashOpaqueToken('raw-session-token'), 'raw-session-token');
});

test('staff and admin routes enforce roles, return limited data, and audit privileged writes', async () => {
  const member = await store.createUser(randomUUID(), 'RBAC Member', 'rbac-member@example.com', 'hash');
  const staff = await store.createUser(randomUUID(), 'RBAC Staff', 'rbac-staff@example.com', 'hash');
  const admin = await store.createUser(randomUUID(), 'RBAC Admin', 'rbac-admin@example.com', 'hash');
  assert.ok(member && staff && admin);
  staff.role = 'staff';
  admin.role = 'admin';
  const credentials = [
    { userId: member.id, access: 'rbac-member-access' },
    { userId: staff.id, access: 'rbac-staff-access' },
    { userId: admin.id, access: 'rbac-admin-access' },
  ];
  for (const credential of credentials) {
    await store.createSession(
      randomUUID(),
      credential.userId,
      hashOpaqueToken(credential.access),
      hashOpaqueToken(`${credential.access}-refresh`),
      new Date(Date.now() + 60_000),
      new Date(Date.now() + 60_000),
    );
  }
  const auth = (token: string) => ({ authorization: `Bearer ${token}` });
  const memberAuth = auth('rbac-member-access');
  const staffAuth = auth('rbac-staff-access');
  const adminAuth = auth('rbac-admin-access');

  const pastOccurrence = '2025-11-18T16:00:00.000Z';
  const pastEvent = {
    ...store.events[0],
    id: 'past-tasting',
    title: 'Past tasting',
    startsAt: pastOccurrence,
    bracketEnabled: false,
  };
  store.events.push(pastEvent);
  const pastEvents = await app.inject({
    method: 'GET',
    url: '/api/events?month=2025-11',
    headers: memberAuth,
  });
  assert.equal(pastEvents.statusCode, 200);
  assert.ok(pastEvents.json<{ events: MemberEvent[] }>().events.some(event => event.id === pastEvent.id));
  assert.equal((await app.inject({
    method: 'GET',
    url: '/api/events?month=2025-13',
    headers: memberAuth,
  })).statusCode, 400);
  const pastRsvp = await app.inject({
    method: 'POST',
    url: '/api/events/past-tasting/rsvp',
    headers: memberAuth,
    payload: { occurrenceStart: pastOccurrence },
  });
  assert.equal(pastRsvp.statusCode, 409);
  assert.equal(pastRsvp.json<{ error: { code: string } }>().error.code, 'rsvp_closed');
  store.events.splice(store.events.indexOf(pastEvent), 1);

  assert.equal((await app.inject({ method: 'GET', url: '/api/admin/users?q=rbac' })).statusCode, 401);
  assert.equal((await app.inject({ method: 'GET', url: '/api/admin/points', headers: memberAuth })).statusCode, 403);

  const search = await app.inject({
    method: 'GET',
    url: '/api/admin/users?q=rbac',
    headers: staffAuth,
  });
  assert.equal(search.statusCode, 200);
  assert.equal(search.json<{ users: unknown[]; total: number }>().total, 3);
  assert.equal(JSON.stringify(search.json()).includes('passwordHash'), false);

  const tastingOccurrence = store.events[0].startsAt;
  const rsvp = await app.inject({
    method: 'POST',
    url: '/api/events/tasting/rsvp',
    headers: memberAuth,
    payload: { occurrenceStart: tastingOccurrence },
  });
  assert.equal(rsvp.statusCode, 201);
  const attendees = await app.inject({
    method: 'GET',
    url: `/api/admin/events/tasting/attendees?occurrenceStart=${encodeURIComponent(tastingOccurrence)}`,
    headers: staffAuth,
  });
  assert.equal(attendees.statusCode, 200);
  const attendeeData = attendees.json<{ attendees: Array<Record<string, unknown>>; total: number }>();
  assert.equal(attendeeData.total, 1);
  assert.equal(attendeeData.attendees[0].name, 'RBAC Member');
  assert.equal('email' in attendeeData.attendees[0], false);
  const guest = await app.inject({
    method: 'POST',
    url: '/api/admin/events/tasting/bracket/guests',
    headers: staffAuth,
    payload: { occurrenceStart: tastingOccurrence, name: 'Guest Player' },
  });
  assert.equal(guest.statusCode, 200);
  const guestList = await app.inject({
    method: 'GET',
    url: `/api/admin/events/tasting/bracket/guests?occurrenceStart=${encodeURIComponent(tastingOccurrence)}`,
    headers: staffAuth,
  });
  assert.equal(guestList.statusCode, 200);
  assert.equal(guestList.json<{ guests: Array<{ name: string }> }>().guests[0].name, 'Guest Player');
  const memberBracket = await app.inject({
    method: 'GET',
    url: `/api/events/tasting/bracket?occurrenceStart=${encodeURIComponent(tastingOccurrence)}`,
    headers: memberAuth,
  });
  assert.equal(memberBracket.statusCode, 200);
  assert.equal(memberBracket.json<{ bracket: TournamentBracket }>().bracket.entrants.length, 0);
  assert.equal(memberBracket.json<{ bracket: TournamentBracket }>().bracket.participantCount, 2);
  assert.equal(JSON.stringify(memberBracket.json()).includes('Guest Player'), false);
  assert.equal((await app.inject({
    method: 'POST',
    url: '/api/admin/events/tasting/bracket/draw',
    headers: memberAuth,
    payload: { occurrenceStart: tastingOccurrence },
  })).statusCode, 403);
  const earlyDraw = await app.inject({
    method: 'POST',
    url: '/api/admin/events/tasting/bracket/draw',
    headers: staffAuth,
    payload: { occurrenceStart: tastingOccurrence },
  });
  assert.equal(earlyDraw.statusCode, 409);

  const closedOccurrence = new Date(Date.now() - 1_000).toISOString();
  const rsvps = store.rsvps.get(`tasting:${tastingOccurrence}`);
  const guestEntries = store.guests.get(`tasting:${tastingOccurrence}`);
  store.rsvps.delete(`tasting:${tastingOccurrence}`);
  store.guests.delete(`tasting:${tastingOccurrence}`);
  store.rsvps.set(`tasting:${closedOccurrence}`, rsvps ?? new Set());
  store.guests.set(`tasting:${closedOccurrence}`, guestEntries ?? []);
  store.events[0].startsAt = closedOccurrence;
  const finalizedBracket = await app.inject({
    method: 'GET',
    url: `/api/events/tasting/bracket?occurrenceStart=${encodeURIComponent(closedOccurrence)}`,
    headers: memberAuth,
  });
  assert.equal(finalizedBracket.statusCode, 200);
  const visibleBracket = finalizedBracket.json<{ bracket: TournamentBracket }>().bracket;
  assert.equal(visibleBracket.status, 'drawn');
  assert.deepEqual(visibleBracket.entrants.map(entrant => entrant.name).sort(), ['Guest Player', 'RBAC Member']);
  const correctionMatchId = randomUUID();
  const firstWinnerId = visibleBracket.entrants[0].entrantId;
  const correctedWinnerId = visibleBracket.entrants[1].entrantId;
  const firstResult = await app.inject({
    method: 'POST',
    url: `/api/admin/events/tasting/bracket/matches/${correctionMatchId}/winner`,
    headers: staffAuth,
    payload: { occurrenceStart: closedOccurrence, winnerEntrantId: firstWinnerId },
  });
  assert.equal(firstResult.statusCode, 200);
  assert.equal(firstResult.json<{ bracket: TournamentBracket }>().bracket.status, 'drawn');
  const correctedResult = await app.inject({
    method: 'POST',
    url: `/api/admin/events/tasting/bracket/matches/${correctionMatchId}/winner`,
    headers: staffAuth,
    payload: { occurrenceStart: closedOccurrence, winnerEntrantId: correctedWinnerId },
  });
  assert.equal(correctedResult.statusCode, 200);
  assert.equal(correctedResult.json<{ bracket: TournamentBracket }>().bracket.status, 'drawn');
  assert.equal(correctedResult.json<{ bracket: TournamentBracket }>().bracket.championEntrantId, correctedWinnerId);
  const bracketDraw = await app.inject({
    method: 'POST',
    url: '/api/admin/events/tasting/bracket/draw',
    headers: staffAuth,
    payload: { occurrenceStart: closedOccurrence },
  });
  assert.equal(bracketDraw.statusCode, 200);
  assert.equal(bracketDraw.json<{ bracket: TournamentBracket }>().bracket.status, 'drawn');
  const expiredOccurrence = new Date(Date.now() - 48 * 60 * 60_000).toISOString();
  const closedRsvps = store.rsvps.get(`tasting:${closedOccurrence}`);
  const closedGuests = store.guests.get(`tasting:${closedOccurrence}`);
  store.rsvps.delete(`tasting:${closedOccurrence}`);
  store.guests.delete(`tasting:${closedOccurrence}`);
  store.rsvps.set(`tasting:${expiredOccurrence}`, closedRsvps ?? new Set());
  store.guests.set(`tasting:${expiredOccurrence}`, closedGuests ?? []);
  store.events[0].startsAt = expiredOccurrence;
  const expiredBracket = await app.inject({
    method: 'GET',
    url: `/api/events/tasting/bracket?occurrenceStart=${encodeURIComponent(expiredOccurrence)}`,
    headers: memberAuth,
  });
  assert.equal(expiredBracket.statusCode, 200);
  assert.equal(expiredBracket.json<{ bracket: TournamentBracket }>().bracket.status, 'completed');
  const lateCorrection = await app.inject({
    method: 'POST',
    url: `/api/admin/events/tasting/bracket/matches/${correctionMatchId}/winner`,
    headers: staffAuth,
    payload: { occurrenceStart: expiredOccurrence, winnerEntrantId: firstWinnerId },
  });
  assert.equal(lateCorrection.statusCode, 409);
  assert.equal((await app.inject({ method: 'GET', url: '/api/admin/events', headers: staffAuth })).statusCode, 200);
  assert.equal((await app.inject({ method: 'GET', url: '/api/admin/events', headers: memberAuth })).statusCode, 403);

  const eventInput = {
    title: 'RBAC test event',
    startsAt: '2027-01-01T10:00:00Z',
    description: 'Test event',
    tag: 'TEST',
    capacity: 2,
    rsvpOpen: true,
    recurrence: 'weekly',
    recurrenceUntil: null,
  };
  assert.equal((await app.inject({
    method: 'POST',
    url: '/api/admin/events',
    headers: memberAuth,
    payload: eventInput,
  })).statusCode, 403);
  const createdEvent = await app.inject({
    method: 'POST',
    url: '/api/admin/events',
    headers: staffAuth,
    payload: { ...eventInput, id: 'client-controlled-id' },
  });
  assert.equal(createdEvent.statusCode, 201);
  const eventId = createdEvent.json<{ event: EventRecord }>().event.id;
  assert.notEqual(eventId, 'client-controlled-id');
  assert.equal(createdEvent.json<{ event: EventRecord }>().event.bracketEnabled, false);
  const createdPoolEvent = await app.inject({
    method: 'POST',
    url: '/api/admin/events',
    headers: staffAuth,
    payload: { ...eventInput, tag: 'pool', bracketEnabled: false },
  });
  assert.equal(createdPoolEvent.statusCode, 201);
  assert.equal(createdPoolEvent.json<{ event: EventRecord }>().event.bracketEnabled, true);
  const rescheduledStart = '2027-01-02T10:00:00Z';
  const updatedEvent = await app.inject({
    method: 'POST',
    url: `/api/admin/events/${eventId}/update`,
    headers: staffAuth,
    payload: { ...eventInput, startsAt: rescheduledStart, bracketEnabled: true },
  });
  assert.equal(updatedEvent.statusCode, 200);
  assert.equal(updatedEvent.json<{ event: EventRecord }>().event.bracketEnabled, true);
  const eventOccurrence = '2027-01-02T10:00:00.000Z';
  const rsvpCreated = await app.inject({
    method: 'POST',
    url: `/api/events/${eventId}/rsvp`,
    headers: memberAuth,
    payload: { occurrenceStart: eventOccurrence },
  });
  assert.equal(rsvpCreated.statusCode, 201);
  const separateOccurrence = await app.inject({
    method: 'POST',
    url: `/api/events/${eventId}/rsvp`,
    headers: memberAuth,
    payload: { occurrenceStart: '2027-01-08T10:00:00.000Z' },
  });
  assert.equal(separateOccurrence.statusCode, 201);
  assert.equal((await app.inject({
    method: 'POST',
    url: `/api/admin/events/${eventId}/update`,
    headers: staffAuth,
    payload: { ...eventInput, startsAt: rescheduledStart, capacity: 1, bracketEnabled: true },
  })).statusCode, 200);
  const full = await app.inject({
    method: 'POST',
    url: `/api/events/${eventId}/rsvp`,
    headers: staffAuth,
    payload: { occurrenceStart: eventOccurrence },
  });
  assert.equal(full.statusCode, 409);
  assert.equal(full.json<{ error: { code: string } }>().error.code, 'event_full');
  assert.equal((await app.inject({
    method: 'POST',
    url: `/api/admin/events/${eventId}/archive`,
    headers: staffAuth,
    payload: {},
  })).statusCode, 200);

  const adminEvent = await app.inject({
    method: 'POST',
    url: '/api/admin/events',
    headers: adminAuth,
    payload: { ...eventInput, title: 'Admin-managed event' },
  });
  assert.equal(adminEvent.statusCode, 201);

  const rewardInput = { name: 'RBAC reward', pointsCost: 75, icon: '🎁' };
  assert.equal((await app.inject({
    method: 'POST',
    url: '/api/admin/rewards',
    headers: staffAuth,
    payload: rewardInput,
  })).statusCode, 403);
  const createdReward = await app.inject({
    method: 'POST',
    url: '/api/admin/rewards',
    headers: adminAuth,
    payload: { ...rewardInput, id: 'client-controlled-reward' },
  });
  assert.equal(createdReward.statusCode, 201);
  const rewardId = createdReward.json<{ reward: { id: string } }>().reward.id;
  assert.notEqual(rewardId, 'client-controlled-reward');
  assert.equal((await app.inject({
    method: 'POST',
    url: `/api/admin/rewards/${rewardId}/update`,
    headers: adminAuth,
    payload: { ...rewardInput, pointsCost: 90 },
  })).statusCode, 200);
  assert.equal((await app.inject({
    method: 'POST',
    url: `/api/admin/rewards/${rewardId}/archive`,
    headers: adminAuth,
    payload: {},
  })).statusCode, 200);

  assert.equal((await app.inject({
    method: 'POST',
    url: `/api/admin/users/${staff.id}/role`,
    headers: adminAuth,
    payload: { role: 'admin' },
  })).statusCode, 200);
  assert.equal((await app.inject({
    method: 'POST',
    url: `/api/admin/users/${admin.id}/role`,
    headers: adminAuth,
    payload: { role: 'staff' },
  })).statusCode, 409);
  assert.ok(store.audit.some(entry => entry.action === 'user.role_change'));
  assert.ok(store.audit.some(entry => entry.action === 'event.create'));
  assert.ok(store.audit.some(entry => entry.action === 'event.update'));
  assert.ok(store.audit.some(entry => entry.action === 'event.archive'));
  assert.ok(store.audit.some(entry => entry.action === 'reward.archive'));
});

test('notification APIs keep feeds and preferences scoped to the signed-in user', async () => {
  const member = await createAuthenticatedUser('Notification Member', 'notification-member@example.com');
  const other = await createAuthenticatedUser('Other Member', 'notification-other@example.com');
  assert.equal((await app.inject({ method: 'GET', url: '/api/notifications' })).statusCode, 401);

  const defaults = await app.inject({
    method: 'GET',
    url: '/api/notifications/preferences',
    headers: member.headers,
  });
  assert.equal(defaults.statusCode, 200);
  assert.deepEqual(defaults.json<{ preferences: NotificationPreferences }>().preferences, {
    rsvpUpdatesEnabled: true,
    eventChangesEnabled: true,
    rewardsEnabled: true,
    announcementsEnabled: true,
    pushEnabled: true,
    reminderSchedule: '24h',
  });

  const invalidPreferences = await app.inject({
    method: 'POST',
    url: '/api/notifications/preferences',
    headers: member.headers,
    payload: { pushEnabled: false },
  });
  assert.equal(invalidPreferences.statusCode, 400);

  const eventId = 'notifications-event';
  const occurrenceStart = new Date(Date.now() + 60 * 60_000).toISOString();
  store.events.push({
    ...store.events[0],
    id: eventId,
    title: 'Notification event',
    startsAt: occurrenceStart,
    bracketEnabled: false,
  });
  const rsvp = await app.inject({
    method: 'POST',
    url: `/api/events/${eventId}/rsvp`,
    headers: member.headers,
    payload: { occurrenceStart },
  });
  assert.equal(rsvp.statusCode, 201);

  const feed = await app.inject({
    method: 'GET',
    url: '/api/notifications?page=1&pageSize=10',
    headers: member.headers,
  });
  assert.equal(feed.statusCode, 200);
  const notification = feed.json<{ items: AppNotification[]; unreadCount: number }>().items[0];
  assert.equal(notification.type, 'rsvp_confirmed');
  assert.equal(feed.json<{ unreadCount: number }>().unreadCount, 1);
  assert.equal(JSON.stringify(feed.json()).includes('notification-other@example.com'), false);

  const unauthorizedRead = await app.inject({
    method: 'POST',
    url: `/api/notifications/${notification.id}/read`,
    headers: other.headers,
    payload: {},
  });
  assert.equal(unauthorizedRead.statusCode, 404);
  const read = await app.inject({
    method: 'POST',
    url: `/api/notifications/${notification.id}/read`,
    headers: member.headers,
    payload: {},
  });
  assert.equal(read.statusCode, 200);
  assert.equal((await app.inject({
    method: 'GET',
    url: '/api/notifications',
    headers: member.headers,
  })).json<{ unreadCount: number }>().unreadCount, 0);

  const saved = await app.inject({
    method: 'POST',
    url: '/api/notifications/preferences',
    headers: member.headers,
    payload: {
      rsvpUpdatesEnabled: false,
      eventChangesEnabled: true,
      rewardsEnabled: true,
      announcementsEnabled: false,
      pushEnabled: false,
      reminderSchedule: 'off',
    },
  });
  assert.equal(saved.statusCode, 200);
  assert.equal(saved.json<{ preferences: NotificationPreferences }>().preferences.pushEnabled, false);

  const token = 'ExponentPushToken[abc123ABC_1234567890]';
  assert.equal((await app.inject({
    method: 'POST',
    url: '/api/notifications/push-token',
    headers: member.headers,
    payload: { token, platform: 'ios' },
  })).statusCode, 200);
  assert.equal((await app.inject({
    method: 'POST',
    url: '/api/notifications/push-token',
    headers: member.headers,
    payload: { token: 'not-an-expo-token', platform: 'ios' },
  })).statusCode, 400);
  assert.equal((await app.inject({
    method: 'DELETE',
    url: '/api/notifications/push-token',
    headers: member.headers,
    payload: { token },
  })).statusCode, 200);
});

test('only staff can publish idempotent event-targeted announcements', async () => {
  const member = await createAuthenticatedUser('Announcement Recipient', 'announcement-recipient@example.com');
  const staff = await createAuthenticatedUser('Announcement Staff', 'announcement-staff@example.com', 'staff');
  const eventId = 'announcement-event';
  const occurrenceStart = new Date(Date.now() + 2 * 60 * 60_000).toISOString();
  store.events.push({
    ...store.events[0],
    id: eventId,
    title: 'Announcement event',
    startsAt: occurrenceStart,
    bracketEnabled: false,
  });
  assert.equal(await store.rsvpToEvent(member.user.id, eventId, occurrenceStart), 'rsvped');

  const request = {
    method: 'POST' as const,
    url: '/api/admin/announcements',
    headers: { ...staff.headers, 'idempotency-key': 'announcement-event-0001' },
    payload: {
      title: 'Schedule update',
      body: 'The event starts at the posted time.',
      audience: { type: 'event', eventId, occurrenceStart },
    },
  };
  assert.equal((await app.inject({ ...request, headers: member.headers })).statusCode, 403);
  const published = await app.inject(request);
  assert.equal(published.statusCode, 201);
  assert.deepEqual(published.json(), { recipients: 1, alreadyApplied: false });
  const repeated = await app.inject(request);
  assert.equal(repeated.statusCode, 200);
  assert.deepEqual(repeated.json(), { recipients: 1, alreadyApplied: true });

  const feed = await app.inject({
    method: 'GET',
    url: '/api/notifications',
    headers: member.headers,
  });
  assert.ok(feed.json<{ items: AppNotification[] }>().items.some(item => item.type === 'announcement'));
});

test('event ideas support role-gated review and private, reversible voting', async () => {
  const member = await createAuthenticatedUser('Ideas Member', 'ideas-member@example.com');
  const staff = await createAuthenticatedUser('Ideas Staff', 'ideas-staff@example.com', 'staff');
  const admin = await createAuthenticatedUser('Ideas Admin', 'ideas-admin@example.com', 'admin');

  assert.equal((await app.inject({ method: 'GET', url: '/api/ideas' })).statusCode, 401);
  assert.equal((await app.inject({
    method: 'POST',
    url: '/api/ideas',
    headers: member.headers,
    payload: { title: '   ', description: 'Some details' },
  })).statusCode, 400);

  async function submitIdea(headers: Record<string, string>, title: string) {
    const response = await app.inject({
      method: 'POST',
      url: '/api/ideas',
      headers,
      payload: { title, description: `${title} would bring neighbors together.` },
    });
    assert.equal(response.statusCode, 201);
    return response.json<{ idea: MemberEventIdea }>().idea;
  }

  const memberIdea = await submitIdea(member.headers, 'Community garden picnic');
  const staffIdea = await submitIdea(staff.headers, 'Neighborhood trivia night');
  const adminIdea = await submitIdea(admin.headers, 'Seasonal cooking workshop');
  assert.equal(memberIdea.status, 'pending');

  const privateMemberBoard = await app.inject({
    method: 'GET',
    url: '/api/ideas',
    headers: member.headers,
  });
  assert.equal(privateMemberBoard.statusCode, 200);
  assert.deepEqual(privateMemberBoard.json<EventIdeasBoard>().ideas, []);
  assert.equal(privateMemberBoard.json<EventIdeasBoard>().mySubmissions[0].id, memberIdea.id);
  assert.equal((await app.inject({
    method: 'GET',
    url: '/api/admin/ideas',
    headers: member.headers,
  })).statusCode, 403);
  assert.equal((await app.inject({
    method: 'POST',
    url: `/api/admin/ideas/${memberIdea.id}/publish`,
    headers: member.headers,
  })).statusCode, 403);

  const staffQueue = await app.inject({
    method: 'GET',
    url: '/api/admin/ideas',
    headers: staff.headers,
  });
  assert.equal(staffQueue.statusCode, 200);
  const staffIdeas = staffQueue.json<{ ideas: StaffEventIdea[] }>().ideas;
  assert.equal(staffIdeas.find(idea => idea.id === adminIdea.id)?.submitter.email, admin.user.email);
  assert.equal(staffIdeas.find(idea => idea.id === memberIdea.id)?.voteCount, 0);

  assert.equal((await app.inject({
    method: 'POST',
    url: `/api/admin/ideas/${memberIdea.id}/publish`,
    headers: staff.headers,
  })).statusCode, 200);
  assert.equal((await app.inject({
    method: 'POST',
    url: `/api/admin/ideas/${staffIdea.id}/reject`,
    headers: admin.headers,
  })).statusCode, 200);
  const memberBadges = await app.inject({
    method: 'GET',
    url: '/api/me/badges',
    headers: member.headers,
  });
  assert.ok(memberBadges.json<{ badges: BadgeProgress[] }>().badges
    .find(badge => badge.id === 'community-voice')?.earnedAt);

  const pendingVote = await app.inject({
    method: 'POST',
    url: `/api/ideas/${adminIdea.id}/vote`,
    headers: member.headers,
    payload: {},
  });
  assert.equal(pendingVote.statusCode, 404);

  const voteRequest = {
    method: 'POST' as const,
    url: `/api/ideas/${memberIdea.id}/vote`,
    payload: {},
  };
  assert.equal((await app.inject({ ...voteRequest, headers: member.headers })).statusCode, 200);
  assert.equal((await app.inject({ ...voteRequest, headers: member.headers })).statusCode, 200);
  assert.equal((await app.inject({ ...voteRequest, headers: staff.headers })).statusCode, 200);
  assert.equal((await app.inject({ ...voteRequest, headers: admin.headers })).statusCode, 200);

  let board = (await app.inject({
    method: 'GET',
    url: '/api/ideas',
    headers: member.headers,
  })).json<EventIdeasBoard>();
  assert.equal(board.ideas[0].voteCount, 3);
  assert.equal(board.ideas[0].hasVoted, true);
  assert.equal(board.ideas[0].status, 'published');
  assert.equal('submitter' in board.ideas[0], false);
  assert.equal(JSON.stringify(board.ideas).includes(staff.user.email), false);
  assert.equal(board.mySubmissions[0].status, 'published');

  assert.equal((await app.inject({
    method: 'DELETE',
    url: `/api/ideas/${memberIdea.id}/vote`,
    headers: member.headers,
  })).statusCode, 200);
  board = (await app.inject({
    method: 'GET',
    url: '/api/ideas',
    headers: member.headers,
  })).json<EventIdeasBoard>();
  assert.equal(board.ideas[0].voteCount, 2);
  assert.equal(board.ideas[0].hasVoted, false);

  assert.equal((await app.inject({
    method: 'POST',
    url: `/api/admin/ideas/${memberIdea.id}/close-voting`,
    headers: admin.headers,
  })).statusCode, 200);
  board = (await app.inject({
    method: 'GET',
    url: '/api/ideas',
    headers: staff.headers,
  })).json<EventIdeasBoard>();
  assert.equal(board.ideas[0].status, 'closed');
  assert.equal(board.ideas[0].voteCount, 2);
  assert.equal((await app.inject({ ...voteRequest, headers: member.headers })).statusCode, 409);
  assert.equal((await app.inject({
    method: 'DELETE',
    url: `/api/ideas/${memberIdea.id}/vote`,
    headers: member.headers,
  })).statusCode, 409);

  for (let index = 0; index < 5; index += 1) {
    const idea = await submitIdea(member.headers, `Community ballot idea ${index + 1}`);
    assert.equal((await app.inject({
      method: 'POST',
      url: `/api/admin/ideas/${idea.id}/publish`,
      headers: admin.headers,
    })).statusCode, 200);
    assert.equal((await app.inject({
      method: 'POST',
      url: `/api/ideas/${idea.id}/vote`,
      headers: member.headers,
      payload: {},
    })).statusCode, 200);
  }
  const ballotBadge = (await app.inject({
    method: 'GET',
    url: '/api/me/badges',
    headers: member.headers,
  })).json<{ badges: BadgeProgress[] }>().badges.find(badge => badge.id === 'community-ballot');
  assert.equal(ballotBadge?.progress, 5);
  assert.ok(ballotBadge?.earnedAt);
});

test('event check-ins enforce staff issuance, award points once, and unlock badges', async () => {
  const member = await createAuthenticatedUser('Check-in Member', `checkin-member-${randomUUID()}@example.com`);
  const staff = await createAuthenticatedUser('Check-in Staff', `checkin-staff-${randomUUID()}@example.com`, 'staff');
  const event: EventRecord = {
    ...store.events[0],
    id: `checkin-${randomUUID()}`,
    title: 'Community kava tasting',
    startsAt: new Date(Date.now() + 5 * 60_000).toISOString(),
    attendancePoints: 25,
    tag: 'TASTING',
  };
  store.events.push(event);
  const occurrenceStart = event.startsAt;
  const localStart = easternDateParts(new Date(occurrenceStart));
  const localDayStart = Date.UTC(localStart.year, localStart.month - 1, localStart.day);
  const mondayOffset = (new Date(localDayStart).getUTCDay() + 6) % 7;
  const weekStart = localDayStart - mondayOffset * 86_400_000;
  const historicOccurrences = [
    new Date(weekStart - 14 * 86_400_000 + 2 * 86_400_000 + 17 * 3_600_000).toISOString(),
    new Date(weekStart - 7 * 86_400_000 + 2 * 86_400_000 + 17 * 3_600_000).toISOString(),
    new Date(Date.UTC(localStart.year, localStart.month - 3, 15, 17)).toISOString(),
    new Date(Date.UTC(localStart.year, localStart.month - 2, 15, 17)).toISOString(),
  ];
  historicOccurrences.forEach((historicOccurrence, index) => {
    store.eventCheckIns.set(`history:${member.user.id}:${index}`, {
      eventId: `${event.id}-history-${index}`,
      occurrenceStart: historicOccurrence,
      userId: member.user.id,
      pointsAwarded: 0,
      checkedInAt: historicOccurrence,
    });
  });
  const issueRequest = {
    method: 'POST' as const,
    url: `/api/admin/events/${event.id}/check-in-code`,
    payload: { occurrenceStart },
  };

  try {
    assert.equal((await app.inject({
      method: 'POST',
      url: issueRequest.url,
      headers: member.headers,
      payload: issueRequest.payload,
    })).statusCode, 403);

    const issued = await app.inject({ ...issueRequest, headers: staff.headers });
    assert.equal(issued.statusCode, 200);
    const firstCode = issued.json<{ code: EventCheckInCode }>().code;
    assert.equal(firstCode.attendancePoints, 25);
    assert.equal(Date.parse(firstCode.expiresAt) > Date.now(), true);

    const firstCheckIn = await app.inject({
      method: 'POST',
      url: '/api/events/check-in',
      headers: member.headers,
      payload: { token: firstCode.token },
    });
    assert.equal(firstCheckIn.statusCode, 201);
    const firstResult = firstCheckIn.json<EventCheckInResult>();
    assert.equal(firstResult.attendancePoints, 25);
    assert.equal(firstResult.balance, 25);
    assert.equal(firstResult.alreadyApplied, false);
    assert.deepEqual(firstResult.badgesAwarded.map(badge => badge.id), [
      'first-event', 'regular-5', 'weekly-roots', 'steady-roots',
    ]);

    const refreshed = await app.inject({ ...issueRequest, headers: staff.headers });
    assert.equal(refreshed.statusCode, 200);
    const refreshedCode = refreshed.json<{ code: EventCheckInCode }>().code;
    const revokedCheckIn = await app.inject({
      method: 'POST',
      url: '/api/events/check-in',
      headers: member.headers,
      payload: { token: firstCode.token },
    });
    assert.equal(revokedCheckIn.statusCode, 400);

    const duplicateCheckIn = await app.inject({
      method: 'POST',
      url: '/api/events/check-in',
      headers: member.headers,
      payload: { token: refreshedCode.token },
    });
    assert.equal(duplicateCheckIn.statusCode, 200);
    assert.equal(duplicateCheckIn.json<EventCheckInResult>().alreadyApplied, true);
    assert.equal(duplicateCheckIn.json<EventCheckInResult>().balance, 25);

    const badges = await app.inject({
      method: 'GET',
      url: '/api/me/badges',
      headers: member.headers,
    });
    assert.equal(badges.statusCode, 200);
    assert.ok(badges.json<{ badges: BadgeProgress[] }>().badges
      .find(badge => badge.id === 'first-event')?.earnedAt);
    for (const badgeId of ['weekly-roots', 'steady-roots']) {
      const badge = badges.json<{ badges: BadgeProgress[] }>().badges.find(item => item.id === badgeId);
      assert.equal(badge?.progress, 3);
      assert.ok(badge?.earnedAt);
    }

    const storedCode = store.eventCheckInCodes.get(refreshedCode.token);
    assert.ok(storedCode);
    storedCode.expiresAt = new Date(Date.now() - 1_000).toISOString();
    const expiredCheckIn = await app.inject({
      method: 'POST',
      url: '/api/events/check-in',
      headers: member.headers,
      payload: { token: refreshedCode.token },
    });
    assert.equal(expiredCheckIn.statusCode, 400);
  } finally {
    for (const [key, checkIn] of store.eventCheckIns) {
      if (checkIn.userId === member.user.id) store.eventCheckIns.delete(key);
    }
    store.userBadges.delete(member.user.id);
    store.events.splice(store.events.indexOf(event), 1);
  }
});
