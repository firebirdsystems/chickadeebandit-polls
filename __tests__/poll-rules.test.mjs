import { describe, expect, it } from "vitest";
import {
  askAgainPrefill,
  closePollDescription,
  closesAtFromChoice,
  countdownLabel,
  countdownUrgent,
  createPollStatements,
  guestVotingBlockedLine,
  guestVotingState,
  hasVoted,
  isAnonymous,
  isLive,
  minutesLeft,
  noticeText,
  parseOptions,
  pollFormError,
  pollNotification,
  pollTally,
  shareFailureLine,
  sortOpenPolls,
  spoiledText,
  turnoutText,
  votePercent,
  votingOver,
  winningOptionIds,
} from "../src/logic.js";

// Every rule takes the clock as an argument; this is the only "now" here.
const NOW = new Date("2026-03-14T18:00:00.000Z");
const CREATED = "2026-03-14T17:00:00.000Z";
const LATER = "2026-03-14T18:42:00.000Z"; // 42 minutes after NOW
const EARLIER = "2026-03-14T17:30:00.000Z";

const options = [{ id: "pizza", text: "Pizza" }, { id: "tacos", text: "Tacos" }, { id: "pasta", text: "Pasta" }];
const ballot = (option_id, member_id) => ({ option_id, member_id });

// The states a poll can be in on screen.
const sealed = { id: "p1", status: "open", anonymous: 0, created_at: CREATED, closes_at: null, results_at: null };
const timed = { ...sealed, closes_at: LATER, results_at: LATER };
const live = { ...sealed, results_at: CREATED };
const timeUp = { ...sealed, closes_at: EARLIER, results_at: EARLIER };
const liveTimeUp = { ...timeUp, results_at: CREATED };
const closed = { ...sealed, status: "closed" };

describe("when voting is over and when results show", () => {
  it("voting is over by an adult's close or by the clock, and not before", () => {
    expect(votingOver(sealed, NOW)).toBe(false);
    expect(votingOver(timed, NOW)).toBe(false);
    expect(votingOver(live, NOW)).toBe(false);
    expect(votingOver(timeUp, NOW)).toBe(true);
    expect(votingOver(closed, NOW)).toBe(true);
    // Closed early, before its own deadline.
    expect(votingOver({ ...timed, status: "closed" }, NOW)).toBe(true);
  });

  it("a poll is live only while it still takes votes AND its results already show", () => {
    expect(isLive(live, NOW)).toBe(true);
    expect(isLive(sealed, NOW)).toBe(false);
    expect(isLive(timed, NOW)).toBe(false);
    expect(isLive(liveTimeUp, NOW)).toBe(false);
    expect(isLive({ ...live, status: "closed" }, NOW)).toBe(false);
  });

  it("reads the anonymous flag as stored, number or text", () => {
    expect(isAnonymous({ anonymous: 1 })).toBe(true);
    expect(isAnonymous({ anonymous: "1" })).toBe(true);
    expect(isAnonymous({ anonymous: 0 })).toBe(false);
    expect(isAnonymous({ anonymous: null })).toBe(false);
    expect(isAnonymous({})).toBe(false);
    expect(isAnonymous(undefined)).toBe(false);
  });
});

describe("whether this member has voted", () => {
  const me = { id: "m1" };

  it("is answered by the receipt when the ballot names nobody", () => {
    const anonymous = { ...sealed, anonymous: 1 };
    expect(hasVoted(anonymous, me, new Set(["p1"]), [ballot("pizza", null)])).toBe(true);
    // Someone's anonymous ballot is not evidence that THIS member voted.
    expect(hasVoted(anonymous, me, new Set(), [ballot("pizza", null)])).toBe(false);
  });

  it("is answered by the member's own ballot when the receipt was not read", () => {
    expect(hasVoted(sealed, me, new Set(), [ballot("tacos", "m1")])).toBe(true);
    expect(hasVoted(sealed, me, new Set(), [ballot("tacos", "m2")])).toBe(false);
  });

  it("does not take a receipt for another poll as a vote in this one", () => {
    expect(hasVoted(sealed, me, new Set(["p2"]), [])).toBe(false);
  });

  it("is no for a reader who is not a member, whatever the rows say", () => {
    expect(hasVoted(sealed, null, new Set(["p1"]), [ballot("tacos", null)])).toBe(false);
  });
});

