"""Build the round-limit section of STUDIO_DEV_DEPLOY.md from run.log (never from memory)."""
import json, sys
EXP = "https://explorer-studio-dev.genlayer.com"
rows = [json.loads(l) for l in open(sys.argv[1] if len(sys.argv) > 1 else "run.log")]
rounds = {r["tx"]: r for r in rows if r.get("tx") and "finding" in r}
def table(prefix_filter):
    out = ["| # | Call | Sender | Result | What happened | Tx |", "|---|---|---|---|---|---|"]
    n = 0
    for r in rows:
        if not r.get("hash") or not prefix_filter(r["step"]):
            continue
        n += 1
        step = r["step"]
        num, label = step.split(" ", 1)
        args = r["args"]
        shown = r["fn"] + "(" + ", ".join(a if len(a) < 30 else a[:22] + "…" for a in args[:2]) + ")"
        if r.get("value") and r["value"] != "0.0000":
            shown += " value " + r["value"].rstrip("0").rstrip(".") + " GEN"
        result = "SUCCESS" if r["exec"] == "SUCCESS" else "**ERROR**"
        what = label
        if r["exec"] == "ERROR":
            what += ": **UserError** `" + r.get("msg", "").split(" | ")[0] + "`"
        rd = rounds.get(r["hash"])
        if rd:
            el = ", ".join("present" if e is True else "MISSING" if e is False else "-" for e in rd["elements"])
            what += " → finding `%s`, elements [%s], outcome `%s`" % (rd["finding"], el, rd["outcome"])
        h = r["hash"]
        out.append("| %s | `%s` | %s `%s…` | %s | %s | [`%s…%s`](%s/tx/%s) |" % (num, shown, r["role"], r["sender"][:8], result, what, h[:10], h[-6:], EXP, h))
    return "\n".join(out)
print(table(lambda s: s[0].isdigit()))
print()
print(table(lambda s: s.startswith("U")))
