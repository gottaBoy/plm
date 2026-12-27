-- Promote the interface administrator to a runtime superuser.
-- PLM service requests without a system context require either SUPERUSER or
-- APIUSER on the cached UAA authentication user; role bindings alone are not
-- consumed on that path.
-- Target database: a_lab01_3f9ebc219

UPDATE `IBZUSER`
SET `SUPERUSER` = 1
WHERE `LOGINNAME` = 'aibizhi';
