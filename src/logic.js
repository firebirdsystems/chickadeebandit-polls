export function parseOptions(value) {
  try {
    const parsed = JSON.parse(value);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(option => option && typeof option.id === "string" && typeof option.text === "string")
      .map(option => ({ id: option.id, text: option.text }));
  } catch {
    return [];
  }
}

export function voteCounts(options, votes) {
  const counts = Object.fromEntries(options.map(option => [option.id, 0]));
  for (const vote of votes) {
    if (Object.hasOwn(counts, vote.option_id)) counts[vote.option_id] += 1;
  }
  return counts;
}

/**
 * Ballots whose option_id is not one of the poll's choices.
 *
 * The vote endpoint takes the answer as an opaque string, so a crafted request
 * can record a choice that does not exist. Such a ballot is also permanent —
 * `sealed_until` with `endpoint_writes_only` gives the app no way to delete a
 * vote — so the only remedy is to stop it counting and say it is there.
 * `voteCounts` already ignores unknown ids; this reports them so a poll's total
 * cannot silently disagree with the sum of its options.
 */
export function spoiledVotes(options, votes) {
  const valid = new Set(options.map(option => option.id));
  return votes.filter(vote => !valid.has(vote.option_id));
}

/** Ballots that count toward the result. */
export function countedVotes(options, votes) {
  const valid = new Set(options.map(option => option.id));
  return votes.filter(vote => valid.has(vote.option_id));
}

/**
 * This member's choice, or null. Anonymous ballots carry no member id at all,
 * so there is nothing to match — "have I voted?" is answered by the receipt
 * table instead, never by scanning the votes.
 */
export function selectedOptionId(votes, memberId) {
  if (!memberId) return null;
  return votes.find(vote => vote.member_id === memberId)?.option_id ?? null;
}

/**
 * "3 votes so far" for an open poll, or "" when the count is unknown.
 *
 * Turnout cannot be counted from the app's own reads: `vote_receipts` is
 * `owner_only` with `adults_bypass: false`, so a member sees exactly one row —
 * their own — and `poll_votes` stays sealed until the poll closes. The hub
 * counts the receipts and returns the aggregate alone, never the rows, which is
 * what makes this safe on an anonymous poll: the list of who has voted is a
 * step towards who voted for what, and this never exposes it.
 *
 * An unknown count renders nothing at all. A failed or not-yet-made read is not
 * evidence that nobody has voted, and "0 votes so far" would say it is.
 */
export function turnoutLabel(count) {
  if (typeof count !== "number" || !Number.isFinite(count) || count < 0) return "";
  return `${count} vote${count === 1 ? "" : "s"} so far`;
}

/**
 * The rows the public form offers for a poll: one per choice, carrying the SAME
 * id the poll's blob gives it, so a guest ballot and a member ballot name the
 * same choice. Written in the same batch as the poll and its lock row
 * (`fixed_choices`): once the lock exists the table is frozen for that poll
 * (manifest `poll_options.frozen_when`), so nobody can reword, remove or add a
 * choice that guests would see. A poll without a lock (made before locks)
 * never takes votes through a link.
 */
export function optionRows(options) {
  return (options ?? []).map((option, index) => ({ id: option.id, text: option.text, position: index }));
}

/**
 * Whether a poll's form rows are exactly its choices: every choice once, with
 * its own wording, offered (status open), and nothing else. A link that takes
 * votes is made only when they are; otherwise guests could see one wording
 * while their ballot counts for another.
 */
export function optionRowsMatch(options, rows) {
  const list = options ?? [];
  const found = rows ?? [];
  if (list.length === 0 || found.length !== list.length) return false;
  const byId = new Map(list.map(option => [option.id, option.text]));
  const seen = new Set();
  for (const row of found) {
    if (!byId.has(row.id) || byId.get(row.id) !== row.text || row.status !== "open" || seen.has(row.id)) return false;
    seen.add(row.id);
  }
  return true;
}

/**
 * "3 from the shared link", or "" when none are. Guest ballots are counted in
 * the result like any other, but they are not the same evidence: a link has no
 * identity behind it and nothing stops one visitor voting twice. A household
 * reading a result deserves to see how much of it arrived that way.
 */
export function guestVoteLabel(count) {
  if (typeof count !== "number" || !Number.isFinite(count) || count <= 0) return "";
  return `${count} from the shared link`;
}

