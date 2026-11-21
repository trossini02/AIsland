# openai-prices.default.json: where the numbers come from

USD per million tokens. `cacheRead` is the cached-input rate; `reasoning` is null because OpenAI bills reasoning tokens as output.
Written on 2026-11-11 from the implementer's recollection of OpenAI's public list prices (not fetched live), so treat them as a starting point.
The owner can edit them in the app, and a model missing from the table simply shows no cost. On first use the file is copied to
`openai-prices.json` in the app's data folder; later edits there are never overwritten by updates.
