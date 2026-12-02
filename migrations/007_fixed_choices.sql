-- Which polls' public-form choices are fixed.
--
-- `poll_options` is what a share link offers guests. A row here, keyed by the
-- poll's id, freezes that poll's choice rows (`poll_options.frozen_when`): no
-- one can reword, remove or add one. Its own rows are frozen too (manifest
-- `fixed_choices.frozen_when`), so a lock, once written, is never undone — by
-- anyone, the poll's creator included. It goes when its poll does
-- (delete_cascades, retention).
--
-- The page writes it in the same batch as a new poll and its choice rows. A
-- poll without one — made before this, or by an older page — never takes votes
-- through a new link: the page offers it a question-only link instead.
--
-- `id` and `created_at` are plaintext by the platform's built-in list, which
-- the freeze check needs to read them in SQL.
CREATE TABLE IF NOT EXISTS app_family_polls__fixed_choices (
  id         TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (id)
);
