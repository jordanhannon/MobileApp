UPDATE events
SET bracket_enabled = TRUE
WHERE UPPER(TRIM(tag)) = 'POOL'
  AND bracket_enabled = FALSE;
