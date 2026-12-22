// Venue directory DATA only: name/coords/calendar URL/type.
// Events are fetched/parsed/cached at runtime per browse/checker;
// new shows appear without a deploy. Adding a venue = adding a row.
// Feed types: squarespace-events | ical | jsonld | jsonld-detail | rss | wlcr-json
// feed:null = honest no-feed (alias + submit-a-show coverage).
const M = {
  phoenix:["phoenix|AZ","tempe|AZ","mesa|AZ","scottsdale|AZ","glendale|AZ","avondale|AZ","chandler|AZ","gilbert|AZ","peoria|AZ","surprise|AZ","goodyear|AZ","buckeye|AZ","queen creek|AZ","fountain hills|AZ","cave creek|AZ","apache junction|AZ","maricopa|AZ","casa grande|AZ"],
  tucson:["tucson|AZ","oro valley|AZ","marana|AZ","sahuarita|AZ","vail|AZ","green valley|AZ"],
  denver:["denver|CO","aurora|CO","lakewood|CO","arvada|CO","westminster|CO","thornton|CO","centennial|CO","littleton|CO","englewood|CO","boulder|CO","longmont|CO","lafayette|CO","louisville|CO"],
  saltlake:["salt lake city|UT","west valley city|UT","sandy|UT","ogden|UT","provo|UT","orem|UT","lehi|UT","draper|UT","murray|UT","bountiful|UT"],
  vegas:["las vegas|NV","henderson|NV","north las vegas|NV","paradise|NV","spring valley|NV"],
  louisville:["louisville|KY","jeffersonville|IN","new albany|IN","clarksville|IN","st matthews|KY"],
  nashville:["nashville|TN","madison|TN","franklin|TN","brentwood|TN","murfreesboro|TN","hendersonville|TN","gallatin|TN","smyrna|TN","mount juliet|TN"],
  indianapolis:["indianapolis|IN","carmel|IN","fishers|IN","noblesville|IN","greenwood|IN","lawrence|IN","speedway|IN","beech grove|IN"],
  austin:["austin|TX","round rock|TX","cedar park|TX","pflugerville|TX","san marcos|TX","georgetown|TX","leander|TX","kyle|TX","buda|TX"],
  dallas:["dallas|TX","fort worth|TX","arlington|TX","plano|TX","garland|TX","irving|TX","denton|TX","mckinney|TX","frisco|TX","richardson|TX","carrollton|TX","lewisville|TX"],
  houston:["houston|TX","pasadena|TX","pearland|TX","sugar land|TX","katy|TX","the woodlands|TX","humble|TX","spring|TX","cypress|TX"],
  chicago:["chicago|IL","evanston|IL","oak park|IL","skokie|IL","cicero|IL","berwyn|IL","naperville|IL","aurora|IL","joliet|IL","schaumburg|IL"],
  milwaukee:["milwaukee|WI","cudahy|WI","wauwatosa|WI","west allis|WI","greenfield|WI","oak creek|WI","south milwaukee|WI","shorewood|WI","whitefish bay|WI","racine|WI","kenosha|WI"],
  minneapolis:["minneapolis|MN","st paul|MN","saint paul|MN","bloomington|MN","brooklyn park|MN","plymouth|MN","woodbury|MN","maple grove|MN","eden prairie|MN","eagan|MN","roseville|MN"],
  losangeles:["los angeles|CA","long beach|CA","glendale|CA","pasadena|CA","santa monica|CA","burbank|CA","inglewood|CA","torrance|CA","pomona|CA","anaheim|CA","santa ana|CA","irvine|CA","huntington beach|CA","fullerton|CA","garden grove|CA","costa mesa|CA","newport beach|CA"],
  sandiego:["san diego|CA","chula vista|CA","oceanside|CA","escondido|CA","carlsbad|CA","vista|CA","san marcos|CA","el cajon|CA","la jolla|CA","encinitas|CA","national city|CA","la mesa|CA"],
  newyork:["new york|NY","brooklyn|NY","queens|NY","bronx|NY","staten island|NY","jersey city|NJ","hoboken|NJ","newark|NJ","yonkers|NY","ridgewood|NY","astoria|NY","harlem|NY","montclair|NJ"],
  philadelphia:["philadelphia|PA","camden|NJ","chester|PA","norristown|PA","upper darby|PA","bensalem|PA","king of prussia|PA","wilmington|DE"],
  seattle:["seattle|WA","tacoma|WA","bellevue|WA","kent|WA","renton|WA","federal way|WA","kirkland|WA","redmond|WA","everett|WA","olympia|WA","bremerton|WA"],
  portland:["portland|OR","gresham|OR","beaverton|OR","hillsboro|OR","vancouver|WA","tigard|OR","lake oswego|OR","milwaukie|OR","oregon city|OR"],
  atlanta:["atlanta|GA","decatur|GA","sandy springs|GA","roswell|GA","marietta|GA","smyrna|GA","east point|GA","college park|GA","dunwoody|GA","brookhaven|GA","alpharetta|GA","kennesaw|GA"],
  charlotte:["charlotte|NC","concord|NC","gastonia|NC","huntersville|NC","matthews|NC","mint hill|NC","rock hill|SC","fort mill|SC"],
  raleigh:["raleigh|NC","durham|NC","chapel hill|NC","carrboro|NC","cary|NC","apex|NC","wake forest|NC","garner|NC"],
  detroit:["detroit|MI","hamtramck|MI","dearborn|MI","warren|MI","sterling heights|MI","troy|MI","southfield|MI","royal oak|MI","ferndale|MI","ann arbor|MI","livonia|MI","pontiac|MI"],
  cleveland:["cleveland|OH","cleveland heights|OH","lakewood|OH","parma|OH","euclid|OH","mentor|OH","akron|OH","canton|OH","elyria|OH","lorain|OH"],
  columbus:["columbus|OH","dublin|OH","westerville|OH","gahanna|OH","reynoldsburg|OH","hilliard|OH","grove city|OH","upper arlington|OH","newark|OH"],
  pittsburgh:["pittsburgh|PA","millvale|PA","mt lebanon|PA","bethel park|PA","monroeville|PA","cranberry township|PA","greensburg|PA","washington|PA"],
  boston:["boston|MA","cambridge|MA","somerville|MA","quincy|MA","newton|MA","waltham|MA","malden|MA","medford|MA","brookline|MA","arlington|MA","watertown|MA","chelsea|MA","everett|MA","revere|MA","lynn|MA","salem|MA"],
  dc:["washington|DC","arlington|VA","alexandria|VA","bethesda|MD","silver spring|MD","college park|MD","hyattsville|MD","falls church|VA","fairfax|VA","reston|VA","rockville|MD","gaithersburg|MD"],
  miami:["miami|FL","miami beach|FL","fort lauderdale|FL","hollywood|FL","hialeah|FL","coral gables|FL","doral|FL","kendall|FL","west palm beach|FL","boca raton|FL","pompano beach|FL","davie|FL"],
  sfbay:["san francisco|CA","oakland|CA","berkeley|CA","san jose|CA","daly city|CA","richmond|CA","hayward|CA","fremont|CA","sunnyvale|CA","santa clara|CA","palo alto|CA","mountain view|CA","redwood city|CA","san rafael|CA","vallejo|CA","concord|CA","walnut creek|CA","alameda|CA","san leandro|CA","south san francisco|CA"],
  kansascity:["kansas city|MO","kansas city|KS","overland park|KS","olathe|KS","independence|MO","lee's summit|MO","shawnee|KS","lenexa|KS","lawrence|KS","leavenworth|KS"],
  stlouis:["st louis|MO","saint louis|MO","university city|MO","clayton|MO","florissant|MO","chesterfield|MO","st charles|MO","belleville|IL","east st louis|IL","o'fallon|MO"],
  neworleans:["new orleans|LA","metairie|LA","kenner|LA","gretna|LA","slidell|LA","covington|LA","marrero|LA","chalmette|LA"],
  hudson:["kingston|NY","poughkeepsie|NY","newburgh|NY","beacon|NY","hudson|NY","catskill|NY","woodstock|NY","saugerties|NY","new paltz|NY"],
  saratoga:["saratoga springs|NY","albany|NY","schenectady|NY","troy|NY","clifton park|NY","glens falls|NY"],
  salisbury:["salisbury|MD","ocean city|MD","princess anne|MD","berlin|MD"],
  blacksburg:["blacksburg|VA","christiansburg|VA","radford|VA"],
  fargo:["fargo|ND","moorhead|MN","west fargo|ND"],
  lawrence:["lawrence|KS","kansas city|MO","kansas city|KS","topeka|KS","olathe|KS"],
  iowacity:["iowa city|IA","coralville|IA","north liberty|IA","cedar rapids|IA"],
  reno:["reno|NV","sparks|NV","carson city|NV"],
  fresno:["fresno|CA","clovis|CA","visalia|CA","madera|CA"],
  eugene:["eugene|OR","springfield|OR","corvallis|OR"],
};
const V=(slug,name,city,state,lat,lng,metro,feed,site,aliases=[])=>({slug,name,aliases,city,state,lat,lng,metroCities:M[metro],feed,site});
const SQ=(url)=>({type:"squarespace-events",url});
const JL=(url,extra={})=>({type:"jsonld",url,...extra});
const JD=(url,linkPattern,extra={})=>({type:"jsonld-detail",url,linkPattern,...extra});
const IC=(url,extra={})=>({type:"ical",url,...extra});

