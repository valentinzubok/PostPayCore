// PostPay round-limit check on Studio Dev (steward fix). State-aware: waits are measured against chain time.
// Usage: ADDR=0x... node roundlimit.mjs
import fs from "fs";
import { createClient } from "genlayer-js";
import { studioDevnet } from "genlayer-js/chains";
import { acct, rpc, bal, fmt, read, call, retry, GEN } from "./lib.mjs";

const CID = process.env.CID || "postpay-roundlimit";
const FIX = process.env.FIX || "./fixtures";
fs.mkdirSync(FIX, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const J = (s) => JSON.parse(s);
const now = () => Math.floor(Date.now() / 1000);

const roles = { sponsor: acct("sponsor"), erin: acct("erin"), frank: acct("frank"), stranger: acct("stranger") };

function log(entry) {
  const line = { at: new Date().toISOString(), ...entry };
  console.log(JSON.stringify(line));
  fs.appendFileSync("run.log", JSON.stringify(line) + "\n");
}
async function errOf(hash) {
  try {
    const c = createClient({ chain: studioDevnet });
    const tx = await retry(() => c.getTransaction({ hash }));
    const s = JSON.stringify(tx, (k, v) => (typeof v === "bigint" ? v.toString() : v));
    const m = s.match(/"payload":"([^"]{0,600})/g) || [];
    const texts = m.map((x) => x.replace(/^"payload":"/, "")).filter((x) => x && !/^0x/.test(x));
    return texts.slice(0, 2).join(" | ");
  } catch (e) {
    return "could not read: " + String(e).slice(0, 80);
  }
}
async function send(step, role, fn, args = [], value = 0n, final = false) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const r = await call(roles[role], fn, args, value, final);
      const msg = r.exec === "ERROR" ? await errOf(r.hash) : "";
      log({ step, role, sender: roles[role].address, fn, args: args.map((a) => String(a).slice(0, 80)), value: fmt(value), hash: r.hash, exec: r.exec, status: r.rec.statusName || r.rec.status, msg });
      return { ...r, msg };
    } catch (e) {
      log({ step, role, fn, note: "send/wait failed, attempt " + attempt, err: String(e).slice(0, 200) });
      await sleep(15000);
    }
  }
  throw new Error("giving up on " + step);
}
const b64 = (t) => Buffer.from(t, "utf8").toString("base64").replace(/\+/g, "-").replace(/\//g, "_");
const pageUrl = (t) => "https://httpbin.org/base64/" + b64(t);
async function fixture(name, text) {
  fs.writeFileSync(`${FIX}/${name}.md`, text + "\n");
  const u = pageUrl(text);
  const got = await retry(async () => (await fetch(u)).text());
  if (got !== text) throw new Error("httpbin did not echo " + name);
  log({ step: "fixture", name, url: u, chars: text.length });
  return u;
}
const getPost = async (i) => J(await read("get_post", [CID, i]));
const sched = async () => J(await read("get_schedule", [CID]));
async function waitChainTime(ts, why) {
  log({ step: "wait", why, until: ts });
  while (true) {
    const s = await sched();
    if (s.now >= ts || now() >= ts + 60) return s;
    await sleep(Math.min(30000, Math.max(5000, (ts - s.now) * 1000)));
  }
}
/** One ruling round that must change state; a round whose validators did not agree is sent again. */
async function ruleRound(step, i) {
  for (let attempt = 1; attempt <= 4; attempt++) {
    const before = await getPost(i);
    if (before.verdict) return before;
    const r = await send(step + (attempt > 1 ? ` (resend ${attempt})` : ""), "stranger", "rule_post", [CID, i]);
    for (let k = 0; k < 6; k++) {
      const after = await getPost(i);
      if (after.rounds > before.rounds) {
        const rec = J(await read("get_round", [CID, i, after.rounds]));
        log({ step, post: i, round: after.rounds, finding: rec.finding, reason: rec.reason, approved: rec.approved, elements: rec.elements, outcome: rec.outcome, verdict: rec.verdict, unclear_votes: rec.unclear_votes, rounds_allowed: rec.rounds_allowed, tx: r.hash });
        return after;
      }
      await sleep(10000);
    }
    log({ step, post: i, note: "state did not move (validators did not agree or tx not applied); resending", tx: r.hash, exec: r.exec });
    await sleep(20000);
  }
  throw new Error("round never landed for post " + i);
}

for (const [k, a] of Object.entries(roles)) {
  if ((await bal(a.address)) < 20n * GEN) await retry(() => rpc("sim_fundAccount", [a.address, 100e18]));
  log({ step: "account", role: k, address: a.address });
}
const code = {};
for (const k of Object.keys(roles)) code[k] = await read("get_claim_code", [CID, roles[k].address]);
const REPO = "https://github.com/valentinzubok/PostPay";
const texts = {
  erin: `#ad ░▒▓ 7f3a 9c1e ▓▒░ 0x00 0x00 0x00 ▒▒ qwv zzk xjq ▓▓ 01001011 01110001 ░░ ${code.erin}`,
  frank: `#ad Paid post. PostPay holds a sponsor's whole budget in escrow before anyone posts, and GenLayer validators check each post against the brief, so creators who did what was asked are paid. Repo: ${REPO} - claim ${code.frank}`,
};
const U = {};
for (const [k, t] of Object.entries(texts)) U[k] = await fixture(`roundlimit-${k}`, t);

const ELEMENTS = [
  "Links to the PostPay repository: https://github.com/valentinzubok/PostPay",
  "Explains in the creator's own words what PostPay does for sponsors or creators",
];
// payout 1 GEN, ONE paid post, ONE ruling round per post, rounds 60 s apart,
// submission window 420 s, ruling window 600 s.
const args = [CID, "PostPay round limit", JSON.stringify(ELEMENTS), "#ad", "httpbin.org", (1n * GEN).toString(), "1", "420", "600", "1", "60"];
if (!(await read("get_campaign", [CID])).includes("sponsor")) await send("1 open a one-round campaign with one paid slot", "sponsor", "open_campaign", args, 1n * GEN);
log({ step: "1 read", campaign: J(await read("get_campaign", [CID])), schedule: await sched() });

if ((await sched()).posts < 1) await send("2 erin submits (post 0)", "erin", "submit_post", [CID, U.erin]);
if ((await sched()).posts < 2) await send("3 frank submits later (post 1)", "frank", "submit_post", [CID, U.frank]);
log({ step: "submissions read", posts: J(await read("list_posts", [CID, 0, 10])) });

let p0 = await ruleRound("4 rule post 0, round 1 of 1", 0);
log({ step: "4 read", post0: { rounds: p0.rounds, verdict: p0.verdict, approve_votes: p0.approve_votes, reject_votes: p0.reject_votes, unclear_votes: p0.unclear_votes, decided_reason: p0.decided_reason }, posts: J(await read("list_posts", [CID, 0, 10])), schedule: await sched() });

await waitChainTime(p0.last_round_at + 60 + 2, "a full round interval after post 0's round");
const s5 = await sched();
log({ step: "5 before", now: s5.now, final_deadline: s5.final_deadline, seconds_left: s5.final_deadline - s5.now });
await send("5 rule post 0 again: a second round on a one-round campaign", "stranger", "rule_post", [CID, 0]);
p0 = await getPost(0);
log({ step: "5 read", post0: { rounds: p0.rounds, verdict: p0.verdict, approve_votes: p0.approve_votes, unclear_votes: p0.unclear_votes }, round2: J(await read("get_round", [CID, 0, 2])) });

await send("6 erin claims post 0", "erin", "claim", [CID, 0]);
await ruleRound("7 rule post 1, round 1 of 1", 1);
log({ step: "7 read", posts: J(await read("list_posts", [CID, 0, 10])), schedule: await sched() });
await send("8 frank claims post 1 before the final deadline", "frank", "claim", [CID, 1], 0n, true);

log({ step: "end", balance: J(await read("get_balance", [])), campaign: J(await read("get_campaign", [CID])), posts: J(await read("list_posts", [CID, 0, 10])), schedule: await sched() });
for (const [k, a] of Object.entries(roles)) log({ step: "end balance", role: k, gen: fmt(await bal(a.address)) });
