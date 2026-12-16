# Kutch 3D

Live at **https://kutch.jaghitlabs.com**

A 3D map of the whole Kutch district, 45,000 km² from the coast to the Rann, built with React, Vite and three.js (react-three-fiber).

- From far away: the coast, the Great Rann and Little Rann, mangroves, farmland, lakes, every main road and railway, and the district border.
- Close up: every building in the district, about 1.1 million. 23 towns and places come in full 3D with streets, trees, temples and moving traffic, and every village shows its houses and streets. Each part loads when the camera comes near it.

## Publish

A push to `main` builds the site and publishes it on GitHub Pages (`.github/workflows/deploy.yml`). The address kutch.jaghitlabs.com points to it through Cloudflare.

## Run

```bash
npm install
npm run dev
```

The map data is already in `public/data`. Open the address that `npm run dev` prints.

To open the map at a place, add `?at=lat,lon,zoom` to the address, for example `?at=23.2530,69.6681,2` for Bhuj (zoom 1 is street level). `&sky=day`, `sunset` or `night` sets the light.

## How positions work

Every latitude and longitude is turned into plain metres from one centre point (23.70°N, 69.97°E):

```
x =  (lon - centreLon) in radians × 6378137 × cos(centreLat)    metres east
z = -(lat - centreLat) in radians × 6378137                     metres south
```

`y` is height, and 1 unit is 1 metre. This flat formula stretches shapes by under 1% at the north and south edges of the district.

Each town is built in its own coordinates, measured from the town centre, and then placed on the map. Small numbers near the camera keep far-away towns such as Lakhpat free of jitter.

## What is drawn

| Layer | Source | How |
|---|---|---|
| Sea, land, district outline | Overture `base/land`, `divisions` | Flat polygons. Land outside Kutch is greyed. |
| Rann, tidal flats, mangroves | OpenStreetMap wetlands, through Overture | Flat polygons. Salt marsh is white. |
| Farmland, grass, shrub, forest, built-up areas | Overture land cover (from ESA WorldCover satellite data) | Flat polygons, simplified. Built-up areas glow at night. |
| Lakes, reservoirs, rivers, canals, salt pans | Overture `base/water` | Flat polygons and ribbons. |
| Main roads outside towns | Overture roads (from OpenStreetMap) | Ribbons at real width in 20 km tiles, with edge lines, medians and flyovers. |
| Road, railway and border lines | the same roads | Lines a few pixels wide that fade in from far away, so the network shows from 400 km up. |
| Towns | Overture buildings (OSM, Microsoft, Google) | Walls and roofs from footprints, windows drawn in the shader, trees, tanks, temples, vehicles, people. |

The flat layers are drawn in a fixed order without a depth test, so layers on the same ground never flicker, at any zoom.

## Towns

The towns that get 3D buildings are listed in `scripts/config.json` with a centre and a radius in metres:

Bhuj, Gandhidham (with Adipur), Kandla, Anjar, Mandvi, Mundra, Bhachau, Rapar, Nakhatrana, Naliya, Samakhiali, Khavda, Dhordo, Dholavira, Lakhpat, Dayapar, Mata no Madh, Narayan Sarovar, Bhujodi, Vijay Vilas Palace, Bhadreshwar, Koday and Kalo Dungar. Together they have 273,215 buildings.

- A town loads when the camera looks at it from under 45 km. At most four stay in 3D at once (one on a phone); the one used longest ago is dropped first.
- To add a town, add a line to `scripts/config.json` and run `npm run fetch-data`. Only the new town is downloaded.

## Villages

Everything outside the town circles (835,219 buildings: villages, hamlets, farms, factories) is cut into 6,447 squares of 2 km in `public/data/tiles`. The app loads the squares around the camera once it is within 9 km of the ground, up to 18 at a time, and shows the village names there.

- A square has houses, small streets, trees and temples. It has no traffic or walkers; those are only in the towns.
- Village buildings have no satellite height. Their floors come from the footprint size: 92% ground floor, 7.5% G+1.

## Hills

Most of Kutch is flat and is drawn flat. The hills are raised from open elevation data (Terrain Tiles on AWS, from NASA SRTM), in two layers:

- **All hills of the district**, on a 100 m grid: Dhinodhar, the Katrol range south of Bhuj, Habo, Jhura, the Kalo Dungar range, Khadir, Bela and Wagad. `scripts/fetch_relief.py` finds them as the ground that stands above the plain around it: anything narrower than 6 km is a hill, while a slope or a wide plateau stays flat, so a town on sloping ground is not tilted. About 13% of the district is raised.
- **Two hills in finer detail**, listed under `hills` in `scripts/config.json` and built by `scripts/fetch_terrain.py`:

| Hill | Height above the land around | What is on it |
|---|---|---|
| Bhujia Dungar, Bhuj | 150 m | Bhujia Fort wall on the ridge, Smritivan Earthquake Memorial on the southern slope, Sun Point on top |
| Kalo Dungar (Black Hill) | 455 m | the highest point in Kutch: the road up from Dhrobana, the Dattatreya temple and a small settlement near the top |

- On a hill, buildings stand on the ground, roads and paths follow it, traffic drives up and down it, and trees grow on it. Pins stand on the slope and the camera rides over the hill.
- The elevation data is coarse and flattens narrow ridges (Bhujia comes out at 106 m), so a fine hill is stretched to the `top` given in the config. The district layer is not stretched: Dhinodhar comes out about 290 m above its plain.
- Heights are above the plain nearby, not above the sea. A plateau is drawn at the level of the plain, with only its ridges raised.
- Within 60 km of the camera a hill is real 3D ground. From further away, up to the view of the whole district, the hills are a flat shaded layer (400 m grid, slopes strengthened for the lighting) that reads like a relief map.
- The Bhujia Fort wall (from OpenStreetMap) runs along the ridge, and the Sun Point is a platform on the top.
- The Smritivan museum blocks are drawn in plain yellow stone. Mid-size footprints with irregular outlines inside the memorial park are drawn as walled ponds (the memorial has 50 check-dam reservoirs). That is a guess from their shape: 13 are drawn.
- Old town walls elsewhere (Bhuj, Mundra, the 7 km wall of Lakhpat Fort) are drawn the same way.

