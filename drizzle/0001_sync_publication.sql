-- This release step needs a migration identity allowed to manage publications.
-- Credentials, OAuth state, and migration archives must NEVER be added here.
CREATE PUBLICATION electric_publication_bueno FOR TABLE
  users, website_settings, steam_data, spotify_data, private_notes, locations,
  cs2_matches, jobs;
--> statement-breakpoint
ALTER TABLE users REPLICA IDENTITY FULL;
ALTER TABLE website_settings REPLICA IDENTITY FULL;
ALTER TABLE steam_data REPLICA IDENTITY FULL;
ALTER TABLE spotify_data REPLICA IDENTITY FULL;
ALTER TABLE private_notes REPLICA IDENTITY FULL;
ALTER TABLE locations REPLICA IDENTITY FULL;
ALTER TABLE cs2_matches REPLICA IDENTITY FULL;
ALTER TABLE jobs REPLICA IDENTITY FULL;
