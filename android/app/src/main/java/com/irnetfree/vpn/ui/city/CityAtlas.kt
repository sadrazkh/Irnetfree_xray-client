package com.irnetfree.vpn.ui.city

import java.text.Normalizer
import java.util.Locale

/** Country-qualified keys keep places such as Paris, Texas out of the French scene. */
internal data class City(
    val country: String, val name: String, val persian: String, val motif: String, val seed: Int
)

internal object CityAtlas {
    private val byKey = mutableMapOf<String, City>()
    private val marks = Regex("\\p{M}+")
    private fun key(text: String): String =
        Normalizer.normalize(text.take(100), Normalizer.Form.NFKD).lowercase(Locale.ROOT)
            .replace(marks, "").filter { it.isLetterOrDigit() }
            .replace('ي', 'ی').replace('ك', 'ک').replace('ø', 'o').replace('ł', 'l')

    // Code | English | Persian | foreground, terrain and landmark:x:height | aliases.
    // Coordinates are in the shared 390 × 290 illustration space, independent of screen density.
    val entries = """
NL|Amsterdam|آمستردام|canal gables wester:123:137 dam:225:97
FR|Paris|پاریس|arch gables eiffel:174:142 dome:299:63 dome:265:42
GB|London|لندن|river old london:105:130 wheel:264:98|Westminster|Islington|Camden|Camden Town|Tower Hamlets|Hackney|Southwark|Lambeth|Canary Wharf|Docklands
TR|Istanbul|استانبول|sea hills sultan:225:134 galata:68:99|İstanbul
JP|Tokyo|توکیو|rail fuji tokyo:273:137 pagoda:75:96|Tokyo-to
AE|Dubai|دبی|marina glass burj:204:150 sail:91:98 twist:302:84|Dubayy
US|New York|نیویورک|harbor metro empire:120:144 liberty:272:126 steps:176:95|New York City|NYC|Manhattan
DE|Berlin|برلین|platz old tv:96:145 gate:237:94
CA|Toronto|تورنتو|lake glass cn:156:150 stadium:251:46
DE|Frankfurt|فرانکفورت|river glass commerz:199:148 needle:94:109 blocks:278:99|Frankfurt am Main|Frankfurt Main
AU|Sydney|سیدنی|sailbay coast opera:165:110 arch:285:65
SG|Singapore|سنگاپور|marina tropic sands:215:112 wheel:79:67
FI|Helsinki|هلسینکی|harbor nordic helsinki:183:104|Helsingfors
US|San Francisco|سان‌فرانسیسکو|bay hills golden:194:116
SE|Stockholm|استکهلم|sailbay gables stockholm:122:115 spire:277:86
IR|Tehran|تهران|boulevard alps azadi:122:100 milad:270:147|Teheran
NL|Rotterdam|روتردام|river glass erasmus:197:129 cube:80:63
NL|The Hague|لاهه|pond old palace:165:67 tower:102:91 blocks:273:113|Den Haag|s-Gravenhage
NL|Utrecht|اوترخت|canal gables domtower:221:134 chapel:125:73
NL|Dronten|درونتن|field plain turbine:146:114 turbine:250:85 farm:71:52
FR|Marseille|مارسی|harbor coast hillchurch:229:125 mast:105:84
FR|Lyon|لیون|river hills basilica:139:112 needle:244:86
FR|Strasbourg|استراسبورگ|canal old cathedral:219:139 half:98:69
FR|Roubaix|روبه|platz old pool:170:115 chimney:274:102
FR|Gravelines|گراولین|moat plain fort:171:82 lighthouse:293:85
FR|Nice|نیس|promenade coast hotel:155:89 palms:276:81
GB|Manchester|منچستر|tram brick clock:163:124 warehouses:269:66
GB|Birmingham|بیرمنگام|canal brick disc:223:106 chimney:92:78
GB|Edinburgh|ادینبرو|park hills castle:154:116 scott:289:119
GB|Glasgow|گلاسگو|river green arc:172:101 hall:277:74
GB|Slough|اسلاو|park plain estate:130:72 chimney:262:96
GB|Portsmouth|پورتسموث|sailbay coast spinnaker:240:139 mast:91:76
DE|Munich|مونیخ|platz alps frauen:161:124 clock:268:96|München|Muenchen
DE|Hamburg|هامبورگ|harbor brick elbe:189:111 crane:72:95
DE|Düsseldorf|دوسلدورف|river glass tv:245:145 twist:133:71|Duesseldorf
DE|Cologne|کلن|river old twins:173:135 arch:278:61|Köln|Koeln
DE|Nuremberg|نورنبرگ|moat hills castle:125:101 twin:241:89|Nürnberg|Nuernberg
DE|Falkenstein|فالکنشتاین|forest ridge cliff:201:114 chapel:86:71|Falkenstein Vogtland
DE|Karlsruhe|کارلسروهه|garden green fan:190:94 tower:192:114
DE|Stuttgart|اشتوتگارت|park hills tv:183:146 stadium:282:56
DE|Darmstadt|دارمشتات|platz green wedding:170:116 onion:259:75
DE|Leipzig|لایپزیگ|tram old monument:130:99 bank:262:116
US|Los Angeles|لس‌آنجلس|boulevard hollywood blocks:213:104 steps:276:84 palms:89:65|LA
US|Chicago|شیکاگو|lake metro sears:147:145 hancock:254:118
US|Miami|میامی|beach tropic deco:141:94 palms:274:109
US|Seattle|سیاتل|harbor alps space:138:145 wheel:269:76
US|Dallas|دالاس|road glass ball:127:121 bank:250:132
US|Houston|هیوستون|road metro crown:148:132 rocket:270:120
US|Atlanta|آتلانتا|park glass pencil:206:138 wheel:95:69
US|Denver|دنور|rail alps cash:141:124 blocks:242:99
US|Boston|بوستون|harbor brick steeple:151:115 glass:273:116
US|San Jose|سن‌خوزه|garden hills mission:115:76 disc:259:85
US|Santa Clara|سانتا کلارا|boulevard ridge stadium:211:82 palms:103:107
US|Ashburn|اشبرن|forest plain campus:216:69 pylon:97:109
US|Reston|رستون|pond green blocks:136:92 fountain:263:73
US|Washington|واشینگتن|mall green capitol:235:102 obelisk:94:136|Washington DC
US|Phoenix|فینیکس|desert redrock blocks:175:101 cactus:77:94
US|Las Vegas|لاس‌وگاس|neon desert pyramid:103:92 sphere:278:89 needle:194:143
US|Newark|نیوآرک|park brick twin:147:113 steps:261:84
US|Secaucus|سیکاکس|marsh metro blocks:95:72 pylon:291:95
US|Portland|پورتلند|river volcano truss:191:94
US|Salt Lake City|سالت لیک سیتی|plaza alps temple:198:138
US|Buffalo|بافلو|harbor plain halltower:191:126 silo:292:69
US|Piscataway|پیسکتاوی|park green campus:136:75 tower:256:101
US|Kansas City|کانزاس سیتی|fountain hills obelisk:136:100 hall:240:76
US|Honolulu|هونولولو|beach crater waikiki:127:117 palms:276:117
CA|Montreal|مونترال|tram hills twin:154:111 dome:277:80|Montréal
CA|Vancouver|ونکوور|sailbay alps sails:237:72 ball:102:100
CA|Calgary|کلگری|river alps calgary:104:119 bow:255:122 peaceTube:179:45
CA|Ottawa|اتاوا|canal green parliament:199:118
CA|Beauharnois|بوآرنوآ|lake plain hydro:202:77 pylon:95:98
TR|Ankara|آنکارا|platz hills mausoleum:137:95 atakule:279:124
TR|Izmir|ازمیر|sea coast izmir:193:118 palms:291:89
TR|Bursa|بورسا|garden alps mosques:171:104 cable:277:93
TR|Antalya|آنتالیا|beach ridge fluted:126:112 gate:253:72
IR|Shiraz|شیراز|garden hills hafez:166:102 cypress:262:86
IR|Isfahan|اصفهان|plaza plain isfahan:161:103 minaret:289:94|Esfahan
IR|Tabriz|تبریز|plaza redrock citadel:127:105 dome:271:66
IR|Mashhad|مشهد|shrine plain shrine:194:129
IR|Karaj|کرج|road alps dam:140:88 tower:275:82
AE|Abu Dhabi|ابوظبی|pond desert white:197:122|Abu Zaby
FI|Espoo|اسپو|forest nordic disc:118:88 glass:260:92
FI|Turku|تورکو|river nordic castle:228:84 spire:94:103
SE|Gothenburg|گوتنبرگ|harbor nordic crane:113:104 lipstick:248:117|Göteborg
SE|Malmö|مالمو|sea plain twist:205:141
NO|Oslo|اسلو|sailbay ridge oslo:139:76 glass:267:98
DK|Copenhagen|کپنهاگ|canal gables spiral:248:129 house:112:79|København
IS|Reykjavik|ریکیاویک|snow alps organ:195:134
IE|Dublin|دوبلین|river brick harp:166:118 needle:304:140
CH|Zurich|زوریخ|lake alps twin:136:103 spire:262:125|Zuerich
CH|Geneva|ژنو|lake alps jet:170:132 clock:283:91|Genève
CH|Basel|بازل|river old twins:220:107 steps:94:115
AT|Vienna|وین|tram old stephen:184:141 dome:285:64|Wien
AT|Graz|گراتس|park hills graz:180:99
BE|Brussels|بروکسل|garden plain atom:203:126|Bruxelles|Brussel
BE|Antwerp|آنتورپ|harbor old cathedral:155:142 diamond:278:85|Antwerpen
LU|Luxembourg|لوکزامبورگ|valley hills viaduct:190:86 fort:268:90|Luxembourg City
ES|Madrid|مادرید|boulevard plain leaning:180:115 gate:291:62
ES|Barcelona|بارسلونا|mosaic hills familia:191:143 bullet:314:101
ES|Valencia|والنسیا|pond coast eye:184:95 ribs:270:79
PT|Lisbon|لیسبون|sea hills belem:128:101 golden:269:67|Lisboa
PT|Porto|پورتو|river hills steel:194:105 warehouses:316:53
IT|Milan|میلان|tram old duomo:191:131|Milano
IT|Rome|رم|plaza warm colosseum:179:104 dome:285:80|Roma
IT|Venice|ونیز|lagoon warm campanile:129:131 basilica:247:86|Venezia
IT|Turin|تورین|platz alps mole:218:144 palace:99:58|Torino
PL|Warsaw|ورشو|tram glass palaceTower:200:133|Warszawa
PL|Kraków|کراکوف|platz old krakow:144:123 hall:262:67|Cracow
CZ|Prague|پراگ|arch hills prague:221:121 tower:80:87|Praha
HU|Budapest|بوداپست|river hills magyar:200:121
RO|Bucharest|بخارست|plaza plain people:183:105|București
BG|Sofia|صوفیه|garden ridge nevsky:198:114
GR|Athens|آتن|plaza hills parthenon:184:108|Athina
RS|Belgrade|بلگراد|river green fort:126:78 cable:258:132|Beograd
UA|Kyiv|کی‌یف|park hills lavra:166:114 bell:279:115|Kiev
RU|Moscow|مسکو|plaza old basil:219:127 kremlin:99:115|Moskva
RU|Saint Petersburg|سن پترزبورگ|canal old onion:158:126 palace:275:61|St Petersburg|Sankt Peterburg
LV|Riga|ریگا|river gables steeple:119:136 clock:235:94
LT|Vilnius|ویلنیوس|garden hills gediminas:251:109 bell:129:84
EE|Tallinn|تالین|snow nordic fort:134:88 spire:249:140
GE|Tbilisi|تفلیس|river ridge hillfort:118:112 peace:254:75
AM|Yerevan|ایروان|plaza ararat cascade:151:113 archhall:283:70
AZ|Baku|باکو|sea hills flames:175:129 drum:285:79
KZ|Almaty|آلماتی|park alps tv:117:142 onion:233:91
IL|Tel Aviv|تل‌آویو|beach coast glass:150:96 sail:255:110|Tel Aviv Yafo
QA|Doha|دوحه|marina desert cylinder:130:115 twist:234:132
BH|Manama|منامه|sea desert trade:202:136
SA|Riyadh|ریاض|road desert kingdom:176:142 ball:277:97
IN|Mumbai|بمبئی|harbor tropic gateway:158:102 hotel:282:85|Bombay
IN|Chennai|چنای|beach tropic gopuram:138:120 lighthouse:258:79
IN|Bengaluru|بنگلور|garden tropic vidhan:198:110|Bangalore
IN|New Delhi|دهلی نو|boulevard warm india:184:107|Delhi
JP|Osaka|اوساکا|moat ridge osaka:163:125 tower:274:104
JP|Yokohama|یوکوهاما|harbor glass landmark:136:129 wheel:258:93
KR|Seoul|سئول|river hills namsan:123:128 lotte:260:142
HK|Hong Kong|هنگ‌کنگ|harbor ridge bankChina:165:132 glass:257:140|Kowloon|Central
TW|Taipei|تایپه|road ridge taipei:192:151|Taipei City
MY|Kuala Lumpur|کوالالامپور|park tropic petronas:180:145 cn:293:110
TH|Bangkok|بانکوک|river tropic wat:164:131 palace:272:65
ID|Jakarta|جاکارتا|garden tropic monas:195:131
PH|Manila|مانیل|bay tropic cathedral:142:96 obelisk:272:73
VN|Ho Chi Minh City|هوشی‌مین|river tropic bitexco:156:121 steps:250:140|Saigon|Ho Chi Minh
AU|Melbourne|ملبورن|river glass eureka:151:146 station:266:73
AU|Perth|پرت|sailbay glass bell:201:109 blocks:102:120
NZ|Auckland|اوکلند|harbor volcano sky:214:147
BR|São Paulo|سائو پائولو|road glass paulista:167:121
BR|Rio de Janeiro|ریو دو ژانیرو|beach sugarloaf christ:125:133
MX|Mexico City|مکزیکوسیتی|plaza plain angel:133:123 palace:251:65|Ciudad de Mexico
ZA|Johannesburg|ژوهانسبورگ|road ridge hillbrow:137:145 cylinder:260:102
ZA|Cape Town|کیپ تاون|harbor table wheel:136:77 clock:236:65|Kaapstad
NL|Eindhoven|آیندهوون|park plain ufo:176:93 chimney:279:104|Eindhoven City
NL|Haarlem|هارلم|canal gables mill:137:104 church:268:102
NL|Groningen|خرونینگن|platz brick martini:138:128 office:266:83
NL|Almere|آلمیره|lake plain wave:167:86 blocks:258:108
NL|Meppel|مپل|canal green mill:257:119 house:132:73
FR|Bordeaux|بوردو|mirror warm palace:188:91
FR|Toulouse|تولوز|river brick basilica:139:112 arch:270:67
FR|Lille|لیل|platz brick belfry:246:138 hall:126:83
FR|Nantes|نانت|river green elephant:159:99 crane:264:108
GB|Liverpool|لیورپول|harbor brick liver:147:118 wheel:261:76
GB|Leeds|لیدز|tram brick town:148:109 cylinder:268:117
GB|Bristol|بریستول|valley green clifton:201:124
GB|Cardiff|کاردیف|moat green fort:151:90 ball:261:84
GB|Belfast|بلفاست|harbor ridge titanic:181:98 crane:275:129
GB|Cambridge|کمبریج|meadow green kings:189:104
DE|Dresden|درسدن|river old frauenDome:185:120 palace:77:61
DE|Hanover|هانوفر|pond green town:190:127|Hannover
DE|Bremen|برمن|platz gables twins:147:111 hall:259:70
DE|Bonn|بن|garden hills palace:145:74 glass:272:109
DE|Dortmund|دورتموند|park plain westfalen:148:91 tv:271:135
DE|Essen|اسن|rail brick mine:158:117 chimney:270:115
DE|Mannheim|مانهایم|fountain green tank:178:106
DE|Mainz|ماینتس|river brick basilica:187:110 spire:293:96
DE|Limburg an der Lahn|لیمبورگ|arch hills limburg:191:128|Limburg
US|Philadelphia|فیلادلفیا|boulevard metro libertyPlace:144:131 halltower:259:106|Philly
US|San Diego|سن‌دیگو|sailbay coast hotel:138:97 mast:271:88
US|Austin|آستین|river glass capitol:143:90 crown:262:141
US|Detroit|دیترویت|river metro ren:212:128
US|Minneapolis|مینیاپولیس|river glass stone:159:77 bank:267:131
US|Charlotte|شارلوت|road green crown:221:142 blocks:117:88
US|Orlando|اورلاندو|pond tropic wheel:141:121 sphere:273:69
US|Tampa|تمپا|bay tropic minarets:173:101
US|St. Louis|سنت لوئیس|river plain gatewayArch:173:133|Saint Louis
US|Pittsburgh|پیتسبرگ|river hills golden:177:96 glass:272:128
US|Baltimore|بالتیمور|harbor brick ship:131:87 glass:256:92
US|Fremont|فریمانت|garden ridge mission:198:90
US|Hillsboro|هیلزبورو|field volcano chip:178:98
US|Irvine|ارواین|road green wheel:270:94 office:115:85
CA|Edmonton|ادمونتون|valley ridge truss:136:90 pyramid:258:70
CA|Quebec City|کبک|river hills chateau:195:113|Québec
IR|Rasht|رشت|rain green rasht:192:110
IR|Ahvaz|اهواز|river warm whiteBridge:196:104|Ahwaz
IR|Yazd|یزد|plaza desert badgir:156:120 mosque:270:88
IR|Kerman|کرمان|garden desert bath:150:83 badgir:264:97
IR|Qom|قم|shrine desert qom:151:111 minaret:279:124|Ghom
IR|Kish|کیش|sea desert wreck:177:88|Kish Island
JP|Kyoto|کیوتو|garden green pagoda:149:132 torii:276:79
AU|Brisbane|بریزبن|river tropic truss:221:98 blocks:102:125
IN|Hyderabad|حیدرآباد|platz warm charminar:189:119
ES|Seville|سویا|garden warm giralda:164:129 arena:276:75|Sevilla
""".trim().lines().map { line ->
        val fields = line.split('|')
        val (cc, name, fa, motif) = fields
        val city = City(cc, name, fa, motif, seed(cc, key(name)))
        for (alias in listOf(name, fa) + fields.drop(4)) {
            byKey[cc + "/" + key(alias)] = city
        }
        city
    }

    private fun seed(cc: String, normalized: String): Int =
        16 + (("$cc/$normalized").hashCode() and 0x3fffffff)

    // An IP database may name the authority, not the city: "City of London", "Greater Manchester".
    private val authority = Regex("^(?:the\\s+)?(?:city\\s+of|greater|central|inner)\\s+(?=\\S)", RegexOption.IGNORE_CASE)

    fun resolve(country: String, raw: String): City {
        val cc = country.trim().uppercase(Locale.ROOT).takeIf { it.length == 2 && it.all { c -> c in 'A'..'Z' } }.orEmpty()
        val name = raw.take(96).filter { Character.getType(it) != Character.FORMAT.toInt() && !it.isISOControl() }.trim()
        val normalized = key(name).takeUnless { it in listOf("null", "unknown", "undefined", "na") }.orEmpty()
        return byKey["$cc/$normalized"] ?: byKey["$cc/" + key(name.replace(authority, ""))] ?: City(cc, if (normalized.isEmpty()) "" else name,
            "", "horizon", seed(cc, normalized))
    }
}