describe("turnout beside a poll", () => {
  const turnout = new Map([["p1", 3]]);

  it("shows while the results are sealed", () => {
    expect(turnoutText(sealed, turnout, NOW)).toBe("3 votes so far");
    expect(turnoutText({ ...timed, anonymous: 1 }, turnout, NOW)).toBe("3 votes so far");
  });

  it("shows a real zero, and nothing for a count the hub did not give", () => {
    expect(turnoutText(sealed, new Map([["p1", 0]]), NOW)).toBe("0 votes so far");
    expect(turnoutText(sealed, new Map([["p2", 5]]), NOW)).toBe("");
  });

  it("gives way to the tally once results show or voting is over", () => {
    expect(turnoutText(live, turnout, NOW)).toBe("");
    expect(turnoutText(timeUp, turnout, NOW)).toBe("");
    expect(turnoutText(closed, turnout, NOW)).toBe("");
    // Time is up but the results instant has not come: still no turnout.
    expect(turnoutText({ ...timeUp, results_at: null }, turnout, NOW)).toBe("");
  });
});

describe("one poll's result", () => {
  it("adds member and guest ballots, and leaves invalid ones out of every number", () => {
    const members = [ballot("pizza", "m1"), ballot("pizza", "m2"), ballot("tacos", "m3"), ballot("sushi", "m4")];
    const guests = [{ option_id: "tacos" }, { option_id: "tacos" }, { option_id: "gone" }, { option_id: "older" }];
    expect(pollTally(options, members, guests)).toEqual({
      counts: { pizza: 2, tacos: 3, pasta: 0 },
      guestCounts: { pizza: 0, tacos: 2, pasta: 0 },
      winners: new Set(["tacos"]),
      total: 5,
      guestTotal: 2,
      spoiledTotal: 3,
    });
  });

  it("names every tied choice, and no winner without a counted ballot", () => {
    expect(pollTally(options, [ballot("pizza", "m1")], [{ option_id: "pasta" }]).winners).toEqual(new Set(["pizza", "pasta"]));
    expect(pollTally(options, [ballot("sushi", "m1")], [])).toEqual({
      counts: { pizza: 0, tacos: 0, pasta: 0 },
      guestCounts: { pizza: 0, tacos: 0, pasta: 0 },
      winners: new Set(),
      total: 0,
      guestTotal: 0,
      spoiledTotal: 1,
    });
  });

  it("finds the winner even when a choice is missing from the counts", () => {
    expect(winningOptionIds(options, { tacos: 2 })).toEqual(["tacos"]);
    expect(winningOptionIds([], {})).toEqual([]);
  });

  it("gives whole percentages of the counted ballots, and 0 before any", () => {
    expect(votePercent(1, 3)).toBe(33);
    expect(votePercent(2, 3)).toBe(67);
    expect(votePercent(4, 4)).toBe(100);
    expect(votePercent(0, 4)).toBe(0);
    expect(votePercent(0, 0)).toBe(0);
  });
});

