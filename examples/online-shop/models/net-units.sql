SELECT variantId AS variant, SUM(fulfilled - returned) AS net_units
FROM activity
GROUP BY variantId
ORDER BY variantId;
