// The best things to see in Kutch. Positions come from the map data (Overture places and
// OpenStreetMap lakes and roads); those marked `approx` are estimates and may be off a little.
// `zoom` is how far out the camera stops: 1 is street level, 10 shows a few kilometres.
export const SIGHTS = [
  {
    name: 'White Rann, Dhordo',
    lat: 23.84116, lon: 69.52248, tag: 'Salt desert', zoom: 10,
    blurb: 'The Great Rann of Kutch. After the monsoon water dries, the ground is a white salt crust to the horizon. The Rann Utsav tent city is held at Dhordo every winter.',
  },
  {
    name: 'Kalo Dungar (Black Hill)',
    lat: 23.9367, lon: 69.81436, tag: 'Viewpoint', zoom: 6,
    blurb: 'The highest point in Kutch at 462 m, with a wide view over the Great Rann and a Dattatreya temple at the top.',
  },
  {
    name: 'Road to Heaven',
    lat: 23.8145, lon: 69.9633, tag: 'Drive', zoom: 16,
    blurb: 'The straight road across the Rann towards Khadir Bet and Dholavira, with white salt flats and shallow water on both sides.',
  },
  {
    name: 'Dholavira',
    lat: 23.88502, lon: 70.21625, tag: 'UNESCO site', zoom: 3,
    blurb: 'A city of the Indus Valley (Harappan) civilisation on Khadir Bet island, known for its stone reservoirs. A UNESCO World Heritage Site since 2021.',
  },
  {
    name: 'Aina Mahal and Prag Mahal',
    lat: 23.25508, lon: 69.66852, tag: 'Palace',
    blurb: "Bhuj's old palace complex: the 18th-century Aina Mahal, the hall of mirrors, and the 19th-century Prag Mahal with its clock tower.",
  },
  {
    name: 'Hamirsar Lake',
    lat: 23.25228, lon: 69.66437, tag: 'Lake', zoom: 1.6,
    blurb: 'The lake in the middle of Bhuj, built by the Jadeja rulers. The walk around it is where the town spends its evenings.',
  },
  {
    name: 'Kutch Museum',
    lat: 23.24873, lon: 69.66629, tag: 'Museum',
    blurb: 'The oldest museum in Gujarat, founded in 1877: Kshatrapa inscriptions, Kutchi textiles, coins and tribal crafts.',
  },
  {
    name: 'Swaminarayan Temple, Bhuj',
    lat: 23.24623, lon: 69.66459, tag: 'Temple',
    blurb: 'White marble temple near Hamirsar Lake, rebuilt after the 2001 earthquake.',
  },
  {
    name: 'Smritivan Earthquake Memorial',
    lat: 23.24114, lon: 69.69481, tag: 'Memorial', zoom: 2.5,
    blurb: 'Memorial and museum on Bhujio hill for the people who died in the 2001 Gujarat earthquake.',
  },
  {
    name: 'Vande Mataram Memorial, Bhujodi',
    lat: 23.21885, lon: 69.73656, tag: 'Memorial', zoom: 2,
    blurb: "A museum of India's freedom struggle in a building modelled on Parliament House, at Bhujodi, the weavers' village near Bhuj.",
  },
  {
    name: 'Mandvi Beach',
    lat: 22.82262, lon: 69.34338, tag: 'Beach', zoom: 2.5,
    blurb: 'A long sandy beach on the Gulf of Kutch with windmills, camel rides and food stalls. Mandvi is also known for building wooden ships.',
  },
  {
    name: 'Vijay Vilas Palace',
    lat: 22.83409, lon: 69.28475, tag: 'Palace', zoom: 2.5,
    blurb: 'Red sandstone summer palace of the rulers of Kutch from the 1920s, set in gardens above its own beach west of Mandvi.',
  },
  {
    name: 'Jesal Toral Samadhi, Anjar',
    lat: 23.11857, lon: 70.03164, tag: 'Shrine',
    blurb: 'Shrine to Jesal and Toral, the outlaw and the saint of a well-known Kutchi legend.',
  },
  {
    name: 'Bhadreshwar Jain Tirth',
    lat: 22.91193, lon: 69.90396, tag: 'Temple', zoom: 2.5,
    blurb: 'An old Jain pilgrimage site near the coast between Mundra and Gandhidham, rebuilt after the 2001 earthquake.',
  },
  {
    name: 'Kandla Port',
    lat: 23.00914, lon: 70.22086, tag: 'Port', zoom: 5,
    blurb: "Deendayal Port at Kandla, one of India's largest ports by cargo, on Kandla Creek at the head of the Gulf of Kutch.",
  },
  {
    name: 'Mata no Madh',
    lat: 23.5413, lon: 68.94876, tag: 'Temple', zoom: 2,
    blurb: 'Temple of Ashapura Mata, the family goddess of the Jadeja rulers of Kutch. Thousands of pilgrims walk here at Navratri.',
  },
  {
    name: 'Chari-Dhand Wetland',
    lat: 23.56286, lon: 69.41277, tag: 'Birds', zoom: 14,
    blurb: 'A seasonal wetland at the edge of the Banni grasslands. Flamingos, cranes and many other birds come in winter.',
  },
  {
    name: 'Narayan Sarovar and Koteshwar',
    lat: 23.68772, lon: 68.52767, tag: 'Pilgrimage', zoom: 3.5,
    blurb: 'One of the five holy lakes of Hinduism, and the Koteshwar Shiva temple on the shore near the western tip of India.',
  },
  {
    name: 'Lakhpat Fort',
    lat: 23.82682, lon: 68.77812, tag: 'Fort', zoom: 3,
    blurb: 'A walled port town of the 18th century, almost empty since the Indus changed course after the 1819 earthquake. The 7 km fort wall and a historic gurdwara still stand.',
  },
]

export function sightPos(center, s) {
  const R = 6378137
  const k = Math.cos((center.lat * Math.PI) / 180)
  return [((s.lon - center.lon) * Math.PI) / 180 * R * k, -((s.lat - center.lat) * Math.PI) / 180 * R]
}
