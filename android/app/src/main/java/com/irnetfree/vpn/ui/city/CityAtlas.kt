package com.irnetfree.vpn.ui.city

import java.text.Normalizer
import java.util.Locale
import kotlin.math.asin
import kotlin.math.cos
import kotlin.math.sin
import kotlin.math.sqrt

/** Country-qualified keys keep places such as Paris, Texas out of the French scene. */
internal data class City(
    val country: String, val name: String, val persian: String, val motif: String, val seed: Int,
    val lat: Double = Double.NaN, val lon: Double = Double.NaN
)

internal object CityAtlas {
    private val byKey = mutableMapOf<String, City>()
    private val marks = Regex("\\p{M}+")
    private fun key(text: String): String =
        Normalizer.normalize(text.take(100), Normalizer.Form.NFKD).lowercase(Locale.ROOT)
            .replace(marks, "").filter { it.isLetterOrDigit() }
            .replace('ي', 'ی').replace('ك', 'ک').replace('ø', 'o').replace('ł', 'l')

    // Code | English | Persian | foreground, terrain and landmark:x:height | latitude,longitude | aliases.
    // Coordinates are in the shared 390 × 290 illustration space, independent of screen density.
    val entries = """
NL|Amsterdam|آمستردام|canal gables wester:123:137 dam:225:97|52.37,4.90
FR|Paris|پاریس|arch gables eiffel:174:142 dome:299:63 dome:265:42|48.86,2.35
GB|London|لندن|river old london:105:130 wheel:264:98|51.51,-0.13|Westminster|Islington|Camden|Camden Town|Tower Hamlets|Hackney|Southwark|Lambeth|Canary Wharf|Docklands
TR|Istanbul|استانبول|sea hills sultan:225:134 galata:68:99|41.01,28.98|İstanbul
JP|Tokyo|توکیو|rail fuji tokyo:273:137 pagoda:75:96|35.68,139.69|Tokyo-to
AE|Dubai|دبی|marina glass burj:204:150 sail:91:98 twist:302:84|25.20,55.27|Dubayy
US|New York|نیویورک|harbor metro empire:120:144 liberty:272:126 steps:176:95|40.71,-74.01|New York City|NYC|Manhattan
DE|Berlin|برلین|platz old tv:96:145 gate:237:94|52.52,13.41
CA|Toronto|تورنتو|lake glass cn:156:150 stadium:251:46|43.65,-79.38
DE|Frankfurt|فرانکفورت|river glass commerz:199:148 needle:94:109 blocks:278:99|50.11,8.68|Frankfurt am Main|Frankfurt Main
AU|Sydney|سیدنی|sailbay coast opera:165:110 arch:285:65|-33.87,151.21
SG|Singapore|سنگاپور|marina tropic sands:215:112 wheel:79:67|1.32,103.82
FI|Helsinki|هلسینکی|harbor nordic helsinki:183:104|60.17,24.94|Helsingfors
US|San Francisco|سان‌فرانسیسکو|bay hills golden:194:116|37.77,-122.42
SE|Stockholm|استکهلم|sailbay gables stockholm:122:115 spire:277:86|59.33,18.07
IR|Tehran|تهران|boulevard alps azadi:122:100 milad:270:147|35.69,51.39|Teheran
NL|Rotterdam|روتردام|river glass erasmus:197:129 cube:80:63|51.92,4.48
NL|The Hague|لاهه|pond old palace:165:67 tower:102:91 blocks:273:113|52.08,4.31|Den Haag|s-Gravenhage
NL|Utrecht|اوترخت|canal gables domtower:221:134 chapel:125:73|52.09,5.12
NL|Dronten|درونتن|field plain turbine:146:114 turbine:250:85 farm:71:52|52.53,5.72
FR|Marseille|مارسی|harbor coast hillchurch:229:125 mast:105:84|43.30,5.37
FR|Lyon|لیون|river hills basilica:139:112 needle:244:86|45.76,4.84
FR|Strasbourg|استراسبورگ|canal old cathedral:219:139 half:98:69|48.58,7.75
FR|Roubaix|روبه|platz old pool:170:115 chimney:274:102|50.69,3.18
FR|Gravelines|گراولین|moat plain fort:171:82 lighthouse:293:85|50.99,2.13
FR|Nice|نیس|promenade coast hotel:155:89 palms:276:81|43.70,7.27
GB|Manchester|منچستر|tram brick clock:163:124 warehouses:269:66|53.48,-2.24
GB|Birmingham|بیرمنگام|canal brick disc:223:106 chimney:92:78|52.48,-1.90
GB|Edinburgh|ادینبرو|park hills castle:154:116 scott:289:119|55.95,-3.19
GB|Glasgow|گلاسگو|river green arc:172:101 hall:277:74|55.86,-4.25
GB|Slough|اسلاو|park plain estate:130:72 chimney:262:96|51.51,-0.59
GB|Portsmouth|پورتسموث|sailbay coast spinnaker:240:139 mast:91:76|50.80,-1.09
DE|Munich|مونیخ|platz alps frauen:161:124 clock:268:96|48.14,11.58|München|Muenchen
DE|Hamburg|هامبورگ|harbor brick elbe:189:111 crane:72:95|53.55,9.99
DE|Düsseldorf|دوسلدورف|river glass tv:245:145 twist:133:71|51.23,6.78|Duesseldorf
DE|Cologne|کلن|river old twins:173:135 arch:278:61|50.94,6.96|Köln|Koeln
DE|Nuremberg|نورنبرگ|moat hills castle:125:101 twin:241:89|49.45,11.08|Nürnberg|Nuernberg
DE|Falkenstein|فالکنشتاین|forest ridge cliff:201:114 chapel:86:71|50.48,12.37|Falkenstein Vogtland
DE|Karlsruhe|کارلسروهه|garden green fan:190:94 tower:192:114|49.01,8.40
DE|Stuttgart|اشتوتگارت|park hills tv:183:146 stadium:282:56|48.78,9.18
DE|Darmstadt|دارمشتات|platz green wedding:170:116 onion:259:75|49.87,8.65
DE|Leipzig|لایپزیگ|tram old monument:130:99 bank:262:116|51.34,12.37
US|Los Angeles|لس‌آنجلس|boulevard hollywood blocks:213:104 steps:276:84 palms:89:65|34.05,-118.24|LA
US|Chicago|شیکاگو|lake metro sears:147:145 hancock:254:118|41.88,-87.63
US|Miami|میامی|beach tropic deco:141:94 palms:274:109|25.76,-80.19
US|Seattle|سیاتل|harbor alps space:138:145 wheel:269:76|47.61,-122.33
US|Dallas|دالاس|road glass ball:127:121 bank:250:132|32.78,-96.80
US|Houston|هیوستون|road metro crown:148:132 rocket:270:120|29.76,-95.37
US|Atlanta|آتلانتا|park glass pencil:206:138 wheel:95:69|33.75,-84.39
US|Denver|دنور|rail alps cash:141:124 blocks:242:99|39.74,-104.99
US|Boston|بوستون|harbor brick steeple:151:115 glass:273:116|42.36,-71.06
US|San Jose|سن‌خوزه|garden hills mission:115:76 disc:259:85|37.34,-121.89
US|Santa Clara|سانتا کلارا|boulevard ridge stadium:211:82 palms:103:107|37.35,-121.96
US|Ashburn|اشبرن|forest plain campus:216:69 pylon:97:109|39.04,-77.49
US|Reston|رستون|pond green blocks:136:92 fountain:263:73|38.97,-77.34
US|Washington|واشینگتن|mall green capitol:235:102 obelisk:94:136|38.91,-77.04|Washington DC
US|Phoenix|فینیکس|desert redrock blocks:175:101 cactus:77:94|33.45,-112.07
US|Las Vegas|لاس‌وگاس|neon desert pyramid:103:92 sphere:278:89 needle:194:143|36.17,-115.14
US|Newark|نیوآرک|park brick twin:147:113 steps:261:84|40.74,-74.17
US|Secaucus|سیکاکس|marsh metro blocks:95:72 pylon:291:95|40.79,-74.06
US|Portland|پورتلند|river volcano truss:191:94|45.52,-122.68
US|Salt Lake City|سالت لیک سیتی|plaza alps temple:198:138|40.76,-111.89
US|Buffalo|بافلو|harbor plain halltower:191:126 silo:292:69|42.89,-78.88
US|Piscataway|پیسکتاوی|park green campus:136:75 tower:256:101|40.55,-74.46
US|Kansas City|کانزاس سیتی|fountain hills obelisk:136:100 hall:240:76|39.10,-94.58
US|Honolulu|هونولولو|beach crater waikiki:127:117 palms:276:117|21.31,-157.86
CA|Montreal|مونترال|tram hills twin:154:111 dome:277:80|45.50,-73.57|Montréal
CA|Vancouver|ونکوور|sailbay alps sails:237:72 ball:102:100|49.28,-123.12
CA|Calgary|کلگری|river alps calgary:104:119 bow:255:122 peaceTube:179:45|51.05,-114.07
CA|Ottawa|اتاوا|canal green parliament:199:118|45.42,-75.70
CA|Beauharnois|بوآرنوآ|lake plain hydro:202:77 pylon:95:98|45.32,-73.87
TR|Ankara|آنکارا|platz hills mausoleum:137:95 atakule:279:124|39.93,32.86
TR|Izmir|ازمیر|sea coast izmir:193:118 palms:291:89|38.42,27.14
TR|Bursa|بورسا|garden alps mosques:171:104 cable:277:93|40.19,29.06
TR|Antalya|آنتالیا|beach ridge fluted:126:112 gate:253:72|36.90,30.70
IR|Shiraz|شیراز|garden hills hafez:166:102 cypress:262:86|29.59,52.58
IR|Isfahan|اصفهان|plaza plain isfahan:161:103 minaret:289:94|32.65,51.67|Esfahan
IR|Tabriz|تبریز|plaza redrock citadel:127:105 dome:271:66|38.08,46.29
IR|Mashhad|مشهد|shrine plain shrine:194:129|36.30,59.61
IR|Karaj|کرج|road alps dam:140:88 tower:275:82|35.84,50.94
AE|Abu Dhabi|ابوظبی|pond desert white:197:122|24.45,54.38|Abu Zaby
FI|Espoo|اسپو|forest nordic disc:118:88 glass:260:92|60.21,24.66
FI|Turku|تورکو|river nordic castle:228:84 spire:94:103|60.45,22.27
SE|Gothenburg|گوتنبرگ|harbor nordic crane:113:104 lipstick:248:117|57.71,11.97|Göteborg
SE|Malmö|مالمو|sea plain twist:205:141|55.60,13.00
NO|Oslo|اسلو|sailbay ridge oslo:139:76 glass:267:98|59.91,10.75
DK|Copenhagen|کپنهاگ|canal gables spiral:248:129 house:112:79|55.68,12.57|København
IS|Reykjavik|ریکیاویک|snow alps organ:195:134|64.15,-21.94
IE|Dublin|دوبلین|river brick harp:166:118 needle:304:140|53.35,-6.26
CH|Zurich|زوریخ|lake alps twin:136:103 spire:262:125|47.38,8.54|Zuerich
CH|Geneva|ژنو|lake alps jet:170:132 clock:283:91|46.20,6.14|Genève
CH|Basel|بازل|river old twins:220:107 steps:94:115|47.56,7.59
AT|Vienna|وین|tram old stephen:184:141 dome:285:64|48.21,16.37|Wien
AT|Graz|گراتس|park hills graz:180:99|47.07,15.44
BE|Brussels|بروکسل|garden plain atom:203:126|50.85,4.35|Bruxelles|Brussel
BE|Antwerp|آنتورپ|harbor old cathedral:155:142 diamond:278:85|51.22,4.40|Antwerpen
LU|Luxembourg|لوکزامبورگ|valley hills viaduct:190:86 fort:268:90|49.61,6.13|Luxembourg City
ES|Madrid|مادرید|boulevard plain leaning:180:115 gate:291:62|40.42,-3.70
ES|Barcelona|بارسلونا|mosaic hills familia:191:143 bullet:314:101|41.39,2.17
ES|Valencia|والنسیا|pond coast eye:184:95 ribs:270:79|39.47,-0.38
PT|Lisbon|لیسبون|sea hills belem:128:101 golden:269:67|38.72,-9.14|Lisboa
PT|Porto|پورتو|river hills steel:194:105 warehouses:316:53|41.15,-8.61
IT|Milan|میلان|tram old duomo:191:131|45.46,9.19|Milano
IT|Rome|رم|plaza warm colosseum:179:104 dome:285:80|41.90,12.50|Roma
IT|Venice|ونیز|lagoon warm campanile:129:131 basilica:247:86|45.44,12.33|Venezia
IT|Turin|تورین|platz alps mole:218:144 palace:99:58|45.07,7.69|Torino
PL|Warsaw|ورشو|tram glass palaceTower:200:133|52.23,21.01|Warszawa
PL|Kraków|کراکوف|platz old krakow:144:123 hall:262:67|50.06,19.94|Cracow
CZ|Prague|پراگ|arch hills prague:221:121 tower:80:87|50.08,14.44|Praha
HU|Budapest|بوداپست|river hills magyar:200:121|47.50,19.04
RO|Bucharest|بخارست|plaza plain people:183:105|44.43,26.10|București
BG|Sofia|صوفیه|garden ridge nevsky:198:114|42.70,23.32
GR|Athens|آتن|plaza hills parthenon:184:108|37.98,23.73|Athina
RS|Belgrade|بلگراد|river green fort:126:78 cable:258:132|44.79,20.45|Beograd
UA|Kyiv|کی‌یف|park hills lavra:166:114 bell:279:115|50.45,30.52|Kiev
RU|Moscow|مسکو|plaza old basil:219:127 kremlin:99:115|55.76,37.62|Moskva
RU|Saint Petersburg|سن پترزبورگ|canal old onion:158:126 palace:275:61|59.93,30.34|St Petersburg|Sankt Peterburg
LV|Riga|ریگا|river gables steeple:119:136 clock:235:94|56.95,24.11
LT|Vilnius|ویلنیوس|garden hills gediminas:251:109 bell:129:84|54.69,25.28
EE|Tallinn|تالین|snow nordic fort:134:88 spire:249:140|59.44,24.75
GE|Tbilisi|تفلیس|river ridge hillfort:118:112 peace:254:75|41.72,44.79
AM|Yerevan|ایروان|plaza ararat cascade:151:113 archhall:283:70|40.18,44.51
AZ|Baku|باکو|sea hills flames:175:129 drum:285:79|40.41,49.87
KZ|Almaty|آلماتی|park alps tv:117:142 onion:233:91|43.24,76.95
IL|Tel Aviv|تل‌آویو|beach coast glass:150:96 sail:255:110|32.09,34.78|Tel Aviv Yafo
QA|Doha|دوحه|marina desert cylinder:130:115 twist:234:132|25.29,51.53
BH|Manama|منامه|sea desert trade:202:136|26.23,50.59
SA|Riyadh|ریاض|road desert kingdom:176:142 ball:277:97|24.71,46.68
IN|Mumbai|بمبئی|harbor tropic gateway:158:102 hotel:282:85|19.08,72.88|Bombay
IN|Chennai|چنای|beach tropic gopuram:138:120 lighthouse:258:79|13.08,80.27
IN|Bengaluru|بنگلور|garden tropic vidhan:198:110|12.97,77.59|Bangalore
IN|New Delhi|دهلی نو|boulevard warm india:184:107|28.61,77.21|Delhi
JP|Osaka|اوساکا|moat ridge osaka:163:125 tower:274:104|34.69,135.50
JP|Yokohama|یوکوهاما|harbor glass landmark:136:129 wheel:258:93|35.44,139.64
KR|Seoul|سئول|river hills namsan:123:128 lotte:260:142|37.57,126.98
HK|Hong Kong|هنگ‌کنگ|harbor ridge bankChina:165:132 glass:257:140|22.32,114.17|Kowloon|Central
TW|Taipei|تایپه|road ridge taipei:192:151|25.03,121.57|Taipei City
MY|Kuala Lumpur|کوالالامپور|park tropic petronas:180:145 cn:293:110|3.14,101.69
TH|Bangkok|بانکوک|river tropic wat:164:131 palace:272:65|13.76,100.50
ID|Jakarta|جاکارتا|garden tropic monas:195:131|-6.21,106.85
PH|Manila|مانیل|bay tropic cathedral:142:96 obelisk:272:73|14.60,120.98
VN|Ho Chi Minh City|هوشی‌مین|river tropic bitexco:156:121 steps:250:140|10.82,106.63|Saigon|Ho Chi Minh
AU|Melbourne|ملبورن|river glass eureka:151:146 station:266:73|-37.81,144.96
AU|Perth|پرت|sailbay glass bell:201:109 blocks:102:120|-31.95,115.86
NZ|Auckland|اوکلند|harbor volcano sky:214:147|-36.85,174.76
BR|São Paulo|سائو پائولو|road glass paulista:167:121|-23.55,-46.63
BR|Rio de Janeiro|ریو دو ژانیرو|beach sugarloaf christ:125:133|-22.91,-43.17
MX|Mexico City|مکزیکوسیتی|plaza plain angel:133:123 palace:251:65|19.43,-99.13|Ciudad de Mexico
ZA|Johannesburg|ژوهانسبورگ|road ridge hillbrow:137:145 cylinder:260:102|-26.20,28.05
ZA|Cape Town|کیپ تاون|harbor table wheel:136:77 clock:236:65|-33.92,18.42|Kaapstad
NL|Eindhoven|آیندهوون|park plain ufo:176:93 chimney:279:104|51.44,5.48|Eindhoven City
NL|Haarlem|هارلم|canal gables mill:137:104 church:268:102|52.38,4.64
NL|Groningen|خرونینگن|platz brick martini:138:128 office:266:83|53.22,6.57
NL|Almere|آلمیره|lake plain wave:167:86 blocks:258:108|52.37,5.22
NL|Meppel|مپل|canal green mill:257:119 house:132:73|52.70,6.19
FR|Bordeaux|بوردو|mirror warm palace:188:91|44.84,-0.58
FR|Toulouse|تولوز|river brick basilica:139:112 arch:270:67|43.60,1.44
FR|Lille|لیل|platz brick belfry:246:138 hall:126:83|50.63,3.06
FR|Nantes|نانت|river green elephant:159:99 crane:264:108|47.22,-1.55
GB|Liverpool|لیورپول|harbor brick liver:147:118 wheel:261:76|53.41,-2.98
GB|Leeds|لیدز|tram brick town:148:109 cylinder:268:117|53.80,-1.55
GB|Bristol|بریستول|valley green clifton:201:124|51.45,-2.59
GB|Cardiff|کاردیف|moat green fort:151:90 ball:261:84|51.48,-3.18
GB|Belfast|بلفاست|harbor ridge titanic:181:98 crane:275:129|54.60,-5.93
GB|Cambridge|کمبریج|meadow green kings:189:104|52.21,0.12
DE|Dresden|درسدن|river old frauenDome:185:120 palace:77:61|51.05,13.74
DE|Hanover|هانوفر|pond green town:190:127|52.37,9.73|Hannover
DE|Bremen|برمن|platz gables twins:147:111 hall:259:70|53.08,8.80
DE|Bonn|بن|garden hills palace:145:74 glass:272:109|50.73,7.10
DE|Dortmund|دورتموند|park plain westfalen:148:91 tv:271:135|51.51,7.47
DE|Essen|اسن|rail brick mine:158:117 chimney:270:115|51.46,7.01
DE|Mannheim|مانهایم|fountain green tank:178:106|49.49,8.47
DE|Mainz|ماینتس|river brick basilica:187:110 spire:293:96|50.00,8.27
DE|Limburg an der Lahn|لیمبورگ|arch hills limburg:191:128|50.39,8.06|Limburg
US|Philadelphia|فیلادلفیا|boulevard metro libertyPlace:144:131 halltower:259:106|39.95,-75.17|Philly
US|San Diego|سن‌دیگو|sailbay coast hotel:138:97 mast:271:88|32.72,-117.16
US|Austin|آستین|river glass capitol:143:90 crown:262:141|30.27,-97.74
US|Detroit|دیترویت|river metro ren:212:128|42.33,-83.05
US|Minneapolis|مینیاپولیس|river glass stone:159:77 bank:267:131|44.98,-93.27
US|Charlotte|شارلوت|road green crown:221:142 blocks:117:88|35.23,-80.84
US|Orlando|اورلاندو|pond tropic wheel:141:121 sphere:273:69|28.54,-81.38
US|Tampa|تمپا|bay tropic minarets:173:101|27.95,-82.46
US|St. Louis|سنت لوئیس|river plain gatewayArch:173:133|38.63,-90.20|Saint Louis
US|Pittsburgh|پیتسبرگ|river hills golden:177:96 glass:272:128|40.44,-79.99
US|Baltimore|بالتیمور|harbor brick ship:131:87 glass:256:92|39.29,-76.61
US|Fremont|فریمانت|garden ridge mission:198:90|37.55,-121.99
US|Hillsboro|هیلزبورو|field volcano chip:178:98|45.52,-122.99
US|Irvine|ارواین|road green wheel:270:94 office:115:85|33.68,-117.83
CA|Edmonton|ادمونتون|valley ridge truss:136:90 pyramid:258:70|53.55,-113.49
CA|Quebec City|کبک|river hills chateau:195:113|46.81,-71.21|Québec
IR|Rasht|رشت|rain green rasht:192:110|37.28,49.58
IR|Ahvaz|اهواز|river warm whiteBridge:196:104|31.32,48.67|Ahwaz
IR|Yazd|یزد|plaza desert badgir:156:120 mosque:270:88|31.90,54.36
IR|Kerman|کرمان|garden desert bath:150:83 badgir:264:97|30.28,57.08
IR|Qom|قم|shrine desert qom:151:111 minaret:279:124|34.64,50.88|Ghom
IR|Kish|کیش|sea desert wreck:177:88|26.54,53.98|Kish Island
JP|Kyoto|کیوتو|garden green pagoda:149:132 torii:276:79|35.01,135.77
AU|Brisbane|بریزبن|river tropic truss:221:98 blocks:102:125|-27.47,153.03
IN|Hyderabad|حیدرآباد|platz warm charminar:189:119|17.39,78.49
ES|Seville|سویا|garden warm giralda:164:129 arena:276:75|37.39,-5.98|Sevilla
""".trim().lines().map { line ->
        val fields = line.split('|')
        val (cc, name, fa, motif, place) = fields
        val (lat, lon) = place.split(',').map { it.toDouble() }
        val city = City(cc, name, fa, motif, seed(cc, key(name)), lat, lon)
        for (alias in listOf(name, fa) + fields.drop(5)) {
            byKey[cc + "/" + key(alias)] = city
        }
        city
    }

