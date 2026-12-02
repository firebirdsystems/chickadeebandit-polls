import { existsSync, readFileSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";
import { describe, expect, it } from "vitest";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = join(__dirname, "..");
const manifest = JSON.parse(readFileSync(join(root, "manifest.json"), "utf8"));
const migration = readFileSync(join(root, "migrations/001_init.sql"), "utf8");

describe("manifest", () => {
  it("declares the DB app basics", () => {
    expect(manifest.id).toBe("family-polls");
    expect(manifest.version).toMatch(/^1\.\d+\.\d+$/);
    expect(manifest.storage).toBe("db");
    expect(manifest.data_access.reads).toEqual(["family.members"]);
  });

  it("allows only adults to create or modify poll rows, frozen once closed", () => {
    expect(manifest.row_policies.polls).toMatchObject({
      kind: "adult_writable",
      // In a roster space only the steward authors polls; a no-op elsewhere.
      steward_writes_only: true,
      frozen_when: { status_column: "status", locked_values: ["closed"] },
    });
  });

  it("ages polls out together with their ballots and receipts", () => {
    // Retention is keyed on the POLL. Anonymous rows carry a constant
    // timestamp so that submission order cannot reidentify anyone, which means
    // a sweep over the ballots themselves would purge every one on its first
    // run — the platform refuses retention on a protocol-written table for
    // exactly that reason.
    const retain = manifest.retention.polls;
    expect(retain.timestamp_column).toBe("created_at");
    expect(retain.dependent_tables.map(d => d.table).sort())
      .toEqual(["fixed_choices", "guest_votes", "poll_options", "poll_votes", "vote_receipts", "votes"]);
    // A poll's lock row is keyed by the poll's own id.
    expect(retain.dependent_tables.every(d => d.foreign_key === (d.table === "fixed_choices" ? "id" : "poll_id"))).toBe(true);
  });

  it("seals votes until the poll closes and keeps writes endpoint-only", () => {
    // `votes` is the pre-anonymity table, kept because migrations are
    // append-only; it stays governed so it can never become readable.
    // `results_at` lifts the seal by the clock as well: a timed poll's ballots
    // become readable the instant it ends, a live poll's from its creation,
    // and a poll with none stays sealed until an adult closes it.
    expect(manifest.row_policies.votes).toEqual({
      kind: "sealed_until",
      fk_column: "poll_id",
      parent_table: "polls",
      writer_column: "member_id",
      parent_status_column: "status",
      visible_parent_status_values: ["closed"],
      visible_after_parent_column: "results_at",
      endpoint_writes_only: true,
    });
    expect(manifest.row_policies.poll_votes).toEqual({
      kind: "sealed_until",
      fk_column: "poll_id",
      parent_table: "polls",
      writer_column: "member_id",
      parent_status_column: "status",
      visible_parent_status_values: ["closed"],
      visible_after_parent_column: "results_at",
      endpoint_writes_only: true,
    });
  });

  it("makes receipts private, immutable, and endpoint-only", () => {
    expect(manifest.row_policies.vote_receipts).toEqual({
      kind: "owner_only",
      member_column: "member_id",
      adults_bypass: false,
      member_can_update: false,
      endpoint_writes_only: true,
    });
  });

  it("supports both attributed and anonymous one-shot submission", () => {
    expect(manifest.anonymous_responses).toMatchObject({
      receipt_table: "vote_receipts",
      // Writes go to the replacement table, whose member column is nullable —
      // an anonymous submission omits that column entirely, which the original
      // `votes.member_id TEXT NOT NULL` would have rejected on every insert.
      response_table: "poll_votes",
      response_member_column: "member_id",
      response_answer_column: "option_id",
      session_table: "polls",
      session_status_column: "status",
      session_open_value: "open",
      session_anonymous_column: "anonymous",
    });
    expect(manifest.anonymous_responses.response_question_column).toBeUndefined();
  });

  it("lets a poll close itself on a deadline the hub enforces", () => {
    // `closes_at` is the session deadline: the vote endpoint refuses a ballot
    // past it, and the results endpoint releases the tally without an adult
    // having to close the poll. The platform requires somewhere to release TO,
    // which is `result_visible_values`.
    expect(manifest.anonymous_responses.session_deadline_column).toBe("closes_at");
    expect(manifest.anonymous_responses.result_visible_values).toEqual(["closed"]);
    // The seal lifts by status OR by `results_at` — the app writes a timed
    // poll's results_at equal to its closes_at, so the rows the view tallies
    // (guest ballots included) open at the same instant voting ends.
    expect(manifest.row_policies.poll_votes.visible_parent_status_values).toEqual(["closed"]);
    expect(manifest.row_policies.poll_votes.visible_after_parent_column).toBe("results_at");
    expect(manifest.row_policies.guest_votes.visible_after_parent_column).toBe("results_at");
  });

  it("seals link ballots exactly as it seals member ballots", () => {
    // A guest ballot has no member behind it, so `member_id` is always NULL and
    // nothing ever matches the writer comparison — which is what keeps these
    // rows unreadable until the poll closes. `endpoint_writes_only` stops a
    // member manufacturing guest votes through /api/db; the share-link submit
    // endpoint bypasses row policies by declaration and is the only writer.
    expect(manifest.row_policies.guest_votes).toEqual({
      kind: "sealed_until",
      fk_column: "poll_id",
      parent_table: "polls",
      writer_column: "member_id",
      parent_status_column: "status",
      visible_parent_status_values: ["closed"],
      visible_after_parent_column: "results_at",
      endpoint_writes_only: true,
      max_rows: 5000,
    });
  });

  it("lets only the poll's author project its choices for the public form", () => {
    // Frozen once the poll's lock row exists: a row reworded, removed or added
    // later would show guests choices other than the ones their ballots count
    // for. Only the page checks that the rows match the poll's own choices (the
    // hub can't compare encrypted text), so a steward writing a batch by hand
    // could word a poll's rows differently before locking it.
    expect(manifest.row_policies.poll_options).toEqual({
      kind: "adult_writable",
      steward_writes_only: true,
      frozen_when: { parent_table: "fixed_choices", fk_column: "poll_id", status_column: "created_at", locked_when_not_null: true },
    });
    // A lock, once written, is frozen itself: nobody — the creator included —
    // can delete or change it to unfreeze the choices.
    expect(manifest.row_policies.fixed_choices).toEqual({
      kind: "adult_writable",
      steward_writes_only: true,
      frozen_when: { status_column: "created_at", locked_when_not_null: true },
    });
    expect(manifest.delete_cascades.polls).toContainEqual({ table: "fixed_choices", foreign_key: "id" });
    expect(manifest.retention.polls.dependent_tables).toContainEqual({ table: "fixed_choices", foreign_key: "id" });
  });

  it("fixes everything a vote was cast on: only status (closing) may change", () => {
    // Another adult rewriting the question or the choices after people voted
    // would change what their ballots mean; moving the deadline would cut a
    // poll short or stretch it once the live tally looks right.
    const acls = manifest.row_policies.polls.column_write_acls;
    const locked = ["id", "question", "options_json", "created_at", "anonymous", "closes_at", "results_at"];
    expect(Object.keys(acls).sort()).toEqual([...locked, "created_by"].sort());
    for (const column of locked) expect(acls[column]).toEqual({ writable_by: [], actions: ["update"] });
    // The creator is whoever inserts the poll, and nobody else can take it on.
    // (The creator can hand it on: one ACL per column can't say "owner on
    // insert, nobody on update", and passing on your own poll changes no vote.)
    expect(acls.created_by).toEqual({ writable_by: ["owner"], owner_column: "created_by" });
    expect(acls.status).toBeUndefined();
  });

  it("adds the fixed_choices lock table", () => {
    const fixed = readFileSync(join(root, "migrations/007_fixed_choices.sql"), "utf8");
    expect(fixed).toMatch(/CREATE TABLE IF NOT EXISTS app_family_polls__fixed_choices \(\s*id\s+TEXT NOT NULL,\s*created_at TEXT NOT NULL,\s*PRIMARY KEY \(id\)\s*\);/);
    expect(fixed).not.toMatch(/choices_fixed_at|SET rowid/);
  });

  it("shares an open poll and collects votes against its own choices", () => {
    const item = manifest.shareable.poll;
    // Only open polls resolve: closing a poll is what reveals the result, so a
    // link that outlived it would be a public results page.
    expect(item).toMatchObject({
      table: "polls",
      title_column: "question",
      visible_where: { column: "status", values: ["open"] },
    });
    const field = item.submit.fields[0];
    expect(item.submit).toMatchObject({ table: "guest_votes", fk_column: "poll_id" });
    // The choices are read from the sibling table, not from a list frozen into
    // the manifest — that is what lets one manifest serve every poll.
    expect(field).toMatchObject({ column: "option_id", type: "select", required: true });
    expect(field.values).toBeUndefined();
    expect(field.values_from).toEqual({
      table: "poll_options",
      fk_column: "poll_id",
      label_column: "text",
      where: [{ column: "status", values: ["open"] }],
    });
    // The external write path never runs the encryption codec, so every column
    // it sets must be plaintext: `option_id` by suffix, `source` by declaration.
    expect(manifest.db_plaintext_columns).toContain("source");
    expect(item.submit.fixed_values).toEqual({ source: "external" });
    // The link stops taking guest votes at the poll's own deadline — the same
    // instant the member vote endpoint refuses ballots — while the page itself
    // stays readable. Without this a link outlived the result it was feeding.
    expect(item.submit.until_column).toBe("closes_at");
    expect(item.submit.until_grace_minutes).toBeUndefined();
  });

  it("does not let a member publish the guest-vote event", () => {
    // The hub publishes it server-side after a submission. Declaring it in
    // `publishes` would also open the app's events endpoint to any member
    // POSTing one, which is a household member forging outside participation.
    expect(manifest.publishes).not.toContain(manifest.shareable.poll.submit.event);
  });

  it("publishes only an adult-gated creation event, and alerts through the app's own send", () => {
    expect(manifest.publishes).toEqual(["poll.created"]);
    expect(manifest.publish_acls["poll.created"].require_role).toBe("adult");
    // No `alert_on`: the creator chooses "Notify everyone" in the form, which
    // sends a real notification (push + inbox) through /api/notifications/send.
    // A bell entry derived from the event as well would be the same news twice.
    expect(manifest.alert_on).toBeUndefined();
    // And no send ACL: the hub's household policy already lets an adult notify
    // everyone, and only adults create polls.
    expect(manifest.notification_acls).toBeUndefined();
  });
});

describe("migration", () => {
  it("exists and defines only polls, votes, and receipts", () => {
    expect(existsSync(join(root, "migrations/001_init.sql"))).toBe(true);
    for (const table of ["polls", "votes", "vote_receipts"]) {
      expect(migration).toMatch(new RegExp(`CREATE TABLE IF NOT EXISTS app_family_polls__${table}`));
    }
    expect(migration).not.toMatch(/app_family_polls__options/);
  });

  it("adds the per-poll anonymous flag and a nullable-voter ballot table", () => {
    const anon = readFileSync(join(root, "migrations/002_anonymous_polls.sql"), "utf8");
    expect(anon).toMatch(/ALTER TABLE app_family_polls__polls ADD COLUMN anonymous INTEGER NOT NULL DEFAULT 0/);
    // member_id must be nullable here: the protocol omits the column entirely
    // for an anonymous ballot.
    expect(anon).toMatch(/CREATE TABLE IF NOT EXISTS app_family_polls__poll_votes[\s\S]*?member_id\s+TEXT,/);
    // Existing ballots are carried across, so closed polls keep their results.
    expect(anon).toMatch(/INSERT OR IGNORE INTO app_family_polls__poll_votes[\s\S]*?FROM app_family_polls__votes/);
    // Still one vote per member on an attributed poll (SQLite treats NULLs as
    // distinct, so anonymous rows are unaffected).
    expect(anon).toMatch(/UNIQUE \(poll_id, member_id\)/i);
  });

  it("stores fixed choices on the poll", () => {
    expect(migration).toMatch(/options_json\s+TEXT\s+NOT NULL/i);
  });

  it("adds the option projection and the guest ballot table", () => {
    const share = readFileSync(join(root, "migrations/003_share_link_voting.sql"), "utf8");
    expect(share).toMatch(/CREATE TABLE IF NOT EXISTS app_family_polls__poll_options/);
    expect(share).toMatch(/CREATE TABLE IF NOT EXISTS app_family_polls__guest_votes/);
    // The protocol sets only the id, the fk, the declared fields and the fixed
    // values — everything else on the row needs a database default, which is
    // the reason guest ballots are not written into `poll_votes`.
    expect(share).toMatch(/created_at TEXT NOT NULL DEFAULT \(strftime/);
    expect(share).toMatch(/source\s+TEXT NOT NULL DEFAULT 'external'/);
    // Nullable, and never filled: it exists so `sealed_until` has a writer
    // column to compare against, which nothing ever matches.
    expect(share).toMatch(/member_id\s+TEXT,/);
    // No backfill from options_json: migrations run outside the encryption
    // codec, so it reads as ciphertext here and a copy would carry garbage.
    expect(share).not.toMatch(/INSERT[\s\S]*options_json/);
  });

  it("enforces one vote per member per poll", () => {
    expect(migration).toMatch(/UNIQUE \(poll_id, member_id\)/i);
  });

  it("adds an optional closing time without touching anything else", () => {
    const timed = readFileSync(join(root, "migrations/005_timed_polls.sql"), "utf8");
    // Nullable, no default: NULL is "until an adult closes it", which is what
    // every existing poll keeps.
    expect(timed).toMatch(/ALTER TABLE app_family_polls__polls ADD COLUMN closes_at TEXT;/);
    expect(timed).toMatch(/ALTER TABLE app_family_polls__polls ADD COLUMN results_at TEXT;/);
    expect(timed).not.toMatch(/NOT NULL|DEFAULT/);
    expect(timed.match(/ALTER TABLE|CREATE TABLE|INSERT|UPDATE/g)).toHaveLength(2);
  });
});

// Member removal (manifest.member_references). A cast vote stays in the tally
// — removing someone from the household must not retroactively rewrite a poll
// result — but it loses its attribution: `poll_votes.member_id` is nullable
// precisely because an anonymous ballot omits it, so clearing it leaves the
// vote counted and unattributed. The legacy `votes` table is NOT NULL and has
// no readers left (superseded by poll_votes in 002), so its rows go entirely.
// Receipts must go too: they are the one-vote-per-member guard, keyed
// (poll_id, member_id) with no `id` column.
describe("member_references", () => {
  it("unattributes votes, deletes receipts and legacy rows", () => {
    expect(manifest.member_references).toEqual({
      polls: { column: "created_by", on_removed: "keep" },
      poll_votes: { column: "member_id", on_removed: "null" },
      votes: { column: "member_id", on_removed: "delete" },
      vote_receipts: { column: "member_id", on_removed: "delete", id_column: "rowid" },
      // A guest ballot's member column is never filled — it exists only so the
      // seal has a writer to compare against — so member removal has nothing to
      // do to it. The declaration is still required: the platform makes every
      // member-shaped column say what removal does to it, rather than letting
      // one be forgotten.
      guest_votes: { column: "member_id", on_removed: "keep" },
    });
  });
});
