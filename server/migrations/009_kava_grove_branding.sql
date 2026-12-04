UPDATE rewards
SET name = 'Noble Kava Shell', icon = '🥥'
WHERE id = 'coffee' AND name = 'A coffee on us';

UPDATE rewards
SET name = 'Kava Flight', icon = '🥥'
WHERE id = 'pastry' AND name = 'Your favorite pastry';

UPDATE rewards
SET name = 'Kava & Bites Pairing', icon = '🍌'
WHERE id = 'lunch' AND name = 'Lunch, with love';

UPDATE events
SET title = CASE WHEN title = 'A taste of the season' THEN 'Noble Kava Tasting' ELSE title END,
    description = CASE
      WHEN description = 'Meet our seasonal favorites with a tasting made for our members.'
        THEN 'Explore different kava preparations in a relaxed guided tasting.'
      ELSE description
    END
WHERE id = 'tasting'
  AND (title = 'A taste of the season'
    OR description = 'Meet our seasonal favorites with a tasting made for our members.');

UPDATE events
SET title = CASE WHEN title = 'Coffee & good company' THEN 'Kava & Community' ELSE title END,
    description = CASE
      WHEN description = 'Discover your new favorite brew at a relaxed coffee workshop.'
        THEN 'Meet new neighbors over a kava introduction and easy conversation.'
      ELSE description
    END
WHERE id = 'coffee'
  AND (title = 'Coffee & good company'
    OR description = 'Discover your new favorite brew at a relaxed coffee workshop.');

UPDATE events
SET title = CASE WHEN title = 'The neighborhood table' THEN 'Kava House Gathering' ELSE title END,
    description = CASE
      WHEN description = 'Come together for a cozy evening of fresh food and friendly faces.'
        THEN 'Settle in for an evening of shared shells, island-inspired bites, and good conversation.'
      ELSE description
    END
WHERE id = 'supper'
  AND (title = 'The neighborhood table'
    OR description = 'Come together for a cozy evening of fresh food and friendly faces.');
