/* Rekenlaag van de Actieplanner. Alle drie de pagina's gebruiken dit bestand.
   Gegevens: omzet per week (Qlik) en producten (Shopware). Alles verzonnen. Marge: prijs / 1,21 * 0,5. */
const AP = (() => {
  const BTW = 1.21;     // prijzen in Shopware zijn incl. 21% btw
  const INKOOP = 0.5;   // inkoop = 50% van de prijs zonder btw
  const GRENS = 10;     // marge per stuk moet boven dit bedrag blijven (zonder verzendkosten)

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

  // Hoe diep mag de korting zijn, afhankelijk van hoe sterk de vraag die week vorig jaar was?
  // (vraagindex = omzet in die week gedeeld door de gemiddelde weekomzet van die categorie)
  const TREDEN = [
    { min: 2.0, doel: 10, tekst: "De vraag in deze week was vorig jaar meer dan twee keer zo hoog als gewoonlijk. Klanten kopen dan al, dus een lichte korting is genoeg." },
    { min: 1.6, doel: 15, tekst: "De vraag was vorig jaar duidelijk hoger dan gewoonlijk. Een middelmatige korting past: genoeg om mee te liften, zonder onnodig marge weg te geven." },
    { min: 1.3, doel: 20, tekst: "De vraag was vorig jaar iets hoger dan gewoonlijk. Een stevigere korting helpt om extra bestellingen binnen te halen." },
    { min: 1.1, doel: 25, tekst: "De vraag was vorig jaar rond het gemiddelde. De korting moet dus echt prikkelen om extra verkoop te krijgen." },
    { min: 0,   doel: 30, tekst: "De vraag was vorig jaar laag in deze week. Alleen een diepe korting trekt dan extra verkoop aan." }
  ];

  const eur = (n, d = 2) => (n < 0 ? "-" : "") + "€ " + Math.abs(n).toLocaleString("nl-NL", { minimumFractionDigits: d, maximumFractionDigits: d });
  const gerond = n => Math.round(n * 100) / 100;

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

  async function laad(basis = "") {
    const g = basis + "gegevens/";
    const [omzetJ, prodJ] = await Promise.all(
      ["omzet-per-week.json", "producten.json"].map(f => fetch(g + f).then(r => r.json()))
    );
    const regels = omzetJ.regels.map(r => ({ jaar: r.Jaar, week: r.Week, merk: r.Merk, cat: r.Categorie, aantal: r.Aantal, omzet: r["Omzet incl. btw"] }));

    const producten = prodJ.producten.map(p => {
      const bruto = p.price[0].gross, netto = gerond(bruto / BTW), ink = gerond(netto * INKOOP);   // afgesproken formule: marge = prijs / 1,21 * 0,5
      const marge = {};
      AANBIEDINGEN.forEach(a => marge[a.id] = gerond(netto * a.factor - ink));
      return { nr: p.productNumber, naam: p.name, merk: p.manufacturer.name, cat: p.category, bruto, netto, inkoop: ink, basis: gerond(netto - ink), marge, actief: p.active, voorraad: p.stock };
    });

    // Omzet opgeteld per jaar, week en naam (categorie of merk)
    const som = { cat: {}, merk: {} };
    const jarenMet = new Set();
    regels.forEach(r => {
      jarenMet.add(r.jaar);
      ["cat", "merk"].forEach(veld => {
        const n = r[veld];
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

    // Kies de actie voor één week
    function kiesActie(week) {
      const rangschikt = namen("cat")
        .map(c => ({ cat: c, v: vraagOfBuur("cat", c, week) }))
        .filter(x => x.v).sort((a, b) => b.v.index - a.v.index);
      const overgeslagen = [];
      for (const kandidaat of rangschikt) {
        const { cat, v } = kandidaat;
        const prods = producten.filter(p => p.cat === cat && p.actief);
        const bovenBasis = prods.filter(p => p.basis > GRENS);
        if (!bovenBasis.length) { overgeslagen.push(`${cat}: de marge ligt al zonder korting onder € ${GRENS}`); continue; }
        const trede = TREDEN.find(t => v.index >= t.min);
        const vereist = Math.min(3, bovenBasis.length);
        const heren = cat.startsWith("Heren");
        const opties = AANBIEDINGEN.filter(a => a.diepte <= trede.doel)
          .sort((a, b) => b.diepte - a.diepte || (heren ? (b.soort === "bundel") - (a.soort === "bundel") : (a.soort === "bundel") - (b.soort === "bundel")));
        let gekozen = null;
        for (const o of opties) {
          const ok = prods.filter(p => p.marge[o.id] > GRENS);
          if (ok.length >= vereist) { gekozen = { optie: o, ok }; break; }
        }
        if (!gekozen) { overgeslagen.push(`${cat}: bij elke korting blijft de marge bij te veel producten onder € ${GRENS}`); continue; }

        const { optie, ok } = gekozen;
        const topMerk = Object.entries(producten.filter(p => p.cat === cat).reduce((m, p) => (m[p.merk] = 0, m), {}))
          .map(([m]) => ({ m, v: jaren.reduce((s, j) => s + (som.merk[m]?.[j]?.[week] || 0), 0) }))
          .sort((a, b) => b.v - a.v)[0];
        const laatsteJaar = v.perJaar.length ? v.perJaar[v.perJaar.length - 1] : null;
        const laagste = ok.slice().sort((a, b) => a.marge[optie.id] - b.marge[optie.id])[0];
        return {
          week, cat, vraag: v, trede, optie, ok, alle: prods, laagste, overgeslagen, topMerk: topMerk.m,
          omzetVj: laatsteJaar, vereist,
          teDiep: optie.diepte < trede.doel
        };
      }
      return { week, geen: true, overgeslagen };
    }

    // Planning voor de komende weken (vanaf volgende week)
    function planning(aantal = 5, nu = new Date()) {
      const uit = [];
      for (let k = 1; k <= aantal; k++) {
        const maandag = maandagVan(nu, k);
        const { week, jaar } = isoWeek(maandag);
        uit.push({ ...kiesActie(week), jaar, maandag, periode: periode(maandag) });
      }
      return uit;
    }

    return { producten, regels, jaren, vraag, vraagOfBuur, namen, beste, kiesActie, planning, melding: omzetJ.melding };
  }

  return { laad, INKOOP, AANBIEDINGEN, TREDEN, GRENS, BTW, eur, isoWeek, maandagVan, periode };
})();
