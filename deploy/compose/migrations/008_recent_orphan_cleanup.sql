-- Target database: plm

UPDATE `recent` r
LEFT JOIN `page` p ON p.`ID` = r.`OWNER_ID`
LEFT JOIN `space` s ON s.`ID` = p.`SPACE_ID`
SET r.`IS_DELETED` = 1
WHERE r.`OWNER_SUBTYPE` = 'page'
  AND r.`IS_DELETED` = 0
  AND (
    p.`ID` IS NULL
    OR p.`IS_DELETED` = 1
    OR p.`IS_ARCHIVED` = 1
    OR s.`ID` IS NULL
    OR s.`IS_DELETED` = 1
  );

UPDATE `recent` r
LEFT JOIN `space` s ON s.`ID` = r.`OWNER_ID`
SET r.`IS_DELETED` = 1
WHERE r.`OWNER_SUBTYPE` = 'space'
  AND r.`IS_DELETED` = 0
  AND (
    s.`ID` IS NULL
    OR s.`IS_DELETED` = 1
  );
