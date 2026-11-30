#!/usr/bin/env node
/**
 * M15 asset pipeline: raw-assets/ -> public/media/.
 *
 * Sources and licences: docs/ASSETS-TODO.md and ASSETS.md. Everything is
 * CC0 (Poly Haven HDRIs, ambientCG PBR textures, Kenney model kits).
 *
 * Prerequisites:
 *   - raw-assets/ populated per docs/ASSETS-TODO.md (download list).
 *   - toktx (Khronos KTX-Software 4.x) on PATH:
 *     https://github.com/KhronosGroup/KTX-Software/releases
 *     (private tap wrapping the official Khronos pkg; see ASSETS.md).
 *   - devDependencies installed (gltf-transform, meshoptimizer).
 *
 * Usage:
 *   node scripts/process-assets.mjs            # everything
 *   node scripts/process-assets.mjs --no-textures   # skip toktx step
 *
 * The script is idempotent; intermediates live in raw-assets/.cache/
 * (gitignored). It overwrites public/media/ unconditionally.
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import { NodeIO } from '@gltf-transform/core';
import {
  EXTMeshoptCompression,
  KHRMeshQuantization,
  KHRTextureTransform,
} from '@gltf-transform/extensions';
import { dedup, meshopt, prune } from '@gltf-transform/functions';
import { MeshoptEncoder } from 'meshoptimizer';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RAW = path.join(ROOT, 'raw-assets');
const CACHE = path.join(RAW, '.cache');
const OUT = path.join(ROOT, 'public', 'media');

const skipTextures = process.argv.includes('--no-textures');

function sh(cmd, args, opts = {}) {
  execFileSync(cmd, args, { stdio: ['ignore', 'inherit', 'inherit'], ...opts });
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

/** Total size in bytes of a directory tree. */
function treeSize(dir) {
  let total = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    total += entry.isDirectory() ? treeSize(p) : fs.statSync(p).size;
  }
  return total;
}

// ---------------------------------------------------------------------------
// HDRIs - Poly Haven 2K .hdr, used as PMREMGenerator input (scene.environment
// + sky backdrop). Kept as RGBE .hdr on purpose: the PMREM output is what
// lands in VRAM, so KTX2 would only save disk, and three.js's KTX2Loader has
// no HDR support anyway.
// ---------------------------------------------------------------------------

const HDRIS = {
  'meadow-loop': 'kloofendal_48d_partly_cloudy_2k.hdr',
  'dune-canyon': 'venice_sunset_2k.hdr',
  'neon-skyway': 'modern_buildings_night_2k.hdr',
};

function buildHdris() {
  const outDir = path.join(OUT, 'hdri');
  ensureDir(outDir);
  for (const [track, file] of Object.entries(HDRIS)) {
    const src = path.join(RAW, 'hdri', file);
    if (!fs.existsSync(src)) throw new Error(`missing HDRI: ${src}`);
    fs.copyFileSync(src, path.join(outDir, `${track}.hdr`));
    console.log(`hdri   ${track}.hdr`);
  }
}

// ---------------------------------------------------------------------------
// PBR textures - ambientCG JPG sets, downscaled to 1K and packed as KTX2.
//   color    -> UASTC (quality matters at kart-view distance)
//   normal   -> UASTC, linear OETF, normalized
//   roughness-> ETC1S (low-frequency grayscale), linear OETF
// ---------------------------------------------------------------------------

const TEXTURES = {
  // name: <zip-stem for extraction>, <file prefix>
  asphalt: ['asphalt', 'Asphalt012_2K-JPG'],
  grass: ['grass', 'Grass001_2K-JPG'],
  sand: ['sand', 'Ground054_2K-JPG'],
  rock: ['rock', 'Rock032_2K-JPG'],
  concrete: ['concrete', 'Concrete034_1K-JPG'],
  snow: ['snow', 'Snow004_1K-JPG'],
};

