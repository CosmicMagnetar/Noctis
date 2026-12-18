# Anime-chibi 3D characters: research notes

Research for the Ellery 3D office characters: an original anime-chibi look (big head, painted eyes,
layered hair, small body), built headlessly in Blender (`assets/gen/chibi_blend.py`), loaded and
animated in three.js (`ui/chibi.js`). Only facts and techniques are recorded here; no art was copied,
and the look must stay our own (no imitation of characters from existing games or shows).

The working skill distilled from this is `.claude/skills/chibi-3d/SKILL.md`.

## What we should use

1. **Skin modifier plus Subdivision Surface for the body.** A joint graph (vertices at joints, edges as
   limbs) with per-vertex skin radii, one root vertex, then Subsurf level 2, applied. One watertight,
   manifold piece: good for automatic weights and for cutting clothes off the same surface.
2. **Head as a separate deformed UV sphere, rigidly bound to the `head` bone.** Chibi heads are 2–4 heads
   tall overall; squash the lower half for a small chin, puff the cheeks, flatten the back. Binding it
   rigidly avoids neck-seam weight problems entirely.
3. **Hair as tapered curve locks** (NURBS/Bezier with `bevel_depth`, per-point radius taper, end caps),
   converted to mesh and joined per style over a "cap" shell. Shine band done in the app (a ring of
   lighter colour across the cap, fixed in head space), not baked.
4. **Cel shading in three.js:** `MeshToonMaterial` with a tiny `DataTexture` ramp on `NearestFilter`,
   a fresnel rim term injected via `onBeforeCompile`, and an inverted-hull outline. For skinned meshes
   the hull must be pushed along the normal **in the vertex shader after skinning**, not by scaling.
5. **Procedural bone animation** in three.js instead of keyframed clips: sine-driven loops per state
   (idle, walk, sit, type, cheer…) eased toward targets each frame. One rig with a consistent bone roll
   so every bend is a rotation about local X. Clone per character with `SkeletonUtils.clone`.

Also: drive Blender with `blender -b --factory-startup --python script.py -- out.glb` and read
arguments after `--` from `sys.argv`; export with `export_skins=True`, keep ≤4 influences per vertex.

## Sources

### Modeling the body and head

- **Understanding the power of the Skin modifier in Blender** (Pluralsight) —
  https://www.pluralsight.com/blog/tutorials/understanding-power-skin-modifier-blender
  - Skin modifier turns an edge skeleton into a quad blockout for organic characters.
  - Model one side, mirror; add Subdivision Surface after Skin to smooth.
- **Building the character's base mesh with the Skin modifier** (Blender 3D Cookbook, Packt) —
  https://www.oreilly.com/library/view/blender-3d-designing/9781787127197/ch11s05.html
  - Mirror with clipping before Skin; Subsurf after; the result is a base to refine, not final topology.
  - Per-vertex skin radius (Ctrl+A in the UI, `skin_vertices[0].data[i].radius` in Python) sets limb thickness.
- **Modeling a cute Robin Hood character** (CG Cookie) — https://cgcookie.com/comments/326105/replies/new
  - Stylized/cute proportions: Subsurf level 3 after Skin; subdividing edges before Skin gives smoother limbs.
  - If an island does not generate, it lacks a marked root vertex (`use_root`).
- **Create sculpting base meshes – Skin modifier** (BlenderNation) —
  https://www.blendernation.com/2022/05/20/create-sculpting-base-meshes-skin-modifier/
  - Branch smoothing at joints (`branch_smoothing`) avoids pinched shoulders and hips.
- **Stylized character workflow** (Blender Studio training) —
  https://studio.blender.org/training/stylized-character-workflow/5d7f7cf055ccaf1a4a78102d
  - Stylized proportions (big head) deliberately break the 7.5-heads rule; design by shape, not anatomy.
  - Sculpt the head from a sphere; keep forms big and simple before detail.
- **How to make a chibi character** (Instructables) — https://instructables.com/How-to-Make-a-Chibi-Character
  - Chibi = 2–4 heads tall, round oversized head; at 2 heads the neck can disappear.
- **Easy steps to creating chibi characters** (Clip Studio) — https://clipstudio.net/how-to-draw/archives/155423
  - Proportion guides: short limbs, stubby hands and feet, eyes placed low on the face, small chin.

### Anime hair

- **How to model cartoon-style hair with Bezier curves** (CG Cookie, YouTube, via Class Central) —
  https://classcentral.com/course/youtube-how-to-model-cartoon-style-hair-in-blender-bezier-curves-tutorial-170794
  - A bevel profile object plus a taper curve object shapes every lock; duplicate and vary.
  - Place locks with Bezier handles over the scalp: big clumps first, then mid, then small.
- **Let's model easy-to-change hair in Blender** (CG Cookie) — https://cgcookie.com/posts/how-to-model-hair-in-blender
  - Big–medium–small forms; for thin strands a simple bevel shape is enough (cheaper).
  - Keep hair as curves until late so it stays editable; convert to mesh for export.
