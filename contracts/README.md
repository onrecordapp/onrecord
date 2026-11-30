# OnrecordAnchor

Stores the hourly digest of the public record on chain. One write, `anchor(hour, digest, count, root)`, callable by the owner or the poster, only for an hour after the last one written. Holds no funds, calls no other contract.

## Build and test

```
forge test --offline
```

Compiler: solc 0.8.24, optimizer on, 200 runs, EVM version `paris`, bytecode hash `ipfs`.

## Deploy (owner wallet)

1. Open Remix, create `OnrecordAnchor.sol` with the source from `src/`.
2. Compiler 0.8.24, optimization 200, EVM version paris.
3. Deploy with the browser wallet on Elysium (chain id 99901). Constructor argument `initialPoster`:
   - `0x0000000000000000000000000000000000000000` if the owner wallet will write digests itself from the Verify page;
   - the address of a separate posting key if the gateway should write every hour automatically.
4. Note the contract address and the deploy block.

## Verify on the explorer

`verify/standard-json-input.json` is the exact compiler input. Upload it as "Standard JSON input" with compiler v0.8.24 and the constructor argument above, or submit `verify/metadata.json` with the source to Sourcify. The deployed bytecode is reproducible from these files.

## Turn it on in the gateway

Set `ANCHOR_ADDRESS` (and `ANCHOR_FROM_BLOCK` = deploy block). With only that, digests are written by the owner wallet from the Verify page and read back automatically. For automatic hourly writes, also set the posting key as the secret `ANCHOR_KEY`; that key needs a little HYPE for gas and can be replaced at any time with `setPoster`.

## Agent limits on chain (Safe AllowanceModule)

Agent wallets use only canonical Safe contracts, nothing to deploy:

- Safe v1.4.1 factory `0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67`, the human is the only owner (threshold 1).
- AllowanceModule v0.1.1 `0xAA46724893dedD72658219405185Fb0Fc91e091C` and MultiSendCallOnly v1.4.1 `0x9641d764fc13c8B624c04430C7356C1C7C8102e2`, identical bytecode on Elysium, HyperEVM, Ethereum, Base and Arbitrum.

What the user signs, in their own wallet: (1) Safe creation; (2) one `execTransaction` (pre-validated owner signature, so no extra off-chain signature) that delegatecalls MultiSendCallOnly with `enableModule`, `addDelegate(agent)` and `setAllowance(agent, token, amount, resetMinutes, 0)`. The agent key is not an owner; it can only call `executeAllowanceTransfer`, a plain transfer up to the allowance left. The module reverts above it. The single-transaction variant (module enabled inside `setup`) needs SafeModuleSetup, which is not deployed on Elysium, so the flow uses two transactions everywhere.