const TEX_SIZE = 1024;

function buildTextures() {
  const outDir = path.join(OUT, 'textures');
  ensureDir(outDir);
  for (const [name, [zipStem, prefix]] of Object.entries(TEXTURES)) {
    const zip = path.join(RAW, 'textures', `${zipStem}.zip`);
    if (!fs.existsSync(zip)) throw new Error(`missing texture zip: ${zip}`);
    const cacheDir = path.join(CACHE, 'textures', name);
    ensureDir(cacheDir);
    const maps = { color: 'Color', normal: 'NormalGL', roughness: 'Roughness' };
    for (const [map, suffix] of Object.entries(maps)) {
      const jpg = path.join(cacheDir, `${prefix}_${suffix}.jpg`);
      if (!fs.existsSync(jpg)) {
        sh('unzip', ['-o', '-j', '-q', zip, `${prefix}_${suffix}.jpg`, '-d', cacheDir]);
      }
      const ktx2 = path.join(outDir, `${name}-${map}.ktx2`);
      // Downscale in place when larger than the target.
      const dim = Math.max(
        ...(() => {
          const out = execFileSync('sips', ['-g', 'pixelWidth', '-g', 'pixelHeight', jpg], {
            encoding: 'utf8',
          });
          return [...out.matchAll(/pixel(?:Width|Height): (\d+)/g)].map((m) => Number(m[1]));
        })(),
      );
      let src = jpg;
      if (dim > TEX_SIZE) {
        const small = path.join(cacheDir, `${prefix}_${suffix}-1k.jpg`);
        if (!fs.existsSync(small)) {
          sh('sips', ['-Z', String(TEX_SIZE), jpg, '--out', small]);
        }
        src = small;
      }
      // Codec per map: UASTC where quality matters at kart-view distance
      // (color, normal), ETC1S for the low-frequency grayscale roughness.
      // Data maps must be forced to a linear transfer function - JPG inputs
      // are otherwise treated as sRGB.
      const args = ['--encode', map === 'roughness' ? 'etc1s' : 'uastc'];
      if (map === 'normal') args.push('--normalize');
      if (map !== 'color') args.push('--input_swizzle', 'rgb1', '--assign_oetf', 'linear');
      sh('toktx', [...args, ktx2, src]);
      console.log(`tex    ${name}-${map}.ktx2`);
    }
  }
}

// ---------------------------------------------------------------------------
// Models - Kenney kits. GLBs reference a shared Textures/colormap.png, so the
// kit is extracted first and gltf-transform resolves + embeds the texture
// into each self-contained output GLB. Characters keep a subset of their 34
// baked clips; karts lose their baked placeholder driver mesh (our real
// character mounts at the `character` node instead).
// ---------------------------------------------------------------------------

/** Kit zip -> directory inside the zip that holds the GLBs. */
const KITS = {
  'mini-characters': 'Models/GLB format',
  'car-kit': 'Models/GLB format',
  'nature-kit': 'Models/GLTF format',
  'racing-kit': 'Models/GLTF format',
  'city-kit-commercial': 'Models/GLB format',
};

const KEEP_ANIMS = ['idle', 'drive', 'emote-yes', 'emote-no', 'jump', 'fall', 'sit'];

/** Game character id -> Mini Characters model (colours stay per-model). */
const CHARACTERS = {
  rookie: 'character-male-a',
  volt: 'character-robot',
  pepper: 'character-female-a',
  mika: 'character-female-b',
  juniper: 'character-worker',
  zed: 'character-alien',
  bolt: 'character-male-b',
  rusty: 'character-knight',
};

/** Chassis id -> Car Kit kart (colourway variants of one body). */
const KARTS = {
  classic: 'kart-oobi',
  dart: 'kart-oodi',
  bruiser: 'kart-oozi',
  drifter: 'kart-ooli',
};

