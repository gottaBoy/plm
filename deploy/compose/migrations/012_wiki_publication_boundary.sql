-- SOURCE ONLY. Never run automatically or with a client's --force option.
-- No Target database header: the maintained automatic runner must refuse this file.
-- Before a separately authorized run, verify the primary, back up and rehearse restore.
-- Require a reviewed session pin @wiki_publication_expected_server_uuid; no default.
-- Supported server families: MySQL 5.7.26+ and 8.0.11+, optional official -log suffix.
-- These floors include super_read_only; missing variables or unknown case modes refuse.
-- DDL implicitly commits: this is not an atomic rollback migration.
-- Both passes preflight all columns; existing data is preserved without legacy backfill.
-- Recovery disables wiki.publication.enabled and retains nullable columns.
-- A conflicting helper routine causes CREATE to fail, rather than replacing it.
DELIMITER $$
CREATE PROCEDURE wiki_publication_boundary_012()
BEGIN
    DECLARE found_count INT;
    DECLARE case_mode INT;
    DECLARE patch_version INT;
    DECLARE pass_number INT;
    DECLARE item_number INT;
    DECLARE physical_table VARCHAR(64);
    DECLARE page_table VARCHAR(64);
    DECLARE space_table VARCHAR(64);
    DECLARE native_table VARCHAR(64);
    DECLARE column_name_wiki VARCHAR(64);
    DECLARE column_length INT;
    IF DATABASE() IS NULL OR BINARY DATABASE() <> BINARY 'plm' THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Expected reviewed plm schema';
    END IF;
    IF BINARY VERSION() <> BINARY LOWER(VERSION())
        OR VERSION() NOT REGEXP '^(5[.]7|8[.]0)[.][1-9][0-9]{0,2}(-log)?$' THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Unsupported MySQL version';
    END IF;
    SET patch_version = CAST(SUBSTRING_INDEX(SUBSTRING_INDEX(VERSION(), '-', 1), '.', -1) AS UNSIGNED);
    IF (VERSION() LIKE '5.7.%' AND patch_version < 26)
        OR (VERSION() LIKE '8.0.%' AND patch_version < 11) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Unsupported MySQL patch floor';
    END IF;
    IF @wiki_publication_expected_server_uuid IS NULL
        OR @wiki_publication_expected_server_uuid NOT REGEXP '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$'
        OR BINARY @@server_uuid <> BINARY @wiki_publication_expected_server_uuid
        OR @@read_only <> 0 OR @@super_read_only <> 0 THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Expected reviewed writable primary';
    END IF;
    SET case_mode = @@lower_case_table_names;
    IF case_mode IS NULL OR case_mode NOT IN (0, 1) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Unsupported table case mode';
    END IF;
    SET item_number = 1;
    WHILE item_number <= 2 DO
        SET native_table = IF(item_number = 1, 'PAGE', 'SPACE');
        SELECT COUNT(*), MIN(TABLE_NAME) INTO found_count, physical_table
          FROM information_schema.TABLES
          WHERE BINARY TABLE_SCHEMA = BINARY DATABASE() AND LOWER(TABLE_NAME) = LOWER(native_table);
        IF found_count <> 1 OR BINARY physical_table <> BINARY IF(case_mode = 0, native_table, LOWER(native_table)) THEN
            SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Ambiguous or incompatible native table mapping';
        END IF;
        IF (SELECT COUNT(*) FROM information_schema.TABLES
            WHERE BINARY TABLE_SCHEMA = BINARY DATABASE() AND BINARY TABLE_NAME = BINARY physical_table
              AND TABLE_TYPE = 'BASE TABLE' AND ENGINE = 'InnoDB') <> 1 THEN
            SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Expected reviewed InnoDB base table';
        END IF;
        IF item_number = 1 THEN SET page_table = physical_table;
        ELSE SET space_table = physical_table;
        END IF;
        SET item_number = item_number + 1;
    END WHILE;
    SET pass_number = 1;
    WHILE pass_number <= 2 DO
        SET item_number = 1;
        WHILE item_number <= 3 DO
            SET physical_table = IF(item_number = 2, space_table, page_table);
            SET column_name_wiki = IF(item_number = 3, 'PUBLISH_FORMAT_TYPE', 'SHARE_REVISION');
            SET column_length = IF(item_number = 3, 60, 32);
            SELECT COUNT(*) INTO found_count FROM information_schema.COLUMNS
              WHERE BINARY TABLE_SCHEMA = BINARY DATABASE() AND BINARY TABLE_NAME = BINARY physical_table
                AND UPPER(COLUMN_NAME) = column_name_wiki;
            IF found_count > 1 OR (found_count = 1 AND
                (SELECT COUNT(*) FROM information_schema.COLUMNS
                 WHERE BINARY TABLE_SCHEMA = BINARY DATABASE() AND BINARY TABLE_NAME = BINARY physical_table
                   AND UPPER(COLUMN_NAME) = column_name_wiki AND DATA_TYPE = 'varchar'
                   AND CHARACTER_MAXIMUM_LENGTH = column_length AND IS_NULLABLE = 'YES'
                   AND COLUMN_DEFAULT IS NULL AND EXTRA = '' AND GENERATION_EXPRESSION = '') <> 1) THEN
                SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Conflicting publication column definition';
            END IF;
            IF pass_number = 2 AND found_count = 0 THEN
                -- Identifiers come only from verified PAGE/SPACE case mappings and fixed column literals.
                SET @wiki_publication_ddl_012 = CONCAT('ALTER TABLE `plm`.`', physical_table,
                    '` ADD COLUMN `', column_name_wiki, '` VARCHAR(', column_length, ') NULL');
                PREPARE wiki_publication_ddl_012 FROM @wiki_publication_ddl_012;
                EXECUTE wiki_publication_ddl_012;
                DEALLOCATE PREPARE wiki_publication_ddl_012;
                SET @wiki_publication_ddl_012 = NULL;
            END IF;
            SET item_number = item_number + 1;
        END WHILE;
        SET pass_number = pass_number + 1;
    END WHILE;
END$$
DELIMITER ;
CALL wiki_publication_boundary_012();
DROP PROCEDURE wiki_publication_boundary_012;