/**
 * Whether a poll's closing time has passed. `closes_at` is an instant (the
 * app writes UTC ISO); an unset or unparseable value never passes — a poll
 * with no deadline is open until an adult closes it.
 */
export function deadlinePassed(closesAt, now = new Date()) {
  if (typeof closesAt !== "string" || !closesAt) return false;
  const at = new Date(closesAt).getTime();
  return Number.isFinite(at) && at <= now.getTime();
}

/**
 * A poll whose time ran out before an adult closed it. Its `status` is still
 * "open" — the hub refuses new ballots past the deadline, and the ballot rows
 * (guest votes included) are already readable because the app wrote
 * `results_at = closes_at`. Only an adult's close flips the row and freezes it.
 */
export function pollEnded(poll, now = new Date()) {
  return poll?.status !== "closed" && deadlinePassed(poll?.closes_at, now);
}

/**
 * Whether the household may read this poll's ballots: the poll is closed, or
 * its `results_at` instant has passed. Mirrors the `sealed_until` row policy
 * (`visible_parent_status_values: ["closed"]` + `visible_after_parent_column:
 * "results_at"`), so the view asks the same question the hub answers — and
 * never renders a tally the rows would not have supported.
 */
export function resultsReleased(poll, now = new Date()) {
  if (poll?.status === "closed") return true;
  return deadlinePassed(poll?.results_at, now);
}

/**
 * The `results_at` to store for a new poll. "live" releases the ballots from
 * the first vote; "at_close" releases them when the deadline passes (or never
 * by time, if there is no deadline — only an adult's close reveals them).
 */
export function resultsAtFor(mode, createdAt, closesAt) {
  if (mode === "live") return createdAt;
  return closesAt ?? null;
}

/** Whole minutes left before `closesAt`, or null when there is no deadline. */
export function minutesLeft(closesAt, now = new Date()) {
  if (typeof closesAt !== "string" || !closesAt) return null;
  const at = new Date(closesAt).getTime();
  if (!Number.isFinite(at)) return null;
  return Math.floor((at - now.getTime()) / 60_000);
}

/** Five minutes or less to go — the card turns red. */
export function countdownUrgent(closesAt, now = new Date()) {
  const left = minutesLeft(closesAt, now);
  return left !== null && left <= 5;
}

/**
 * "Closes in 42 min" for a timed poll, "Time's up" once it has passed, or ""
 * when the poll has no deadline. Coarse on purpose: a dinner poll is read at a
 * glance, and the tick that refreshes it runs every half minute.
 */
export function countdownLabel(closesAt, now = new Date()) {
  const left = minutesLeft(closesAt, now);
  if (left === null) return "";
  if (left < 0) return "Time's up";
  if (left < 1) return "Closes in under a minute";
  if (left < 60) return `Closes in ${left} min`;
  const hours = Math.floor(left / 60);
  const minutes = left % 60;
  if (hours < 24) return minutes ? `Closes in ${hours} hr ${minutes} min` : `Closes in ${hours} hr`;
  const days = Math.floor(hours / 24);
  return `Closes in ${days} day${days === 1 ? "" : "s"}`;
}

/**
 * The closing instant for a choice in the create form, as UTC ISO, or null for
 * no deadline. Presets are minutes from now; "eod" is the end of the author's
 * local day — midnight that starts tomorrow, so the whole of today stays open
 * and a poll made at 23:59 is not refused as already past; "custom" takes a
 * `datetime-local` value (local wall time, which `Date` resolves in the
 * browser's zone). An unparseable custom value is null too, which the form
 * reports rather than saving an open-ended poll by mistake.
 */
export function closesAtFromChoice(choice, now = new Date(), custom = "") {
  if (!choice) return null;
  if (choice === "eod") {
    const end = new Date(now);
    end.setHours(24, 0, 0, 0);
    return end.toISOString();
  }
  if (choice === "custom") {
    if (typeof custom !== "string" || !custom) return null;
    const at = new Date(custom);
    return Number.isFinite(at.getTime()) ? at.toISOString() : null;
  }
  const minutes = Number(choice);
  if (!Number.isFinite(minutes) || minutes <= 0) return null;
  return new Date(now.getTime() + minutes * 60_000).toISOString();
}

