"""Validate the static site and play the apartment under its GitHub Pages path."""
import argparse
import gzip
import hashlib
import json
import math
import os
import re
import shutil
import sys
import tempfile
import threading
import zlib
from datetime import datetime, timedelta, timezone
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit


SLUG = 'rage-room'
SITE = f'https://linuskon.github.io/{SLUG}/'
TITLE = 'Rage Room'
MAX_BYTES = 1_000_000_000


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def validate(site):
    require(site.is_dir() and not site.is_symlink(), 'Run npm run build first')
    sizes = {}
    for path in site.rglob('*'):
        require(not path.is_symlink(), 'No links allowed in the site')
        if path.is_dir():
            require(path == site / 'assets', 'Unexpected directory in build')
            continue
        require(path.is_file() and path.stat().st_size, 'Expected a nonempty regular file')
        sizes[path.relative_to(site).as_posix()] = path.stat().st_size
    total = sum(sizes.values())
    require(total < MAX_BYTES, 'Site exceeds the 1 GB budget')
    required = {'index.html', 'share.jpg', 'assets/licenses.txt', 'icon.png'}
    with (site / 'icon.png').open('rb') as icon:
        require(icon.read(24) == bytes.fromhex('89504e470d0a1a0a0000000d494844520000003000000030'),
                'Free4Talk requires a 48 x 48 PNG at icon.png')
    icons = [name for name in sizes if re.fullmatch(r'assets/icon-[\w-]{8}\.png', name, re.ASCII)]
    require(len(icons) == 1, 'Missing or ambiguous favicon')
    required.update(icons)
    manifests = [name for name in sizes if re.fullmatch(r'assets/flat-[\w-]{8}\.json', name, re.ASCII)]
    require(len(manifests) == 1, 'Missing or ambiguous apartment manifest')
    required.update(manifests)
    chunks = {}
    manifest = json.loads((site / manifests[0]).read_bytes())
    require(manifest.get('compression') == 'gzip', 'Unexpected mesh encoding')
    for piece in manifest['pieces']:
        filename = piece['file']
        require(re.fullmatch(r'(?:cold-)?flat\d+\.bin', filename, re.ASCII), 'Unexpected apartment chunk')
        cold = filename.startswith('cold-')
        require(cold == (piece['shard'] or piece['role'] == 'brick'), 'Wrong mesh stream')
        length, blocks = chunks.get(filename, (0, []))
        size = piece['vertices'] * 32 + piece['indices'] * 4
        if cold:
            # One independent deflate stream per brick or consecutive run of fragments.
            if 'block' in piece:
                offset, count, encoded = piece['block']
                require(count > 0 and offset == (sum(blocks[-1][:2]) if blocks else 0), 'Invalid block offset')
                blocks.append([offset, count, 0, encoded])
            require(blocks and ('block' in piece or piece['shard']), 'Missing compressed block')
            blocks[-1][2] += size
        else:
            require(piece.get('planes') and piece['offset'] == length, 'Unexpected mesh layout')
        chunks[filename] = length + size, blocks
    require(chunks, 'Empty apartment')
    for filename, (length, blocks) in chunks.items():
        stem = Path(filename).stem
        matches = [name for name in sizes if re.fullmatch(rf'assets/{stem}-[\w-]{{8}}\.bin', name, re.ASCII)]
        require(len(matches) == 1 and 0 < length <= 22_000_000, f'Invalid apartment chunk: {filename}')
        if blocks:
            with (site / matches[0]).open('rb') as mesh:
                for offset, count, raw, expected in blocks:
                    # Each input word uses one tag plus zero or four literal bytes.
                    tags = raw // 4
                    require(tags <= expected <= tags + raw and (expected - tags) % 4 == 0,
                            'Invalid fracture stream length')
                    stream = zlib.decompressobj()
                    data = stream.decompress(mesh.read(count), expected + 1)
                    require(stream.eof and not stream.unused_data and len(data) == expected and
                            data[:tags].count(0) * 4 == expected - tags and
                            mesh.tell() == offset + count, f'Invalid block in {filename} at {offset}')
                require(not mesh.read(1), f'Trailing data in {filename}')
        else:
            with gzip.open(site / matches[0], 'rb') as mesh:
                require(len(mesh.read(length + 1)) == length, f'Invalid apartment chunk length: {filename}')
        required.update(matches)
    textures = {}
    for key, (filename, start, end) in manifest['texturePacks'].items():
        require(re.fullmatch(r'(?:512/|768/)?[\w-]+\.webp', key, re.ASCII), 'Invalid texture name')
        require(re.fullmatch(r'tex-[\w-]+\.bin', filename, re.ASCII), 'Invalid texture pack')
        textures.setdefault(filename, []).append((start, end))
    require(textures, 'Missing textures')
    for filename, slices in textures.items():
        stem = Path(filename).stem
        matches = [name for name in sizes if re.fullmatch(rf'assets/{stem}-[\w-]{{8}}\.bin', name, re.ASCII)]
        require(len(matches) == 1 and sizes[matches[0]] == manifest['assetBytes'][filename],
                f'Invalid texture pack size: {filename}')
        data = (site / matches[0]).read_bytes()
        offset = 0
        for start, end in sorted(slices):
            require(start == offset and end <= len(data) and data[start:start + 4] == b'RIFF' and
                    data[start + 8:start + 12] == b'WEBP' and
                    int.from_bytes(data[start + 4:start + 8], 'little') + 8 == end - start,
                    f'Invalid WebP in {filename}')
            offset = end
        require(offset == len(data), f'Trailing bytes in {filename}')
        required.update(matches)
    movies = [p for p in sizes if p.endswith('.webm')]
    require(len(movies) == 1 and re.fullmatch(r'assets/flight-[\w-]{8}\.webm', movies[0], re.ASCII) and
            sizes[movies[0]] < 4_000_000, 'Expected a single menu loop under 4 MB')
    require(required <= sizes.keys(), f'Missing files: {sorted(required - sizes.keys())}')
    for name in sizes.keys() - required:
        require(re.fullmatch(r'assets/[\w-]+-[\w-]{8}\.(?:js|css|webp|wav|mp3|webm)', name, re.ASCII),
                'Unexpected file outside the public build allowlist')
    # Also catch lazy audio, scenery and chunk references that one playthrough cannot exercise.
    for name in sizes:
        if name.endswith(('.js', '.css', '.html')):
            text = (site / name).read_text(encoding='utf-8')
            require('sourceMappingURL=' not in text, 'Unexpected source map')
            for asset in re.findall(r'''["'](?:\./)?(?:assets/)?([\w-]+-[\w-]{8}\.(?:js|css|webp|wav|mp3|webm|jpg|png|bin|json))["']''', text, re.ASCII):
                require('assets/' + asset in sizes, f'Missing linked asset: {asset}')
    require(sizes['share.jpg'] < 5_000_000, 'X preview exceeds 5 MB')
    print(f'{len(sizes)} files · {total:,} bytes · {TITLE}')
    return sum(1 for p in manifest['pieces'] if not p['shard'] and p['profile'] not in ('instrument', 'exterior'))


