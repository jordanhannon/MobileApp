INSERT INTO badges (id, name, description, icon, target, sort_order) VALUES
  ('weekly-roots', 'Weekly Roots', 'Check in at least once during three consecutive Monday-start weeks.', '🌿', 3, 6),
  ('steady-roots', 'Steady Roots', 'Check in at least once during three consecutive calendar months.', '🪴', 3, 7),
  ('community-ballot', 'Community Ballot', 'Vote on five different event ideas that have been published.', '🗳️', 5, 8);

WITH periods AS (
  SELECT DISTINCT user_id,
         DATE_TRUNC('week', occurrence_start AT TIME ZONE 'America/New_York')::DATE AS period_start
  FROM event_checkins
), streak_buckets AS (
  SELECT user_id, period_start,
         period_start - (ROW_NUMBER() OVER (PARTITION BY user_id ORDER BY period_start)::INTEGER * 7) AS streak_group
  FROM periods
), streaks AS (
  SELECT user_id, streak_group, COUNT(*) AS period_count, MAX(period_start) AS last_period
  FROM streak_buckets
  GROUP BY user_id, streak_group
), latest_streak AS (
  SELECT user_id, period_count, last_period,
         ROW_NUMBER() OVER (PARTITION BY user_id ORDER BY last_period DESC) AS streak_rank
  FROM streaks
)
INSERT INTO user_badges (user_id, badge_id, source_type, source_id)
SELECT streak.user_id, 'weekly-roots', 'event_checkin', latest_source.id
FROM latest_streak streak
CROSS JOIN LATERAL (
  SELECT checkin.id
  FROM event_checkins checkin
  WHERE checkin.user_id = streak.user_id
    AND DATE_TRUNC('week', checkin.occurrence_start AT TIME ZONE 'America/New_York')::DATE = streak.last_period
  ORDER BY checkin.occurrence_start DESC, checkin.checked_in_at DESC
  LIMIT 1
) latest_source
WHERE streak.streak_rank = 1 AND streak.period_count >= 3
ON CONFLICT (user_id, badge_id) DO NOTHING;

WITH periods AS (
  SELECT DISTINCT user_id,
         DATE_TRUNC('month', occurrence_start AT TIME ZONE 'America/New_York')::DATE AS period_start
  FROM event_checkins
), streak_buckets AS (
  SELECT user_id, period_start,
         period_start - (ROW_NUMBER() OVER (PARTITION BY user_id ORDER BY period_start)::INTEGER * INTERVAL '1 month') AS streak_group
  FROM periods
), streaks AS (
  SELECT user_id, streak_group, COUNT(*) AS period_count, MAX(period_start) AS last_period
  FROM streak_buckets
  GROUP BY user_id, streak_group
), latest_streak AS (
  SELECT user_id, period_count, last_period,
         ROW_NUMBER() OVER (PARTITION BY user_id ORDER BY last_period DESC) AS streak_rank
  FROM streaks
)
INSERT INTO user_badges (user_id, badge_id, source_type, source_id)
SELECT streak.user_id, 'steady-roots', 'event_checkin', latest_source.id
FROM latest_streak streak
CROSS JOIN LATERAL (
  SELECT checkin.id
  FROM event_checkins checkin
  WHERE checkin.user_id = streak.user_id
    AND DATE_TRUNC('month', checkin.occurrence_start AT TIME ZONE 'America/New_York')::DATE = streak.last_period
  ORDER BY checkin.occurrence_start DESC, checkin.checked_in_at DESC
  LIMIT 1
) latest_source
WHERE streak.streak_rank = 1 AND streak.period_count >= 3
ON CONFLICT (user_id, badge_id) DO NOTHING;

WITH qualifying_votes AS (
  SELECT vote.user_id,
         (ARRAY_AGG(vote.idea_id ORDER BY vote.created_at DESC))[1] AS idea_id
  FROM event_idea_votes vote
  JOIN event_ideas idea ON idea.id = vote.idea_id
  WHERE idea.published_at IS NOT NULL
  GROUP BY vote.user_id
  HAVING COUNT(DISTINCT vote.idea_id) >= 5
)
INSERT INTO user_badges (user_id, badge_id, source_type, source_id)
SELECT user_id, 'community-ballot', 'event_idea', idea_id
FROM qualifying_votes
ON CONFLICT (user_id, badge_id) DO NOTHING;
