ALTER TABLE events
  ADD COLUMN attendance_points INTEGER NOT NULL DEFAULT 10
    CHECK (attendance_points BETWEEN 0 AND 10000);

ALTER TABLE points_ledger
  DROP CONSTRAINT points_ledger_entry_type_check,
  ADD CONSTRAINT points_ledger_entry_type_check
    CHECK (entry_type IN ('purchase_credit', 'admin_credit', 'redemption', 'event_checkin'));

CREATE TABLE event_checkin_codes (
  id UUID PRIMARY KEY,
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  occurrence_start TIMESTAMPTZ NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (expires_at > created_at)
);

CREATE UNIQUE INDEX event_checkin_codes_active_occurrence_idx
  ON event_checkin_codes (event_id, occurrence_start)
  WHERE revoked_at IS NULL;

CREATE INDEX event_checkin_codes_expiry_idx
  ON event_checkin_codes (expires_at)
  WHERE revoked_at IS NULL;

CREATE TABLE event_checkins (
  id UUID PRIMARY KEY,
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  occurrence_start TIMESTAMPTZ NOT NULL,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  points_awarded INTEGER NOT NULL CHECK (points_awarded BETWEEN 0 AND 10000),
  checked_in_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (event_id, occurrence_start, user_id)
);

CREATE INDEX event_checkins_user_checked_in_idx
  ON event_checkins (user_id, checked_in_at DESC);

CREATE TABLE badges (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  icon TEXT NOT NULL,
  target INTEGER NOT NULL CHECK (target > 0),
  sort_order INTEGER NOT NULL UNIQUE
);

INSERT INTO badges (id, name, description, icon, target, sort_order) VALUES
  ('first-event', 'First Gathering', 'Check in at your first Kava Grove event.', '🌱', 1, 1),
  ('regular-5', 'House Regular', 'Check in at five Kava Grove events.', '🥥', 5, 2),
  ('regular-10', 'Community Pillar', 'Check in at ten Kava Grove events.', '✨', 10, 3),
  ('event-explorer', 'Event Explorer', 'Attend events across three different event types.', '🌺', 3, 4),
  ('community-voice', 'Community Voice', 'Have an event idea published for community voting.', '💡', 1, 5);

CREATE TABLE user_badges (
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  badge_id TEXT NOT NULL REFERENCES badges(id) ON DELETE RESTRICT,
  awarded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  source_type TEXT NOT NULL CHECK (source_type IN ('event_checkin', 'event_idea')),
  source_id UUID NOT NULL,
  PRIMARY KEY (user_id, badge_id)
);

CREATE OR REPLACE FUNCTION notify_points_award() RETURNS TRIGGER AS $$
DECLARE
  created_notification_id UUID;
BEGIN
  IF NEW.delta <= 0 OR NEW.entry_type NOT IN ('purchase_credit', 'admin_credit', 'event_checkin') THEN
    RETURN NEW;
  END IF;

  IF NOT COALESCE((
    SELECT rewards_enabled FROM notification_preferences WHERE user_id = NEW.user_id
  ), TRUE) THEN
    RETURN NEW;
  END IF;

  INSERT INTO notifications (
    id, user_id, notification_type, title, body, data, dedupe_key
  )
  VALUES (
    gen_random_uuid(),
    NEW.user_id,
    'points_earned',
    CASE WHEN NEW.entry_type = 'event_checkin' THEN 'Event check-in points' ELSE 'Points added' END,
    CASE
      WHEN NEW.entry_type = 'event_checkin' THEN
        NEW.delta::TEXT || CASE WHEN NEW.delta = 1 THEN ' point earned for checking in at '
                                ELSE ' points earned for checking in at ' END ||
        COALESCE((
          SELECT e.title
          FROM event_checkins checkin
          JOIN events e ON e.id = checkin.event_id
          WHERE checkin.id = NEW.reference_id
        ), 'a Kava Grove event') || '.'
      ELSE
        NEW.delta::TEXT || CASE WHEN NEW.delta = 1 THEN ' reward point was added to your balance.'
                                ELSE ' reward points were added to your balance.' END
    END,
    jsonb_build_object('delta', NEW.delta),
    'points-earned:' || NEW.id::TEXT
  )
  ON CONFLICT (user_id, dedupe_key) DO NOTHING
  RETURNING id INTO created_notification_id;

  IF created_notification_id IS NOT NULL AND COALESCE((
    SELECT push_enabled FROM notification_preferences WHERE user_id = NEW.user_id
  ), TRUE) THEN
    INSERT INTO notification_push_outbox (id, notification_id, push_token_id)
    SELECT gen_random_uuid(), created_notification_id, token.id
    FROM notification_push_tokens token
    WHERE token.user_id = NEW.user_id AND token.revoked_at IS NULL
    ON CONFLICT (notification_id, push_token_id) DO NOTHING;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
