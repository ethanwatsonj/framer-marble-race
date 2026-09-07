# Marble Derby — Framer Code Component

An interactive marble race for Framer: pick one of five marbles, start the race, and scroll through a procedurally generated course while they compete.

## Setup in Framer

1. Open your Framer project.
2. Go to **Assets → Code → +** (or press `⌘/` / `Ctrl+/` and search "Code Component").
3. Create a new code component and paste the contents of `MarbleRace.tsx`.
4. Drag **MarbleRace** onto your canvas and resize the frame (recommended: ~420×720 or full viewport height).

## How it works

- **Betting phase** — Tap one of the five marbles (Ruby, Jade, Sapphire, Amber, Violet).
- **Start Race** — Generates a new random course from the current seed and runs the simulation.
- **Scroll** — The course is taller than the viewport; scroll manually or enable **Auto Scroll** in the property panel to follow the leader.
- **Finish** — Rank badges appear on marbles; you'll see whether your bet won.

## Property controls

| Control | Description |
|---------|-------------|
| Segments | Number of procedural course sections (4–20) |
| Track Width | Width of the race track in px |
| Marble Size | Diameter of each marble |
| Background | Component background color |
| Accent | Button and highlight color |
| Auto Scroll | Smoothly scroll to follow the leading marble |

## Course segments

Each race randomly mixes:

- **Straight** — Neutral lanes
- **Zigzag** — S-curves that shuffle lane position
- **Funnel** — Marbles pinch toward center then spread
- **Spinner** — Spinning zone with variable speed
- **Bumper** — Random bumpers that slow marbles
- **Split** — Alternate lanes get speed boosts

Segment layout and marble physics use seeded randomness so each race feels different but stays deterministic for a given seed.

## Code override variant

If you prefer a **code override** on an existing scroll frame instead of a standalone component, wrap the course renderer in your frame and wire `Start Race` to a button override. The full component approach above is simpler and recommended for this interaction.