/**
 * Open polls in the order the list shows them: polls whose time is up first
 * (the result is in, and an adult still has to close them), then timed polls
 * soonest-closing first, then polls with no deadline in the order given
 * (newest first, as read). Stable within each group.
 */
export function sortOpenPolls(polls, now = new Date()) {
  const rank = (poll) => pollEnded(poll, now) ? 0 : poll.closes_at ? 1 : 2;
  return polls
    .map((poll, index) => ({ poll, index }))
    .sort((a, b) => {
      const byRank = rank(a.poll) - rank(b.poll);
      if (byRank) return byRank;
      if (rank(a.poll) === 1) {
        const byClose = new Date(a.poll.closes_at).getTime() - new Date(b.poll.closes_at).getTime();
        if (byClose) return byClose;
      }
      return a.index - b.index;
    })
    .map(({ poll }) => poll);
}

export function winningOptionIds(options, counts) {
  const highest = Math.max(0, ...options.map(option => counts[option.id] ?? 0));
  if (highest === 0) return [];
  return options.filter(option => counts[option.id] === highest).map(option => option.id);
}

/**
 * Fields the in-app search matches against (see hub-sdk `searchMatch`).
 * The options carry as much meaning as the question ("Friday or
 * Saturday"), so they are flattened in alongside it. The column stores
 * JSON, so the caller passes the option labels in as text.
 */
export function searchableFields(poll, optionText = "") {
  return [poll.question, optionText];
}

/**
 * The line a failed share-link create or revoke shows ("Hub endpoints other than `/api/db`"
 * in the app-template guide). The SDK's share helper puts the hub's `.status` on its error;
 * the hub's text never reaches the screen.
 *   402 — on a plain link, the free plan's active-link cap (a 402 for a password, sign-ups
 *         or a longer expiry is the caller's plan line, checked before this)
 *   409 — `code: "share_link_limit"` is a paid household's active-link cap; a 409 without
 *         that code (a failure inside the mint, or an older hub) keeps "try again"
 *   400 — `code: "password_too_short"`; the caller pre-checks the length, so this is a backstop
 *   403 — not allowed, including `code: "not_owner"` (revoking another member's link);
 *   404 — the item is gone (a revoke's 404 is the caller's: the link is already gone, or an
 *         older hub refusing a non-owner — the caller re-reads the list)
 */
export function shareFailureLine(e, { action, thing } = {}) {
  if (e?.status === 402) return "Too many share links are active — revoke one first.";
  if (e?.status === 409 && e?.code === "share_link_limit") return "Too many share links are active — revoke one first.";
  if (e?.status === 400 && e?.code === "password_too_short") return "The password needs at least 6 characters.";
  if (e?.status === 403) return `You don’t have permission to ${action}.`;
  if (e?.status === 404) return `This ${thing} has been removed.`;
  return `Couldn’t ${action} — try again.`;
}

/** Whether this poll records no voter at all. */
export function isAnonymous(poll) { return Number(poll?.anonymous) === 1; }

/** Voting is over, by close or by clock. */
export function votingOver(poll, now = new Date()) { return poll.status === "closed" || pollEnded(poll, now); }

/** Results showing while votes are still being taken. */
export function isLive(poll, now = new Date()) { return !votingOver(poll, now) && resultsReleased(poll, now); }

/**
 * Whether this member has already voted. An anonymous ballot carries no
 * member id, so scanning the votes cannot answer it — the receipt does,
 * and it is the same row the hub uses to refuse a second vote. `pollVotes`
 * are this poll's ballots only.
 */
export function hasVoted(poll, me, receipts, pollVotes) {
  if (!me) return false;
  return receipts.has(poll.id) || selectedOptionId(pollVotes, me.id) !== null;
}

/**
 * "3 votes so far", or "" when this poll's count is unknown or it is
 * closed. Shown on anonymous polls too — that is the case where a member
 * is most in the dark about whether anyone else has voted, and the count
 * names nobody.
 */
export function turnoutText(poll, turnout, now = new Date()) {
  // Nothing once the tally itself is showing — the numbers say it better.
  if (votingOver(poll, now) || resultsReleased(poll, now)) return "";
  return turnout.has(poll.id) ? turnoutLabel(turnout.get(poll.id)) : "";
}

/**
 * One poll's result from its member and guest ballots. Ballots naming an
 * option that is not on this poll are excluded from both the counts and the
 * total, so the percentages always add up. Guests count, and are also counted
 * separately: the result is the sum, and every place it is shown says how much
 * of it came through a link.
 */
