# On-chain checks

`roundlimit.mjs` and `unclear.mjs` produced the round-limit run in `STUDIO_DEV_DEPLOY.md` (log
`docs/roundlimit_run.log`); `gen_roundlimit.py docs/roundlimit_run.log` prints its transaction tables. Run from a folder
with `genlayer-js@2.0.0-rc.1` in `node_modules`: `ADDR=0x5ED40940ECF4E76AaEeE341C9fDf162C7D477b5C node roundlimit.mjs`.
`lib.mjs` makes throwaway test keys (`key_*`, never committed) and funds them from the Studio faucet.
