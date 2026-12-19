// PostPay round-limit check on Studio Dev (steward fix). State-aware: waits are measured against chain time.
// Usage: ADDR=0x... node roundlimit.mjs
import fs from "fs";
import { createClient } from "genlayer-js";
import { studioDevnet } from "genlayer-js/chains";
import { acct, rpc, bal, fmt, read, call, retry, GEN } from "./lib.mjs";

const CID = process.env.CID || "postpay-unclear";
const FIX = process.env.FIX || "./fixtures";
fs.mkdirSync(FIX, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const J = (s) => JSON.parse(s);
const now = () => Math.floor(Date.now() / 1000);

const roles = { sponsor: acct("sponsor"), gina: acct("gina"), hugo: acct("hugo"), ivy: acct("ivy"), jack: acct("jack"), stranger: acct("stranger") };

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
const blob = Buffer.from(Array.from({ length: 300 }, (_, i) => (i * 73 + 41) % 256)).toString("base64");
const texts = {
  gina: `#ad 404 Not Found. The requested page could not be loaded. ${code.gina}`,
  hugo: `#ad ${code.hugo}`,
  ivy: `#ad ${blob} ${code.ivy}`,
  jack: `#ad Paid post. PostPay holds a sponsor's whole budget in escrow before anyone posts, and GenLayer validators check each post against the brief, so creators who did what was asked are paid. Repo: ${REPO} - claim ${code.jack}`,
};
const U = {};
for (const [k, t] of Object.entries(texts)) U[k] = await fixture(`unclear-${k}`, t);
const ELEMENTS = [
  "Links to the PostPay repository: https://github.com/valentinzubok/PostPay",
  "Explains in the creator's own words what PostPay does for sponsors or creators",
];
// payout 1 GEN, ONE paid post, ONE ruling round per post, rounds 60 s apart,
// submission window 420 s, ruling window 900 s.
const args = [CID, "PostPay unclear round", JSON.stringify(ELEMENTS), "#ad", "httpbin.org", (1n * GEN).toString(), "1", "420", "900", "1", "60"];
if (!(await read("get_campaign", [CID])).includes("sponsor")) await send("U1 open a one-round campaign with one paid slot", "sponsor", "open_campaign", args, 1n * GEN);
log({ step: "U1 read", campaign: J(await read("get_campaign", [CID])), schedule: await sched() });
const order = ["gina", "hugo", "ivy", "jack"];
for (let i = 0; i < order.length; i++) {
  if ((await sched()).posts <= i) await send(`U2 ${order[i]} submits (post ${i})`, order[i], "submit_post", [CID, U[order[i]]]);
}
log({ step: "U2 read", posts: J(await read("list_posts", [CID, 0, 10])) });
let unclear = -1;
for (let i = 0; i < 3; i++) {
  const p = await ruleRound(`U3 rule post ${i}, round 1 of 1`, i);
  const rec = J(await read("get_round", [CID, i, 1]));
  log({ step: "U3 read", post: i, rounds: p.rounds, verdict: p.verdict, unclear_votes: p.unclear_votes, decided_reason: p.decided_reason, finding: rec.finding, reason: rec.reason });
  if (rec.finding === "unclear" && unclear < 0) unclear = i;
}
log({ step: "U3 result", unclear_post: unclear });
if (unclear >= 0) {
  const p = await getPost(unclear);
  await waitChainTime(p.last_round_at + 60 + 2, `a full round interval after post ${unclear}'s round`);
  const s5 = await sched();
  log({ step: "U4 before", now: s5.now, final_deadline: s5.final_deadline, seconds_left: s5.final_deadline - s5.now });
  await send(`U4 rule post ${unclear} again: a second round after an unclear round on a one-round campaign`, "stranger", "rule_post", [CID, unclear]);
  const q = await getPost(unclear);
  log({ step: "U4 read", post: unclear, rounds: q.rounds, verdict: q.verdict, approve_votes: q.approve_votes, unclear_votes: q.unclear_votes, decided_reason: q.decided_reason, round2: J(await read("get_round", [CID, unclear, 2])) });
  await send(`U5 ${order[unclear]} claims post ${unclear}`, order[unclear], "claim", [CID, unclear]);
}
await ruleRound("U6 rule post 3 (the later submission), round 1 of 1", 3);
log({ step: "U6 read", posts: J(await read("list_posts", [CID, 0, 10])), schedule: await sched() });
await send("U7 jack claims post 3 before the final deadline", "jack", "claim", [CID, 3], 0n, true);
log({ step: "U end", balance: J(await read("get_balance", [])), campaign: J(await read("get_campaign", [CID])), posts: J(await read("list_posts", [CID, 0, 10])), schedule: await sched() });
