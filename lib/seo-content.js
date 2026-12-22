// City-guide editorial layer for SEO pages (lane A, 2026-12-21 audit fix).
// Hand-written, unique per city: every intro/area/venue note must fail
// the swap test (untrue if another city's name were pasted in) — the
// gate in seo-pages.js checks completeness + cross-city uniqueness
// before a page may be indexable. Qualitative local knowledge only:
// no capacities, prices, distances, or stats are claimed here. Venue
// names are real rooms that appear in Encore's registry / live lanes.
// Listings themselves stay fully dynamic; this is the stable layer
// around them. Editorial review date: 2026-12-21.
export const EDITORIAL_REVIEWED = "2026-12-21";

export const CITY_GUIDES = {
  phoenix: {
    metaVenues: "Crescent Ballroom, Valley Bar and The Rebel Lounge",
    intro: [
      "Phoenix live music is spread across a desert grid, not gathered in one entertainment district. A Friday can mean a downtown theater show, a punk bill on Indian School Road, and a Tempe dive-bar set, all starting within the same hour and none of them a short hop from each other. That spread is exactly why hearing the lineup first matters here: the drive is part of the decision, so the bill has to be worth it before you get in the car.",
      "The scene runs on small and mid-size rooms with strong personalities. Downtown has the polished rooms, Tempe has the scrappier college-town energy, and the local-first bars book the bills where next month's headliner is this month's opener. Encore lists the whole metro together, labeled by the city each show is actually in, so a Mesa or Tempe night never masquerades as a downtown one.",
    ],
    metro: "Listings cover the Phoenix metro by distance from central Phoenix, so Tempe, Mesa, Scottsdale and other Valley cities appear alongside Phoenix itself. Every row names the city the venue is in.",
    areas: [
      { name: "Downtown Phoenix", text: "The densest cluster: Crescent Ballroom and Valley Bar sit blocks apart, with The Van Buren and the arena-scale rooms nearby. This is where touring indie and bigger names land, and where you can realistically choose between two good bills on the same night." },
      { name: "Tempe and Mill Avenue", text: "The college-town side of the metro. Marquee Theatre handles the larger rock, metal and hip-hop bills just off Mill, while Yucca Tap Room down the road is the loud, local-first room where Phoenix bands cut their teeth." },
      { name: "Central Phoenix and Melrose", text: "Indian School Road and the Melrose District hold the clubhouse rooms: The Rebel Lounge for punk and indie, Thunderbird Lounge and its neighbors for local bills, trivia-adjacent bar nights and the occasional holiday pop-up. Smaller rooms, earlier sellouts, more local openers worth hearing." },
      { name: "Mesa and the East Valley", text: "Mesa Arts Center and the East Valley rooms pull theater and touring shows that skip downtown. It is a real drive from central Phoenix, which is why Encore labels these rows Mesa instead of folding them silently into Phoenix." },
    ],
    venues: [
      { name: "Crescent Ballroom", text: "Downtown's beloved mid-size room on 2nd Avenue: indie, punk and touring acts in an intimate hall with a patio that is half the reason people arrive early." },
      { name: "Valley Bar", text: "A basement hideaway downtown for intimate indie, folk and local bills. Capacity is cozy, so a good bill here is a buy-early bill." },
      { name: "The Rebel Lounge", text: "Phoenix's punk and indie clubhouse on Indian School Road, with all-ages energy and touring underground acts most weeks." },
      { name: "The Van Buren", text: "A historic downtown theater turned modern concert hall, for the bigger touring names that have outgrown the club rooms." },
      { name: "Marquee Theatre", text: "Tempe's long-running theater for rock, metal, hip-hop and EDM bills just off Mill Avenue." },
      { name: "Yucca Tap Room", text: "Tempe's dive-bar institution: loud, local-first shows and touring punk in a room with real history and no pretense." },
      { name: "Rhythm Room", text: "A Phoenix institution for blues, roots and Americana bills, the room to check when the night calls for a band that has been doing it for decades." },
    ],
    planning: "Phoenix is a driving city, and show nights are planned around that: check which part of the Valley a room is in before you commit, because Tempe-to-downtown is a different evening than downtown-to-downtown. Small rooms like Valley Bar and The Rebel Lounge can sell out on a good local bill, while the downtown theaters usually have door tickets except for the obvious big names. Summer shows start after the worst of the heat for a reason, and patios like Crescent Ballroom's are part of the night most of the year. Age limits vary by room and by night, so the listing's ticket page is the authority, not habit.",
    faq: [
      { q: "Where do most Phoenix shows happen?", a: "Downtown Phoenix and Tempe hold the densest clusters, with central Phoenix rooms like The Rebel Lounge and Thunderbird Lounge filling in the local-bill calendar. Encore labels every row with its actual city, so Tempe and Mesa shows are never disguised as downtown ones." },
      { q: "Why does the Phoenix page include Tempe and Mesa?", a: "Because that is how a night out here actually works: the metro's rooms are spread across the Valley and fans cross city lines for the right bill. Listings are gathered by distance from central Phoenix and each row names its city, so you can judge the drive before you buy." },
      { q: "Are there all-ages shows in Phoenix?", a: "Yes, regularly, especially at rooms like The Rebel Lounge and the downtown theaters, but it is set per show rather than per venue. Check the ticket link on the listing before bringing younger fans." },
      { q: "How does Encore help choose between Phoenix shows?", a: "The bills on this page are playable in the Encore app: press play on tonight's mix, or open a listing's date and play a single show's lineup, hear the openers you do not know yet, and only then spend money and drive time on the night that wins by ear." },
    ],
    tonightLine: "Tonight in the Valley usually means choosing a direction as much as a band, so hear the bills before you pick a side of town.",
    weekendLine: "Weekends are when downtown, Tempe and the East Valley all fire at once; the mix below is the fastest way to hear which cluster wins.",
  },
  louisville: {
    metaVenues: "Headliners Music Hall, Mercury Ballroom and Zanzabar",
    intro: [
      "Louisville punches above its size as a music town, and it does it in rooms with names locals actually use: Headliners, Mercury Ballroom, Zanzabar, the Palace. The calendar mixes touring indie and Americana with a deep bench of local bands, and because the city is compact, a good night often means two or three real options within a short drive of each other. Hearing the lineup first is how you pick between a room you know and a bill you do not, yet.",
      "This is also a city where the non-concert stuff is loud: holiday attractions, cavern light shows and themed bar nights crowd the same listings feeds as actual gigs. Encore separates those out below the music, labeled for what they are, so the concert count on this page means concerts.",
    ],
    metro: "Listings cover Louisville and its immediate Indiana shore across the Ohio River, gathered by distance from central Louisville. Rows name the city each venue is in.",
    areas: [
      { name: "Downtown and the Palace district", text: "Mercury Ballroom and the Louisville Palace anchor downtown touring shows, with the arena-scale Yum! Center for the biggest names. This is the part of town where a show night pairs easily with dinner before and a short walk after." },
      { name: "The Highlands and Bardstown Road", text: "The Highlands corridor is Louisville's going-out spine, and rooms like Headliners Music Hall sit just off it. Expect indie, Americana and local bills, plus the kind of crowd that shows up for openers." },
      { name: "Germantown and Schnitzelburg", text: "Zanzabar, Kaiju and their neighbors give the near-south neighborhoods a scrappier, local-first circuit: pinball, punk, metal and bills where the opener might be the best band of the night." },
      { name: "Across the river", text: "Jeffersonville and New Albany sit minutes away over the Ohio River bridges, and Encore includes their rooms when they fall inside the metro radius, labeled with their own city names rather than folded into Louisville." },
    ],
    venues: [
      { name: "Headliners Music Hall", text: "Louisville's workhorse mid-size room off Bardstown Road: touring indie, Americana and the local bills that graduate to it." },
      { name: "Mercury Ballroom", text: "The downtown room for touring acts a step below arena scale, with a proper stage and a crowd that came to listen." },
      { name: "Zanzabar", text: "Pinball bar meets live room in Germantown, booking punk, indie and metal bills with a loyal local following." },
      { name: "The Whirling Tiger", text: "A Butchertown room with a dance-floor heart, good for bills that blur gig and party." },
      { name: "The Louisville Palace", text: "The ornate historic theater downtown, where bigger touring names and seated shows land." },
      { name: "Kaiju", text: "A Germantown bar room for heavy, weird and local-first bills, the kind of place discovery actually happens." },
    ],
    planning: "Louisville nights are mercifully simple to plan: distances are short, parking near the Highlands and Germantown rooms is mostly street parking, and downtown shows pair with garages and dinner. The pinch point is sellouts at the mid-size rooms: a strong Headliners or Mercury Ballroom bill can go in advance, while bar rooms like Zanzabar and Kaiju are usually door-friendly unless the bill is stacked. Derby season scrambles every calendar in town, so late-April listings deserve a second look before you assume a room is dark.",
    faq: [
      { q: "Where do most Louisville shows happen?", a: "Downtown (Mercury Ballroom, the Palace), the Highlands corridor around Headliners, and the Germantown rooms like Zanzabar and Kaiju. The listings below label each venue's city, including the Indiana shore when a room there makes the metro cut." },
      { q: "Why are light shows and attractions listed separately?", a: "Because they are not concerts. Holiday light displays and similar attractions show up in the same feeds as gigs, so Encore moves them into a labeled 'also on' section, out of the concert count and out of the playable mix." },
      { q: "Do Louisville shows sell out in advance?", a: "The mid-size rooms can, especially Headliners and Mercury Ballroom on a strong touring bill. Smaller bar rooms are usually fine at the door. Each listing links its ticket source so you can check before you go." },
      { q: "How does Encore help choose a Louisville night?", a: "Press play and hear tonight's bills in order, openers included. In a city this size the best band of the night is often the one you had not heard of at breakfast." },
    ],
    tonightLine: "A Louisville night is usually a short drive and a real choice between rooms, so hear the bills before you pick a neighborhood.",
    weekendLine: "Weekends stack downtown touring shows against Highlands and Germantown local bills; the mix below sorts them by ear.",
  },
  denver: {
    metaVenues: "Ogden Theatre, Larimer Lounge and Mission Ballroom",
    intro: [
      "Denver's live-music map has a dense core and a long tail. The core is Colfax, RiNo and the downtown rooms, where a single Friday can offer a theater show, a club set and three local bills within a few miles. The tail runs to Boulder, Golden and the suburbs, and Encore labels those rows with their real cities instead of pretending everything is a short walk from Union Station. Hearing the lineup first is how you decide whether tonight is a neighborhood night or a drive.",
      "The scene leans indie, jam, electronic and Americana in roughly that order of visibility, with a jazz and roots undercurrent in rooms like Dazzle. It is also a market where the same show arrives from several ticket sources at once, so Encore dedupes the listings below: one row per show, one ticket link, resale labeled as resale.",
    ],
    metro: "Listings cover the Denver metro by distance from central Denver, which brings in Boulder, Aurora, Golden and other Front Range cities when their rooms fall inside the radius. Every row names its city.",
    areas: [
      { name: "Colfax corridor", text: "Ogden Theatre and the Bluebird anchor East Colfax, with Lost Lake Lounge and Hi-Dive handling the smaller bills nearby. This is the classic Denver show-night strip: theaters, clubs and late-night food on the same avenue." },
      { name: "RiNo and Larimer Street", text: "Larimer Lounge, Cervantes' and the warehouse-scale rooms give RiNo the city's densest small-room cluster, heavy on indie, electronic and local bills that sell out quietly." },
      { name: "Downtown and the Ballpark area", text: "Mission Ballroom, the Church and Club Vinyl cover the bigger dance and touring bills near downtown, while Dazzle keeps the jazz calendar honest a few blocks away." },
      { name: "Boulder and the northwest tail", text: "Fox Theatre and Boulder Theater pull a real calendar of their own, and Encore includes them labeled Boulder, because plenty of Denver fans make that drive for the right bill and nobody should discover the drive after buying." },
    ],
    venues: [
      { name: "Ogden Theatre", text: "The Colfax theater for touring indie and electronic bills a step below arena scale, sightlines and sound both a cut above club level." },
      { name: "Larimer Lounge", text: "RiNo's small-room staple: local bills, touring underground acts and the occasional show that sells out before you hear about it." },
      { name: "Mission Ballroom", text: "The modern room near downtown built for dance and big touring productions, with a floor that moves." },
      { name: "Hi-Dive", text: "A South Broadway dive with a serious booking hand: punk, indie and local bills in a room that feels like a secret." },
      { name: "Cervantes' Masterpiece Ballroom", text: "The RiNo ballroom for jam, funk and electronic bills, often with its smaller Other Side room running a second calendar the same night." },
      { name: "Dazzle Jazz", text: "Denver's jazz room, running listening-room sets most nights of the week while the rest of the city argues about indie." },
      { name: "Fox Theatre", text: "Boulder's beloved Hill theater, included here labeled Boulder because its calendar is worth the drive and its rows should say so." },
    ],
    planning: "Denver planning is mostly about which cluster you are committing to. Colfax and RiNo nights can stay on foot or a short rideshare once you are there; Boulder and Golden shows are a drive, and winter weather on that drive is a real variable. Theater bills at the Ogden and Mission Ballroom sell in advance, small RiNo rooms sell out without much warning, and club nights at the Church or Club Vinyl run late. Altitude is not a joke for visiting friends: a late, loud night hits harder at a mile up.",
    faq: [
      { q: "Where do most Denver shows happen?", a: "The Colfax corridor, RiNo's Larimer Street cluster and downtown hold most of the calendar. Boulder rooms like the Fox Theatre appear too, labeled Boulder, because the metro radius includes them and fans do make that drive." },
      { q: "Why did the same show used to appear three times?", a: "Denver shows arrive from several ticket sources at once, sometimes under name variants of the same act and room. Encore now merges those into one row per show and keeps a single ticket link, with resale sources labeled." },
      { q: "Are club nights and comedy counted as concerts here?", a: "No. Themed club nights without a named performer, comedy and similar listings are moved to a labeled 'also on' section, out of the concert count and the playable mix. Named DJ sets still count as music." },
      { q: "How does Encore help choose a Denver night?", a: "Play tonight's mix and hear the competing bills back to back, then decide whether the winner is worth a Colfax walk or a Boulder drive before you spend anything." },
    ],
    tonightLine: "Denver tonight is a choice of clusters as much as bands, so hear the bills before you commit to Colfax, RiNo or the drive to Boulder.",
    weekendLine: "Weekends are when Colfax theaters, RiNo small rooms and Boulder all compete; the mix below hears them in one pass.",
  },
  tucson: {
    metaVenues: "Rialto Theatre, Club Congress and 191 Toole",
    intro: [
      "Tucson is a music town with a long memory and a small map. The Rialto and the Fox hold the historic-theater end, Club Congress and 191 Toole hold the downtown club end, and rooms like La Rosa and the Century Room keep jazz, roots and borderlands sounds on the calendar most nights. Because the city is compact, the question on a good night is rarely whether something is on; it is which of three good rooms gets your evening. Hearing the lineup first settles it.",
      "The borderlands influence is real and audible: cumbia, Tejano, folk and desert rock share bills here in a way that does not happen in Phoenix. Encore lists Tucson on its own, not as a Phoenix suburb page, because the scene, the rooms and the drive are all their own.",
    ],
    metro: "Listings cover Tucson and its near suburbs by distance from central Tucson. Rows name the city each venue is in.",
    areas: [
      { name: "Downtown and Congress Street", text: "Club Congress, 191 Toole, the Rialto and the Fox Tucson Theatre sit within a few downtown blocks, making this the easiest cluster in Arizona to venue-hop on foot." },
      { name: "Fourth Avenue", text: "The avenue's bars and small rooms feed the local scene, with Groundworks giving younger and all-ages bills a home nearby." },
      { name: "Midtown and the east side", text: "La Rosa and the Century Room carry the jazz, roots and listening-room calendar away from downtown, the rooms to check when the night calls for sitting down and actually hearing it." },
      { name: "The university and beyond", text: "Centennial Hall and the arena-scale rooms handle the big touring and university calendar, a different night out from the club circuit and labeled as such in the listings." },
    ],
    venues: [
      { name: "Rialto Theatre", text: "Downtown's historic theater for touring indie, rock and roots bills, the room where Tucson's bigger club shows land." },
      { name: "Club Congress", text: "The Hotel Congress club: dance nights, touring acts and local bills in the middle of downtown's nightlife." },
      { name: "191 Toole", text: "The Rialto's smaller sibling room for punk, indie and local bills that want a floor, not seats." },
      { name: "Fox Tucson Theatre", text: "The restored downtown movie palace for seated touring shows, comedy-adjacent bills and the nights that call for a marquee." },
      { name: "La Rosa", text: "A midtown listening room with a roots and borderlands lean, where the calendar rewards checking even when you know none of the names." },
      { name: "Groundworks", text: "Tucson's all-ages, community-run room, and the first place to look for the next local band before anyone else books them." },
      { name: "The Century Room", text: "Midtown's jazz and listening room with a near-nightly calendar, the sitting-down-and-hearing-it end of Tucson's week." },
    ],
    planning: "Tucson nights are easy on logistics: downtown rooms cluster tightly enough to walk between, parking is rarely the hard part, and most club bills are door-friendly unless a touring name is attached. The Rialto and Fox sell in advance for the obvious shows. Summer heat pushes start times later and patios into the plan; monsoon season can rearrange an outdoor night with an hour's notice, so check the listing again before you leave.",
    faq: [
      { q: "Where do most Tucson shows happen?", a: "Downtown, around Congress Street: the Rialto, Club Congress, 191 Toole and the Fox are all within a short walk. Midtown rooms like La Rosa and the Century Room carry the listening-room calendar." },
      { q: "Is Tucson just part of the Phoenix page?", a: "No. Tucson has its own scene, rooms and sound, so it gets its own guide and its own listings, gathered by distance from central Tucson rather than folded into the Valley." },
      { q: "Are there all-ages shows in Tucson?", a: "Yes: Groundworks is built for them, and downtown rooms run all-ages bills regularly. It is set per show, so check the ticket link on the listing." },
      { q: "How does Encore help choose a Tucson night?", a: "Play the mix, hear the openers, and pick the room by ear. In a compact city the best bill and the closest bill are often different, and now you can tell before you go." },
    ],
    tonightLine: "Tucson tonight is usually three good rooms within a short drive, so hear the bills before you pick a side of downtown.",
    weekendLine: "Weekends stack downtown club bills against midtown listening rooms; the mix below hears both in one pass.",
  },
  cincinnati: {
    metaVenues: "Bogart's, Taft Theatre and Southgate House Revival",
    intro: [
      "Cincinnati's music map is really two maps stitched by the Ohio River. On the Ohio side: Bogart's near the university, Taft Theatre downtown, Ludlow Garage in Clifton. Across the bridges in Newport and Covington, Kentucky: Southgate House Revival's stacked rooms and the MegaCorp Pavilion. Locals treat it as one scene, and Encore lists it that way, with every row labeled by its real city so a Newport night never pretends to be a downtown one.",
      "The sound runs rock, indie, Americana and hip-hop in roughly equal rotation, with a deep local bench that fills the small rooms between touring bills. Because the river splits the calendar, hearing the lineup first is how you decide which bank of the river gets your night.",
    ],
    metro: "Listings cover Cincinnati and the Kentucky river cities by distance from central Cincinnati, so Newport and Covington rooms appear alongside Ohio ones, each row labeled with its city.",
    areas: [
      { name: "Downtown and Over-the-Rhine", text: "Taft Theatre and the downtown rooms handle touring bills, with Over-the-Rhine's bars and small stages filling in local nights a short walk away." },
      { name: "Clifton and the university", text: "Bogart's and Ludlow Garage anchor the Clifton side: student crowds, touring rock and indie, and the bills most likely to sell out on a weeknight." },
      { name: "Newport and Covington, Kentucky", text: "Southgate House Revival runs several rooms under one roof across the river, and MegaCorp Pavilion handles the bigger outdoor-season bills. It is minutes from downtown and a different state, which the listings say out loud." },
      { name: "The suburbs and the tail", text: "Rooms in West Chester, Fairfield and beyond appear when they fall inside the metro radius, labeled with their own cities so the drive is part of the decision." },
    ],
    venues: [
      { name: "Bogart's", text: "The Clifton room by the university for touring rock, indie and hip-hop, with a floor that has seen generations of Cincinnati shows." },
      { name: "Taft Theatre", text: "Downtown's historic theater for seated touring bills and the bigger names that skip the clubs." },
      { name: "Southgate House Revival", text: "Newport's multi-room church-turned-venue: sanctuary, ballroom and lounge calendars running under one roof across the river." },
      { name: "Ludlow Garage", text: "Clifton's listening room in a former garage, booking roots, jazz and singer-songwriter bills for a seated crowd." },
      { name: "MegaCorp Pavilion", text: "Newport's riverfront pavilion for the larger touring bills, especially in outdoor season." },
      { name: "Memorial Hall", text: "The Over-the-Rhine hall for theater, roots and special-event bills in a room with real history." },
    ],
    planning: "Plan a Cincinnati night by bank of the river first: downtown and Clifton pair with garages and street parking, while Newport nights mean a bridge and Kentucky parking lots, still an easy trip but a deliberate one. Bogart's and Taft bills sell in advance; Southgate House's smaller rooms are usually door-friendly and reward arriving for openers. Riverfront weather matters for pavilion season, and the listing's ticket page is the authority on age limits, which vary by room.",
    faq: [
      { q: "Why does the Cincinnati page include Kentucky venues?", a: "Because the scene does. Newport and Covington rooms like Southgate House Revival sit across the Ohio River minutes from downtown, and locals treat both banks as one calendar. Every row is labeled with its actual city and state." },
      { q: "Where do most Cincinnati shows happen?", a: "Downtown and Over-the-Rhine, Clifton around Bogart's and Ludlow Garage, and across the river in Newport. The listings below group them by day with cities labeled." },
      { q: "How does this page relate to Louisville?", a: "The two cities share a touring corridor along the Ohio River, and plenty of fans make the drive both ways for the right bill. Each city keeps its own guide and listings; the links below cross between them." },
      { q: "How does Encore help choose a Cincinnati night?", a: "Play tonight's mix and hear both banks of the river in one pass, then spend the bridge crossing on the bill that won by ear." },
    ],
    tonightLine: "Cincinnati tonight is a choice of river banks as much as bands, so hear the bills before you pick a bridge.",
    weekendLine: "Weekends stack Clifton, downtown and Newport bills against each other; the mix below hears all three.",
  },
  "colorado-springs": {
    metaVenues: "Black Sheep, Pikes Peak Center and Vultures",
    intro: [
      "Colorado Springs runs a smaller, scrappier calendar than Denver, and that is its charm: the Black Sheep for punk and indie, Vultures and Lulu's for local bills, Pikes Peak Center for the seated touring shows, and a brewery-and-bar circuit that keeps weeknights alive. It is close enough to Denver that fans drive both ways, and distinct enough that its own page, with its own rooms, is the honest way to list it.",
      "Because the calendar is thinner than a big metro's, a single good bill can be the whole night, and missing it because you had not heard the opener is the local failure mode. Hearing the lineup first fixes exactly that.",
    ],
    metro: "Listings cover Colorado Springs and its near suburbs by distance from the city center, with outlying rows labeled by their real city.",
    areas: [
      { name: "Downtown Colorado Springs", text: "Lulu's Downtown, Vultures and the downtown bars hold the local-bill core, walkable once you are parked and heavy on punk, indie and metal." },
      { name: "The Black Sheep and the Platte corridor", text: "The Black Sheep anchors the east-of-downtown club calendar, the room where touring underground bills land on their way through Colorado." },
      { name: "Pikes Peak Center and the theater end", text: "Pikes Peak Center and the Phil Long Music Hall handle seated and larger touring shows, a different night from the club circuit and labeled as such." },
      { name: "The Denver question", text: "Plenty of Springs fans drive to Denver for big bills, and Encore's Denver guide is linked below for those nights. This page stays honest about what is actually on in the Springs." },
    ],
    venues: [
      { name: "Black Sheep", text: "The Springs' defining club room: punk, indie, metal and touring underground bills in a space built for loud." },
      { name: "Vultures", text: "A downtown room for local and touring bills with a heavy, weird streak, the discovery end of the calendar." },
      { name: "Lulu's Downtown", text: "A downtown bar room keeping weeknight local bills alive, the kind of place a scene actually runs on." },
      { name: "Pikes Peak Center", text: "The downtown performing-arts hall for seated touring shows, orchestral nights and bigger names." },
      { name: "Phil Long Music Hall", text: "The larger hall at Bourbon Brothers for touring country, rock and tribute-scale bills." },
      { name: "Sunshine Studios Live", text: "A local room with a long memory for metal, punk and all-ages-leaning bills." },
    ],
    planning: "Springs nights are simple to plan and easy to underestimate: downtown parking is manageable, club bills are usually door-friendly, and the theater shows at Pikes Peak Center are the ones to buy ahead. The real planning question is Denver: if nothing here grabs you, the drive north is the backup plan, and the Denver guide below hears that calendar too. Winter weather on I-25 decides some nights, so check conditions before committing to the drive either way.",
    faq: [
      { q: "Where do most Colorado Springs shows happen?", a: "Downtown rooms like Vultures and Lulu's, the Black Sheep east of downtown, and Pikes Peak Center for theater bills. Listings below label every venue's city." },
      { q: "Is this just part of the Denver page?", a: "No. The Springs has its own rooms and scene, so it gets its own guide. Denver is linked for the nights when the drive north is the right call." },
      { q: "Why is the calendar shorter than Denver's?", a: "It is a smaller scene, and this page shows what is actually on rather than padding the count. When the week is thin, the page says so and points at the weekend and at Denver." },
      { q: "How does Encore help choose a Springs night?", a: "Play the mix and hear the whole local calendar in a few minutes, openers included, so the one great bill of the week does not slip past unheard." },
    ],
    tonightLine: "A Springs night can hinge on one good bill, so hear the whole calendar before you decide it is a quiet one.",
    weekendLine: "Weekends are when the Springs calendar stacks up against the Denver drive; the mix below hears the home side first.",
  },
  albuquerque: {
    metaVenues: "Launchpad, KiMo Theatre and Sister",
    intro: [
      "Albuquerque's live-music center of gravity is downtown: Launchpad and Sister for club bills, the KiMo Theatre for the historic-room nights, and Revel for the bigger touring productions. Around that core sits a borderlands and roots calendar, casino showrooms on the edges, and a local scene that keeps weeknights honest. It is the Southwest cluster's third city, distinct from Phoenix and Tucson in sound and rooms, and listed on its own terms here.",
      "The calendar can run hot and cold by week, which is exactly when hearing the lineup matters: a thin week with one great bill beats a busy week of maybes, if you can tell which is which before you leave the house.",
    ],
    metro: "Listings cover Albuquerque and its near suburbs by distance from central Albuquerque, with casino and outlying rows labeled by their real city.",
    areas: [
      { name: "Downtown Albuquerque", text: "Launchpad, Sister and the KiMo Theatre sit in the downtown core, the walkable cluster where most club and theater nights happen." },
      { name: "Revel and the bigger rooms", text: "Revel Entertainment Center and the Kiva Auditorium handle larger touring productions, a step up in scale from the downtown clubs." },
      { name: "Nob Hill and the east side", text: "Bars and small rooms along Central Avenue feed the local scene east of downtown, the discovery end of the calendar." },
      { name: "Casino showrooms and the edges", text: "Route 66, Isleta and the other casino rooms book touring and legacy acts on the metro's edges, labeled with their locations so the drive is explicit." },
    ],
    venues: [
      { name: "Launchpad", text: "Downtown's defining club room: punk, indie, metal and touring underground bills on a floor with history." },
      { name: "Sister", text: "A downtown bar room for local bills, dance nights and the shows that blur gig and party." },
      { name: "KiMo Theatre", text: "The historic Pueblo Deco theater downtown, for seated touring shows in one of the prettiest rooms in the Southwest." },
      { name: "Revel Entertainment Center", text: "The larger room for touring productions that outgrow the downtown clubs." },
      { name: "The Outpost Performance Space", text: "A listening room for jazz, folk and roots bills, where the calendar rewards the curious." },
      { name: "Kiva Auditorium", text: "The convention-center auditorium for theater-scale touring shows downtown." },
    ],
    planning: "Albuquerque nights cluster downtown, so parking once and walking between Launchpad, Sister and the KiMo is a realistic plan; Revel and the casino rooms are drives, and the listings label them so. Club bills are usually door-friendly, theater and Revel shows sell ahead, and balloon-fiesta season scrambles hotel and traffic math across the whole city. High-desert evenings cool off fast after sunset, which matters for any outdoor or patio bill.",
    faq: [
      { q: "Where do most Albuquerque shows happen?", a: "Downtown: Launchpad, Sister and the KiMo Theatre form the core cluster, with Revel and the casino showrooms handling bigger bills on the edges, labeled by location." },
      { q: "Why does the calendar vary so much week to week?", a: "Albuquerque is a routing city between bigger Southwest stops, so some weeks stack touring bills and others lean on the local scene. This page shows the real count and says when a week is thin rather than padding it." },
      { q: "How does Albuquerque connect to Phoenix and Tucson?", a: "The three form Encore's Southwest cluster, and touring bills often route through all of them. Each city keeps its own guide; links below cross between them for road-trip nights." },
      { q: "How does Encore help choose an Albuquerque night?", a: "Play the mix, hear the openers, and pick downtown club, theater or casino drive by ear instead of by guesswork." },
    ],
    tonightLine: "Albuquerque tonight usually means downtown clubs against one bigger room, so hear the bills before you pick a scale.",
    weekendLine: "Weekends stack downtown club bills against theater and casino nights; the mix below hears them in one pass.",
  },
};
