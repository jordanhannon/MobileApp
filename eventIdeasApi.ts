import { apiRequest } from './auth';

export type EventIdeaStatus = 'pending' | 'published' | 'rejected' | 'closed';

export type MemberEventIdea = {
  id: string;
  title: string;
  description: string;
  status: EventIdeaStatus;
  submittedAt: string;
  reviewedAt: string | null;
  publishedAt: string | null;
  closedAt: string | null;
};

export type BoardEventIdea = Omit<MemberEventIdea, 'status' | 'reviewedAt'> & {
  status: 'published' | 'closed';
  voteCount: number;
  hasVoted: boolean;
};

export type EventIdeasBoard = {
  ideas: BoardEventIdea[];
  mySubmissions: MemberEventIdea[];
};

export type StaffEventIdea = MemberEventIdea & {
  submitter: { id: string; name: string; email: string };
  voteCount: number;
};

export async function fetchEventIdeas(): Promise<EventIdeasBoard> {
  return apiRequest('/ideas');
}

export async function submitEventIdea(title: string, description: string): Promise<MemberEventIdea> {
  const response = await apiRequest<{ idea: MemberEventIdea }>('/ideas', {
    method: 'POST',
    body: { title, description },
  });
  return response.idea;
}

export async function voteForEventIdea(ideaId: string): Promise<void> {
  await apiRequest(`/ideas/${encodeURIComponent(ideaId)}/vote`, { method: 'POST', body: {} });
}

export async function removeEventIdeaVote(ideaId: string): Promise<void> {
  await apiRequest(`/ideas/${encodeURIComponent(ideaId)}/vote`, { method: 'DELETE' });
}

export async function fetchStaffEventIdeas(): Promise<StaffEventIdea[]> {
  const response = await apiRequest<{ ideas: StaffEventIdea[] }>('/admin/ideas');
  return response.ideas;
}

export async function publishEventIdea(ideaId: string): Promise<void> {
  await apiRequest(`/admin/ideas/${encodeURIComponent(ideaId)}/publish`, { method: 'POST', body: {} });
}

export async function rejectEventIdea(ideaId: string): Promise<void> {
  await apiRequest(`/admin/ideas/${encodeURIComponent(ideaId)}/reject`, { method: 'POST', body: {} });
}

export async function closeEventIdeaVoting(ideaId: string): Promise<void> {
  await apiRequest(`/admin/ideas/${encodeURIComponent(ideaId)}/close-voting`, { method: 'POST', body: {} });
}