def keep_cached_assets(site, previous):
    # A tab can stay in the menu across a deploy and only then request its
    # session, meshes and audio. Never replace the new entry point or a live URL.
    # Pin the v0.5.3 asset tree alongside its source revision in pages.yml.
    digest = hashlib.sha256()
    missing = []
    for source in sorted((previous / 'assets').iterdir()):
        require(source.is_file() and not source.is_symlink(), 'Invalid previous asset')
        with source.open('rb') as f:
            data = hashlib.file_digest(f, 'sha256').digest()
        digest.update(source.name.encode() + b'\0' + data)
        dest = site / 'assets' / source.name
        if not dest.exists():
            missing.append((source, dest))
            continue
        with dest.open('rb') as f:
            require(hashlib.file_digest(f, 'sha256').digest() == data, f'Asset URL reused: {source.name}')
    require(digest.hexdigest() == 'cb91b92983677d3ab9953598f2f143a771d495e2ae1f910711b0ec400657e2cb',
            'The previous build does not match the published assets')
    for source, dest in missing:
        shutil.copyfile(source, dest)
    require(sum(p.stat().st_size for p in site.rglob('*') if p.is_file()) < MAX_BYTES, 'Site exceeds the 1 GB budget')
    print(f'Preserved {len(missing)} asset URLs for previously loaded menus', flush=True)


class PreviewServer(ThreadingHTTPServer):
    # Chromium opens parallel connections for the room textures and the whole Foley bank.
    request_queue_size = 64


