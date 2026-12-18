# Ellery bench on Kaggle

`ellery-bench.ipynb` runs Ellery's benchmark on Kaggle's free GPUs with open models only: no Claude, Codex or OpenAI (`ELLERY_EXCLUDE=closed`). Use it when your own computer is too small to host models, as on an 8 GB laptop.

1. The repo is private, so the notebook cannot clone it. Run `npm run bench:kaggle-src` here: it writes `kaizen-os-src.zip` (the committed code at HEAD, about 850 kB: the app, docs and notes are left out, the bench does not need them). On kaggle.com: Datasets, New Dataset, upload that zip, name it **kaizen-os-src**, keep it private. Upload a new version whenever the code you want to bench changes.
2. New Notebook, then File, Import Notebook, and pick `ellery-bench.ipynb`. Add Input, Your Datasets, **kaizen-os-src**.
3. Settings: Accelerator **GPU T4 x2**, Internet **on** (Kaggle asks for phone verification once).
4. Optional, under Add-ons, Secrets: `QWEN_API_KEY`, `QWEN_BASE_URL`, `QWEN_MODEL` (your Qwen API, OpenAI-compatible) and `OPENROUTER_API_KEY`. Each one adds a configuration where that model is Kai's brain.
5. Run all. Download `/kaggle/working/results/` when it ends.

What it measures, per brain:

- **OpenCode alone** on the coder model (Ornith 1.0 9B by default) against **Ellery managing the same coder**, with that brain planning and reviewing.
- Pass rate on hidden tests, the noise floor between reruns, false passes caught, tokens (the manager's included), and wall time.
- `ellery local test`: which local models handle tool calls, JSON and routing, and how fast.

Change `TASKS`, `K`, `CODER`, `BRAINS` and `MODELS` in the second cell. `K = 3` gives a real noise floor but takes about three times as long.