describe("the notice above the choices", () => {
  const view = (over = {}) => ({ total: 0, guestTotal: 0, voted: false, turnoutLine: "", countdown: "", steward: false, ...over });

  it("before a vote on a sealed poll: the vote is final, and who will see it", () => {
    expect(noticeText(sealed, view({ turnoutLine: "2 votes so far" }), NOW)).toBe(
      "2 votes so far. Choose one option. Your vote cannot be changed after submission. When the poll closes, everyone can see how each member voted.");
    expect(noticeText({ ...sealed, anonymous: 1 }, view(), NOW)).toBe(
      "Choose one option. Your vote cannot be changed after submission. This poll is anonymous — no record is kept of who voted for what.");
  });

  it("after a vote on a sealed poll: when the results come", () => {
    expect(noticeText(timed, view({ voted: true, countdown: "Closes in 42 min", turnoutLine: "1 vote so far" }), NOW)).toBe(
      "Closes in 42 min. 1 vote so far. Your vote is final. Results are revealed when the poll closes. When the poll closes, everyone can see how each member voted.");
  });

  it("never gives a count of link votes while the results are sealed", () => {
    expect(noticeText(sealed, view({ guestTotal: 2, total: 2 }), NOW)).not.toContain("shared link");
  });

  it("on a live poll says the counts and what others can see", () => {
    expect(noticeText(live, view({ total: 1, countdown: "Closes in 42 min" }), NOW)).toBe(
      "Closes in 42 min. Results update live — 1 vote counted. Choose one option; your vote cannot be changed. Everyone can see how each member voted, as they vote.");
    expect(noticeText({ ...live, anonymous: 1 }, view({ total: 5, guestTotal: 2, voted: true }), NOW)).toBe(
      "Results update live — 5 votes counted. 2 of them came from a shared link, where anyone with the link could vote. Your vote is final. Votes are anonymous, but the results update as each one lands — someone watching can see which choice a new vote went to.");
  });

  it("when time is up gives the count without a countdown, and asks only a steward to close", () => {
    expect(noticeText(timeUp, view({ total: 4, countdown: "Time's up" }), NOW)).toBe("Time's up — 4 votes counted. ");
    expect(noticeText({ ...timeUp, anonymous: 1 }, view({ total: 4, guestTotal: 1, steward: true }), NOW)).toBe(
      "Time's up — 4 votes counted. 1 of them came from a shared link, where anyone with the link could vote. Votes were anonymous. Close the poll to make the result final.");
  });

  it("on a closed poll gives the final count and nothing about voting", () => {
    expect(noticeText(closed, view({ total: 0, steward: true, turnoutLine: "3 votes so far", countdown: "Closes in 42 min" }), NOW))
      .toBe("This poll is closed. 0 votes counted. ");
    expect(noticeText({ ...timeUp, status: "closed", anonymous: 1 }, view({ total: 3, guestTotal: 3 }), NOW)).toBe(
      "This poll is closed. 3 votes counted. 3 of them came from a shared link, where anyone with the link could vote. Votes were anonymous.");
  });

  it("reports ballots that were not counted, on a closed poll only", () => {
    expect(spoiledText(closed, 1)).toBe("1 vote named a choice that isn't on this poll and was not counted.");
    expect(spoiledText(closed, 2)).toBe("2 votes named a choice that isn't on this poll and were not counted.");
    expect(spoiledText(closed, 0)).toBe("");
    expect(spoiledText(live, 2)).toBe("");
  });
});

describe("the close confirmation says what closing reveals", () => {
  it("on an open poll: whether the voters are revealed", () => {
    expect(closePollDescription(sealed, false, NOW)).toBe(
      "Voting ends and every vote — including who cast it — is revealed to everyone in the household. This can't be undone.");
    expect(closePollDescription({ ...sealed, anonymous: 1 }, false, NOW)).toBe(
      "Voting ends and the results are revealed to everyone. No record of who voted is kept. This can't be undone.");
  });

  it("once time is up: only that the result becomes final", () => {
    expect(closePollDescription(timeUp, false, NOW)).toBe(
      "Voting already ended when time ran out. Closing makes the result final. This can't be undone.");
  });

  it("where links can exist: that they stop working", () => {
    expect(closePollDescription(sealed, true, NOW)).toBe(
      "Voting ends and every vote — including who cast it — is revealed to everyone in the household. Any share link for this poll stops working. This can't be undone.");
    expect(closePollDescription(timeUp, true, NOW)).toBe(
      "Voting already ended when time ran out. Closing makes the result final and stops any share link working. This can't be undone.");
  });
});

