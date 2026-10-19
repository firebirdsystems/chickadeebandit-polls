-- Rows whose poll is gone.
--
-- Until delete_cascades.polls, deleting a poll left its ballots behind, and the
-- ballot tables are endpoint-only, so nothing in the app could clear them. A
-- poll re-created at the same id as 'closed' would release them: the ballots of
-- a poll nobody ever closed, readable by the whole household. delete_cascades
-- now takes them with the poll; this clears what earlier deletes left.
--
-- `poll_id` and `id` are plaintext (`_id` suffix, built-in `id`), so the
-- comparison reads the stored values as they are.
DELETE FROM app_family_polls__poll_votes WHERE poll_id NOT IN (SELECT id FROM app_family_polls__polls);
DELETE FROM app_family_polls__votes WHERE poll_id NOT IN (SELECT id FROM app_family_polls__polls);
DELETE FROM app_family_polls__guest_votes WHERE poll_id NOT IN (SELECT id FROM app_family_polls__polls);
DELETE FROM app_family_polls__vote_receipts WHERE poll_id NOT IN (SELECT id FROM app_family_polls__polls);
DELETE FROM app_family_polls__poll_options WHERE poll_id NOT IN (SELECT id FROM app_family_polls__polls);
