# M15 asset sources (PLAN.md §7, M15)

Source manifest for `public/assets/` — what was downloaded, from where,
and how to re-fetch it. The processed, committed assets and their
licences are recorded in `ASSETS.md`; this file covers the **original
downloads** in `raw-assets/` (gitignored) and the tooling.

Status: **all downloaded 2026-11-29** and processed into
`public/assets/` (31.5 MB of 60 MB budget) by
`npm run assets:build` (`scripts/process-assets.mjs`).

## Tools

| Tool             | Install                                                                          | Notes                                                                                                                                                                             |
| ---------------- | -------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `toktx`          | `brew install spearce/ktx/ktx-software`                                          | Private local tap (`/opt/homebrew/Library/Taps/spearce/homebrew-ktx`) wrapping the official Khronos KTX-Software 4.4.2 Darwin-arm64 pkg. homebrew-core dropped its `ktx` formula. |
| `gltf-transform` | devDependencies (`@gltf-transform/{core,extensions,functions}`, `meshoptimizer`) | Programmatic use from the build script; no global CLI needed.                                                                                                                     |
| `sips`           | macOS builtin                                                                    | Downscaling ambientCG 2K JPGs to 1K.                                                                                                                                              |

## HDRIs — Poly Haven (CC0)

2K Radiance `.hdr` variants, saved as
`raw-assets/hdri/<original-name>_2k.hdr`:

| Track       | Asset                        | Source page                                            |
| ----------- | ---------------------------- | ------------------------------------------------------ |
| Meadow Loop | Kloofendal 48d Partly Cloudy | <https://polyhaven.com/a/kloofendal_48d_partly_cloudy> |
| Dune Canyon | Venice Sunset                | <https://polyhaven.com/a/venice_sunset>                |
| Neon Skyway | Modern Buildings Night       | <https://polyhaven.com/a/modern_buildings_night>       |

## PBR textures — ambientCG (CC0)

JPG zips in `raw-assets/textures/`. Only Color / Normal / Roughness
maps are used (1K after downscale; KTX2 in the build):

| Use                 | Asset                | Source page                                 |
| ------------------- | -------------------- | ------------------------------------------- |
| Road surface        | Asphalt012 (2K-JPG)  | <https://ambientcg.com/view?id=Asphalt012>  |
| Meadow terrain      | Grass001 (2K-JPG)    | <https://ambientcg.com/view?id=Grass001>    |
| Dune sand           | Ground054 (2K-JPG)   | <https://ambientcg.com/view?id=Ground054>   |
| Rock walls / tunnel | Rock032 (2K-JPG)     | <https://ambientcg.com/view?id=Rock032>     |
| Curbs / gantries    | Concrete034 (1K-JPG) | <https://ambientcg.com/view?id=Concrete034> |
| Distant snow        | Snow004 (1K-JPG)     | <https://ambientcg.com/view?id=Snow004>     |

## Models — Kenney (CC0)

Kit zips in `raw-assets/models/`:

| Use                                  | Kit                   | Source page                                    |
| ------------------------------------ | --------------------- | ---------------------------------------------- |
| 8 driver characters                  | Mini Characters 2.0   | <https://kenney.nl/assets/mini-characters>     |
| 4 kart bodies                        | Car Kit (v3)          | <https://kenney.nl/assets/car-kit>             |
| Trees, rocks, cacti, cliffs, bridges | Nature Kit            | <https://kenney.nl/assets/nature-kit>          |
| Gantries, barriers, grandstands      | Racing Kit            | <https://kenney.nl/assets/racing-kit>          |
| Neon skyline buildings               | City Kit (Commercial) | <https://kenney.nl/assets/city-kit-commercial> |

Note: the original plan named Kenney's Animated Characters packs, but
those ship FBX/OBJ only (no glTF), so drivers come from Mini Characters
2.0 instead — GLB, rigged, with baked animation clips including `drive`.

## Download notes (Kenney)

`kenney.nl` needs a browser-like `User-Agent` and its signed-link flow
(fetch the asset page for cookies, then request the download link with
`--referer` and `X-Requested-With: fetch`); plain `curl`/`wget` on the
asset page 403s.
