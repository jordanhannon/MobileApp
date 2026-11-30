CREATE TABLE IF NOT EXISTS event_ideas (
  id UUID PRIMARY KEY,
  submitter_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 120),
  description TEXT NOT NULL CHECK (length(description) BETWEEN 1 AND 1000),
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'published', 'rejected', 'closed')),
  submitted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  reviewed_at TIMESTAMPTZ,
  reviewed_by UUID REFERENCES users(id) ON DELETE SET NULL,
  published_at TIMESTAMPTZ,
  closed_at TIMESTAMPTZ,
  closed_by UUID REFERENCES users(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS event_ideas_status_submitted_idx
  ON event_ideas (status, submitted_at DESC);

CREATE INDEX IF NOT EXISTS event_ideas_submitter_submitted_idx
  ON event_ideas (submitter_user_id, submitted_at DESC);

CREATE TABLE IF NOT EXISTS event_idea_votes (
  idea_id UUID NOT NULL REFERENCES event_ideas(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (idea_id, user_id)
);

CREATE INDEX IF NOT EXISTS event_idea_votes_user_idx
  ON event_idea_votes (user_id, idea_id);