export function pollTally(options, allVotes, allGuestVotes) {
  const pollVotes = countedVotes(options, allVotes);
  const guestBallots = countedVotes(options, allGuestVotes);
  const spoiled = spoiledVotes(options, [...allVotes, ...allGuestVotes]);
  const guestCounts = voteCounts(options, guestBallots);
  const counts = voteCounts(options, [...pollVotes, ...guestBallots]);
  const winners = new Set(winningOptionIds(options, counts));
  const total = pollVotes.length + guestBallots.length;
  return { counts, guestCounts, winners, total, guestTotal: guestBallots.length, spoiledTotal: spoiled.length };
}

/** A choice's share of the counted ballots, as a whole percentage. */
export function votePercent(count, total) {
  return total ? Math.round(count / total * 100) : 0;
}

/**
 * The notice above a poll's choices, without its wrapper. `countdown` is the
 * page's own markup (a span the tick refreshes), so nothing here is escaped;
 * everything else in the line is this app's text and numbers.
 */
export function noticeText(poll, { total, guestTotal, voted, turnoutLine, countdown, steward }, now = new Date()) {
  const anonymous = isAnonymous(poll);
  const isEnded = pollEnded(poll, now);
  const closed = poll.status === "closed";
  const resultsShown = resultsReleased(poll, now);
  // Copy that matches what actually happens. The app used to say votes
  // "stay sealed", which members read as "nobody will know how I voted" —
  // but an attributed poll unseals every ballot, voter and all, the moment
  // it closes. Each mode now says what it does.
  const privacyLine = anonymous
    ? "This poll is anonymous — no record is kept of who voted for what."
    : "When the poll closes, everyone can see how each member voted.";
  // Turnout leads the notice on an open poll: "am I the only one who has
  // voted?" is the question the sealed view otherwise leaves unanswered.
  // It is a count of voters, never of choices, so it reveals no result.
  const turnoutSentence = turnoutLine ? `${turnoutLine}. ` : "";
  // Provenance belongs in the headline number too, not only under the bars:
  // a result that is mostly link traffic reads very differently.
  const guestSentence = resultsShown && guestTotal > 0
    ? `${guestTotal} of them came from a shared link, where anyone with the link could vote. `
    : "";
  // On a timed poll the deadline leads: it is the one fact a dinner poll is
  // about. The countdown span refreshes in place between repaints.
  const countdownSentence = countdown && !isEnded ? `${countdown}. ` : "";
  const votesCounted = `${total} vote${total === 1 ? "" : "s"} counted.`;
  // Live copy says what live means for privacy: on an attributed poll each
  // ballot shows with its voter as it lands; on an anonymous one no voter
  // is shown, but in a small household the bar that moves as someone taps
  // says which choice they made, so the copy says that too.
  const livePrivacy = anonymous
    ? "Votes are anonymous, but the results update as each one lands — someone watching can see which choice a new vote went to."
    : "Everyone can see how each member voted, as they vote.";
  if (closed) return `This poll is closed. ${votesCounted} ${guestSentence}${anonymous ? "Votes were anonymous." : ""}`;
  // Time's up: voting is over by the hub's clock and the rows are open;
  // only an adult's close makes it final (and frozen).
  if (isEnded) {
    return `Time's up — ${votesCounted} ${guestSentence}${
      anonymous ? "Votes were anonymous. " : ""}${steward ? "Close the poll to make the result final." : ""}`;
  }
  if (isLive(poll, now)) {
    return `${countdownSentence}Results update live — ${votesCounted} ${guestSentence}${
      voted ? "Your vote is final. " : "Choose one option; your vote cannot be changed. "}${livePrivacy}`;
  }
  return voted
    ? `${countdownSentence}${turnoutSentence}Your vote is final. Results are revealed when the poll closes. ${privacyLine}`
    : `${countdownSentence}${turnoutSentence}Choose one option. Your vote cannot be changed after submission. ${privacyLine}`;
}

/** What a closed poll says about ballots that were not counted, or "". */
export function spoiledText(poll, spoiledTotal) {
  return poll.status === "closed" && spoiledTotal > 0
    ? `${spoiledTotal} vote${spoiledTotal === 1 ? "" : "s"} named a choice that isn't on this poll and ${spoiledTotal === 1 ? "was" : "were"} not counted.`
    : "";
}