class Handler(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


def check_title(page):
    require(page.title() == TITLE and page.locator('#room-name').inner_text().strip() == TITLE, 'Wrong game title')
    require(page.locator('#quick-play').is_visible(), 'Play button missing')
    require(page.locator('video').count() == 1 and page.evaluate("""() => {
        const clip = document.querySelector('#stage[aria-hidden=true] video');
        return clip && clip.loop && clip.muted && clip.playsInline && !clip.controls;
    }"""), 'Expected only a muted, inline menu background')
    # Don't navigate away or remove the video while Chromium is still fetching it.
    page.wait_for_function("""() => {
        const clip = document.querySelector('#stage video');
        return !clip.hidden && !clip.paused && clip.currentTime > 0 && clip.buffered.length &&
               clip.buffered.end(clip.buffered.length - 1) >= clip.duration - 0.1;
    }""")
    # A failed texture upload leaves a solid glass panel instead of the letters.
    title = page.locator('.title-block.optical canvas')
    title.wait_for()
    require(title.evaluate("""canvas => {
        const gl = canvas.getContext('webgl2');
        return gl && gl.getError() === gl.NO_ERROR;
    }"""), 'Glass title failed to render')
    require(not page.locator('#all-rooms, #rooms, #open-room, #room-file, #current-room, '
                             '#prev-room, #next-room, [data-world], input[type=file]').count(),
            'Unexpected level selection or import')


def check_wheel_walk(page):
    # Change direction before releasing Q. Opposed keys must cancel until
    # the old key comes up, then only the newly held direction should move.
    keys = page.keyboard
    for old, new in [('s', 'w'), ('w', 's'), ('a', 'd'), ('d', 'a')]:
        start = page.evaluate('__rage().feet')
        keys.down(old)
        keys.down('q')
        keys.down(new)
        page.clock.fast_forward(50)
        require(page.evaluate('__rage().wheel') and page.evaluate('__rage().feet') == start,
                'Moved inside the tool wheel')
        keys.up('q')
        page.clock.fast_forward(50)
        require(page.evaluate('__rage().feet') == start, f'{old} overrode {new} after Q')
        keys.up(old)
        page.clock.fast_forward(50)
        keys.up(new)
        end, look = page.evaluate('[__rage().feet, __rage().look]')
        dx, dz = end[0] - start[0], end[2] - start[2]
        forward, right = dx * look[0] + dz * look[2], dz * look[0] - dx * look[2]
        along, across = (forward, right) if new in 'ws' else (right, forward)
        require((along if new in 'wd' else -along) > .01 and abs(across) < 1e-6,
                f'Wrong direction for {new} after Q')
        page.clock.fast_forward(50)
        require(page.evaluate('__rage().feet') == end, f'{new} stuck after release')


def exercise_room(page, packed_parts, screenshot=None):
    state = page.evaluate('window.__rage()')
    require(state['state'] == 'running' and state['mode'] == 'walk' and state['packedParts'] == packed_parts
            and state['parts'] >= packed_parts,
            'The full apartment did not start')
    require(not page.evaluate('!!document.fullscreenElement'), 'Starting the game forced fullscreen')
    require(page.title() == TITLE and page.locator('#world-name').text_content() == TITLE, 'Wrong room title')
    if screenshot:
        page.screenshot(path=screenshot / 'apartment.jpg')

    # Use the picker only to find the angle of a reachable surface. All interactions are real inputs.
    page.clock.fast_forward(100)
    page.keyboard.press('Space')
    for _ in range(3):
        page.clock.fast_forward(100)
    require(page.evaluate('__rage().feet[1]') > state['feet'][1] + .25, 'Space did not lift the player')
    for _ in range(7):
        page.clock.fast_forward(100)
    landed = page.evaluate('__rage()')
    require(landed['feet'] == state['feet'] and not landed['hits'], 'Jump moved the player or fired a tool')
    check_wheel_walk(page)
    # Under pointer lock the trip from Play to the mouse origin also turns
    # the camera. Establish that origin before measuring any relative angle.
    page.mouse.move(640, 400)
    for _ in range(6):
        page.keyboard.down('w')
        for _ in range(3):
            page.clock.fast_forward(100)
        page.keyboard.up('w')
        for _ in range(3):
            page.clock.fast_forward(100)
        aim = page.evaluate('''() => {
            const {look, view} = __rage();
            for (const v of [.5,.64,.8,.35,.92,.18]) {
                for (const u of [.5,.35,.65,.2,.8,.08,.92]) {
                    const hit = __rage(u, v);
                    if (!hit?.point) continue;
                    // A single ray grazing a silhouette can miss after converting the
                    // angle to whole mouse pixels. Aim inside a reachable surface.
                    if ([[.004,0],[-.004,0],[0,.006],[0,-.006]].some(
                        ([dx,dy]) => __rage(u+dx,v+dy)?.id !== hit.id)) continue;
                    const {x,y,z} = hit.point;
                    const yaw = Math.atan2(x-view[0], view[2]-z) - Math.atan2(look[0], -look[2]);
                    const pitch = Math.asin(look[1]) - Math.atan2(y-view[1], Math.hypot(x-view[0],z-view[2]));
                    return [Math.atan2(Math.sin(yaw),Math.cos(yaw)), pitch];
                }
            }
        }''')
        if aim:
            break
    require(aim, 'Apartment: no target within reach')
    require(math.dist(state['feet'], page.evaluate('__rage().feet')) > .02, 'Apartment: cannot walk')
    # With pointer lock, moving alone aims and a click is already a strike.
    drag = not page.evaluate('!!document.pointerLockElement') and math.hypot(*aim) > .015
    if drag:
        page.mouse.down()
    page.mouse.move(640 + round(aim[0] / .003), 400 + round(aim[1] / .003),
                    steps=max(1, math.ceil(math.hypot(*aim) / .6)))
    if drag:
        page.mouse.up()
    page.keyboard.press('Enter')
    for _ in range(7):
        page.clock.fast_forward(100)
    after = page.evaluate('__rage()')
    require(len(after['hits']) == 1 and after['hits'][0]['effect'], 'Apartment: missed interaction')
    page.keyboard.press('Escape')
    page.locator('#pause-menu[open]').wait_for()
    page.locator('#undo').click()
    restored = page.evaluate('__rage()')
    require(not restored['hits'] and restored['loose'] == state['loose'] and page.locator('#undo').is_disabled(),
            'Apartment: undo did not restore initial damage')
    page.locator('#resume').click()
    page.locator('#game[data-state="running"]').wait_for()
    require(not page.evaluate('!!document.fullscreenElement'), 'Resuming the game forced fullscreen')
    print(f'{TITLE}: {state["parts"]} parts, windowed start, jump, walk, hit, undo, windowed resume OK', flush=True)
    return state['parts']


def check_spray(page):
    # The previous undo leaves the crosshair on a reachable, intact surface.
    before = page.evaluate('__rage()')
    # A quick tap with no direction must not change the tool. The arrow alternatives
    # use the same hold/release contract when the runner cannot capture the mouse.
    page.keyboard.press('q')
    require(page.evaluate('!__rage().wheel && __rage().tool === "axe"'), 'Neutral Q changed the tool')
    page.keyboard.down('q')
    page.keyboard.press('ArrowLeft')
    require(page.evaluate('__rage().wheel && __rage().tool === "axe"'), 'Q applied a preview early')
    page.keyboard.up('q')
    require(page.evaluate('!__rage().wheel && __rage().tool === "spray"'), 'Releasing Q did not equip the can')
    color = page.evaluate('__rage().spray.color')
    page.keyboard.down('e')
    page.keyboard.press('ArrowRight')
    require(page.evaluate('__rage().wheel && __rage().spray.color') == color, 'E applied a preview early')
    page.keyboard.up('e')
    require(page.evaluate('!__rage().wheel && __rage().spray.color') == (color + 1) % 20,
            'Releasing E did not change paint')
    page.keyboard.down('Enter')
    for _ in range(30):
        page.clock.fast_forward(100)
    page.keyboard.up('Enter')
    painted = page.evaluate('__rage()')
    hits = painted['hits']
    require(len(hits) == 1 and hits[0]['tool'] == 'spray' and hits[0].get('samples', 0) > 1
            and not hits[0]['broken'] and painted['loose'] == before['loose']
            and painted['undo'] == before['undo'] + 1 and not painted['held'],
            'Holding the spray can must paint without damaging the surface')


def switch_radio(page, key, genre):
    # The page has already reached networkidle. Waiting for that load state
    # again can exit before the new stream starts and abort it on navigation.
    with page.expect_request_finished(
        lambda req: req.resource_type == 'media' and urlsplit(req.url).path.endswith('.mp3')
    ) as transfer:
        page.keyboard.press(key)
    song = page.evaluate('__rage().radio')
    require(song['genre'] == genre and Path(urlsplit(transfer.value.url).path).name.startswith(song['track'] + '-'),
            f'Unexpected radio stream after {key}')
    page.wait_for_function('track => __rage().radio.track === track && __rage().radio.playing',
                           arg=song['track'], polling=50)
    return song


def check_stalled_start(browser, url):
    """A pending room request must not trap the player behind the loading loop."""
    page = browser.new_page(service_workers='block', reduced_motion='reduce')
    pending = []
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    manifest = url + 'assets/flat-*.json'

    def intercept(route):
        request = route.request
        if request.method != 'GET' or not request.url.startswith(url):
            errors.append('unexpected request')
            route.abort()
        elif re.search(r'/flat-[\w-]{8}\.json$', request.url):
            pending.append(route)  # simulate a connection that never produces headers
        else:
            route.continue_()

    try:
        page.route('**/*', intercept)
        page.clock.install()
        page.goto(url)
        with page.expect_request(manifest):
            page.locator('#quick-play').click()
        require(page.locator('#start .loading-mug').is_visible(), 'Missing loading screen')
        with page.expect_request(manifest):
            page.clock.fast_forward(16_000)
        page.clock.fast_forward(16_000)
        page.locator('#game[data-state="failed"] #pause-menu[open]').wait_for()
        require(len(pending) == 2 and not errors and not page.locator('#resume').is_visible(),
                f'Expected one retry, then a recoverable failure: {errors[:3]}')
        page.locator('#menu').click()
        page.locator('#quick-play').wait_for()
        print('Chromium: stalled request, one retry, exit to menu OK', flush=True)
    finally:
        page.close()


def smoke(root, packed_parts, screenshot):
    from playwright.sync_api import sync_playwright
    with PreviewServer(('127.0.0.1', 0), lambda *args: Handler(*args, directory=root)) as server, sync_playwright() as pw:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        url = f'http://127.0.0.1:{server.server_port}/{SLUG}/'
        software_gl = sys.platform == 'linux' and os.environ.get('LIBGL_ALWAYS_SOFTWARE') == '1'
        if sys.platform == 'darwin':
            browser = pw.chromium.launch(channel='chromium', args=['--use-angle=metal', '--enable-gpu'])
        elif software_gl:
            # Xvfb + Mesa uses llvmpipe rather than the headless shell's
            # SwiftShader. Keep the full game resolution, materials and shadows.
            browser = pw.chromium.launch(headless=False, args=['--enable-gpu', '--use-angle=gl', '--ignore-gpu-blocklist'])
        else:
            browser = pw.chromium.launch(args=['--enable-unsafe-swiftshader'])
        try:
            page = browser.new_page(viewport={'width': 1280, 'height': 800}, service_workers='block', accept_downloads=False)
            errors = []
            def local_only(route):
                if route.request.url.startswith(url) and route.request.method == 'GET':
                    route.continue_()
                else:
                    errors.append('unexpected request')
                    route.abort()
            page.context.route('**/*', local_only)
            page.on('pageerror', lambda err: errors.append(str(err)))
            # Three also reports shader failures without throwing.
            page.on('console', lambda m: errors.append(m.text[:250]) if m.type == 'error' else None)
            page.on('requestfailed', lambda r: errors.append(
                f'{r.resource_type}: {urlsplit(r.url).path!r} ({r.failure!r})'))
            page.on('response', lambda r: errors.append(f'HTTP {r.status}: {urlsplit(r.url).path}')
                    if r.status >= 400 else None)
            page.clock.install()
            page.goto(url + '?qa=1')
            require(not page.locator('input, form').count(), 'Unexpected form in a static game')
            policy = page.locator('meta[http-equiv="Content-Security-Policy"]').get_attribute('content')
            connections = [d.split() for d in policy.split(';') if d.strip().startswith('connect-src')]
            require(connections == [['connect-src', "'self'", 'blob:', 'data:']], 'External connections enabled')
            preview = SITE + 'share.jpg?v=glass'
            expected = {'og:url': SITE, 'og:image': preview, 'twitter:card': 'summary_large_image',
                        'og:image:width': '1920', 'og:image:height': '1080', 'og:image:type': 'image/jpeg',
                        'twitter:image': preview, 'twitter:title': TITLE, 'og:title': TITLE}
            for key, value in expected.items():
                attr = 'property' if key.startswith('og:') else 'name'
                require(page.locator(f'meta[{attr}="{key}"]').get_attribute('content') == value, f'Bad card: {key}')
            require(page.locator('link[rel=canonical]').get_attribute('href') == SITE, 'Wrong canonical URL')
            alt = page.locator('meta[property="og:image:alt"]').get_attribute('content')
            require(alt and page.locator('meta[name="twitter:image:alt"]').get_attribute('content') == alt,
                    'Missing or inconsistent preview description')
            require(page.evaluate('''async () => {
                const card = new Image(), icon = new Image();
                const image = new URL(document.querySelector('meta[property="og:image"]').content);
                card.src = image.pathname + image.search;
                icon.src = document.querySelector('link[rel=icon]').href;
                await Promise.all([card.decode(), icon.decode()]);
                return card.naturalWidth === 1920 && card.naturalHeight === 1080 &&
                    icon.naturalWidth >= 32 && icon.naturalWidth === icon.naturalHeight;
            }'''), 'Invalid preview or favicon dimensions')
            for href in page.locator('a[href]').evaluate_all('links => links.map(a => a.href)'):
                target = urlsplit(href)
                if target.scheme == 'https' and target.hostname != urlsplit(SITE).hostname:
                    continue  # external attribution links are not fetched by CI
                require(href.startswith(url) and page.request.head(href, max_redirects=0).ok, 'Broken local link')
            check_title(page)
            page.locator('#how-to').click()
            require(page.locator('#help[open]').is_visible(), 'Help did not open')
            page.locator('#help .close').click()
            page.evaluate('Promise.all([...document.querySelectorAll("img[src]")].map(i => i.decode()))')
            if screenshot:
                page.screenshot(path=screenshot / 'menu.jpg')
            # A stale hash must not affect the launch.
            page.goto(url + '?qa=1#legacy')
            page.keyboard.press('ArrowRight')
            check_title(page)
            page.locator('#quick-play').click()
            # Keep shader and GPU waits on a running clock until the first render.
            ready = page.locator('#game:is([data-state="running"], [data-state="failed"], [data-state="paused"])')
            ready.wait_for(timeout=300_000 if sys.platform == 'linux' else 60_000)
            require(not errors and page.locator('#game').get_attribute('data-state') == 'running',
                    f'Failed to start: {errors[:5]}')
            now = datetime.fromtimestamp(page.evaluate('Date.now()') / 1000, timezone.utc)
            page.clock.pause_at(now + timedelta(seconds=5))
            if software_gl:
                # The stepped frames can queue behind Mesa's software renderer.
                # Keep real clicks and wait for the compositor's stability check.
                page.set_default_timeout(120_000)
            exercise_room(page, packed_parts, screenshot)
            check_spray(page)
            renderer = page.evaluate('''() => {
                const gl = document.querySelector('figure canvas').getContext('webgl2');
                const info = gl.getExtension('WEBGL_debug_renderer_info');
                return gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER);
            }''')
            require(renderer, 'Lost WebGL context')
            print(f'WebGL: {renderer}', flush=True)
            # A number key switches stations without opening the tool wheel.
            current = page.evaluate('__rage().radio')
            song = switch_radio(page, 'r', 'spray')
            title = page.locator('#radio-title')
            require(song['track'] != current['track'] and title.is_visible() and song['title'] in title.inner_text(),
                    'R did not announce the next spray track')
            switch_radio(page, '1', 'drill')
            require(not title.is_visible(), 'A spray track remained on screen after switching to the axe')
            page.keyboard.press('Escape')
            page.locator('#menu').click()
            page.locator('#quick-play').wait_for()
            check_title(page)
            require(not errors, f'Browser failed: {errors[:5]}')
            print('Chromium: single map, project path, links, social card, old hash and exit OK')
            page.close()
            check_stalled_start(browser, url)
        finally:
            browser.close()
            server.shutdown()


def check(screenshot=None, previous=None):
    site = Path(__file__).resolve().parents[1] / 'dist'
    packed_parts = validate(site)
    if previous is not None:
        keep_cached_assets(site, previous)
    # Expose only dist/ on loopback, at the same subpath as on GitHub Pages.
    with tempfile.TemporaryDirectory() as root:
        (Path(root) / SLUG).symlink_to(site, target_is_directory=True)
        smoke(root, packed_parts, screenshot)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--previous', type=Path, help='Add cached-menu dependencies to a fresh Pages build')
    check(previous=parser.parse_args().previous)
