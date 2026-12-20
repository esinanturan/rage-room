"""Build smaller WebPs before Vite fingerprints the apartment assets."""
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parents[1]


def prepare_textures(source, dest):
    # Only ordinary surface maps. Procedural lookups and packed workwear
    # keep their original texel coordinates and channel data.
    for path in sorted(source.glob('T*.webp')):
        with Image.open(path) as image:
            for size in (512, 768):
                if max(image.size) <= size:
                    continue
                target = dest / str(size) / path.name
                target.parent.mkdir(exist_ok=True, parents=True)
                small = image.copy()
                small.thumbnail((size, size), Image.Resampling.LANCZOS)
                # Relief RGB channels are vector components. Lossy WebP
                # subsamples chroma and changes the direction of the normals.
                if path.name.startswith('TRelief'):
                    small.save(target, lossless=True, method=3)
                else:
                    small.save(target, quality=88, method=4)


if __name__ == '__main__':
    prepare_textures(ROOT / 'content/apartment', ROOT / 'packed')
