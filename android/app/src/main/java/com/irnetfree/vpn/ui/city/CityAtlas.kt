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

    // ISO code | English | Persian | skyline | alternate names. The first 16 IDs
    // reproduce the original artwork, all further seeds depend only on the name.
    val entries = """
NL|Amsterdam|آمستردام|canal
FR|Paris|پاریس|spire
GB|London|لندن|clock
TR|Istanbul|استانبول|mosque|İstanbul
JP|Tokyo|توکیو|pagoda|Tokyo-to
AE|Dubai|دبی|glass|Dubayy
US|New York|نیویورک|metro|New York City|NYC|Manhattan
DE|Berlin|برلین|needle
CA|Toronto|تورنتو|needle
DE|Frankfurt|فرانکفورت|glass|Frankfurt am Main|Frankfurt Main
AU|Sydney|سیدنی|sails
SG|Singapore|سنگاپور|glass
FI|Helsinki|هلسینکی|dome|Helsingfors
US|San Francisco|سان‌فرانسیسکو|suspension
SE|Stockholm|استکهلم|canal
IR|Tehran|تهران|needle|Teheran
NL|Rotterdam|روتردام|cable
NL|The Hague|لاهه|clock|Den Haag|s-Gravenhage
NL|Utrecht|اوترخت|canal
NL|Dronten|درونتن|mill
FR|Marseille|مارسی|port
FR|Lyon|لیون|basilica
FR|Strasbourg|استراسبورگ|spire
FR|Roubaix|روبه|clock
FR|Gravelines|گراولین|fort
FR|Nice|نیس|coast
GB|Manchester|منچستر|clock
GB|Birmingham|بیرمنگام|canal
GB|Edinburgh|ادینبرو|fort
GB|Glasgow|گلاسگو|cable
GB|Slough|اسلاو|manor
GB|Portsmouth|پورتسموث|sails
DE|Munich|مونیخ|basilica|München|Muenchen
DE|Hamburg|هامبورگ|port
DE|Düsseldorf|دوسلدورف|needle|Duesseldorf
DE|Cologne|کلن|twin|Köln|Koeln
DE|Nuremberg|نورنبرگ|fort|Nürnberg|Nuernberg
DE|Falkenstein|فالکنشتاین|forest|Falkenstein Vogtland
DE|Karlsruhe|کارلسروهه|manor
DE|Stuttgart|اشتوتگارت|needle
DE|Darmstadt|دارمشتات|spire
DE|Leipzig|لایپزیگ|clock
US|Los Angeles|لس‌آنجلس|palms|LA
US|Chicago|شیکاگو|metro
US|Miami|میامی|coast
US|Seattle|سیاتل|needle
US|Dallas|دالاس|orb
US|Houston|هیوستون|glass
US|Atlanta|آتلانتا|metro
US|Denver|دنور|ridge
US|Boston|بوستون|clock
US|San Jose|سن‌خوزه|palms
US|Santa Clara|سانتا کلارا|ridge
US|Ashburn|اشبرن|forest
US|Reston|رستون|glass
US|Washington|واشینگتن|obelisk|Washington DC
US|Phoenix|فینیکس|desert
US|Las Vegas|لاس‌وگاس|needle
US|Newark|نیوآرک|metro
US|Secaucus|سیکاکس|cable
US|Portland|پورتلند|suspension
US|Salt Lake City|سالت لیک سیتی|ridge
US|Buffalo|بافلو|port
US|Piscataway|پیسکتاوی|forest
US|Kansas City|کانزاس سیتی|fountain
US|Honolulu|هونولولو|coast
CA|Montreal|مونترال|basilica|Montréal
CA|Vancouver|ونکوور|ridge
CA|Calgary|کلگری|needle
CA|Ottawa|اتاوا|clock
CA|Beauharnois|بوآرنوآ|forest
TR|Ankara|آنکارا|fort
TR|Izmir|ازمیر|clock
TR|Bursa|بورسا|mosque
TR|Antalya|آنتالیا|port
IR|Shiraz|شیراز|garden
IR|Isfahan|اصفهان|arches|Esfahan
IR|Tabriz|تبریز|fort
IR|Mashhad|مشهد|mosque
IR|Karaj|کرج|ridge
AE|Abu Dhabi|ابوظبی|mosque|Abu Zaby
FI|Espoo|اسپو|forest
FI|Turku|تورکو|fort
SE|Gothenburg|گوتنبرگ|port|Göteborg
SE|Malmö|مالمو|twist
NO|Oslo|اسلو|sails
DK|Copenhagen|کپنهاگ|canal|København
IS|Reykjavik|ریکیاویک|spire
IE|Dublin|دوبلین|cable
CH|Zurich|زوریخ|twin|Zuerich
CH|Geneva|ژنو|fountain|Genève
CH|Basel|بازل|twin
AT|Vienna|وین|spire|Wien
AT|Graz|گراتس|clock
BE|Brussels|بروکسل|atom|Bruxelles|Brussel
BE|Antwerp|آنتورپ|spire|Antwerpen
LU|Luxembourg|لوکزامبورگ|arches|Luxembourg City
ES|Madrid|مادرید|gate
ES|Barcelona|بارسلونا|spires
ES|Valencia|والنسیا|sails
PT|Lisbon|لیسبون|suspension|Lisboa
PT|Porto|پورتو|arches
IT|Milan|میلان|spires|Milano
IT|Rome|رم|arena|Roma
IT|Venice|ونیز|canal|Venezia
IT|Turin|تورین|spire|Torino
PL|Warsaw|ورشو|metro|Warszawa
PL|Kraków|کراکوف|twin|Cracow
CZ|Prague|پراگ|fort|Praha
HU|Budapest|بوداپست|dome
RO|Bucharest|بخارست|manor|București
BG|Sofia|صوفیه|dome
GR|Athens|آتن|temple|Athina
RS|Belgrade|بلگراد|fort|Beograd
UA|Kyiv|کی‌یف|onion|Kiev
RU|Moscow|مسکو|onion|Moskva
RU|Saint Petersburg|سن پترزبورگ|dome|St Petersburg|Sankt Peterburg
LV|Riga|ریگا|spire
LT|Vilnius|ویلنیوس|clock
EE|Tallinn|تالین|fort
GE|Tbilisi|تفلیس|ridge
AM|Yerevan|ایروان|arches
AZ|Baku|باکو|flames
KZ|Almaty|آلماتی|ridge
IL|Tel Aviv|تل‌آویو|coast|Tel Aviv Yafo
QA|Doha|دوحه|twist
BH|Manama|منامه|sails
SA|Riyadh|ریاض|keyhole
IN|Mumbai|بمبئی|gate|Bombay
IN|Chennai|چنای|temple
IN|Bengaluru|بنگلور|garden|Bangalore
IN|New Delhi|دهلی نو|gate|Delhi
JP|Osaka|اوساکا|pagoda
JP|Yokohama|یوکوهاما|port
KR|Seoul|سئول|needle
HK|Hong Kong|هنگ‌کنگ|glass|Kowloon|Central
TW|Taipei|تایپه|steps|Taipei City
MY|Kuala Lumpur|کوالالامپور|towers
TH|Bangkok|بانکوک|pagoda
ID|Jakarta|جاکارتا|obelisk
PH|Manila|مانیل|coast
VN|Ho Chi Minh City|هوشی‌مین|glass|Saigon|Ho Chi Minh
AU|Melbourne|ملبورن|metro
AU|Perth|پرت|port
NZ|Auckland|اوکلند|needle
BR|São Paulo|سائو پائولو|cable
BR|Rio de Janeiro|ریو دو ژانیرو|coast
MX|Mexico City|مکزیکوسیتی|obelisk|Ciudad de Mexico
ZA|Johannesburg|ژوهانسبورگ|needle
ZA|Cape Town|کیپ تاون|coast|Kaapstad
""".trim().lines().mapIndexed { index, line ->
        val fields = line.split('|')
        val (cc, name, fa, motif) = fields
        val city = City(cc, name, fa, motif, if (index < 16) index else seed(cc, key(name)))
        for (alias in listOf(name, fa) + fields.drop(4)) {
            byKey[cc + "/" + key(alias)] = city
        }
        city
    }

    private fun seed(cc: String, normalized: String): Int =
        16 + (("$cc/$normalized").hashCode() and 0x3fffffff)

    fun resolve(country: String, raw: String): City {
        val cc = country.trim().uppercase(Locale.ROOT).takeIf { it.length == 2 && it.all { c -> c in 'A'..'Z' } }.orEmpty()
        val name = raw.take(96).filter { Character.getType(it) != Character.FORMAT.toInt() && !it.isISOControl() }.trim()
        val normalized = key(name).takeUnless { it in listOf("null", "unknown", "undefined", "na") }.orEmpty()
        return byKey["$cc/$normalized"] ?: City(cc, if (normalized.isEmpty()) "" else name,
            "", "horizon", seed(cc, normalized))
    }
}