- **Creating long flowing hair with curves** (Sculpting the Blender Way, Packt) —
  https://packtpub.com/en-jp/product/sculpting-the-blender-way-9781801073875/chapter/chapter-9-creating-teeth-eyebrows-and-hair-9/section/creating-long-flowing-hair-with-curves-ch09lvl1sec85
  - Curve radius per point (Alt+S, `point.radius` in Python) gives the root-to-tip taper.
- **Stylized hair with NURBS** (ArtStation) — https://pancake_manicure.artstation.com/projects/PmmLgL
  - NURBS curves give smoother arcs than Bezier for few control points; swap the bevel profile to change the look.
- **Sculpting stylized hair with geometry nodes** (80.lv) —
  https://80.lv/articles/sculpting-stylized-hair-in-blender-with-geometry-nodes/?amp=1
  - Procedural clumps along curves; useful later if locks need to be generated by rules.
- **Unity Toon Shader: Angel Ring** (Unity docs) —
  https://docs.unity3d.com/Packages/com.unity.toonshader@0.13/manual/AngelRing.html
  - The "angel ring" hair shine is a fixed band seen from the camera, driven by a second UV set and a mask texture.
  - Offset U/V controls shape the band. In our app the band can be a lighter ring mesh or a shader term in head space.
- **Galacean hair shader** — https://galacean.antgroup.com/engine/en/docs/graphics/material/builtinShaders/digitalHuman/hair
  - Two Kajiya-Kay anisotropic highlight layers approximate a double shine band (width, offset, colour each).

### Toon shading and outlines (three.js)

- **MeshToonMaterial** (three.js docs) — https://threejs.org/docs/pages/MeshToonMaterial.html
  - `gradientMap` sets the light bands; it must use `NearestFilter` for both min and mag filters.
  - Without a gradient map the default is two tones.
- **Three.js cel shading with MeshToonMaterial** — https://salivity.github.io/three.js/article/three-js-cel-shading-with-meshtoonmaterial
  - A 3–5 texel `DataTexture` is enough for the ramp.
  - Inverted hull: draw the mesh again, slightly bigger, `side: BackSide`, dark flat colour.
- **Stylized NPR (Three.js From Zero s4-09)** — https://masterallarts.pages.dev/learn/threejs-from-zero/s4-09-stylized-npr/
  - Outlines are not part of the material: hull or post-process. Rim light is a key part of the anime look.
- **OutlineEffect** (three.js addon) — https://threejs.org/docs/pages/OutlineEffect.html
  - Built-in inverted-hull pass for `WebGLRenderer` that works with skinned meshes (it reuses the skinning chunk).
  - `ToonOutlinePassNode` is the WebGPU equivalent for toon materials.
- **How to create this smooth cartoon style with outlines** (three.js forum) —
  https://discourse.threejs.org/t/how-to-create-this-smooth-cartoon-style-with-outlines-in-three-js/60862
  - Soft ramp plus thin outline plus rim reads as "anime" more than hard two-tone.
- **Smooth mesh normals for an outline effect** (Stack Overflow archive) —
  https://kaweah.freedombox.rocks/kiwix/content/stackoverflow.com_en_all_2023-11/questions/68299142/three-js-jscad-how-to-smooth-a-mesh-normals-for-an-outline-effect
  - Push hull vertices along **averaged** normals; hard edges split the outline otherwise.
- **Cartoon outline effect** (Josh Marinacci) — https://medium.com/@joshmarinacci/cartoon-outline-effect-6c4e95545537
  - The basic scaled hull is not quite right until the normals are fixed; our note: scaling only works
    for convex parts centred on their origin, so extrude along normals instead.
- **Cartoon character shading with geometry nodes** (Blender Studio blog) —
  https://studio.blender.org/blog/cartoon-character-shading-with-geometry-nodes
  - Outline width can vary by vertex attribute (thinner at hair tips, thicker at silhouette).

### Rigging and weights

