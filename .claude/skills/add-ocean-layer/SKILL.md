---
name: add-ocean-layer
description: Add or fix a NOAA/NASA satellite ocean layer (chlorophyll, SST, etc.) on the Leaflet ocean maps. Use when working on OceanMapsScreen or OceanHeatmapPanel / ERDDAP WMS overlays.
---

# Add an ERDDAP ocean layer

The ocean maps (`src/screens_ocean.jsx`, admin `src/admin/OceanHeatmapPanel.jsx`)
overlay NOAA CoastWatch ERDDAP WMS data on Leaflet. These gotchas were learned
the hard way — follow them exactly or the layer renders blank.

## Non-negotiable ERDDAP rules
- **Do NOT use `L.tileLayer.wms`.** Leaflet tiles request Web-Mercator (EPSG:3857),
  which this ERDDAP rejects. Use a **single `L.imageOverlay`** with one
  `GetMap` request in **EPSG:4326**.
- **`styles=` must be empty.** `boxfill/rainbow` etc. are rejected. No
  `colorscalerange`/`logscale` params either (rejected with empty style).
- **WMS 1.3.0 + EPSG:4326 → bbox is `lat,lon` order** (`${s},${w},${n},${e}`).
- Request at **~native resolution** and let the browser upscale — a big image
  bakes in hard blocks. Two boxes exist: the Gulf box 22-31.5 N, 98.5-77.5 W
  (`SNAPSHOT_BOUNDS`) and, since 2026-12-02, the wide box 8-45 N, 98.5-59 W
  (`WIDE_BOUNDS` in src/ocean-snapshots.js) - Mexico, the Caribbean and the
  Atlantic coast.
- A blank layer usually means the composite is **cloud-covered** for that window;
  step the date back, don't assume the dataset id is wrong.

## Layer config shape
Add to the `LAYERS` map: `{ dataset, variable, units, legendStops, blurb }`.
WMS layer name is `` `${dataset}:${variable}` ``. Known-good datasets:
- Chlorophyll: `erdMH1chla8day_R2022NRT` / var `chlorophyll` (8-day, current NRT).
- SST: `jplMURSST41` / var `analysed_sst` (Kelvin; label as °F in the legend).

## Land mask
Coarse coastal cells bleed color onto land. The app map draws Natural Earth
10 m land (`src/geo/land-wide.json`, clipped to WIDE_BOUNDS, ~220 KB) on
`landpane` (zIndex 402: over the pictures at 400, under species 405,
isotherms 420, current 430, spots 450), filled with Esri's land colour
`#EBEBE2`, only while a satellite view is on. It is BUNDLED and lazily
`import()`ed — never fetch it from a CDN: the map must work offshore (it was
removed once, 2026-10-07, for exactly that). The admin heatmap still
fetches ne_50m_land from a CDN.

## Smoothing
`mercatorize()` blends rows alpha-weighted (no dark rims at cloud/land
gaps) and clears chlorophyll's pure black BEFORE blending. The overlays
carry `kyc-sat-raster` (index.css) so they scale bilinear, never pixelated.
Any blockiness left at zoom 8-9 is baked into the server PNGs, not the app.

## Pictures for looking, grids for measuring

Two jobs read ERDDAP and they are not interchangeable:

| | fetches | writes | used for |
|---|---|---|---|
| `refresh-ocean-maps` | rendered PNG | storage bucket | the Gulf-box Chlorophyll / Sea temp overlays, chl stack copy |
| `refresh-ocean-wide` | sea-temp numbers (NetCDF), chl stack | storage bucket | the wide-box sea temp (coloured and lined in the app) and chlorophyll |
| `find-hotspots` | numeric grids | `hotspots`, `hotspot_zones` | suggested spots, species zones, currents |

A layer you can only LOOK at belongs in the first. Anything the app has to
state a number about belongs in the second — a colour-mapped picture
cannot be measured back into degrees.

The app and the admin console read the same rows. There is no app copy and
web copy of this data; see `[[duplicated-knowledge]]`.

Both hit the same provider, so both go down together. Host failover,
retries and request sizing live in `[[upstream-data-sources]]` — change
them in both functions or neither.