/** What closing this poll does, for the confirmation: it cannot be undone. */
export function closePollDescription(poll, sharing, now = new Date()) {
  return (pollEnded(poll, now)
    ? "Voting already ended when time ran out. Closing makes the result final"
      + (sharing ? " and stops any share link working." : ".")
    : (isAnonymous(poll)
      ? "Voting ends and the results are revealed to everyone. No record of who voted is kept."
      : "Voting ends and every vote — including who cast it — is revealed to everyone in the household.")
      + (sharing ? " Any share link for this poll stops working." : ""))
    + " This can't be undone.";
}

/** What "Ask again" on a finished poll puts in the create form. */
export function askAgainPrefill(poll) {
  return {
    question: poll.question,
    choices: parseOptions(poll.options_json).map(option => option.text),
    anonymous: isAnonymous(poll),
    // Live was "results from creation"; carry the mode, never the deadline.
    live: Boolean(poll.results_at) && poll.results_at <= poll.created_at,
  };
}

/** Why the create form cannot be saved, or "". `texts` are trimmed, non-empty. */
export function pollFormError(question, texts) {
  if (!question || texts.length < 2 || new Set(texts.map(text => text.toLowerCase())).size !== texts.length) {
    return !question
      ? "Enter a question."
      : texts.length < 2
        ? "Enter at least two choices."
        : "Choices must be unique.";
  }
  return "";
}

/**
 * The public form's choices, the poll and its lock in one batch: once the lock
 * row exists the choice rows are frozen (see optionRows).
 */
export function createPollStatements({ id, question, options, createdBy, createdAt, anonymous, closesAt, resultsAt }) {
  const rows = optionRows(options);
  return [
    {
      sql: `INSERT INTO app_family_polls__poll_options (id, poll_id, text, position, status) VALUES ${rows.map(() => "(?, ?, ?, ?, 'open')").join(", ")}`,
      params: rows.flatMap(row => [row.id, id, row.text, row.position]),
    },
    {
      sql: `INSERT INTO app_family_polls__polls
               (id, question, options_json, status, created_by, created_at, anonymous, closes_at, results_at)
             VALUES (?, ?, ?, 'open', ?, ?, ?, ?, ?)`,
      params: [id, question, JSON.stringify(options), createdBy, createdAt, anonymous, closesAt, resultsAt],
    },
    {
      sql: "INSERT INTO app_family_polls__fixed_choices (id, created_at) VALUES (?, ?)",
      params: [id, createdAt],
    },
  ];
}

/**
 * The notification for a new poll. It carries the deadline, because that is
 * what makes a quick poll urgent. `body` names no voter and nothing anyone has
 * said, so it is safe to send as-is to everyone.
 */
export function pollNotification({ appId, id, question, authorName, closesAt }, now = new Date()) {
  const when = closesAt ? ` ${countdownLabel(closesAt, now)}.` : "";
  return {
    title: `New poll from ${authorName ?? "an adult"}`,
    body: `${question}${when}`,
    url: `/run/${appId}?pollId=${encodeURIComponent(id)}`,
    audience: "all",
    idempotency_key: `family-polls:created:${id}`,
  };
}

/**
 * Whether this poll can take votes through a link: "ok" when its lock
 * (`fixed_choices`) exists and its rows in `poll_options` — what the public
 * form offers (manifest `submit.fields[].values_from`) — are exactly its
 * choices; "unlocked" for a poll made before locks (or by an older page),
 * which never gets one; "mismatch" otherwise.
 */
export function guestVotingState(poll, rows, lockRows) {
  if ((lockRows ?? []).length === 0) return "unlocked";
  return optionRowsMatch(parseOptions(poll.options_json), rows ?? []) ? "ok" : "mismatch";
}

// Why a new link on this poll can't take votes, or "" when it can.
export function guestVotingBlockedLine(choices) {
  if (choices === "ok") return "";
  if (choices === "unlocked") {
    return "A new link can’t take votes on this poll: it was made without its choices locked for guests. A poll made now can take them.";
  }
  return choices === "mismatch"
    ? "A new link can’t take votes on this poll: the choices it would show don’t match the poll’s own."
    : "Couldn’t check this poll’s choices, so a new link can’t take votes — open Share again to retry.";
}