const SCENERY = {
  meadow: {
    kit: 'nature-kit',
    files: [
      'tree_default',
      'tree_detailed',
      'tree_oak',
      'tree_cone',
      'tree_cone_dark',
      'plant_bush',
      'rock_largeA',
      'rock_largeB',
      'rock_largeC',
      'rock_smallA',
      'rock_smallB',
      'rock_smallFlatA',
      'bridge_stone',
      'bridge_wood',
    ],
  },
  dune: {
    kit: 'nature-kit',
    files: [
      'cactus_short',
      'cactus_tall',
      'cliff_block_rock',
      'cliff_blockHalf_rock',
      'cliff_blockQuarter_rock',
      'cliff_blockSlope_rock',
      'cliff_blockSlopeWalls_rock',
      'cliff_cave_rock',
      'rock_largeD',
      'rock_largeE',
      'rock_smallD',
      'rock_smallE',
      'rock_smallFlatB',
      'tree_palm',
      'tree_palmBend',
    ],
  },
  neon: {
    kit: 'city-kit-commercial',
    files: [
      'building-a',
      'building-c',
      'building-e',
      'building-g',
      'building-skyscraper-a',
      'building-skyscraper-b',
      'building-skyscraper-c',
      'low-detail-building-a',
      'low-detail-building-b',
      'low-detail-building-c',
      'low-detail-building-d',
      'low-detail-building-wide-a',
      'low-detail-building-wide-b',
      'detail-awning',
      'detail-parasol-a',
    ],
  },
  racing: {
    kit: 'racing-kit',
    files: [
      'bannerTowerGreen',
      'bannerTowerRed',
      'barrierRed',
      'barrierWhite',
      'billboard',
      'billboardLow',
      'flagCheckers',
      'flagCheckersSmall',
      'grandStand',
      'grandStandCovered',
      'lightPostLarge',
      'lightPostModern',
      'overhead',
      'overheadLights',
      'overheadRound',
      'pylon',
      'rail',
      'tent',
      'tentClosed',
      'fenceStraight',
      'fenceCurved',
    ],
  },
};

function extractKit(kit) {
  const dir = path.join(CACHE, 'models', kit);
  const marker = path.join(dir, '.extracted');
  if (!fs.existsSync(marker)) {
    const zip = path.join(RAW, 'models', `${kit}.zip`);
    if (!fs.existsSync(zip)) throw new Error(`missing kit zip: ${zip}`);
    ensureDir(dir);
    sh('unzip', ['-o', '-q', zip, `${KITS[kit]}/*`, '-d', dir]);
    fs.writeFileSync(marker, '');
  }
  return path.join(dir, KITS[kit]);
}

async function processModel(io, srcPath, outPath, { keepAnims, stripMeshes, keepLeaves } = {}) {
  const document = await io.read(srcPath);
  const root = document.getRoot();

  if (keepAnims) {
    for (const anim of root.listAnimations()) {
      if (!keepAnims.includes(anim.getName())) anim.dispose();
    }
  }
  if (stripMeshes) {
    for (const node of root.listNodes()) {
      if (stripMeshes.includes(node.getName()) && node.getMesh()) {
        node.setMesh(null);
      }
    }
  }

  await document.transform(
    dedup(),
    // keepLeaves: the karts' `character` node loses its placeholder mesh
    // above but must survive as the (now empty) driver mount point.
    prune(keepLeaves ? { keepLeaves: true } : undefined),
    meshopt({ encoder: MeshoptEncoder, level: 'medium' }),
  );
  ensureDir(path.dirname(outPath));
  await io.write(outPath, document);
}

