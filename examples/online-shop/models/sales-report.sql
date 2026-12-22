SELECT t.variant, n.title, t.net_units
FROM totals t LEFT JOIN names n ON n.id = t.variant
ORDER BY t.net_units DESC, t.variant;
