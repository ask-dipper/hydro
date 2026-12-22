SELECT name, amount - quoted AS difference
FROM bills
WHERE amount > quoted
ORDER BY difference DESC, name;
