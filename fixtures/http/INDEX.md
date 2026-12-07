# Recorded HTTP fixtures (recorded 2026-12-07)

Load with `createFixtureHttp('fixtures/http')` or read a file's `response.body` into `createMapHttp` routes.

| Status | URL | File | Note |
| --- | --- | --- | --- |
| (kept) | `https://registry.npmjs.org/mcp-remote` | `6f568f1acc0bfe679971c97f1d76377f7f860dc5.json` | npm found, unscoped, GitHub repository field |
| (kept) | `https://registry.npmjs.org/@modelcontextprotocol%2fserver-filesystem` | `0bb5b5f3c92eb4591c09b45c682b31437181d463.json` | npm found, scoped |
| (kept) | `https://registry.npmjs.org/@4da%2fmcp-server` | `d0a5aae996af43c2572b418f6c18c2890a9bca34.json` | npm found, scoped, check dist.attestations |
| (kept) | `https://registry.npmjs.org/cpa-demo-unclaimed` | `1e532f4049c4cd3727623110990dd91af47c1148.json` | npm 404 unscoped (synthetic name) |
| (kept) | `https://registry.npmjs.org/-/v1/search?text=cpa%20demo%20unclaimed&size=20` | `1b83ec3e46642a49b80a3ed225522e613483518b.json` | npm search for similarity check |
| (kept) | `https://registry.npmjs.org/cpa-demo-unclaimed-two` | `b7ad18430b4b8a632fd0ce14a6ca2a70ae0da02a.json` | npm 404 unscoped (synthetic name) |
| (kept) | `https://registry.npmjs.org/-/v1/search?text=cpa%20demo%20unclaimed%20two&size=20` | `4ab7299528d19c5f0eb1b5d63be5c56f87f3c986.json` | npm search |
| (kept) | `https://registry.npmjs.org/mcp_remote` | `1e7289a4ea6638ea51814cd38d6a397b752751f7.json` | npm 404; punctuation-collides with mcp-remote |
| (kept) | `https://registry.npmjs.org/-/v1/search?text=mcp%20remote&size=20` | `cde43c4f41c9a32e8bbf549b36afa49f66e02e5f.json` | npm search (punctuation → spaces), contains mcp-remote |
| (kept) | `https://registry.npmjs.org/@cpa-demo-unowned%2fserver` | `d0393758ab3b6002aabeda1296952fc455591f07.json` | npm 404 scoped (synthetic name, unowned scope) |
| (kept) | `https://registry.npmjs.org/-/org/cpa-demo-unowned/package` | `19fea112b7e1f0be53b12b6253c9a175c0a113fe.json` | scope lookup (404 = unowned → claimable) |
| (kept) | `https://registry.npmjs.org/@modelcontextprotocol%2fserver-does-not-exist-cpa` | `5b55ce8f1b83dcf3ecee3734752f11f678b2e3ef.json` | npm 404 scoped, scope owned |
| (kept) | `https://registry.npmjs.org/-/org/modelcontextprotocol/package` | `2612928695e850681f19bfd8831739960d4b5620.json` | scope lookup 200 = scope-owned |
| (kept) | `https://registry.npmjs.org/request` | `e4e8d2fc1951f606e039abae952bd78b6d1ad45e.json` | npm deprecated (large doc) |
| (kept) | `https://registry.npmjs.org/cpademounclaimed` | `50b748de5a8776b6e57119f494cc1346a6bcb0c9.json` | stripped-name direct lookup (404) |
| (kept) | `https://registry.npmjs.org/cpademounclaimedtwo` | `7d836a3f390ca16cd3154c4ccf4300ba4713aff0.json` | stripped-name direct lookup |
| (kept) | `https://registry.npmjs.org/mcpremote` | `effe11bfaeff75eb5b721233ba7d58dc5d95a644.json` | stripped-name direct lookup |
| (kept) | `https://registry.npmjs.org/-/v1/search?text=demo%20mcp&size=20` | `b1643bdd8619b19659dae900a763ede6918dd5aa.json` | search for e2e demo name |
| (kept) | `https://registry.npmjs.org/demomcp` | `a8563ca7d2193ace2f9b6fdc1400b872f7ed00a5.json` | stripped-name lookup for e2e demo name |
| (kept) | `https://pypi.org/pypi/mcp-server-fetch/json` | `c9d9074daffebe1f5b4082f88fedf4fa15859809.json` | PyPI found |
| (kept) | `https://pypi.org/pypi/qiniu-mcp-server/json` | `374d24a102d32f7a77f9f2796dd33cf04cf3f6fe.json` | PyPI found (spike: no source link?) |
| (kept) | `https://pypi.org/pypi/wet/json` | `e9f29a24596b0210a7458163076b09e757e6cd0e.json` | PyPI 404 |
| 404 | `https://pypi.org/simple/wet/` | `60c63248fb49a7e6868789df5e972b0df2fa1399.json` | PyPI simple index 404 (no project) |
| (kept) | `https://pypi.org/pypi/n24q02m-wet/json` | `7c84b53d4bc2c4ed9b6538b6d10e19c4e4d23179.json` | PyPI found |
| (kept) | `https://raw.githubusercontent.com/appcypher/awesome-mcp-servers/HEAD/README.md` | `911aa3c0cd0bfe7b516afe3645c5cacace71baad.json` | a small awesome list (62 KB) |
| (kept) | `https://raw.githubusercontent.com/zcaceres/fetch-mcp/HEAD/README.md` | `dfb671fa946d5dc28181ea0c9039d8cbf00a8039.json` | repo README |
| (kept) | `https://raw.githubusercontent.com/zcaceres/fetch-mcp/HEAD/package.json` | `100965ac343474dc07d82f9b6009e8edb3bd63cb.json` | root package.json |
| (kept) | `https://raw.githubusercontent.com/kukapay/crypto-news-mcp/HEAD/README.md` | `e102a0861567015998a53fa93bb93837ae0dfae2.json` | repo README (python) |
| (kept) | `https://raw.githubusercontent.com/kukapay/crypto-news-mcp/HEAD/package.json` | `89202059607c597bbfc1acf0b6a320de09dc6630.json` | expected 404 |
| (kept) | `https://raw.githubusercontent.com/kukapay/crypto-news-mcp/HEAD/pyproject.toml` | `b7164e9ccce74a7c4093adcda8d69a6946277b60.json` | root pyproject.toml |
| (kept) | `https://raw.githubusercontent.com/emadkhan8371/definitely-not-a-repo-cpa/HEAD/README.md` | `aa065a25afbfb7caf84f9d43ac0ad0b3ad41b568.json` | 404 (gone repo) |
| (kept) | `https://github.com/emadkhan8371/definitely-not-a-repo-cpa` | `e96c8c2b2eff51ccd866636831eeeaaf621fc34b.json` | 404 page (gone repo check) |
