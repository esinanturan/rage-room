# Rage Room

[![Play Rage Room. Glass letters divide a spray-painted living room on the left from flying bricks and debris on the right.](public/share.jpg)](https://esinanturan.github.io/rage-room/app/)

**[Play Rage Room](https://esinanturan.github.io/rage-room/app/)** · [Free4Talk](#free4talk-multiplayer) · [Controls](#controls) · [Run locally](#run-locally) · [Credits](public/assets/licenses.txt)

Pick up the spray can to switch from drill to West Coast hip-hop. Spray a line across the desk and the mug. Hit the mug with the axe and watch the paint go with the pieces. Undo the hit, switch to the chainsaw and cut through the desk instead.

Rage Room is a first-person physics sandbox in a furnished apartment. It runs in your browser with Three.js and Rapier. No account, installation or API key required. Use a recent browser with WebGL 2 and WebAssembly. The menu plays a 3.6 MB tour of the painted apartment. With reduced motion enabled, it loads a still image instead. If the browser blocks the intro, click the speaker to enable sound. The Free4Talk build downloads about 76 MB of apartment meshes and textures on Auto with more than 4 GB of reported memory, plus the engine, layout and audio. Radio tracks load on demand.

## Controls

| Action | Keyboard and mouse |
| --- | --- |
| Move | W A S D. Hold Shift to run. |
| Jump | Space. Run toward the bed and jump onto the mattress. |
| Look | Mouse or arrow keys. Click to capture the mouse. |
| Choose a tool | Hold Q, move the mouse toward a tool, then release Q. Or press 1–6. |
| Use a tool | Click or press Enter. Hold for the chainsaw, drill or spray can. |
| Toggle fullscreen | Press F while playing or use the pause menu, where supported. |
| Choose a color and cap | Equip the can with 6. Hold E, move a little for a cap or farther for a color, then release E. Left/right change color and up/down change cap. |
| Open or close the front door | With any other tool, press E. |
| Pull fabric | With any other tool, hold E, move, then release. |
| Next track | Press R to skip to the next song on the current station. |
| Pause, undo or restart | Press Esc to open the menu. You can undo up to 16 actions. |
| Toggle the FPS counter | Press P or use **FPS counter** in the pause menu. |

Both wheels keep the mouse captured. Release the key without moving to keep your selection. Press Esc to cancel and pause.

Paint stays on the surface for the whole session, even after it falls out of the 16-action undo history. Breaking a painted object carries the paint onto its pieces. Restarting the room or leaving the game clears it.

Keep the chainsaw or drill on a surface to work through it. The spray can only paints. Pick one of 20 fal colors on the outer ring. The inner ring goes from Needle for fine lines to Fat Boy for broad strokes. Hold still to make the paint drip. The hand shakes the can between long passes. Spray again to interrupt. A continuous pass takes one undo step, even across several objects.

On a touchscreen, drag the left stick to move and swipe the room to look around. Tap the tool icon to switch. Tap the swatch to choose paint and a cap, then tap Done. Aim with the dot, then tap to hit or hold and drag to paint.

The drill and West Coast stations each play three tracks. Put the spray can away to resume your drill track where you left off. Use **Game volume** in the lobby or press **Esc** during play to adjust **Music** and **Sound effects** separately. The sound switch mutes both without changing either level. Free4Talk starts at 20% music and 35% effects so voices stay clear. The controls affect only your game. Your browser remembers separate settings for Free4Talk and standalone play when storage is available.

## Graphics quality

Choose a preset beside the sound button before playing, or press **Esc** and change **Graphics** during a round. Each player chooses independently. The browser remembers the selection when local storage is available.

**Auto** is the default unless you saved a manual preset. It targets 60 FPS, starts at Medium and steps down after sustained frame drops. During multiplayer destruction, a visible client can step down after half a second of severe slowdown. After a burst, two smooth seconds of active rendering per step can bring it back toward Medium, even in the second window. Other upgrades wait for about eight seconds of smooth, focused play, with a longer delay after a failed upgrade. Hidden tabs, minimized Free4Talk sessions and idle frames do not drive adjustments. A slow device or a browser frame cap may still limit the frame rate.

During multiplayer destruction, high-refresh displays can skip duplicate room draws between 60 Hz physics steps. On Medium and below, moving sun shadows can trail debris and fabric by one rendered frame. The shadow map keeps its full resolution and explicit updates such as a broken surface take priority.

The FPS counter starts enabled. It shows the actual render rate and the current preset, including changes made by Auto. The **Idle** label means the room is reusing its last image and drawing the hand at about 30 FPS. Move, turn or use a tool to measure active gameplay.

| Preset | Game resolution | Sun shadow map | Room anti-aliasing | Screen-space lighting |
| --- | --- | --- | --- | --- |
| XLow | 768 × 480 | 1024 × 512 | Off | Off |
| Low | 1024 × 640 | 2048 × 1024 | Off | On |
| Medium | 1280 × 800 | 2048 × 1024 | Up to 4× | On |
| High | 1600 × 1000 | 4096 × 2048 | Up to 4× | On |
| Ultra High | 2048 × 1280 | 4096 × 2048 | Up to 4× | On |

Medium and High switch from multisampling to a lighter edge filter while debris is moving after an impact. This keeps the preset resolution and lighting, though some edges can look sharper or more jagged. Ultra High keeps multisampling throughout. XLow skips screen-space contact shading, reflections, glow and motion blur. The mirror, collision geometry, physics and multiplayer interactions stay active in every mode.

On Free4Talk Pages the game chooses surface textures when you press **Play**. XLow and Low use maps up to 512 pixels wide or tall, Medium uses up to 768, and High and Ultra High keep the originals. Auto uses 512 when the browser reports 4 GB of memory or less and 768 otherwise. Changing graphics mid-round adjusts rendering immediately. Exit and press Play again to change texture detail.

The Pages build compresses geometry losslessly. It stores intact surfaces as differences between neighbouring 32-bit values and uses short references for repeated values in bricks and shards. Each fracture block stays independently readable. WebP files are grouped into packs of up to 2 MB by graphics tier. Auto on most devices and Medium load 34 packs (76.1 MB), XLow and Low load 24 (59.4 MB), and High and Ultra High load 46 (91.5 MB). These figures exclude the layout, engine, menu and audio.

The game saves the apartment layout, compressed meshes and selected textures in browser Cache Storage when available. On repeat visits it checks each file's versioned URL, reuses unchanged files and downloads missing ones. Pause to see the Play-to-ready time and how many files came from this cache. Clearing site data, switching browsers or closing a private session can mean a fresh download. Storage restrictions never prevent play.

WebGL programs belong to a graphics context. On return visits the game uses the saved layout to start compiling shaders in the lobby and reuses the same context when you press Play. On first visits it starts compilation during the download. The browser and graphics driver control any reuse of compiled binaries between page loads. The game still sets up physics, uploads textures and renders the first frame on each launch.

Rapier runs two 120 Hz steps per simulation tick on every preset. With 64 or more awake chips, continuous collision detection stops fast bodies at their first impact in each step. A rebound can continue on the next step. The usual three collision passes return as the pile settles.

## Free4Talk multiplayer

To play on different devices, open your Free4Talk room with `?app-store-dev=true` and choose **App Store → Add New App**. Use **Rage Room** and the endpoint `https://esinanturan.github.io/rage-room/app` without a trailing slash. Only the host needs to add the app.

Opening the game in its own tab starts single-player mode. Inside a Free4Talk room, the owner opens **App Store → Rage Room → Start**, then presses **Play**. Guests click the app icon on the owner's participant tile and press **Play** to join the selected scene. Move away from the shared spawn point to see each other's work suits. Pause to see the app participants, their suit colors and their roles. Free4Talk handles voice.

Switching windows or tabs in Free4Talk releases held controls and keeps the game running. Click the game to refocus. If the iframe blocks mouse lock, move the mouse to aim or rest it near an edge to keep turning. For a long turn, hold **C** and move the mouse a little away from the centre in the desired direction. The camera keeps turning even if the cursor crosses the frame. Release **C** to stop. The game hides the system cursor on the active canvas. The centre dot remains your aim point. Use Esc or the pause button to pause your own view and audio while the app continues to receive events.

Each suit carries its player's selected tool, including the chosen paint colour on the spray can. Watch the visor, shoulders and hands to see where a player is looking and swinging. A suit-coloured dot previews the surface under their reticle within reach, updated up to ten times a second. A brief gold flash marks the contact confirmed by the owner. The game allows hits up to 2.2 metres away, so the flash can be beyond the tip of the tool.

The owner can restart the apartment for everyone. Undo is disabled during shared play. The owner leaving ends the round. Guests wait for the owner to return and start again.

When joining a damaged apartment, the game requests a compressed snapshot while the assets load. **Restoring room snapshot** rebuilds the current fragments, poses and surface marks. Pause after joining to see the time to play, actions covered and loose body count. If the snapshot is unavailable, **Restoring shared room** uses the contact log. New actions stay in order while the guest catches up.

### Poligon

In the lobby, select **Poligon · Shooting range** and press **Play**. In Free4Talk the owner selects the scene. To switch scenes, everyone should exit to the lobby first.

Aim with the mouse or arrow keys, hold Shift or the right mouse button to zoom, click or press Enter to shoot, and press R to reload. On touchscreens drag to aim and use the on-screen buttons. Five paper targets score up to ten points per shot. Pause to compare scores. The owner can reset scores and replace the targets. The range generates its own textures and geometry locally.

Choose a drill from the in-game buttons, press **1–7**, or press **Esc** for clickable controls while the mouse is captured. Changing drills resets all scores. Consecutive scoring shots earn **2×** at 3 hits, **3×** at 6 and **4×** at 9. A miss breaks the streak. In Clays, Precision and Knockout, skipping a target also breaks it.

| Key | Drill | Rules |
| --- | --- | --- |
| 1 | Practice | Five fixed targets at 5, 7 and 10 metres. |
| 2 | Moving | Track five targets sliding across their lanes. |
| 3 | Pop-up | Follow the lane indicator. A fresh target appears every 2.5 seconds. |
| 4 | Time trial | After a three-second countdown, score for 30 seconds. A fresh target appears every two seconds. Press 4 again after the results to replay. |
| 5 | Clays | Ten discs fly across the range. The first person to break each disc earns 10 base points. |
| 6 | Precision | Take one shot per target within four seconds. The green zone shrinks every two targets, from ring 6 to a bullseye. |
| 7 | Knockout | Everyone in Poligon at the start gets three lives and one shot per six-second round. Everyone tied for last loses a life unless all remaining players tie. Timeouts count as zero. Combos affect points only. Last player standing wins. |

Wait for everyone to press **Play** before starting Knockout. The owner can check the ready count in the pause menu. During the match, press **Esc** to see player numbers, names and remaining lives. Eliminated players and late arrivals watch until the owner starts a rematch. Guests who leave forfeit their lives. The owner must keep Poligon open to host the match, even after elimination.

In Free4Talk the room owner starts drills for everyone. The shared clock keeps running while a player is paused. Solo play freezes the clock in the pause menu.

### Developer preview

On a Mac with a mounted 12 GiB RAM disk at `/Volumes/RAMDisk`, Node 24, npm and Python 3.11+, run the following from the project directory.

```sh
python3 -B scripts/free4talk.py
```

The helper reuses installed dependencies and content when present. On a clean checkout it downloads the locked dependencies and the verified apartment pack to RAM. Stop it with Ctrl+C to clean up. On other systems use the normal setup below, then `npm run build` and `npm run preview -- --port 4173 --strictPort`.

1. Add `?app-store-dev=true` to the room URL following the [Developer Mode guide](https://github.com/daoquangphuong/app-store/blob/main/ReadMe.md).
2. In **App Store → Add New App**, enter **Rage Room** and use `http://localhost:4173` as the endpoint. Omit the trailing slash and filename. If the entry already exists, press **Start**.
3. For different devices use the same hosted build or run an identical local preview on each device. Localhost refers to each player's own machine.
4. Test a late join after a strike, spray on the same object from the guest, then try an owner restart. Check that minimizing silences the menu and game and that restoring respects the sound switch.

### How synchronization works

| Area | Behavior |
| --- | --- |
| [Iframe](src/game/free4talk.js) | Verifies the parent window and origin, handles the [Free4Talk handshake](https://github.com/daoquangphuong/app-store/blob/main/Integration-Protocol.md), and uses current room membership to route messages. Temporary IDs stay in memory. The pause menu displays names through Free4Talk's sandboxed profile frames. |
| [Room state](src/game/shared-room.js) | The owner sequences accepted contacts over TCP. A joining guest requests a bounded, compressed snapshot. It includes cut geometry recipes, current body transforms and velocities, loaded surfaces and motor pressure. The guest installs the state in slices, then processes contacts after the snapshot sequence. Older clients and recovery use pages of 12 actions. Live events stay in order and sequence gaps trigger catch-up. Restart clears queued actions. Each round allows 2,400 accepted actions, including individual motor and paint samples. |
| [Contact resolution](src/game/shared-contacts.js) | The owner raycasts from the acting player's camera with the normal 2.2 m reach. Each browser rebuilds the hit from the apartment part, optional shard, surface coordinates and normals. The action sequence seeds damage. Saw pressure and paint continuity are tracked per player and gesture. |
| [Rendering](src/game/crew.js) | Player poses travel over UDP at up to 10 Hz, dropping to a 1 Hz heartbeat at rest. Interpolated player models stay outside collision and picking. [Held tools](src/render/crew-gear.js) reuse the first-person geometry and materials. The visors and equipment share a single batch on browsers supporting WebGL multi-draw. |
| [Simulation](src/game/play.js) | Clients run their own fixed-step Rapier and cloth simulations. They share tool hits, spray and front-door targets. Debris, collision-triggered breaks, blocked doors, cloth pulling and the exact placement of moving fragments can differ. Late joins restore rigid pieces directly. Short-lived effects and cloth dynamics remain local. |

The game assumes cooperative participants. Camera poses are client supplied. There is no separate game server, account system, host migration or persistent room history. See the [platform privacy and traffic requirements](https://github.com/daoquangphuong/app-store/blob/main/Before-You-Start.md).

### Publishing a fork

Verify the media and branding permissions in the credits before publishing. The source license alone does not cover the apartment, music, art or fal mark. Use a dedicated public fork with GitHub Pages set to **GitHub Actions**. Run the manual [Free4Talk Pages workflow](.github/workflows/free4talk.yml) on its default branch to deploy the built game to `https://<username>.github.io/<repository>/app/`. The workflow replaces that repository's Pages site. The upstream release workflow is unchanged.

Check that `app/index.html` and the 48 × 48 `app/icon.png` are accessible. Test this hosted endpoint with two participants before requesting review. Follow the [publishing guide](https://github.com/daoquangphuong/app-store/blob/main/Publish.md) and send the completed draft to **free4talk.help@gmail.com** with the subject **Request to Publish an External App on Free4Talk**.

```text
App Name: Rage Room
App Description: Smash furniture, spray paint and explore an apartment together in your Free4Talk room.
GitHub Username: <username>
GitHub Repository: <repository>
App Path: app
Contact Email: <contact email>
```

## Run locally

Use Node.js 24, npm and Python 3.11 or newer. The first setup downloads the [apartment pack](https://github.com/LinusKon/rage-room/releases/tag/apartment-v6) from GitHub Releases and verifies its SHA-256 before installing it in `content/`.

```sh
git clone https://github.com/esinanturan/rage-room.git
cd rage-room
npm ci
npm run assets
npm run dev
```

Open the local URL printed by Vite. If you already downloaded the pack, use `npm run assets -- /path/to/apartment-v6.zip` instead of `npm run assets`. When upgrading from an older pack, move the entire `content/` folder aside first. Mixing packs can include obsolete assets in a build.

To include the smaller texture sets locally, install Pillow in your Python environment and run `python3 scripts/textures.py` after installing the assets and before starting Vite. The Free4Talk Pages workflow generates both sets automatically. Without them, the game uses the original textures.

`npm test` runs the physics, materials and controls tests. Both `npm run dev` and `npm run build` prepare the geometry in `packed/` from the installed pack. The browser downloads the whole room up front but unpacks hidden bricks and fragments only when needed. `npm run build` creates a static site in `dist/`. Serve it with `npm run preview` rather than opening the HTML as a file.

## How it works

- **[Game loop](src/game/play.js)** — A swing makes contact partway through its animation. Rigid bodies and fabric advance in fixed steps of 1/60 second. A held tool makes one undo entry for the entire pass.
- **[Physics](src/physics/structure.js)** — Joints connect furniture parts. A loose board can take its load with it. The impact point determines which pieces of a pane fall and which stay in the frame.
- **[Materials](src/materials/)** — Spray marks live on surfaces. The material shaders combine paint with wood grain, glaze, wear and exposed cuts.
- **[Textiles](src/textiles/)** — The fabric solver follows moving supports. Its small WebAssembly kernel ships with [the C source](src/textiles/cloth.c). To rebuild the kernel, run `npm run cloth` with Zig 0.15.2 on your path.
- **[Devices](src/devices/)** — A broken display exposes the layers behind the glass. A second hit can damage a different component.
- **[Rendering](src/render/)** — Daylight, contact shadows, reflections and the first-person hands share the game camera.

## License and credits

The original game source code is available under the [MIT License](LICENSE). The apartment pack, music, artwork and the fal mark are not covered by that grant. The pack includes its own credits and is provided for use with Rage Room.

[Three.js](https://threejs.org/) is MIT-licensed. [Rapier](https://rapier.rs/) uses Apache-2.0. The surface shaders adapt [Gökay Aydoğan’s GLSL Studies](https://github.com/gokayfem/glsl-studies) and David Hoskins’ *Hash without Sine*. The menu theme and both radio stations use music made with Suno v6. See the [sound credits and third-party licenses](public/assets/licenses.txt) for the individual recordings and license texts.
