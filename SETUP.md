# Putting this on your GitHub profile

1. Create a **public** repository named exactly `kristiandFrance` (same as your username). GitHub shows a "special repository" note when the name matches.
2. Copy everything in this folder into it (including the hidden `.github` folder), then commit and push to `main`.
3. Go to the repo's **Actions** tab and run **Contribution snake** once (or just wait for the push run). It creates an `output` branch holding the snake SVGs.
4. Settings > Actions > General > Workflow permissions: make sure **Read and write** is selected if the run fails with a 403.
5. Until the first snake run finishes, the Activity image shows as broken. That fixes itself once the `output` branch exists.
6. Optional: Profile settings > "Include private contributions on my profile" so the snake has more to eat.

## Editing

The banners and cards are generated. Edit the text in `tools/build.py` and run:

    pip install fonttools brotli
    python tools/build.py assets

`tools/fonts.json` holds the embedded, subsetted Saira and JetBrains Mono (both OFL), so the SVGs look the same on every machine.