async function buildModels() {
  // All three extensions must be registered on the IO or the writer silently
  // drops them from the output (uncompressed buffers, invalid accessors).
  const io = new NodeIO()
    .registerExtensions([KHRTextureTransform, KHRMeshQuantization, EXTMeshoptCompression])
    .registerDependencies({ 'meshopt.encoder': MeshoptEncoder });
  await MeshoptEncoder.ready;

  const jobs = [];
  const charDir = extractKit('mini-characters');
  for (const [id, model] of Object.entries(CHARACTERS)) {
    jobs.push(
      processModel(
        io,
        path.join(charDir, `${model}.glb`),
        path.join(OUT, 'models', 'characters', `${id}.glb`),
        {
          keepAnims: KEEP_ANIMS,
        },
      ).then(() => console.log(`model  characters/${id}.glb`)),
    );
  }
  const kartDir = extractKit('car-kit');
  for (const [id, model] of Object.entries(KARTS)) {
    jobs.push(
      processModel(
        io,
        path.join(kartDir, `${model}.glb`),
        path.join(OUT, 'models', 'karts', `${id}.glb`),
        {
          stripMeshes: ['character'],
          keepLeaves: true,
        },
      ).then(() => console.log(`model  karts/${id}.glb`)),
    );
  }
  for (const [theme, { kit, files }] of Object.entries(SCENERY)) {
    const dir = extractKit(kit);
    for (const file of files) {
      jobs.push(
        processModel(
          io,
          path.join(dir, `${file}.glb`),
          path.join(OUT, 'models', 'scenery', theme, `${file}.glb`),
        ).then(() => console.log(`model  scenery/${theme}/${file}.glb`)),
      );
    }
  }
  await Promise.all(jobs);
}

// ---------------------------------------------------------------------------
// Runtime decoder libs - vendored from three.js (MIT) so nothing is fetched
// from the internet at runtime: the Basis transcoder for the KTX2 textures.
// (The MeshoptDecoder ships via the meshoptimizer npm package instead and
// is bundled by Vite - Vite's dev server rejects import()ing /public
// files, so the decoder cannot live here.)
// ---------------------------------------------------------------------------

function buildLibs() {
  const src = path.join(ROOT, 'node_modules', 'three', 'examples', 'jsm', 'libs');
  const outLibs = path.join(OUT, 'libs');
  ensureDir(outLibs);
  ensureDir(path.join(outLibs, 'basis'));
  for (const f of ['basis_transcoder.js', 'basis_transcoder.wasm']) {
    fs.copyFileSync(path.join(src, 'basis', f), path.join(outLibs, 'basis', f));
  }
  console.log('libs   basis transcoder');
}

// ---------------------------------------------------------------------------
// manifest.json - inventory consumed by src/render/assets.ts at runtime to
// decide what can be loaded (and to detect that the bundle exists at all).
// ---------------------------------------------------------------------------

function buildManifest() {
  const manifest = {
    version: 1,
    generated: new Date().toISOString(),
    models: {
      characters: Object.keys(CHARACTERS),
      karts: Object.keys(KARTS),
      scenery: Object.fromEntries(Object.entries(SCENERY).map(([t, s]) => [t, s.files])),
    },
  };
  fs.writeFileSync(path.join(OUT, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  console.log('manifest.json');
}

// ---------------------------------------------------------------------------

async function main() {
  if (!fs.existsSync(RAW)) {
    throw new Error('raw-assets/ is empty - follow docs/ASSETS-TODO.md first');
  }
  ensureDir(OUT);
  buildHdris();
  if (!skipTextures) buildTextures();
  await buildModels();
  buildLibs();
  buildManifest();

  const mb = (n) => (n / 1024 / 1024).toFixed(1);
  let total = 0;
  for (const group of ['hdri', 'textures', 'models', 'libs']) {
    const dir = path.join(OUT, group);
    if (!fs.existsSync(dir)) continue;
    const size = treeSize(dir);
    total += size;
    console.log(`\n${group}: ${mb(size)} MB`);
  }
  console.log(`\ntotal: ${mb(total)} MB`);
  const budget = 60 * 1024 * 1024;
  if (total > budget) {
    throw new Error(`asset budget exceeded: ${mb(total)} MB > 60 MB (PLAN.md M15)`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