describe("creating a poll", () => {
  it("needs a question and two different choices", () => {
    expect(pollFormError("Dinner?", ["Pizza", "Tacos"])).toBe("");
    expect(pollFormError("", ["Pizza", "Tacos"])).toBe("Enter a question.");
    expect(pollFormError("", [])).toBe("Enter a question.");
    expect(pollFormError("Dinner?", ["Pizza"])).toBe("Enter at least two choices.");
    expect(pollFormError("Dinner?", ["Pizza", "Tacos", "PIZZA"])).toBe("Choices must be unique.");
    // Two boxes filled in with one choice: the fault is the repeat, not the number.
    expect(pollFormError("Dinner?", ["Pizza", "pizza"])).toBe("Choices must be unique.");
  });

  it("writes the guests' choices, the poll and the lock together, all under one poll id", () => {
    const two = options.slice(0, 2);
    const statements = createPollStatements({
      id: "p9", question: "Dinner?", options: two, createdBy: "m1", createdAt: CREATED, anonymous: 1, closesAt: LATER, resultsAt: LATER,
    }).map(({ sql, params }) => ({ sql: sql.replace(/\s+/g, " "), params }));
    expect(statements).toEqual([
      {
        sql: "INSERT INTO app_family_polls__poll_options (id, poll_id, text, position, status) VALUES (?, ?, ?, ?, 'open'), (?, ?, ?, ?, 'open')",
        params: ["pizza", "p9", "Pizza", 0, "tacos", "p9", "Tacos", 1],
      },
      {
        sql: "INSERT INTO app_family_polls__polls (id, question, options_json, status, created_by, created_at, anonymous, closes_at, results_at) VALUES (?, ?, ?, 'open', ?, ?, ?, ?, ?)",
        params: ["p9", "Dinner?", '[{"id":"pizza","text":"Pizza"},{"id":"tacos","text":"Tacos"}]', "m1", CREATED, 1, LATER, LATER],
      },
      { sql: "INSERT INTO app_family_polls__fixed_choices (id, created_at) VALUES (?, ?)", params: ["p9", CREATED] },
    ]);
  });

  it("tells everyone once, with the deadline when there is one", () => {
    expect(pollNotification({ appId: "family-polls", id: "a b", question: "Dinner?", authorName: "Alex", closesAt: LATER }, NOW)).toEqual({
      title: "New poll from Alex",
      body: "Dinner? Closes in 42 min.",
      url: "/run/family-polls?pollId=a%20b",
      audience: "all",
      idempotency_key: "family-polls:created:a b",
    });
    expect(pollNotification({ appId: "family-polls", id: "p9", question: "Dinner?", authorName: undefined, closesAt: null }, NOW))
      .toMatchObject({ title: "New poll from an adult", body: "Dinner?" });
  });

  it("asks again with the same question, choices and modes, and no deadline", () => {
    const poll = { ...timed, question: "Dinner?", options_json: JSON.stringify(options) };
    expect(askAgainPrefill(poll)).toEqual({ question: "Dinner?", choices: ["Pizza", "Tacos", "Pasta"], anonymous: false, live: false });
    expect(askAgainPrefill({ ...poll, anonymous: 1, results_at: CREATED })).toMatchObject({ anonymous: true, live: true });
    // Untimed and revealed only by closing.
    expect(askAgainPrefill({ ...poll, results_at: null }).live).toBe(false);
  });
});