## Map data

`npm run fetch-data` runs seven Python scripts. They need Python 3 with DuckDB, pyshp, Pillow and NumPy:

```bash
python3 -m venv .venv && .venv/bin/pip install duckdb pyshp pillow numpy
npm run fetch-data
```

| Script | Output |
|---|---|
| `scripts/fetch_land.py` | `public/data/kutch-land.json`: land, district, Rann, land cover, water |
| `scripts/fetch_roads.py` | `public/data/kutch.json`: main roads, railways, parks, place names, town list. `public/data/towns/<town>.roads.json`: the small streets of each town |
| `scripts/fetch_buildings.py` | `public/data/towns/<town>.json`: buildings, places of worship, landmark buildings. `public/data/search.json`: 8,697 shops and landmarks for the search box |
| `scripts/fetch_relief.py` | `public/data/relief/`: the hills of the whole district, in squares of 20 km |
| `scripts/fetch_terrain.py` | `public/data/terrain/<hill>.json`: finer ground heights of the hills in the config |
| `scripts/fetch_heights.py` | adds a number of floors to every building in the town files |
| `scripts/fetch_villages.py` | `public/data/tiles/`: the buildings and streets outside the towns, in squares of 2 km |

- Downloads are cached in `scripts/cache`, so a second run takes about two minutes. The first run takes about 45 minutes, most of it the road download.
- `public/data` is 114 MB, of which the village squares are 76 MB.
- To use a newer Overture release, set `"release"` in `scripts/config.json` or the `OVERTURE_RELEASE` variable. The data here is release 2026-11-18.
- Overture stores a bridge or a one-way rule as a note on part of a long road. `fetch_roads.py` cuts the roads at those points, so each piece has plain fields (type, name, oneway, bridge) like OpenStreetMap data.

## Building heights

Kutch is in seismic Zone V, the highest earthquake risk zone in India, and buildings have stayed low since the 2001 earthquake. So the map is low-rise:

| Floors | Share of buildings |
|---|---|
| Ground floor only | 56.0% |
| G+1 | 34.2% |
| G+2 | 9.5% |
| G+3 or more | 0.37% (1,001 of 273,000) |

These shares are for the 22 towns. The villages are lower still (see Villages).

`scripts/fetch_heights.py` combines two things:

- **A satellite estimate.** [3D-GloBFP](https://doi.org/10.5194/essd-16-5357-2024) (2020, CC BY 4.0) gives a height for 92% of the buildings. It tells G from G+1 from G+2 well.
- **A rule for Kutch.** The tall satellite values are mostly noise (they put 13% of the tents at Dhordo at G+3 or more), so G+3 and above is kept for the clearest cases only: mid-size plots in the larger towns, at most 0.5% of a big town's buildings and 0.15% of a small town's. Villages have none.

Large box-shaped footprints (1,500 m² or more) are drawn as godowns and sheds of one or two storeys, with sheet walls and roller doors.

## Mandirs, museums and palaces

- **Places of worship** come from Overture's place list, which has errors here: temples tagged as churches, and schools named "Vidya Mandir". The script counts a place only if its category says worship, and reads the faith from the name first (mandir, mahadev, derasar, masjid, church, gurdwara and so on). This gives 348 temples, 39 mosques, 9 churches and 3 gurdwaras in the 3D areas.
- **Landmark buildings** are listed by hand in `scripts/config.json` under `landmarks`. The biggest footprint at each spot becomes that landmark:
  - Museums and palaces (Kutch Museum, Aina Mahal, Prag Mahal, Sharad Baug, Smritivan, Bharatiya Sanskruti Darshan, Vande Mataram Memorial, Vijay Vilas Palace) are drawn in stone with arched windows, a central dome and corner chhatris.
  - Big temples (Swaminarayan Temple Bhuj, Ashapura Mata at Mata no Madh, Koteshwar, Jesal Toral Samadhi, Bhadreshwar Jain Tirth, 72 Jinalaya at Koday, Lakhpat Gurdwara) get the temple model on a stone plinth that fills the footprint.
- Prag Mahal has its 45 m clock tower: `"tower": 45` on its line in `scripts/config.json` adds one to any landmark.
- The models are generic. A palace does not have its real shape, and the tower stands at the first corner of the footprint where it fits, not necessarily the real corner.

## Limits

- Building heights follow a low-rise rule for Kutch (see Building heights), not a measured height for each building.
- Buildings are not shifted to line up with the roads, and roads use the usual width for their type.
- There is no satellite imagery layer.
- Traffic is simulated per town, and scaled down for small towns. With `VITE_TOMTOM_KEY` set in `.env.local`, the town in view uses live TomTom data.
- The hills come from coarse elevation data (see Hills). The plains are flat.

## Sights

`src/sights.js` lists the 19 sights in the side panel, from the White Rann and Dholavira to Lakhpat Fort. Their positions come from the map data.

## License

Code: [MIT](LICENSE). Map data: © OpenStreetMap contributors (ODbL) and Overture Maps Foundation (ODbL, CDLA-Permissive-2.0). Land cover: ESA WorldCover (CC BY 4.0). Building heights: 3D-GloBFP (CC BY 4.0). Elevation: Terrain Tiles on AWS (Mapzen; NASA SRTM).