export const VENUE_DATA = [
 // Phoenix / Tucson
 V("yucca-tap-room","Yucca Tap Room","Tempe","AZ",33.393,-111.941,"phoenix",SQ("https://yuccatap.com/events"),"https://yuccatap.com",["Yucca","The Yucca Tap Room"]),
 V("thunderbird-lounge","Thunderbird Lounge","Phoenix","AZ",33.488,-112.082,"phoenix",JL("https://thunderbirdloungephx.com/events.html"),"https://thunderbirdloungephx.com"),
 V("the-blooze-bar","The Blooze Bar","Phoenix","AZ",33.595,-112.014,"phoenix",null,"https://thebloozebar.com",["The Blooze","Blooze Bar","Blooze"]),
 V("time-out-lounge","Time Out Lounge","Tempe","AZ",33.395,-111.939,"phoenix",null,null,["Timeout Lounge"]),
 V("pho-cao","Pho Cao","Scottsdale","AZ",33.466,-111.921,"phoenix",null,null,["Phở Cao","Pho Cao Music Restaurant and Bar","Pho Cao Restaurant"]),
 V("the-van-buren","The Van Buren","Phoenix","AZ",33.451,-112.079,"phoenix",null,null,["Van Buren","Vanburen"]),
 V("groundworks","Groundworks","Tucson","AZ",32.250,-110.925,"tucson",SQ("https://www.groundworkstucson.com/events"),"https://www.groundworkstucson.com",["Groundworks Tucson","GWX"]),
 // Louisville / Indianapolis
 V("headliners-louisville","Headliners Music Hall","Louisville","KY",38.251,-85.724,"louisville",JL("https://headlinerslouisville.com/events"),"https://headlinerslouisville.com",["Headliners"]),
 V("portal-louisville","Portal","Louisville","KY",38.262,-85.775,"louisville",null,"https://portal-louisville.com",["PVRTAL","Artportal"]),
 V("kaiju","Kaiju","Louisville","KY",38.233,-85.737,"louisville",null,"https://kaijubar.com",["Kaiju Bar"]),
 V("black-circle","Black Circle","Indianapolis","IN",39.840,-86.124,"indianapolis",SQ("https://www.blackcirclebrewing.com/events"),"https://www.blackcirclebrewing.com"),
 V("state-street-pub","State Street Pub","Indianapolis","IN",39.770,-86.130,"indianapolis",SQ("https://statestreetpubindy.com/events"),"https://statestreetpubindy.com",["SSP"]),
 V("white-rabbit-cabaret","The White Rabbit Cabaret","Indianapolis","IN",39.752,-86.139,"indianapolis",SQ("https://www.whiterabbitcabaret.com/calendar"),"https://whiterabbitcabaret.com",["White Rabbit Cabaret"]),
 // Chicago / Milwaukee / Minneapolis
 V("the-burlington","The Burlington","Chicago","IL",41.925,-87.713,"chicago",SQ("https://theburlingtonbar.com/shows"),"https://theburlingtonbar.com",["Burlington Bar"]),
 V("x-ray-arcade","X-Ray Arcade","Cudahy","WI",42.955,-87.868,"milwaukee",SQ("https://xrayarcade.com/calendar"),"https://xrayarcade.com"),
 V("linnemans","Linneman's Riverwest Inn","Milwaukee","WI",43.071,-87.899,"milwaukee",IC("https://linnemans.com/events/?ical=1"),"https://linnemans.com",["Linneman's"]),
 V("cactus-club","Cactus Club","Milwaukee","WI",43.005,-87.914,"milwaukee",IC("https://cactusclubmilwaukee.com/calendar?ical=1"),"https://cactusclubmilwaukee.com"),
 V("bremen-cafe","Bremen Cafe","Milwaukee","WI",43.066,-87.900,"milwaukee",null,"https://bremencafe.com"),
 V("cedar-cultural-center","The Cedar Cultural Center","Minneapolis","MN",44.969,-93.247,"minneapolis",SQ("https://www.thecedar.org/events"),"https://thecedar.org",["The Cedar"]),
 // LA / San Diego
 V("the-smell","The Smell","Los Angeles","CA",34.050,-118.248,"losangeles",SQ("https://www.thesmell.org/events"),"https://thesmell.org"),
 V("zebulon-la","Zebulon","Los Angeles","CA",34.107,-118.237,"losangeles",null,"https://zebulon.la",["Zebulon Café Concert"]),
 V("whistle-stop","Whistle Stop Bar","San Diego","CA",32.723,-117.130,"sandiego",IC("https://whistlestopbar.com/events/?ical=1"),"https://whistlestopbar.com",["Whistle Stop"]),
 // Atlanta / Charlotte
 V("drunken-unicorn","The Drunken Unicorn","Atlanta","GA",33.774,-84.363,"atlanta",SQ("https://www.thedrunkenunicornatl.com/events"),"https://thedrunkenunicornatl.com"),
 V("boggs-social","Boggs Social & Supply","Atlanta","GA",33.737,-84.430,"atlanta",SQ("https://www.boggssocial.com/events"),"https://boggssocial.com",["Boggs"]),
 V("star-bar-atl","Star Community Bar","Atlanta","GA",33.766,-84.349,"atlanta",SQ("https://www.starbaratl.bar/shows"),"https://starbaratl.bar",["Star Bar"]),
 V("milestone-club","The Milestone Club","Charlotte","NC",35.245,-80.883,"charlotte",SQ("https://themilestone.club/calendar"),"https://themilestone.club",["Milestone"]),
 V("petras-bar","Petra's","Charlotte","NC",35.219,-80.813,"charlotte",IC("https://petrasbar.com/events/?ical=1"),"https://petrasbar.com",["Petra's Bar"]),
 // Detroit / Cleveland
 V("outer-limits-lounge","Outer Limits Lounge","Hamtramck","MI",42.405,-83.047,"detroit",SQ("https://www.outerlimitslounge.com/events"),"https://outerlimitslounge.com"),
 V("russell-industrial","Russell Industrial Center","Detroit","MI",42.379,-83.060,"detroit",JL("https://russellindustrialcenter.com/events/"),"https://russellindustrialcenter.com"),
 V("no-class","No Class","Cleveland","OH",41.483,-81.766,"cleveland",SQ("https://www.noclasscle.com/events"),"https://noclasscle.com",["Now That's Class"]),
 // DC / SF / KC / StL / NOLA
 V("comet-ping-pong","Comet Ping Pong","Washington","DC",38.956,-77.070,"dc",null,"https://cometpingpong.com"),
 V("rhizome-dc","Rhizome DC","Washington","DC",38.974,-77.016,"dc",SQ("https://www.rhizomedc.org/new-events"),"https://rhizomedc.org",["Rhizome"]),
 V("kilowatt-sf","Kilowatt","San Francisco","CA",37.765,-122.423,"sfbay",null,"https://kilowattbar.com",["Kilowatt Bar"]),
 V("off-broadway-stl","Off Broadway","St. Louis","MO",38.590,-90.219,"stlouis",null,"https://offbroadwaystl.com"),
 V("cafe-istanbul-nola","Café Istanbul","New Orleans","LA",29.968,-90.052,"neworleans",SQ("https://www.cafeistanbulnola.com/upcoming-events"),"https://cafeistanbulnola.com",["Cafe Istanbul"]),
 // Austin / Houston
 V("dan-electros","Dan Electro's Guitar Bar","Houston","TX",29.809,-95.386,"houston",SQ("https://danelectros.com/event-archive"),"https://danelectros.com",["Dan Electro's"]),
 V("stubbs-austin","Stubb's Bar-B-Q","Austin","TX",30.269,-97.737,"austin",JL("https://www.stubbsaustin.com/shows"),"https://stubbsaustin.com",["Stubb's"]),
 // Seattle / Portland
 V("baba-yaga-seattle","Baba Yaga","Seattle","WA",47.601,-122.333,"seattle",JD("https://babayagaseattle.com/events","^/events/[^/]+$"),"https://babayagaseattle.com"),
 V("swan-dive-pdx","Swan Dive","Portland","OR",45.517,-122.661,"portland",SQ("https://www.swandivepdx.com/events-2-1"),"https://swandivepdx.com"),
 V("doug-fir","Doug Fir Lounge","Portland","OR",45.517,-122.663,"portland",JD("https://dougfirlounge.com/events/","^/event/"),"https://dougfirlounge.com",["Doug Fir"]),
 V("holocene","Holocene","Portland","OR",45.517,-122.655,"portland",JD("https://holocene.org/calendar","^/events/"),"https://holocene.org"),
 V("wonder-ballroom","Wonder Ballroom","Portland","OR",45.541,-122.663,"portland",JD("https://wonderballroom.com/events/","^/event/"),"https://wonderballroom.com"),
 V("mississippi-studios","Mississippi Studios","Portland","OR",45.551,-122.676,"portland",{type:"wlcr-json",url:"https://mississippistudios.com/wp-json/wlcr/v1/events/raw",locationContains:"Mississippi"},"https://mississippistudios.com"),
 V("polaris-hall","Polaris Hall","Portland","OR",45.562,-122.674,"portland",{type:"wlcr-json",url:"https://mississippistudios.com/wp-json/wlcr/v1/events/raw",locationContains:"Polaris"},"https://polarishall.com"),
 // Philly / Hudson / Saratoga / Salisbury
 V("milkboy-philly","MilkBoy","Philadelphia","PA",39.950,-75.159,"philadelphia",JL("https://milkboyphilly.com/events/"),"https://milkboyphilly.com",["MilkBoy Philadelphia"]),
 V("underground-arts","Underground Arts","Philadelphia","PA",39.959,-75.160,"philadelphia",JL("https://undergroundarts.org/events/",{locationContains:"Underground"}),"https://undergroundarts.org"),
 V("johnny-brendas","Johnny Brenda's","Philadelphia","PA",39.969,-75.134,"philadelphia",JD("https://johnnybrendas.com/events/","^/event/"),"https://johnnybrendas.com"),
 V("kung-fu-necktie","Kung Fu Necktie","Philadelphia","PA",39.970,-75.136,"philadelphia",JD("https://kungfunecktie.com/events/","^/event/"),"https://kungfunecktie.com",["KFN"]),
 V("tubbys-kingston","Tubby's","Kingston","NY",41.927,-73.988,"hudson",SQ("https://www.tubbyskingston.com/calendar"),"https://tubbyskingston.com"),
 V("caffe-lena","Caffè Lena","Saratoga Springs","NY",43.083,-73.786,"saratoga",IC("https://caffelena.org/events?ical=1"),"https://caffelena.org",["Caffe Lena"]),
 V("aquarium-fargo","The Aquarium","Fargo","ND",46.877,-96.789,"fargo",IC("https://aquariumfargo.com/events/?ical=1"),"https://aquariumfargo.com"),
 V("bottleneck-lawrence","The Bottleneck","Lawrence","KS",38.958,-95.235,"lawrence",IC("https://thebottlenecklive.com/events?ical=1"),"https://thebottlenecklive.com"),
 V("gabes-iowa-city","Gabe's","Iowa City","IA",41.659,-91.534,"iowacity",JL("https://icgabes.com/calendar"),"https://icgabes.com"),
 V("holland-project","The Holland Project","Reno","NV",39.523,-119.821,"reno",JL("https://hollandreno.org/calendar/"),"https://hollandreno.org"),
 V("replay-lounge","Replay Lounge","Lawrence","KS",38.958,-95.236,"lawrence",JL("https://www.replaylounge.com/calendar/"),"https://replaylounge.com"),
 V("strummers-fresno","Strummer's","Fresno","CA",36.732,-119.820,"fresno",SQ("https://www.strummersclub.com/shows"),"https://strummersclub.com"),
 V("wow-hall","WOW Hall","Eugene","OR",44.050,-123.085,"eugene",JL("https://wowhall.org/calendar/"),"https://wowhall.org"),
];
export const METROS = M;