- **Automatic weights fails with small-scale meshes** (Blender issue #84609) — https://projects.blender.org/blender/blender/issues/84609
  - Bone-heat weighting can fail on very small models; build at roughly human metres.
- **Bone heat weighting failed: island not visible to any bone** (issue #45493) — https://projects.blender.org/blender/blender/issues/45493
  - Every mesh island needs at least one vertex "visible" from a bone; loose parts get no weights.
- **Bone heat weighting failed to find solution** (bf-committers) — https://lists.blender.org/pipermail/bf-committers/2013-September/041737.html
  - Non-manifold or overlapping geometry breaks the heat solve; keep the body one clean manifold piece.
  - Overlapping clothing layers are a common cause: weight clothes by copying, not by solving again.
- **Automatic weights ignores loose parts** (issue #90340) — https://projects.blender.org/blender/blender/issues/90340
  - Rigidly bind separate parts (head, hair, accessories) to one bone with a full-weight vertex group.

### Exporting rigged glTF for three.js

- **glTF 2.0 add-on** (Blender 4.2 manual) — https://docs.blender.org/manual/en/4.2/addons/import_export/scene_gltf2.html
  - Blender Z-up is converted to glTF Y-up (`export_yup`); -Y forward becomes +Z forward.
  - Skinning exports with the armature; glTF expects up to 4 influences per vertex by default.
- **Blender 4.2 LTS: Import & Export release notes** — https://developer.blender.org/docs/release_notes/4.2/pipeline_assets_io/
  - glTF ships as a core add-on in 4.2; no extra install needed for headless export.
- **Exporting skin weights with the Blender glTF exporter** (three.js forum) —
  https://discourse.threejs.org/t/solved-question-about-exporting-skin-weights-indices-with-blender-gltf-exporter/4474
  - More than 4 influences gets truncated; normalise weights and limit before export.
- **How to find bones in a .GLB in three.js** (three.js forum) —
  https://discourse.threejs.org/t/how-to-find-bones-armature-or-skeleton-in-glb-in-three-js-code/78389
  - Bones are `Bone` objects in the scene graph; the `Skeleton` lives on `SkinnedMesh.skeleton`. Find bones by name.
- **Fixing a glTF avatar model after export from Blender** (three.js forum) —
  https://discourse.threejs.org/t/fixing-a-gltf-avatar-model-after-export-from-blender/65604
  - Apply object transforms (scale/rotation) before binding, or the bind pose is off in three.js.
- **SkeletonUtils** (three.js docs) — https://threejs.org/docs/pages/module-SkeletonUtils
  - `SkeletonUtils.clone(gltf.scene)` per character; plain `clone()` shares bones between copies.
- **Cloning a skinned mesh** (three.js forum) — https://discourse.threejs.org/t/cloning-a-skinned-mesh/4775
  - Clones share geometry and materials; give each character its own materials if it is tinted.

### Animation

- **Creating a dynamic run/walk animation** (three.js forum) — https://discourse.threejs.org/t/creating-a-dynamic-run-walk-animation/442
  - Procedural gait: thigh swing = sin(phase), knee bend only on the back-swing, arms in counter-phase.
- **walkToy** (GitHub) — https://github.com/andreaint/walkToy
  - Small procedural three.js walk ported from a game puppet: phase-driven limbs plus a body bob at twice the step frequency.
- **Weird Walk** (Dustin Pfister) — https://dustinpfister.github.io/2022/04/18/threejs-examples-weird-walk-one
  - Walk cycle as a pure function of a 0–1 alpha, so any state can be sampled and blended.
- **Exploring animation and interaction techniques with WebGL** (Smashing Magazine) —
  https://www.smashingmagazine.com/2017/09/animation-interaction-techniques-webgl/
  - Easing toward target poses each frame gives smooth transitions without a blend tree.
- **12 steps to a great walk cycle** (Pluralsight) — https://www.pluralsight.com/blog/tutorials/12-steps-walk-cycle-animation
  - Contact, down, passing, up poses; the body is lowest just after contact; a looped cycle.
- **threejs-animation skill** (skills.sh / CloudAI-X) — https://skills.sh/calesthio/openmontage/threejs-animation
  - Sine-driven idle bob from a clock; `AnimationMixer` crossfades if keyframed clips are added later.

### Driving Blender headlessly

- **Command line arguments** (Blender manual) — https://docs.blender.org/manual/en/4.5/advanced/command_line/arguments.html
  - `-b` runs without UI, `-P/--python` runs a script, `--` ends Blender's options and passes the rest to `sys.argv`.
  - Arguments run in order; `--factory-startup` ignores user prefs and add-ons for reproducible builds.

### Existing agent skills and MCP servers for Blender / 3D

- **blender-mcp** (ahujasid, GitHub) — https://github.com/ahujasid/blender-mcp
  - Blender add-on opens a socket; a Python MCP server sends it commands (`uvx mcp-for-blender`, older `uvx blender-mcp`).
  - Needs a running Blender UI; one server instance at a time. Not needed for our headless build.
- **skills.sh Blender skills** — https://skills.sh/terminalskills/skills/blender-scripting ,
  https://skills.sh/phuetz/code-buddy/blender , https://www.skills.sh/randroids-dojo/skills/blender-production
  - bpy automation and headless batch runs; probe a scene inside Blender because plain Python lacks `bpy`.
  - Treat Blender work as a build–check loop (render or inspect, then adjust), not a one-shot script.
- **Top Claude skills for 3D modeling, game dev and shaders** (Snyk) —
  https://snyk.io/articles/top-claude-skills-3d-modeling-game-dev-shader-programming
  - Skills are a folder with `SKILL.md` (front-matter `name`, `description`) plus optional scripts; review before installing.
- **Installed plugins in this setup:** `blender-web-pipeline` (glTF export and optimisation for the web) and
  `threejs-webgl` (three.js scenes, materials, loaders). Use them for general glTF/three.js questions; the
  chibi skill covers what is specific to our kit.

## Not used, and why

- Paid add-ons (Anime Hair Maker, Anime Hair HM Toolkit, WeightMend): not CC0, and our build must run from
  a script with no extra installs.
- Keyframed animation clips baked in Blender: procedural loops in the app are smaller, tunable per
  character, and need no `AnimationMixer`. Revisit if a motion needs hand-authored timing.
- Post-process outlines (Sobel on depth/normals): extra render pass on every frame; the inverted hull is
  cheaper for a handful of characters.
