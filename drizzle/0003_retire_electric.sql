-- Managed Neon Realtime replaces the retired self-hosted Electric service.
-- Drop only our old publication. Keep replica identities unchanged for live SQL.
-- The service-specific inactive replication slot is retired operationally after
-- the Railway subscriber has been deleted; never drop arbitrary Neon slots here.
DROP PUBLICATION IF EXISTS electric_publication_bueno;
