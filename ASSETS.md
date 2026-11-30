# Asset record (M15)

Every asset committed under `public/media/` and its licence. All are
CC0 / MIT-compatible; nothing is loaded from the internet at runtime.

Regenerate everything from the sources with:

```sh
npm run assets:build          # needs toktx (KTX-Software 4.x) on PATH
```

`raw-assets/` (gitignored) holds the original downloads; see
`docs/ASSETS-TODO.md` for the source pages.

## HDRIs — `public/media/hdri/` (17.8 MB)

Poly Haven, CC0 (<https://polyhaven.com/license>). 2K Radiance HDR.

| File              | Source                                                                              | Used as               |
| ----------------- | ----------------------------------------------------------------------------------- | --------------------- |
| `meadow-loop.hdr` | Kloofendal 48d Partly Cloudy <https://polyhaven.com/a/kloofendal_48d_partly_cloudy> | Meadow Loop env + sky |
| `dune-canyon.hdr` | Venice Sunset <https://polyhaven.com/a/venice_sunset>                               | Dune Canyon env + sky |
| `neon-skyway.hdr` | Modern Buildings Night <https://polyhaven.com/a/modern_buildings_night>             | Neon Skyway env + sky |

## PBR textures — `public/media/textures/` (11.5 MB)

ambientCG, CC0 (<https://ambientcg.com/about>). Each set ships
`<name>-{color,normal,roughness}.ktx2` (1K, UASTC for color/normal,
ETC1S for roughness, linear OETF on data maps) converted from the 2K/1K
JPG zips with toktx.

| Set        | Source                                                  | Used for                     |
| ---------- | ------------------------------------------------------- | ---------------------------- |
| `asphalt`  | Asphalt012 <https://ambientcg.com/view?id=Asphalt012>   | Meadow road surface          |
| `grass`    | Grass001 <https://ambientcg.com/view?id=Grass001>       | Meadow terrain               |
| `sand`     | Ground054 <https://ambientcg.com/view?id=Ground054>     | Dune terrain + sandy road    |
| `rock`     | Rock032 <https://ambientcg.com/view?id=Rock032>         | Rock walls, canyon, tunnel   |
| `concrete` | Concrete034 <https://ambientcg.com/view?id=Concrete034> | Curbs, gantries, structures  |
| `snow`     | Snow004 <https://ambientcg.com/view?id=Snow004>         | Distant peaks, snow ambience |

## Models — `public/media/models/` (1.6 MB)

Kenney, CC0 (<https://kenney.nl/assets>). All GLB, deduped, pruned and
meshopt-compressed (EXT_meshopt_compression + KHR_mesh_quantization);
each file embeds its colormap texture.

| Group                              | Source kit                                                           | Notes                                                 |
| ---------------------------------- | -------------------------------------------------------------------- | ----------------------------------------------------- |
| `characters/` (8)                  | Mini Characters 2.0 <https://kenney.nl/assets/mini-characters>       | Rigged, 7 clips kept (idle/drive/emote/jump/fall/sit) |
| `karts/` (4)                       | Car Kit v3 <https://kenney.nl/assets/car-kit>                        | Kart colourway variants; baked driver mesh stripped   |
| `scenery/meadow/`, `scenery/dune/` | Nature Kit <https://kenney.nl/assets/nature-kit>                     | Trees, rocks, cacti, cliffs, bridges                  |
| `scenery/neon/`                    | City Kit (Commercial) <https://kenney.nl/assets/city-kit-commercial> | Buildings, skyscrapers, low-detail LODs               |
| `scenery/racing/`                  | Racing Kit <https://kenney.nl/assets/racing-kit>                     | Gantries, barriers, grandstands, billboards, flags    |

Character mapping: rookie=character-male-a, volt=character-robot,
pepper=character-female-a, mika=character-female-b,
juniper=character-worker, zed=character-alien, bolt=character-male-b,
rusty=character-knight. Kart mapping: classic=kart-oobi, dart=kart-oodi,
bruiser=kart-oozi, drifter=kart-ooli.

## Runtime decoder libs — `public/media/libs/` (0.4 MB)

Vendored from `three` 0.187.0 (MIT, `node_modules/three/examples/jsm/libs`)
so no runtime fetch leaves the origin:

| File                               | Purpose                      |
| ---------------------------------- | ---------------------------- |
| `basis/basis_transcoder.{js,wasm}` | KTX2Loader Basis transcoding |

The meshopt decoder is **not** vendored here: Vite's dev server rejects
`import()` of files under `public/`, so the decoder is bundled from the
`meshoptimizer` npm package (MIT, runtime dependency) instead. Same
no-internet guarantee, enforced by the bundler rather than by `/public`.

## Phase D effects — no assets

The Phase D polish (kart dust and boost flames, heat haze, boost radial
blur, landmark LOD impostors, the checkered gantry crossbar) is entirely
procedural — canvas sprites, shaders and box geometry generated in code
— so it adds no files and works identically with the asset bundle
removed.

## Tooling note

Texture compression needs `toktx` from Khronos KTX-Software **4.x**
(<https://github.com/KhronosGroup/KTX-Software/releases>; official
installers for macOS, Linux and Windows). KTX-Software 5.0 removed
`toktx`, so pin a 4.4.x release. Everything else comes from
`npm ci`. `npm run assets:build -- --no-textures` rebuilds models and
HDRIs without it. The texture step also downscales the 2K JPGs with
`sips`, which ships with macOS; on Linux, pre-scale them to 1K (for
example with ImageMagick) and run with the 1K files in place. See `docs/ASSETS-TODO.md` for the download list.
