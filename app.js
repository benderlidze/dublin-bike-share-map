// Live data (public, no API key needed)
const BLEEPER_BIKES = 'https://data.smartdublin.ie/bleeperbike-api/bikes/bleeper_bikes/current/bikes.geojson';
const MOBY_BIKES = 'https://data.smartdublin.ie/mobybikes-api/bikes/mobymoby_dublin/current/bikes.geojson';
const DUBLINBIKES_STATIONS = 'https://data.smartdublin.ie/dublinbikes-api/bikes/dublin_bikes/current/stations.geojson';
const BLEEPER_ZONES = 'https://bleeper-active.rideatom.com/gbfs/v3_0/en/geofencing_zones?id=2066';
const MOBY_ZONES = 'https://moby-move.rideatom.com/gbfs/v3_0/en/geofencing_zones?id=2023';

const BLEEPER_COLOR = '#f26b21';
const MOBY_COLOR = '#16a34a';
const DUBLINBIKES_COLOR = '#1d4ed8';
const RED = '#dc2626';

const zonesLoaded = {}; // remembers which zones are already downloaded

// 1. Create the map
const map = new maplibregl.Map({
  container: 'map',
  style: 'https://tiles.openfreemap.org/styles/positron',
  center: [-6.26, 53.35], // Dublin
  zoom: 13,
});
map.addControl(new maplibregl.NavigationControl(), 'top-left');

// 2. When the map is ready: add layers, load data, refresh every minute
map.on('load', () => {
  addZones('bleeper-zones', BLEEPER_COLOR);
  addZones('moby-zones', MOBY_COLOR);
  addPoints('dublinbikes', DUBLINBIKES_COLOR, 8);
  addPoints('moby', MOBY_COLOR, 5);
  addPoints('bleeper', BLEEPER_COLOR, 5);

  loadBikes();
  setInterval(loadBikes, 60 * 1000);
});

// Bikes and stations: a circle for each one
function addPoints(id, color, size) {
  map.addSource(id, { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  map.addLayer({
    id: id,
    type: 'circle',
    source: id,
    paint: {
      'circle-color': color,
      'circle-radius': size,
      'circle-stroke-color': 'white',
      'circle-stroke-width': 1,
    },
  });
  map.on('click', id, (e) => showPopup(id, e));
  map.on('mouseenter', id, () => (map.getCanvas().style.cursor = 'pointer'));
  map.on('mouseleave', id, () => (map.getCanvas().style.cursor = ''));
}

// Zones: green/orange = you can ride and park, red = restricted
function addZones(id, color) {
  map.addSource(id, { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  map.addLayer({
    id: id,
    type: 'fill',
    source: id,
    layout: { visibility: 'none' }, // hidden until the checkbox is ticked
    paint: {
      'fill-color': ['case', ['get', 'allowed'], color, RED],
      'fill-opacity': 0.2,
      'fill-outline-color': ['case', ['get', 'allowed'], color, RED],
    },
  });
}

// 3. Load the data
async function getJSON(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error('HTTP ' + response.status);
  return response.json();
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Load one service. Try up to 3 times. If it fails, the others still load.
async function loadOne(id, url) {
  const count = document.getElementById(id + '-count');
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const data = await getJSON(url);
      map.getSource(id).setData(data);
      count.textContent = data.features.length;
      return;
    } catch (error) {
      console.error('Could not load ' + id + ', attempt ' + attempt, error);
      if (attempt === 3) count.textContent = '⚠ ' + error.message;
      else await wait(2000);
    }
  }
}

async function loadBikes() {
  await Promise.all([
    loadOne('bleeper', BLEEPER_BIKES),
    loadOne('moby', MOBY_BIKES),
    loadOne('dublinbikes', DUBLINBIKES_STATIONS),
  ]);
}

async function loadZones(id, url) {
  zonesLoaded[id] = true;
  const json = await getJSON(url);
  const zones = json.data.geofencing_zones;
  // A zone is "allowed" if you can end a ride (park) there
  zones.features.forEach((zone) => {
    zone.properties = { allowed: zone.properties.rules[0].ride_end_allowed };
  });
  map.getSource(id).setData(zones);
}

// 4. Popup when you click a bike or a station
function showPopup(id, e) {
  const p = e.features[0].properties;
  let text;
  if (id === 'dublinbikes') {
    text = `<b>DublinBikes</b><br>${p.name}<br>Bikes: ${p.num_bikes_available}<br>Free docks: ${p.num_docks_available}`;
  } else {
    const name = id === 'bleeper' ? 'Bleeper' : 'Moby';
    text = `<b>${name}</b><br>Bike ID: ${p.bike_id}`;
    if (p.current_range_meters) text += `<br>Range: ${Math.round(p.current_range_meters / 1000)} km`;
  }
  new maplibregl.Popup().setLngLat(e.lngLat).setHTML(text).addTo(map);
}

// 5. Checkboxes: show or hide a layer
document.querySelectorAll('#panel input').forEach((checkbox) => {
  checkbox.addEventListener('change', () => {
    const id = checkbox.id;
    map.setLayoutProperty(id, 'visibility', checkbox.checked ? 'visible' : 'none');

    // Zones are big files, so load them only the first time they are turned on
    if (checkbox.checked && id === 'bleeper-zones' && !zonesLoaded[id]) loadZones(id, BLEEPER_ZONES);
    if (checkbox.checked && id === 'moby-zones' && !zonesLoaded[id]) loadZones(id, MOBY_ZONES);
  });
});
