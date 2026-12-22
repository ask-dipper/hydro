SELECT name, on_shelf * 7 / sold_last_7_days AS days_left
FROM shelf
WHERE sold_last_7_days > 0
ORDER BY days_left, name;
