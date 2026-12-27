-- Target database: ibizapi
-- Only the original local Docker demo seed uses plaintext MySQL transport.
-- Its MySQL 5.7 server offers TLSv1/1.1, which JDK 17 correctly disables.
-- Match the entire legacy URL byte-for-byte to preserve customized endpoints
-- and every explicit TLS policy. Do not change JVM security or other instances.

UPDATE `t_srfpssysmodelinst`
SET `CONNSTR` = 'jdbc:mysql://mysql:3306/sCloud9471c1eca?autoReconnect=true&useUnicode=true&characterEncoding=UTF-8&useOldAliasMetadataBehavior=true&useSSL=false'
WHERE `PSSYSMODELINSTID` = '9A0C0A7E-8651-478D-96F3-5E5D314A13FB'
  AND `DBTYPE` = 'MYSQL5'
  AND `DBNAME` = 'sCloud9471c1eca'
  AND BINARY `CONNSTR` = 'jdbc:mysql://mysql:3306/sCloud9471c1eca?autoReconnect=true&useUnicode=true&characterEncoding=UTF-8&useOldAliasMetadataBehavior=true';
