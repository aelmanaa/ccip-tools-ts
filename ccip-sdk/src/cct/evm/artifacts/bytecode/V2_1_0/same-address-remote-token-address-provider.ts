/**
 * SameAddressRemoteTokenAddressProvider creation bytecode, `2.1.0`: the multi-token pool release (chainlink-ccip#2426),
 * pinned to chainlink-ccip `fafa17ca`. Provenance: commit → blob → `Bin` → these bytes. The generator fetches
 * the source at the pinned commit and refuses it unless its git blob id is the one below (check
 * with `git ls-tree fafa17ca <source>`); a unit test refuses bytes whose sha256 is not the one
 * below.
 *
 * source: chains/evm/gobindings/generated/v2_1_0/same_address_remote_token_address_provider/same_address_remote_token_address_provider.go
 * blob: 5f9dc7d3f57af1c171f4c7f6b6dcbf37770ba83b
 * sha256: b3789b2a73f1819613e73d6e7152fa9ef79750f218c4cf54d3c3a23897eb8b6f
 * compiler: solc 0.8.26, evm paris, via_ir, optimizer runs 50,000, bytecode_hash none (chainlink-ccip
 *   `compile_all` with the `ccip-compile` profile, at the pinned commit): an explorer verifies with these
 */
// The versions file's hashes (`generated-wrapper-dependency-versions-do-not-edit.txt`) do not
// reproduce from here: they hash the solc `.abi.json` and `.bin` build outputs, which are not
// committed, not the Go binding's `Bin` string.
// The release tag: `2.1.0` (the contracts' typeAndVersion); contracts-ccip publishes no MTTP `.bin`
// yet, so the pin is the tagged commit's gobinding.
export default // generate:
// fetch('https://github.com/smartcontractkit/chainlink-ccip/raw/fafa17caebe4ddb0b36248c7eb52e817cced31df/chains/evm/gobindings/generated/v2_1_0/same_address_remote_token_address_provider/same_address_remote_token_address_provider.go')
//   .then((res) => res.arrayBuffer())
//   .then((buf) => {
//     const body = Buffer.from(buf)
//     const blob = require('node:crypto').createHash('sha1').update(`blob ${body.length}\0`).update(body).digest('hex')
//     if (blob !== '5f9dc7d3f57af1c171f4c7f6b6dcbf37770ba83b') throw new Error(`same_address_remote_token_address_provider.go blob ${blob} is not the one at fafa17ca`)
//     const bin = body.toString('utf8').match(/^\s*Bin: "(0x[0-9a-f]+)",$/m)?.[1]
//     if (!bin) throw new Error('same_address_remote_token_address_provider.go has no Bin')
//     return `'${bin}' as const`
//   })
'0x60808060405234601557610226908161001b8239f35b600080fdfe608080604052600436101561001357600080fd5b60003560e01c90816309bebd6214610122575063181f5a771461003557600080fd5b3461011d5760007ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffc36011261011d57604051606081019080821067ffffffffffffffff8311176100ee576100ea91604052602b81527f53616d654164647265737352656d6f7465546f6b656e4164647265737350726f60208201527f766964657220322e312e3000000000000000000000000000000000000000000060408201526040519182916020835260208301906101ba565b0390f35b7f4e487b7100000000000000000000000000000000000000000000000000000000600052604160045260246000fd5b600080fd5b3461011d5760407ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffc36011261011d5760043573ffffffffffffffffffffffffffffffffffffffff811680910361011d5760243567ffffffffffffffff81160361011d57602082015260208152604081019080821067ffffffffffffffff8311176100ee576040829052602080835282916100ea918301905b919082519283825260005b8481106102045750507fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffe0601f8460006020809697860101520116010190565b806020809284010151828286010152016101c556fea164736f6c634300081a000a' as const
// generate:end
