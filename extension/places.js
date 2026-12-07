/* South African towns and cities for the whole-country scraper.
   Big cities are split into suburbs, because Google Maps shows at most ~120
   businesses per search: "plumbers in Johannesburg" would miss most of them,
   "plumbers in Sandton, Johannesburg" + "plumbers in Randburg, Johannesburg"… won't.
   A * in front of a town marks a big town (used by the quick-select buttons). */
var SA = (function () {
  const DATA = [
    { p: 'Gauteng', metros: {
        'Johannesburg': 'Johannesburg CBD, Sandton, Randburg, Rosebank, Fourways, Midrand, Roodepoort, Soweto, Northcliff, Melville, Parktown, Bryanston, Rivonia, Sunninghill, Lonehill, Douglasdale, Honeydew, Florida, Linden, Greenside, Houghton, Lenasia, Alexandra, Diepsloot, Eldorado Park, Turffontein, Rosettenville, Mondeor, Glenvista, Bassonia, Southgate, Cresta, Hyde Park, Illovo, Lanseria, Cosmo City, Northriding, Weltevreden Park, Strubens Valley, Ruimsig, Orange Farm',
        'Pretoria': 'Pretoria CBD, Centurion, Hatfield, Brooklyn, Menlyn, Lynnwood, Garsfontein, Faerie Glen, Moreleta Park, Silverton, Arcadia, Sunnyside, Pretoria North, Akasia, Montana, Wonderboom, Sinoville, Mamelodi, Atteridgeville, Soshanguve, Mabopane, Ga-Rankuwa, Laudium, Pretoria West, Waterkloof, Irene, Olievenhoutbosch, Eldoraigne, Lyttelton, Rooihuiskraal, Equestria, Queenswood',
        'Ekurhuleni (East Rand)': 'Kempton Park, Benoni, Boksburg, Germiston, Alberton, Edenvale, Bedfordview, Springs, Brakpan, Nigel, Tembisa, Thokoza, Katlehong, Vosloorus, Daveyton, Tsakane, KwaThema, Duduza, Isando'
      },
      towns: '*Krugersdorp, *Randfontein, Westonaria, Carletonville, *Vereeniging, *Vanderbijlpark, Meyerton, Heidelberg, Magaliesburg, Muldersdrift, Bronkhorstspruit, Cullinan, Hammanskraal, Sebokeng, Evaton, Kagiso' },

    { p: 'Western Cape', metros: {
        'Cape Town': 'Cape Town CBD, Sea Point, Green Point, Gardens, Woodstock, Observatory, Claremont, Rondebosch, Newlands, Wynberg, Kenilworth, Constantia, Tokai, Bergvliet, Plumstead, Retreat, Muizenberg, Fish Hoek, Hout Bay, Camps Bay, Bellville, Durbanville, Parow, Goodwood, Brackenfell, Kuils River, Kraaifontein, Milnerton, Table View, Bloubergstrand, Parklands, Montague Gardens, Century City, Pinelands, Athlone, Mitchells Plain, Khayelitsha, Strand, Somerset West, Gordons Bay, Elsies River, Epping, Philippi, Gugulethu, Grassy Park, Melkbosstrand, Atlantis, Edgemead'
      },
      towns: '*Stellenbosch, *Paarl, Wellington, Franschhoek, *Worcester, Robertson, Montagu, Ceres, Malmesbury, Darling, Saldanha, Vredenburg, Langebaan, Piketberg, Moorreesburg, Clanwilliam, Citrusdal, Vredendal, *Hermanus, Kleinmond, Caledon, Grabouw, Bredasdorp, Swellendam, *George, *Knysna, Plettenberg Bay, *Mossel Bay, *Oudtshoorn, Wilderness, Sedgefield, Riversdale, Stilbaai, Beaufort West, Prince Albert, Laingsburg, Ladismith, Calitzdorp, Tulbagh, Riebeek Kasteel' },

    { p: 'KwaZulu-Natal', metros: {
        'Durban': 'Durban CBD, Berea, Morningside, Musgrave, Glenwood, Umbilo, Overport, Sydenham, Westville, Pinetown, Hillcrest, Kloof, Gillitts, Waterfall, Queensburgh, Chatsworth, Phoenix, Umhlanga, La Lucia, Durban North, Mount Edgecombe, Verulam, Tongaat, Umlazi, Amanzimtoti, Kingsburgh, Isipingo, KwaMashu, Inanda, Newlands West, Clairwood, Mobeni, Bluff, Montclair, Malvern, New Germany, Mariannhill, Cato Ridge, Umkomaas'
      },
      towns: '*Pietermaritzburg, Howick, Hilton, Richmond, *Ballito, Salt Rock, KwaDukuza, Mandeni, *Richards Bay, *Empangeni, Eshowe, Mtunzini, Melmoth, Ulundi, Vryheid, *Newcastle, Dundee, *Ladysmith, Estcourt, Mooi River, Bergville, Winterton, *Port Shepstone, Margate, Shelly Beach, Scottburgh, Hibberdene, Port Edward, Harding, Kokstad, Ixopo, Greytown, Pongola, Mkuze, Hluhluwe, St Lucia, Jozini, Utrecht, Glencoe, Paulpietersburg, Underberg, Nottingham Road' },

    { p: 'Eastern Cape', metros: {
        'Gqeberha (Port Elizabeth)': 'Gqeberha CBD, Summerstrand, Walmer, Newton Park, Lorraine, Kabega Park, Westering, Sunridge Park, Mill Park, Humewood, North End, Korsten, Motherwell, New Brighton, KwaZakhele, Bethelsdorp, Kariega, Despatch, Bluewater Bay, Theescombe',
        'East London': 'East London CBD, Vincent, Beacon Bay, Gonubie, Nahoon, Quigney, Cambridge, Southernwood, Amalinda, Mdantsane, Qonce, Bhisho'
      },
      towns: '*Mthatha, *Komani, *Makhanda, Port Alfred, Kenton-on-Sea, *Jeffreys Bay, Humansdorp, St Francis Bay, Graaff-Reinet, Cradock, Somerset East, Butterworth, Aliwal North, Fort Beaufort, Alice, Stutterheim, Port St Johns, Matatiele, Lusikisiki, Burgersdorp, Dutywa' },

    { p: 'Free State', metros: {
        'Bloemfontein': 'Bloemfontein CBD, Westdene, Langenhovenpark, Bayswater, Brandwag, Universitas, Fichardt Park, Heuwelsig, Willows, Heidedal, Botshabelo, Thaba Nchu'
      },
      towns: '*Welkom, Virginia, Odendaalsrus, *Kroonstad, *Bethlehem, Harrismith, *Sasolburg, Parys, Phuthaditjhaba, Ficksburg, Ladybrand, Senekal, Bothaville, Frankfort, Heilbron, Vrede, Reitz, Clarens, Zastron, Smithfield, Jagersfontein, Koffiefontein, Trompsburg, Wesselsbron, Hennenman, Ventersburg, Theunissen, Viljoenskroon, Villiers, Philippolis, Deneysville' },

    { p: 'Limpopo', metros: {},
      towns: '*Polokwane, *Mokopane, *Thohoyandou, *Louis Trichardt, Musina, *Tzaneen, Phalaborwa, Giyani, Lephalale, Bela-Bela, Modimolle, Thabazimbi, Burgersfort, Lebowakgomo, Hoedspruit, Groblersdal, Marble Hall, Seshego, Mankweng, Haenertsburg, Vaalwater, Alldays, Jane Furse, Malamulele, Nkowankowa, Modjadjiskloof, Northam' },

    { p: 'Mpumalanga', metros: {},
      towns: '*Mbombela, White River, Hazyview, Sabie, Graskop, Lydenburg, Barberton, Malelane, Komatipoort, *eMalahleni, *Middelburg, *Secunda, Standerton, *Ermelo, Bethal, Piet Retief, Volksrust, Delmas, Kriel, Belfast, Machadodorp, Carolina, KwaMhlanga, Siyabuswa, Kabokweni, KaNyamazane, Leandra, Balfour, Ogies, Kinross, Evander, Amersfoort, Badplaas, Bushbuckridge, Dullstroom' },

    { p: 'North West', metros: {},
      towns: '*Rustenburg, *Mahikeng, *Potchefstroom, *Klerksdorp, *Brits, Hartbeespoort, Lichtenburg, Zeerust, Vryburg, Orkney, Stilfontein, Wolmaransstad, Schweizer-Reneke, Christiana, Bloemhof, Koster, Swartruggens, Mogwase, Taung, Delareyville, Coligny, Ventersdorp, Mmabatho, Phokeng' },

    { p: 'Northern Cape', metros: {},
      towns: '*Kimberley, *Upington, Springbok, Kuruman, Kathu, De Aar, Colesberg, Postmasburg, Calvinia, Prieska, Hartswater, Jan Kempdorp, Barkly West, Warrenton, Victoria West, Carnarvon, Sutherland, Port Nolloth, Kakamas, Keimoes, Groblershoop, Douglas, Hopetown, Danielskuil, Pofadder, Kenhardt, Garies, Alexander Bay' }
  ];

  const split = s => String(s || '').split(',').map(x => x.trim()).filter(Boolean);
  const metroShort = m => m.replace(/\s*\(.*\)$/, ''); // "Ekurhuleni (East Rand)" -> "Ekurhuleni"

  /* Every place gets an id that is also the text used in the Maps search:
     suburbs -> "Sandton, Johannesburg", towns -> "Howick, KwaZulu-Natal". */
  const provinces = DATA.map(d => ({
    name: d.p,
    metros: Object.keys(d.metros).map(m => ({
      name: m,
      places: split(d.metros[m]).map(s => ({ id: s + ', ' + metroShort(m), name: s, kind: 'suburb' }))
    })),
    towns: split(d.towns).map(t => {
      const big = t.startsWith('*');
      const name = t.replace(/^\*/, '');
      return { id: name + ', ' + d.p, name, kind: big ? 'bigtown' : 'town' };
    })
  }));

  const all = [];
  provinces.forEach(p => { p.metros.forEach(m => all.push(...m.places)); all.push(...p.towns); });

  const PROVINCE_NAMES = DATA.map(d => d.p);
  /* "Howick, KwaZulu-Natal" -> "Howick" (for the CRM's location field) */
  function cleanArea(a) {
    const re = new RegExp(',\\s*(' + PROVINCE_NAMES.join('|') + ')\\s*$', 'i');
    return String(a || '').replace(re, '').trim();
  }

  return { provinces, all, cleanArea };
})();
