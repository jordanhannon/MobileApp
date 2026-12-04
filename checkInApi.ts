import { apiRequest } from './auth';

export type EventCheckInCode = {
  token: string;
  eventId: string;
  eventTitle: string;
  occurrenceStart: string;
  attendancePoints: number;
  expiresAt: string;
};

export type BadgeAward = {
  id: string;
  name: string;
  icon: string;
};

export type EventCheckInResult = {
  eventTitle: string;
  occurrenceStart: string;
  attendancePoints: number;
  balance: number;
  alreadyApplied: boolean;
  badgesAwarded: BadgeAward[];
};

export type MemberBadge = {
  id: string;
  name: string;
  description: string;
  icon: string;
  target: number;
  progress: number;
  earnedAt: string | null;
};

export async function createCheckInCode(
  eventId: string,
  occurrenceStart: string,
): Promise<EventCheckInCode> {
  const response = await apiRequest<{ code: EventCheckInCode }>(
    `/admin/events/${encodeURIComponent(eventId)}/check-in-code`,
    { method: 'POST', body: { occurrenceStart } },
  );
  return response.code;
}

export async function submitEventCheckIn(token: string): Promise<EventCheckInResult> {
  return apiRequest('/events/check-in', { method: 'POST', body: { token } });
}

export async function fetchMemberBadges(): Promise<MemberBadge[]> {
  const response = await apiRequest<{ badges: MemberBadge[] }>('/me/badges');
  return response.badges;
}
