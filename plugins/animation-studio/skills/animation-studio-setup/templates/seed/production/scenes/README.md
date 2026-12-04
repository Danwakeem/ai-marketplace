# Scenes and shots

    scenes/sc01/scene.yaml                   the scene and its shots in story order
    scenes/sc01/shots/sh010/shot.yaml        the shot contract (spec + state)
                         references/         storyboard panels, references, pose and depth maps
                         keyframes/          first, last and intermediate frames
                         motion/             blocking and motion references
                         prompts/            generation prompts (t001.md), kept for reproducibility
                         takes/t001/         one generation job: take.yaml + outputs (immutable)
                         reviews/            continuity reviews (t001-r1.yaml) and evidence/
    scenes/sc01/animatic/                    scripts/studio animatic sc01

Create with `scripts/studio new scene sc01 --title ...` and `scripts/studio new shot sc01-sh010 --title ...`.
Shots are numbered in tens (sh010, sh020) so inserts fit between them (sh015).