describe("whether a new link may take votes", () => {
  const poll = { options_json: JSON.stringify(options) };
  const rows = options.map(option => ({ ...option, status: "open" }));

  it("only when the poll is locked and guests would see exactly its choices", () => {
    expect(guestVotingState(poll, rows, [{ id: "p1" }])).toBe("ok");
    expect(guestVotingState(poll, rows, [])).toBe("unlocked");
    expect(guestVotingState(poll, rows, undefined)).toBe("unlocked");
    expect(guestVotingState(poll, rows.slice(1), [{ id: "p1" }])).toBe("mismatch");
    expect(guestVotingState(poll, undefined, [{ id: "p1" }])).toBe("mismatch");
  });

  it("gives a different reason for each state that stops it", () => {
    expect(guestVotingBlockedLine("ok")).toBe("");
    expect(guestVotingBlockedLine("unlocked")).toContain("without its choices locked");
    expect(guestVotingBlockedLine("mismatch")).toContain("don’t match the poll’s own");
    // Not known is not allowed: the check itself failed.
    expect(guestVotingBlockedLine("error")).toContain("Couldn’t check");
  });
});

describe("reading and ordering at the edges", () => {
  it("keeps only an option's id and text", () => {
    expect(parseOptions('[{"id":"a","text":"A","votes":9},{"id":"b"},{"text":"C"}]')).toEqual([{ id: "a", text: "A" }]);
    // JSON.parse accepts null: no choices, not a crash.
    expect(parseOptions(null)).toEqual([]);
  });

  it("counts whole minutes, and turns urgent only inside the last five", () => {
    expect(minutesLeft("2026-03-14T18:01:59.000Z", NOW)).toBe(1);
    expect(minutesLeft("not a date", NOW)).toBeNull();
    expect(minutesLeft(1773514800000, NOW)).toBeNull();
    expect(countdownUrgent("2026-03-14T18:05:59.000Z", NOW)).toBe(true);
    expect(countdownUrgent("2026-03-14T18:06:00.000Z", NOW)).toBe(false);
    expect(countdownUrgent("not a date", NOW)).toBe(false);
  });

  it("changes the countdown's unit exactly on the minute, hour and day", () => {
    expect(countdownLabel("2026-03-14T18:01:00.000Z", NOW)).toBe("Closes in 1 min");
    expect(countdownLabel("2026-03-14T18:59:00.000Z", NOW)).toBe("Closes in 59 min");
    expect(countdownLabel("2026-03-16T17:59:00.000Z", NOW)).toBe("Closes in 1 day");
    expect(countdownLabel("2026-03-16T18:00:00.000Z", NOW)).toBe("Closes in 2 days");
  });

  it("orders timed polls by the instant they close, and ties by the order read", () => {
    const poll = (id, closes_at) => ({ id, status: "open", closes_at });
    const ids = (list) => sortOpenPolls(list, NOW).map(p => p.id);
    // Same instant as 18:30Z, written with an offset: text order would put it last.
    expect(ids([poll("b", "2026-03-14T19:00:00.000Z"), poll("a", "2026-03-14T20:30:00.000+02:00")])).toEqual(["a", "b"]);
    expect(ids([poll("x", LATER), poll("y", LATER)])).toEqual(["x", "y"]);
    // Ended polls keep the order read, whichever ran out first.
    expect(ids([poll("e1", "2026-03-14T17:50:00.000Z"), poll("e2", "2026-03-14T17:10:00.000Z")])).toEqual(["e1", "e2"]);
  });

  it("takes only text as a picked closing time", () => {
    expect(closesAtFromChoice("custom", NOW, 5)).toBeNull();
    expect(closesAtFromChoice("custom", NOW)).toBeNull();
  });

  it("does not take one coded refusal for another", () => {
    const words = { action: "create the share link", thing: "poll" };
    const retry = "Couldn’t create the share link — try again.";
    expect(shareFailureLine({ status: 500, code: "share_link_limit" }, words)).toBe(retry);
    expect(shareFailureLine({ status: 500, code: "password_too_short" }, words)).toBe(retry);
  });
});
