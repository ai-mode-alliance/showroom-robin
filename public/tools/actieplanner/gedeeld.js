/* Rekenlaag van de Actieplanner. Alle pagina's gebruiken dit bestand.
   Gegevens: omzet per week (Qlik), producten (Shopware) en trends. Alles verzonnen. Marge: prijs / 1,21 * 0,5. */
const AP = (() => {
  const BTW = 1.21;     // prijzen in Shopware zijn incl. 21% btw
  const INKOOP = 0.5;   // inkoop = 50% van de prijs zonder btw
  const GRENS = 10;     // marge per stuk moet boven dit bedrag blijven (zonder verzendkosten)
  const WACHT = 4;      // dezelfde categorie mag niet binnen 4 weken opnieuw een actie krijgen
  const OPSLAG = "actieplanner-planning-v1";   // hier bewaart de browser jouw aanpassingen aan het voorstel

  // Alle aanbiedingen. "diepte" = hoeveel procent korting het gemiddeld per stuk is.
  // "factor" = hoeveel van de normale netto prijs je gemiddeld per stuk overhoudt.
  const AANBIEDINGEN = [
    { id: "p5",  label: "5%",                     diepte: 5,  factor: 0.95, soort: "procent" },
    { id: "p10", label: "10%",                    diepte: 10, factor: 0.90, soort: "procent" },
    { id: "p15", label: "15%",                    diepte: 15, factor: 0.85, soort: "procent" },
    { id: "p20", label: "20%",                    diepte: 20, factor: 0.80, soort: "procent" },
    { id: "p25", label: "25%",                    diepte: 25, factor: 0.75, soort: "procent" },
    { id: "p30", label: "30%",                    diepte: 30, factor: 0.70, soort: "procent" },
    { id: "h2",  label: "2e halve prijs",         diepte: 25, factor: 0.75, soort: "bundel" },   // 1,5 betaald voor 2
    { id: "b31", label: "3+1 gratis",             diepte: 25, factor: 0.75, soort: "bundel" },   // 3 betaald voor 4
    { id: "b41", label: "4+1 gratis",             diepte: 20, factor: 0.80, soort: "bundel" },   // 4 betaald voor 5
    { id: "t10", label: "2e product 10% korting", diepte: 5,  factor: 0.95, soort: "bundel" }    // 1,9 betaald voor 2
  ];

  // Hoe diep mag de korting zijn, afhankelijk van hoe sterk de vraag is?
  // (score = vraagindex van vorig jaar, keer de trend. Vraagindex = omzet in die week gedeeld door de gemiddelde weekomzet van die categorie)
  const TREDEN = [
    { min: 2.0, doel: 10, tekst: "De vraag in deze week is meer dan twee keer zo hoog als gewoonlijk. Klanten kopen dan al, dus een lichte korting is genoeg." },
    { min: 1.6, doel: 15, tekst: "De vraag is duidelijk hoger dan gewoonlijk. Een middelmatige korting past: genoeg om mee te liften, zonder onnodig marge weg te geven." },
    { min: 1.3, doel: 20, tekst: "De vraag is iets hoger dan gewoonlijk. Een stevigere korting helpt om extra bestellingen binnen te halen." },
    { min: 1.1, doel: 25, tekst: "De vraag is rond het gemiddelde. De korting moet dus echt prikkelen om extra verkoop te krijgen." },
    { min: 0,   doel: 30, tekst: "De vraag is laag in deze week. Alleen een diepe korting trekt dan extra verkoop aan." }
  ];

  const eur = (n, d = 2) => (n < 0 ? "-" : "") + "€ " + Math.abs(n).toLocaleString("nl-NL", { minimumFractionDigits: d, maximumFractionDigits: d });
  const gerond = n => Math.round((n + Number.EPSILON) * 100) / 100;

  function isoWeek(datum) {
    const d = new Date(Date.UTC(datum.getFullYear(), datum.getMonth(), datum.getDate()));
    const dag = d.getUTCDay() || 7;
    d.setUTCDate(d.getUTCDate() + 4 - dag);
    const jaarStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
    return { week: Math.ceil(((d - jaarStart) / 86400000 + 1) / 7), jaar: d.getUTCFullYear() };
  }
  function maandagVan(datum, plusWeken) {
    const d = new Date(datum.getFullYear(), datum.getMonth(), datum.getDate());
    d.setDate(d.getDate() - ((d.getDay() + 6) % 7) + 7 * plusWeken);
    return d;
  }
  const kortDatum = d => d.toLocaleDateString("nl-NL", { day: "numeric", month: "short" });
  const periode = m => { const z = new Date(m); z.setDate(z.getDate() + 6); return kortDatum(m) + " – " + kortDatum(z); };

  // In welke maand valt een weeknummer? We nemen de donderdag van die week (zo telt een ISO-week altijd bij één maand).
  function maandVanWeek(week, jaar) {
    const d = new Date(jaar, 0, 4);
    d.setDate(4 - ((d.getDay() + 6) % 7) + (week - 1) * 7 + 3);
    return d.getMonth();
  }

  async function laad(basis = "") {
    const g = basis + "gegevens/";
    const [omzetJ, prodJ, trendJ] = await Promise.all(
      ["omzet-per-week.json", "producten.json", "trends.json"].map(f => fetch(g + f).then(r => r.json()))
    );
    const regels = omzetJ.regels.map(r => ({ jaar: r.Jaar, week: r.Week, merk: r.Merk, cat: r.Categorie, aantal: r.Aantal, omzet: r["Omzet incl. btw"] }));
    const trends = trendJ.trends;
    const GEWICHT = trendJ.gewicht;   // hoe zwaar een trend meetelt: score = vraag vorig jaar x (1 + trend% x gewicht)

    // Afronden doen we maar één keer, vanaf het exacte bedrag. Zo kloppen inkoop en marge overal met elkaar.
    const producten = prodJ.producten.map(p => {
      const bruto = p.price[0].gross;
      const exNetto = bruto / BTW, exInk = exNetto * INKOOP;      // afgesproken formule: marge = prijs / 1,21 * 0,5
      const marge = {};
      AANBIEDINGEN.forEach(a => marge[a.id] = gerond(exNetto * a.factor - exInk));
      return { nr: p.productNumber, naam: p.name, merk: p.manufacturer.name, cat: p.category, bruto, netto: gerond(exNetto), inkoop: gerond(exInk), basis: gerond(exNetto - exInk), marge, actief: p.active, voorraad: p.stock };
    });

    // Omzet opgeteld per jaar, week en naam (categorie, merk, of merk binnen een categorie)
    const som = { cat: {}, merk: {}, mc: {} };
    const jarenMet = new Set();
    regels.forEach(r => {
      jarenMet.add(r.jaar);
      [["cat", r.cat], ["merk", r.merk], ["mc", r.merk + "|" + r.cat]].forEach(([veld, n]) => {
        som[veld][n] ??= {};
        som[veld][n][r.jaar] ??= {};
        som[veld][n][r.jaar][r.week] = (som[veld][n][r.jaar][r.week] || 0) + r.omzet;
      });
    });
    const jaren = [...jarenMet].sort();

    // Vraagindex: omzet in de week gedeeld door de gemiddelde weekomzet van dat jaar
    function vraag(veld, naam, week, alleenJaar) {
      const perJaar = [];
      (alleenJaar ? [alleenJaar] : jaren).forEach(j => {
        const weken = som[veld][naam]?.[j];
        if (!weken || weken[week] == null) return;
        const vals = Object.values(weken);
        const gem = vals.reduce((a, b) => a + b, 0) / vals.length;
        perJaar.push({ jaar: j, omzet: weken[week], index: weken[week] / gem });
      });
      if (!perJaar.length) return null;
      return { index: perJaar.reduce((a, b) => a + b.index, 0) / perJaar.length, perJaar, opmerking: "" };
    }
    // Als er in geen enkel jaar een week 53 is, nemen we het gemiddelde van week 52 en week 1
    function vraagOfBuur(veld, naam, week, alleenJaar) {
      const v = vraag(veld, naam, week, alleenJaar);
      if (v) return v;
      const a = vraag(veld, naam, 52, alleenJaar), b = vraag(veld, naam, 1, alleenJaar);
      if (!a || !b) return null;
      return { index: (a.index + b.index) / 2, perJaar: [], opmerking: `Week ${week} komt in de gegevens niet voor; gemiddelde van week 52 en week 1.` };
    }
    const namen = veld => Object.keys(som[veld]);

    function beste(veld, naam, aantal = 3) {
      const rij = [];
      for (let w = 1; w <= 53; w++) { const v = vraag(veld, naam, w); if (v) rij.push({ week: w, index: v.index }); }
      return rij.sort((a, b) => b.index - a.index).slice(0, aantal).map(x => x.week).sort((a, b) => a - b);
    }

    // Sterkste merken BINNEN een categorie in een week (hoogste vraagindex). Dit gebruiken Dashboard en Verkoop per week allebei.
    function merkenInCat(cat, week) {
      const merken = [...new Set(producten.filter(p => p.cat === cat).map(p => p.merk))];
      return merken.map(m => ({ merk: m, v: vraagOfBuur("mc", m + "|" + cat, week) })).filter(x => x.v)
        .sort((a, b) => b.v.index - a.v.index).map(x => ({ merk: x.merk, index: x.v.index }));
    }

    // ---- Trends ----
    const trendenVoor = (cat, week) => trends.filter(t => t.soort === "vraag" && t.categorieen.includes(cat) && t.weken.includes(week));
    // Score = vraag vorig jaar x (1 + trend% x gewicht). Zonder trend is de score gelijk aan de vraag.
    function score(cat, week, metTrends = true) {
      const v = vraagOfBuur("cat", cat, week);
      if (!v) return null;
      const tr = metTrends ? trendenVoor(cat, week) : [];
      const pct = tr.reduce((s, t) => s + t.pct, 0);
      const factor = 1 + pct / 100 * GEWICHT;
      return { v, tr, pct, factor, score: v.index * factor };
    }

    // Welke aanbiedingen houden de marge boven de grens? (minstens 3 producten, of alle producten die al boven de grens zaten)
    function mogelijk(cat) {
      const prods = producten.filter(p => p.cat === cat && p.actief);
      const boven = prods.filter(p => p.basis > GRENS);
      if (!boven.length) return { prods, vereist: 0, opties: [], reden: `de marge ligt al zonder korting onder € ${GRENS}` };
      const vereist = Math.min(3, boven.length);
      const opties = AANBIEDINGEN.filter(o => prods.filter(p => p.marge[o.id] > GRENS).length >= vereist);
      return { prods, vereist, opties, reden: opties.length ? "" : `bij elke korting blijft de marge bij te veel producten onder € ${GRENS}` };
    }

    // Bouw de actie voor één week en één categorie. optieId = door jou gekozen korting; leeg = de tool kiest.
    function bouwActie(week, cat, optieId = null, metTrends = true) {
      const m = mogelijk(cat), s = score(cat, week, metTrends);
      if (!m.opties.length || !s) return null;
      const trede = TREDEN.find(t => s.score >= t.min);
      const heren = cat.startsWith("Heren");
      let optie = optieId ? m.opties.find(o => o.id === optieId) : null;
      const eigenKorting = !!optie;
      if (!optie) {
        const rij = AANBIEDINGEN.filter(a => a.diepte <= trede.doel)
          .sort((a, b) => b.diepte - a.diepte || (heren ? (b.soort === "bundel") - (a.soort === "bundel") : (a.soort === "bundel") - (b.soort === "bundel")));
        optie = rij.find(o => m.opties.includes(o)) || m.opties[0];
      }
      const ok = m.prods.filter(p => p.marge[optie.id] > GRENS);
      const laagste = ok.slice().sort((a, b) => a.marge[optie.id] - b.marge[optie.id])[0];
      const laatsteJaar = s.v.perJaar.length ? s.v.perJaar[s.v.perJaar.length - 1] : null;
      return {
        week, cat, vraag: s.v, trends: s.tr, trendPct: s.pct, score: s.score, trede, optie, ok, alle: m.prods, laagste,
        vereist: m.vereist, topMerk: merkenInCat(cat, week)[0]?.merk || "", omzetVj: laatsteJaar,
        teDiep: !eigenKorting && optie.diepte < trede.doel, eigenKorting
      };
    }

    // Het voorstel van de tool zelf, week voor week. Een categorie die in de 4 weken ervoor al aan de beurt was, slaan we over.
    function autoPlan(weken, metTrends = true) {
      const uit = [];
      weken.forEach((w, i) => {
        const bezet = new Map();
        for (let j = Math.max(0, i - WACHT); j < i; j++) if (uit[j].cat) bezet.set(uit[j].cat, uit[j].week);
        const rangschikt = namen("cat").map(c => ({ cat: c, s: score(c, w, metTrends) })).filter(x => x.s).sort((a, b) => b.s.score - a.s.score);
        const overgeslagen = [], regelOvergeslagen = [];
        for (const k of rangschikt) {
          if (bezet.has(k.cat)) { regelOvergeslagen.push({ cat: k.cat, week: bezet.get(k.cat) }); overgeslagen.push(`${k.cat}: kwam in week ${bezet.get(k.cat)} al aan bod`); continue; }
          const a = bouwActie(w, k.cat, null, metTrends);
          if (!a) { overgeslagen.push(`${k.cat}: ${mogelijk(k.cat).reden}`); continue; }
          uit.push({ ...a, overgeslagen, regelOvergeslagen });
          return;
        }
        uit.push({ week: w, geen: true, overgeslagen, regelOvergeslagen });
      });
      return uit;
    }

    // ---- Planning komende weken, met jouw aanpassingen ----
    function weekLijst(aantal, nu) {
      const uit = [];
      for (let k = 1; k <= aantal; k++) {
        const maandag = maandagVan(nu, k);
        const { week, jaar } = isoWeek(maandag);
        uit.push({ week, jaar, maandag, periode: periode(maandag) });
      }
      return uit;
    }
    const sleutelVan = (wk, aantal) => `${wk[0].jaar}-${wk[0].week}-${aantal}`;
    function leesOpslag(sleutel, aantal) {
      try {
        const o = JSON.parse(localStorage.getItem(OPSLAG));
        if (o && o.sleutel === sleutel && Array.isArray(o.slots) && o.slots.length === aantal) return o.slots;
      } catch (e) { /* geen opslag beschikbaar: dan werken we met het voorstel van de tool */ }
      return null;
    }
    function schrijfOpslag(sleutel, slots) {
      try { localStorage.setItem(OPSLAG, JSON.stringify({ sleutel, slots })); } catch (e) { /* niet bewaren kan, dan blijft het bij deze pagina */ }
    }

    function planning(aantal = 5, nu = new Date()) {
      const wk = weekLijst(aantal, nu);
      const auto = autoPlan(wk.map(x => x.week), true);
      const slots = leesOpslag(sleutelVan(wk, aantal), aantal);
      return wk.map((x, i) => {
        let a = null, aangepast = false;
        if (slots && slots[i]?.cat) {
          a = bouwActie(x.week, slots[i].cat, slots[i].optie);
          if (a) aangepast = auto[i].geen || a.cat !== auto[i].cat || (!!slots[i].optie && a.optie.id !== auto[i].optie.id);
        }
        if (!a) a = auto[i];
        return { ...a, jaar: x.jaar, maandag: x.maandag, periode: x.periode, aangepast, voorstel: auto[i], index: i };
      });
    }

    // Huidige stand van het voorstel, als lijst van { cat, optie } (optie leeg = de tool kiest de korting)
    function huidigeSlots(aantal, nu) {
      const wk = weekLijst(aantal, nu);
      const opgeslagen = leesOpslag(sleutelVan(wk, aantal), aantal);
      if (opgeslagen) return { wk, slots: opgeslagen.map(s => ({ cat: s.cat, optie: s.optie || null })) };
      return { wk, slots: autoPlan(wk.map(x => x.week), true).map(a => ({ cat: a.cat || null, optie: null })) };
    }
    const botsing = (slots, i, cat) => {
      for (let j = Math.max(0, i - WACHT); j <= Math.min(slots.length - 1, i + WACHT); j++) if (j !== i && slots[j].cat === cat) return j;
      return -1;
    };

    // Welke categorieën mag je in week i kiezen? (niet binnen 4 weken dezelfde, en de marge moet haalbaar zijn)
    function categorieKeuzes(i, aantal = 5, nu = new Date()) {
      const { wk, slots } = huidigeSlots(aantal, nu);
      return namen("cat").sort((a, b) => a.localeCompare(b, "nl")).map(cat => {
        const m = mogelijk(cat), j = botsing(slots, i, cat);
        let reden = "";
        if (j >= 0) reden = `staat al in week ${wk[j].week}`;
        else if (!m.opties.length) reden = "marge te laag";
        else if (!score(cat, wk[i].week)) reden = "geen gegevens";
        return { cat, toegestaan: !reden, reden, gekozen: slots[i].cat === cat };
      });
    }
    // Welke kortingen mag je bij de gekozen categorie kiezen? (alleen die de marge boven de grens houden)
    const kortingKeuzes = cat => cat ? mogelijk(cat).opties : [];

    function wijzig(fn, aantal = 5, nu = new Date()) {
      const { wk, slots } = huidigeSlots(aantal, nu);
      if (fn(slots, wk) === false) return false;
      schrijfOpslag(sleutelVan(wk, aantal), slots);
      return true;
    }
    // Wissel de acties van twee weken om. De korting voor de nieuwe week rekent de tool opnieuw uit, tenzij je hem zelf had gekozen.
    const verwissel = (i, j) => wijzig(s => { if (!s[i] || !s[j]) return false; [s[i], s[j]] = [s[j], s[i]]; });
    const kiesCategorie = (i, cat) => wijzig((s, wk) => {
      const ok = categorieKeuzes(i).find(k => k.cat === cat)?.toegestaan;
      if (!ok) return false;
      s[i] = { cat, optie: null };
    });
    const kiesKorting = (i, optieId) => wijzig(s => {
      if (optieId && !kortingKeuzes(s[i].cat).some(o => o.id === optieId)) return false;
      s[i].optie = optieId || null;
    });
    const herstel = () => { try { localStorage.removeItem(OPSLAG); } catch (e) { /* niets te herstellen */ } };

    return {
      producten, regels, jaren, trends, gewicht: GEWICHT, vraag, vraagOfBuur, namen, beste, merkenInCat, trendenVoor, score, mogelijk,
      bouwActie, autoPlan, planning, categorieKeuzes, kortingKeuzes, verwissel, kiesCategorie, kiesKorting, herstel,
      weekLijst, melding: omzetJ.melding
    };
  }

  return { laad, INKOOP, AANBIEDINGEN, TREDEN, GRENS, WACHT, BTW, eur, isoWeek, maandagVan, periode, maandVanWeek };
})();