    private fun seed(cc: String, normalized: String): Int =
        16 + (("$cc/$normalized").hashCode() and 0x3fffffff)

    // An IP database may name the authority, not the city: "City of London", "Greater Manchester".
    private val authority = Regex("^(?:the\\s+)?(?:city\\s+of|greater|central|inner)\\s+(?=\\S)", RegexOption.IGNORE_CASE)

    private fun km(lat: Double, lon: Double, city: City): Double {
        val a = sin(Math.toRadians(city.lat - lat) / 2)
        val b = sin(Math.toRadians(city.lon - lon) / 2)
        val h = a * a + cos(Math.toRadians(lat)) * cos(Math.toRadians(city.lat)) * b * b
        return 12742 * asin(sqrt(h.coerceIn(0.0, 1.0)))
    }

    /**
     * The picture for a checked address: the city by name, else the nearest city of the same
     * country to where the service places it, else (no town, or no place, in the answer) the
     * country's first city in the list — each under the name the service gave. The general
     * horizon is for a country with no city here.
     */
    fun resolve(country: String, raw: String, lat: Double? = null, lon: Double? = null): City {
        val cc = country.trim().uppercase(Locale.ROOT).takeIf { it.length == 2 && it.all { c -> c in 'A'..'Z' } }.orEmpty()
        val name = raw.take(96).filter { Character.getType(it) != Character.FORMAT.toInt() && !it.isISOControl() }.trim()
        val normalized = key(name).takeUnless { it in listOf("null", "unknown", "undefined", "na") }.orEmpty()
        (byKey["$cc/$normalized"] ?: byKey["$cc/" + key(name.replace(authority, ""))])?.let { return it }
        val given = if (normalized.isEmpty()) "" else name
        val own = entries.filter { it.country == cc }
        if (own.isNotEmpty()) {
            // With no town in the answer its place is the middle of the country, not where the IP is.
            val city = if (given.isEmpty() || lat == null || lon == null || !lat.isFinite() || !lon.isFinite()) own.first()
                else own.minBy { km(lat, lon, it) }
            return city.copy(name = given, persian = "")
        }
        return City(cc, given, "", "horizon", seed(cc, normalized))
    }
}
