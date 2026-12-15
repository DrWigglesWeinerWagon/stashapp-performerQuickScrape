/*
 * Performer Quick Scrape
 * Version: 0.4.0
 *
 * Changelog
 *   0.4.0  Rebuilt on the studioTools UI structure: search is a popover panel under the button,
 *          the comparison is a merge-style overlay with list editor and tag picker. "All" shows the
 *          single top match per site; a single site shows only exact name matches.
 *   0.3.0  Dialogs restyled to match studioTools (3-column Existing / Merged grid with
 *          select buttons, info and warning boxes, editable merged values); search shows
 *          only the top result per source.
 *   0.2.0  Icon, button style and placement taken from studioTools; source buttons
 *          (All / StashDB / ThePornDB / JAVStash / custom) with 8 s per-source timeout
 *          and remembered selection; guard against the script being run twice.
 *   0.1.0  Initial version.
 */
(function () {
  "use strict";

  // Stash can re-run plugin scripts while it polls tasks; running twice would stack observers.
  if (window.__performerQuickScrapeLoaded) return;
  window.__performerQuickScrapeLoaded = true;

  const VERSION = "0.4.0";
  const BTN_ID = "pqs-button";
  const OVERLAY_ID = "pqs-overlay";
  const TOOLTIP = "Search StashDB/ThePornDB/JAVStash and update performer info";

  // Button icon: the same icon studioTools uses on its green "update" button
  // (Feather Icons "download-cloud", MIT licensed).
  const ICON_SVG =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
    '<polyline points="8 17 12 21 16 17"/><line x1="12" y1="12" x2="12" y2="21"/>' +
    '<path d="M20.88 18.09A5 5 0 0 0 18 9h-1.26A8 8 0 1 0 3 16.29"/></svg>';

  const baseURL = (() => {
    let b = document.querySelector("base")?.getAttribute("href") || "/";
    if (!b.endsWith("/")) b += "/";
    return b;
  })();

  async function gql(query, variables) {
    const res = await fetch(baseURL + "graphql", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query, variables }),
    });
    const json = await res.json();
    if (json.errors && json.errors.length) {
      throw new Error(json.errors.map((e) => e.message).join("; "));
    }
    return json.data;
  }

  function h(tag, attrs, ...children) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (k === "class") el.className = v;
      else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
      else if (v === true) el.setAttribute(k, "");
      else if (v !== false && v != null) el.setAttribute(k, v);
    }
    for (const c of children.flat()) {
      if (c == null) continue;
      el.appendChild(typeof c === "string" ? document.createTextNode(c) : c);
    }
    return el;
  }

  const lc = (s) => String(s).trim().toLowerCase();
  const uniqCI = (arr) => {
    const seen = new Set();
    return arr.filter((x) => {
      const k = lc(x);
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  };

  // ---------- search sources (modeled on studioTools) ----------
  const SEARCH_SOURCES = [
    { key: "stashdb", label: "StashDB", host: "stashdb.org" },
    { key: "theporndb", label: "ThePornDB", host: "theporndb.net" },
    { key: "javstash", label: "JAVStash", host: "javstash.org" },
  ];
  const SOURCE_ALL = "__all__";
  const SOURCE_STORAGE_KEY = "performerQuickScrape.searchSource";
  const SEARCH_TIMEOUT_MS = 8000;

  function endpointHost(ep) {
    try {
      return new URL(ep).host;
    } catch (e) {
      return ep || "";
    }
  }

  // Built-in keys match a configured endpoint by host; custom instances use their endpoint as key.
  function findSourceBox(boxes, key) {
    for (const box of boxes || []) {
      const ep = box.endpoint || "";
      if (ep === key) return box;
      for (const s of SEARCH_SOURCES) {
        if (s.key === key && ep.toLowerCase().indexOf(s.host) !== -1) return box;
      }
    }
    return null;
  }

  function customBoxes(boxes) {
    const out = (boxes || []).filter((b) => {
      const ep = (b.endpoint || "").toLowerCase();
      return ep && !SEARCH_SOURCES.some((s) => ep.indexOf(s.host) !== -1);
    });
    return out.sort((a, b) => endpointHost(a.endpoint).localeCompare(endpointHost(b.endpoint)));
  }

  // Sources used by "All": configured built-ins first, then custom instances
  function availableSources(boxes) {
    const list = [];
    for (const s of SEARCH_SOURCES) {
      const box = findSourceBox(boxes, s.key);
      if (box) list.push({ key: s.key, label: s.label, box });
    }
    for (const b of customBoxes(boxes)) list.push({ key: b.endpoint, label: b.name || endpointHost(b.endpoint), box: b });
    return list;
  }

  function withTimeout(promise, ms) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const e = new Error("timeout");
        e.timeout = true;
        reject(e);
      }, ms);
      promise.then(
        (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        (err) => {
          clearTimeout(timer);
          reject(err);
        }
      );
    });
  }

  // ---------- schema discovery ----------
  // Only fields that exist in this Stash version are requested / written, so the plugin
  // keeps working when Stash adds or renames performer fields.
  const typeCache = new Map();
  async function typeFieldSet(name) {
    if (typeCache.has(name)) return typeCache.get(name);
    const d = await gql(`query ($n: String!) { __type(name: $n) { fields { name } inputFields { name } } }`, { n: name });
    const t = d.__type || {};
    const set = new Set([...(t.fields || []), ...(t.inputFields || [])].map((f) => f.name));
    typeCache.set(name, set);
    return set;
  }

  let capsPromise = null;
  function getCaps() {
    if (!capsPromise) {
      capsPromise = Promise.all([
        typeFieldSet("Performer"),
        typeFieldSet("PerformerUpdateInput"),
        typeFieldSet("ScrapedPerformer"),
        typeFieldSet("ScrapedTag"),
      ]).then(([perf, input, scraped, scrapedTag]) => {
        if (!perf.size || !input.size || !scraped.size) {
          throw new Error("Could not read the Stash GraphQL schema (introspection may be disabled).");
        }
        return { perf, input, scraped, scrapedTag };
      });
      capsPromise.catch(() => (capsPromise = null));
    }
    return capsPromise;
  }

  const PERF_CANDIDATES = [
    "id", "name", "disambiguation", "gender", "alias_list", "urls", "birthdate", "death_date", "ethnicity", "country",
    "eye_color", "height_cm", "measurements", "fake_tits", "penis_length", "circumcised", "career_length",
    "career_start", "career_end", "tattoos", "piercings", "hair_color", "weight", "details", "image_path",
  ];
  const SCRAPED_CANDIDATES = [
    "stored_id", "name", "disambiguation", "gender", "url", "urls", "birthdate", "death_date", "ethnicity", "country",
    "eye_color", "height", "measurements", "fake_tits", "penis_length", "circumcised", "career_length", "career_start",
    "career_end", "tattoos", "piercings", "aliases", "images", "image", "details", "hair_color", "weight", "remote_site_id",
  ];

  function performerSelection(caps) {
    let sel = PERF_CANDIDATES.filter((k) => caps.perf.has(k)).join(" ");
    if (caps.perf.has("tags")) sel += " tags { id name }";
    if (caps.perf.has("stash_ids")) sel += " stash_ids { endpoint stash_id }";
    return sel;
  }

  function scrapedSelection(caps) {
    let sel = SCRAPED_CANDIDATES.filter((k) => caps.scraped.has(k)).join(" ");
    if (caps.scraped.has("tags")) {
      const tf = ["stored_id", "name"].filter((k) => caps.scrapedTag.has(k));
      sel += ` tags { ${tf.length ? tf.join(" ") : "name"} }`;
    }
    return sel;
  }

  // ---------- Stash API calls ----------
  async function fetchPerformer(id, caps) {
    const d = await gql(`query ($id: ID!) { findPerformer(id: $id) { ${performerSelection(caps)} } }`, { id: String(id) });
    if (!d.findPerformer) throw new Error("Performer not found.");
    return d.findPerformer;
  }

  async function fetchStashBoxes() {
    const d = await gql(`query { configuration { general { stashBoxes { name endpoint } } } }`);
    return (d.configuration && d.configuration.general && d.configuration.general.stashBoxes) || [];
  }

  function boxLabel(box) {
    if (box.name) return box.name;
    try {
      return new URL(box.endpoint).hostname;
    } catch (e) {
      return box.endpoint;
    }
  }

  // Search one stash-box through Stash's own scraper endpoint (Stash holds the API key)
  async function searchBox(box, index, query, caps) {
    const q = `query ($src: ScraperSourceInput!, $input: ScrapeSinglePerformerInput!) {
      scrapeSinglePerformer(source: $src, input: $input) { ${scrapedSelection(caps)} }
    }`;
    let d;
    try {
      d = await gql(q, { src: { stash_box_endpoint: box.endpoint }, input: { query } });
    } catch (e) {
      if (!/stash_box_endpoint/i.test(e.message)) throw e;
      d = await gql(q, { src: { stash_box_index: index }, input: { query } }); // older Stash versions
    }
    return d.scrapeSinglePerformer || [];
  }

  const tagCache = new Map();
  async function findTag(name) {
    const key = lc(name);
    if (tagCache.has(key)) return tagCache.get(key);
    const d = await gql(`query ($q: String!) { findTags(filter: { q: $q, per_page: 25 }) { tags { id name aliases } } }`, { q: name });
    const list = d.findTags.tags;
    const hit =
      list.find((t) => lc(t.name) === key) || list.find((t) => (t.aliases || []).some((a) => lc(a) === key));
    const res = hit ? { id: hit.id, name: hit.name } : null;
    tagCache.set(key, res);
    return res;
  }

  async function createTag(name) {
    const d = await gql(`mutation ($input: TagCreateInput!) { tagCreate(input: $input) { id name } }`, { input: { name } });
    tagCache.set(lc(name), { id: d.tagCreate.id, name: d.tagCreate.name });
    return d.tagCreate.id;
  }

  // ---------- field model ----------
  const GENDERS = ["MALE", "FEMALE", "TRANSGENDER_MALE", "TRANSGENDER_FEMALE", "INTERSEX", "NON_BINARY"];
  const CIRC = ["CUT", "UNCUT"];

  // kind: text | textarea | int | float | enum | list
  const FIELDS = [
    { key: "name", label: "Name", kind: "text", perf: "name", scr: ["name"], input: "name" },
    { key: "disambiguation", label: "Disambiguation", kind: "text", perf: "disambiguation", scr: ["disambiguation"], input: "disambiguation" },
    { key: "aliases", label: "Aliases", kind: "list", perf: "alias_list", scr: ["aliases"], input: "alias_list" },
    { key: "gender", label: "Gender", kind: "enum", enum: GENDERS, perf: "gender", scr: ["gender"], input: "gender" },
    { key: "urls", label: "URLs", kind: "list", perf: "urls", scr: ["urls", "url"], input: "urls" },
    { key: "birthdate", label: "Birthdate", kind: "text", perf: "birthdate", scr: ["birthdate"], input: "birthdate" },
    { key: "death_date", label: "Death date", kind: "text", perf: "death_date", scr: ["death_date"], input: "death_date" },
    { key: "ethnicity", label: "Ethnicity", kind: "text", perf: "ethnicity", scr: ["ethnicity"], input: "ethnicity" },
    { key: "country", label: "Country", kind: "text", perf: "country", scr: ["country"], input: "country" },
    { key: "eye_color", label: "Eye color", kind: "text", perf: "eye_color", scr: ["eye_color"], input: "eye_color" },
    { key: "hair_color", label: "Hair color", kind: "text", perf: "hair_color", scr: ["hair_color"], input: "hair_color" },
    { key: "height", label: "Height (cm)", kind: "int", perf: "height_cm", scr: ["height"], input: "height_cm" },
    { key: "weight", label: "Weight (kg)", kind: "int", perf: "weight", scr: ["weight"], input: "weight" },
    { key: "measurements", label: "Measurements", kind: "text", perf: "measurements", scr: ["measurements"], input: "measurements" },
    { key: "fake_tits", label: "Fake tits", kind: "text", perf: "fake_tits", scr: ["fake_tits"], input: "fake_tits" },
    { key: "penis_length", label: "Penis length", kind: "float", perf: "penis_length", scr: ["penis_length"], input: "penis_length" },
    { key: "circumcised", label: "Circumcised", kind: "enum", enum: CIRC, perf: "circumcised", scr: ["circumcised"], input: "circumcised" },
    { key: "career_length", label: "Career length", kind: "text", perf: "career_length", scr: ["career_length"], input: "career_length" },
    { key: "career_start", label: "Career start", kind: "int", perf: "career_start", scr: ["career_start"], input: "career_start" },
    { key: "career_end", label: "Career end", kind: "int", perf: "career_end", scr: ["career_end"], input: "career_end" },
    { key: "tattoos", label: "Tattoos", kind: "text", perf: "tattoos", scr: ["tattoos"], input: "tattoos" },
    { key: "piercings", label: "Piercings", kind: "text", perf: "piercings", scr: ["piercings"], input: "piercings" },
    { key: "details", label: "Details", kind: "textarea", perf: "details", scr: ["details"], input: "details" },
  ];

  function normEnum(v, allowed) {
    const s = String(v || "").trim().toUpperCase().replace(/[\s-]+/g, "_");
    return allowed.includes(s) ? s : null;
  }

  function scrapedValue(def, sp) {
    for (const k of def.scr) {
      const v = sp[k];
      if (v == null || v === "" || (Array.isArray(v) && !v.length)) continue;
      if (def.kind === "list") {
        const arr = Array.isArray(v) ? v.map(String) : String(v).split(def.key === "aliases" ? /\s*,\s*/ : /\s+/);
        const clean = arr.map((x) => x.trim()).filter(Boolean);
        if (clean.length) return clean;
        continue;
      }
      const s = String(v).trim();
      if (s) return s;
    }
    return null;
  }

  function existingValue(def, p) {
    const v = p[def.perf];
    if (v == null || v === "") return null;
    if (def.kind === "list") return Array.isArray(v) && v.length ? v.map(String) : null;
    if (def.kind === "int" || def.kind === "float") return v;
    return String(v);
  }

  function isSame(def, ev, nv) {
    if (ev == null) return false;
    if (def.kind === "list") {
      const have = new Set(ev.map(lc));
      return nv.every((x) => have.has(lc(x)));
    }
    if (def.kind === "int" || def.kind === "float") return Number(ev) === nv;
    return lc(ev) === lc(nv);
  }

  function show(v) {
    if (v == null || v === "" || (Array.isArray(v) && !v.length)) return null;
    return Array.isArray(v) ? v.join("\n") : String(v);
  }

  // check / cross icons used by the select buttons (same markup as studioTools)
  const ICON_CHECK =
    '<svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor"><path d="M13.78 4.22a.75.75 0 010 1.06l-7.25 7.25a.75.75 0 01-1.06 0L2.22 9.28a.75.75 0 011.06-1.06L6 10.94l6.72-6.72a.75.75 0 011.06 0z"/></svg>';
  const ICON_X =
    '<svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor" class="pqs-icon-muted"><path d="M3.72 3.72a.75.75 0 011.06 0L8 6.94l3.22-3.22a.75.75 0 111.06 1.06L9.06 8l3.22 3.22a.75.75 0 11-1.06 1.06L8 9.06l-3.22 3.22a.75.75 0 01-1.06-1.06L6.94 8 3.72 4.78a.75.75 0 010-1.06z"/></svg>';

  // names compare equal when they only differ in case, spacing or Unicode form
  const normName = (s) => String(s || "").normalize("NFKC").replace(/\s+/g, " ").trim().toLowerCase();

  let allTagsCache = null;
  async function loadAllTags() {
    if (allTagsCache) return allTagsCache;
    const d = await gql(`query { findTags(filter: { per_page: -1, sort: "name" }) { tags { id name } } }`);
    allTagsCache = d.findTags.tags || [];
    return allTagsCache;
  }

  // choice is "existing" or "merged" (the value in the Merged column)
  function defaultChoice(r) {
    switch (r.kind) {
      case "list":
      case "tags":
      case "stashid":
        return "merged";
      case "image":
        return r.hasExisting ? "existing" : "merged";
      default:
        return r.existing == null ? "merged" : "existing";
    }
  }

  // Build the comparison rows between the existing performer and the chosen scraped result.
  async function buildRows(ctx, sp, box) {
    const { performer: p, caps } = ctx;
    const rows = [];
    let same = 0;

    for (const def of FIELDS) {
      if (!caps.perf.has(def.perf) || !caps.input.has(def.input)) continue;
      let nv = scrapedValue(def, sp);
      if (nv == null) continue;
      if (def.kind === "enum") {
        nv = normEnum(nv, def.enum);
        if (!nv) continue;
      } else if (def.kind === "int") {
        nv = parseInt(nv, 10);
        if (!Number.isFinite(nv)) continue;
      } else if (def.kind === "float") {
        nv = parseFloat(nv);
        if (!Number.isFinite(nv)) continue;
      } else if (def.key === "aliases") {
        nv = uniqCI(nv).filter((a) => lc(a) !== lc(p.name || ""));
        if (!nv.length) continue;
      }
      const ev = existingValue(def, p);
      if (isSame(def, ev, nv)) {
        same++;
        continue;
      }
      const merged = def.kind === "list" ? uniqCI((ev || []).concat(nv)) : def.kind === "int" || def.kind === "float" ? String(nv) : nv;
      rows.push({ key: def.key, label: def.label, kind: def.kind, def, existing: ev, scraped: nv, merged });
    }

    if (caps.perf.has("tags") && caps.input.has("tag_ids") && Array.isArray(sp.tags) && sp.tags.length) {
      const have = p.tags || [];
      const fresh = [];
      for (const t of sp.tags) {
        if (!t || !t.name) continue;
        let id = t.stored_id || null;
        if (!id) {
          const f = await findTag(t.name);
          id = f ? f.id : null;
        }
        if (id && have.some((x) => x.id === id)) continue;
        if (fresh.some((x) => (id && x.id === id) || lc(x.name) === lc(t.name))) continue;
        fresh.push({ id, name: t.name, create: false });
      }
      if (fresh.length) {
        const tagState = have.map((t) => ({ id: t.id, name: t.name })).concat(fresh);
        rows.push({ key: "tags", label: "Tags", kind: "tags", existing: have.map((t) => t.name), tagState });
      } else {
        same++;
      }
    }

    if (caps.perf.has("image_path") && caps.input.has("image")) {
      const imgs = Array.isArray(sp.images) && sp.images.length ? sp.images : sp.image ? [sp.image] : [];
      if (imgs.length) {
        const hasExisting = !!p.image_path && !/default=true/.test(p.image_path);
        rows.push({ key: "image", label: "Image", kind: "image", images: imgs.slice(0, 6), imageIdx: 0, existingUrl: p.image_path, hasExisting });
      }
    }

    if (caps.perf.has("stash_ids") && caps.input.has("stash_ids") && sp.remote_site_id) {
      const cur = (p.stash_ids || []).find((s) => s.endpoint === box.endpoint);
      if (!cur || cur.stash_id !== sp.remote_site_id) {
        rows.push({
          key: "stashid",
          label: "Stash ID",
          kind: "stashid",
          existing: cur ? cur.stash_id : null,
          scraped: sp.remote_site_id,
          endpoint: box.endpoint,
        });
      }
    }

    rows.forEach((r) => (r.choice = defaultChoice(r)));
    return { rows, same };
  }

  // Turn the rows set to "merged" into a performerUpdate input
  async function buildInput(ctx, rows) {
    const p = ctx.performer;
    const input = { id: String(p.id) };
    const nameRow = rows.find((r) => r.key === "name");
    const finalName = nameRow && nameRow.choice === "merged" ? String(nameRow.merged).trim() : p.name || "";
    for (const r of rows) {
      if (r.choice !== "merged") continue;
      switch (r.kind) {
        case "text":
        case "textarea":
          input[r.def.input] = String(r.merged);
          break;
        case "enum":
          input[r.def.input] = r.merged;
          break;
        case "int": {
          const n = parseInt(String(r.merged).trim(), 10);
          if (!Number.isFinite(n)) throw new Error(`${r.label}: "${r.merged}" is not a whole number.`);
          input[r.def.input] = n;
          break;
        }
        case "float": {
          const n = parseFloat(String(r.merged).trim());
          if (!Number.isFinite(n)) throw new Error(`${r.label}: "${r.merged}" is not a number.`);
          input[r.def.input] = n;
          break;
        }
        case "list": {
          let arr = uniqCI((r.getList ? r.getList() : r.merged).map((x) => String(x).trim()).filter(Boolean));
          if (r.key === "aliases") arr = arr.filter((a) => lc(a) !== lc(finalName));
          input[r.def.input] = arr;
          break;
        }
        case "tags": {
          const ids = [];
          for (const it of r.tagState) {
            let id = it.id;
            if (!id && it.create) id = await createTag(it.name);
            if (id && !ids.includes(id)) ids.push(id);
          }
          input.tag_ids = ids;
          break;
        }
        case "image":
          input.image = r.images[r.imageIdx];
          break;
        case "stashid": {
          const others = (p.stash_ids || [])
            .filter((s) => s.endpoint !== r.endpoint)
            .map((s) => ({ endpoint: s.endpoint, stash_id: s.stash_id }));
          input.stash_ids = others.concat([{ endpoint: r.endpoint, stash_id: r.scraped }]);
          break;
        }
        default:
          break;
      }
    }
    return input;
  }

  // ---------- UI flow ----------
  function performerIdFromPath() {
    const m = location.pathname.match(/\/performers\/(\d+)(?:\/|$)/) || location.hash.match(/\/performers\/(\d+)(?:\/|$)/);
    return m ? m[1] : null;
  }

  const session = { id: null, ctx: null };
  let panelEl = null;
  let panelSeq = 0;
  let panelCleanup = null;

  function closePanel() {
    panelSeq++; // invalidates a panel that is still loading
    if (panelCleanup) {
      panelCleanup();
      panelCleanup = null;
    }
    if (panelEl) {
      panelEl.remove();
      panelEl = null;
    }
  }

  async function loadContext(id) {
    if (session.id !== id) {
      session.ctx = { id, performer: null, caps: null, boxes: [], groups: [], selected: null, lastQuery: "", mode: "all" };
      session.id = id;
    }
    const ctx = session.ctx;
    ctx.caps = await getCaps();
    ctx.performer = await fetchPerformer(id, ctx.caps);
    ctx.boxes = await fetchStashBoxes();
    return ctx;
  }

  function positionPanel(panel, anchorBtn) {
    const rect = anchorBtn.getBoundingClientRect();
    const width = panel.offsetWidth || 480;
    const margin = 12;
    let left = rect.left;
    if (left + width > window.innerWidth - margin) left = window.innerWidth - width - margin;
    if (left < margin) left = margin;
    panel.style.left = left + window.scrollX + "px";
    let top = rect.bottom + 6;
    const height = panel.offsetHeight;
    if (top + height > window.innerHeight - margin) top = Math.max(margin, window.innerHeight - height - margin);
    panel.style.top = top + window.scrollY + "px";
  }

  // The search is a popover panel under the button (as in studioTools); the comparison is an overlay dialog.
  async function openFlow(ev) {
    const anchor = (ev && ev.currentTarget) || document.getElementById(BTN_ID);
    if (!anchor) return;
    if (panelEl) {
      closePanel();
      return;
    }
    const id = performerIdFromPath();
    if (!id) return;

    const seq = ++panelSeq;
    const panel = h("div", { class: "pqs-search-panel" }, h("div", { class: "pqs-results-loading" }, "Loading…"));
    panel.addEventListener("dragstart", (e) => e.preventDefault());
    panel.addEventListener("click", (e) => e.stopPropagation());
    document.body.appendChild(panel);
    panelEl = panel;
    positionPanel(panel, anchor);

    const onDoc = (e) => {
      if (!panel.contains(e.target) && e.target !== anchor && !anchor.contains(e.target)) closePanel();
    };
    const onKey = (e) => {
      if (e.key === "Escape") closePanel();
    };
    setTimeout(() => document.addEventListener("click", onDoc), 0);
    document.addEventListener("keydown", onKey);
    panelCleanup = () => {
      document.removeEventListener("click", onDoc);
      document.removeEventListener("keydown", onKey);
    };

    let ctx;
    try {
      ctx = await loadContext(id);
    } catch (e) {
      if (seq === panelSeq) panel.replaceChildren(h("div", { class: "pqs-results-error" }, "Error: " + e.message));
      return;
    }
    if (seq !== panelSeq) return;
    buildSearchPanel(panel, ctx, anchor);
  }

  function buildSearchPanel(panel, ctx, anchor) {
    const p = ctx.performer;
    if (!ctx.boxes.length) {
      panel.replaceChildren(
        h("div", { class: "pqs-results-error" }, "No stash-box endpoints are configured. Add StashDB, ThePornDB and JAVStash under Settings → Metadata Providers, with their API keys, then try again.")
      );
      positionPanel(panel, anchor);
      return;
    }

    const sources = availableSources(ctx.boxes);
    const labels = {};
    const sourceBtns = [];

    const input = h("input", { type: "text", class: "pqs-search-input", placeholder: "Enter performer name to search..." });
    input.value = ctx.lastQuery || p.name || "";
    const submitBtn = h("button", { class: "pqs-search-submit", type: "button" }, "Search");
    const resultsDiv = h("div", { class: "pqs-results" });

    function addSourceBtn(key, label, usable, custom, title) {
      const btn = h("button", { type: "button", class: "pqs-source-btn" + (custom ? " pqs-source-custom" : ""), title: title || "" }, label);
      if (usable) {
        btn.addEventListener("click", (e) => {
          e.preventDefault();
          e.stopPropagation();
          selectSource(key, true);
        });
      } else {
        btn.disabled = true;
        btn.title = "Add this provider in Stash Settings > Metadata Providers first";
      }
      sourceBtns.push({ key, btn });
      return btn;
    }

    const rowChildren = [addSourceBtn(SOURCE_ALL, "All", sources.length > 0), h("span", { class: "pqs-sep" })];
    SEARCH_SOURCES.forEach((s) => {
      labels[s.key] = s.label;
      rowChildren.push(addSourceBtn(s.key, s.label, !!findSourceBox(ctx.boxes, s.key)));
    });
    customBoxes(ctx.boxes).forEach((b) => {
      const label = b.name || endpointHost(b.endpoint);
      labels[b.endpoint] = label;
      rowChildren.push(addSourceBtn(b.endpoint, label, true, true, b.endpoint));
    });

    function selectSource(key, remember) {
      ctx.selected = key;
      if (remember) {
        try {
          localStorage.setItem(SOURCE_STORAGE_KEY, key);
        } catch (e) {
          /* ignore */
        }
      }
      sourceBtns.forEach((s) => s.btn.classList.toggle("pqs-source-active", s.key === key));
    }

    const usable = (k) => (k === SOURCE_ALL ? sources.length > 0 : !!findSourceBox(ctx.boxes, k));
    let saved = null;
    try {
      saved = localStorage.getItem(SOURCE_STORAGE_KEY);
    } catch (e) {
      /* ignore */
    }
    if (ctx.selected && usable(ctx.selected)) selectSource(ctx.selected, false);
    else if (saved && usable(saved)) selectSource(saved, false);
    else if (sources.length) selectSource(SOURCE_ALL, false);
    else ctx.selected = null;

    panel.replaceChildren(
      h("div", { class: "pqs-search-header" }, input, submitBtn),
      h("div", { class: "pqs-source-row" }, rowChildren),
      resultsDiv
    );

    function resultItem(g, sp, withBadge) {
      const img = (Array.isArray(sp.images) && sp.images[0]) || sp.image;
      const linked = sp.remote_site_id && (p.stash_ids || []).some((s) => s.endpoint === g.box.endpoint && s.stash_id === sp.remote_site_id);
      const details = [sp.birthdate, sp.country, sp.gender].filter(Boolean).join(" · ");
      const aliases = scrapedValue(FIELDS[2], sp);
      const name = sp.name + (sp.disambiguation ? " (" + sp.disambiguation + ")" : "");
      return h(
        "div",
        {
          class: "pqs-result-item",
          onclick: () => {
            closePanel();
            showCompare(ctx, g.box, sp);
          },
        },
        img ? h("img", { class: "pqs-result-image", src: img, loading: "lazy", alt: "" }) : h("div", { class: "pqs-result-placeholder" }, "No image"),
        h(
          "div",
          { class: "pqs-result-info" },
          h(
            "div",
            { class: "pqs-result-name-row" },
            h("div", { class: "pqs-result-name" }, name),
            linked ? h("span", { class: "pqs-badge" }, "linked") : null,
            withBadge ? h("span", { class: "pqs-result-badge" }, g.label) : null
          ),
          details ? h("div", { class: "pqs-result-meta" }, details) : null,
          aliases ? h("div", { class: "pqs-result-aliases" }, "Aliases: " + aliases.join(", ")) : null,
          sp.remote_site_id ? h("div", { class: "pqs-result-stashid" }, "Stash ID: " + sp.remote_site_id) : null
        )
      );
    }

    // "All": one result per site (its top match), plus a faint status line for sites without one.
    // Single site: only results whose name is exactly the searched name.
    function renderResults() {
      if (!ctx.groups.length) {
        resultsDiv.replaceChildren(h("div", { class: "pqs-results-empty" }, "Type a name and click Search"));
        return;
      }
      const isAll = ctx.mode === "all";
      const nodes = [];
      ctx.groups.forEach((g) => {
        if (g.status === "searching") return;
        if (g.error) {
          nodes.push(isAll ? h("div", { class: "pqs-src-status" }, g.label + ": " + g.error) : h("div", { class: "pqs-results-error" }, "Search failed: " + g.error));
        } else if (!g.list.length) {
          nodes.push(
            isAll
              ? h("div", { class: "pqs-src-status" }, g.label + ": no results")
              : h("div", { class: "pqs-results-empty" }, "No exact name match for “" + ctx.lastQuery + "” on " + g.label)
          );
        } else {
          g.list.forEach((sp) => nodes.push(resultItem(g, sp, isAll)));
        }
      });
      const pending = ctx.groups.filter((g) => g.status === "searching").map((g) => g.label);
      if (pending.length) nodes.push(h("div", { class: "pqs-results-loading" }, "Searching " + pending.join("/") + "…"));
      resultsDiv.replaceChildren(...nodes);
    }
    renderResults();

    async function doSearch() {
      const term = input.value.trim();
      if (!term || !ctx.selected) return;
      ctx.lastQuery = term;
      const isAll = ctx.selected === SOURCE_ALL;
      ctx.mode = isAll ? "all" : "single";
      const targets = isAll ? sources : [{ key: ctx.selected, label: labels[ctx.selected] || ctx.selected, box: findSourceBox(ctx.boxes, ctx.selected) }];
      if (!targets.length || !targets[0].box) return;
      submitBtn.disabled = true;
      submitBtn.textContent = "Searching…";
      ctx.groups = targets.map((t) => ({ box: t.box, label: t.label, list: [], status: "searching" }));
      renderResults();
      await Promise.all(
        ctx.groups.map(async (g) => {
          try {
            const call = searchBox(g.box, ctx.boxes.indexOf(g.box), term, ctx.caps);
            const list = await (isAll ? withTimeout(call, SEARCH_TIMEOUT_MS) : call);
            g.list = isAll ? list.slice(0, 1) : list.filter((sp) => normName(sp.name) === normName(term));
            g.status = "done";
          } catch (e) {
            g.status = "error";
            g.error = e.timeout ? "timed out" : "failed: " + e.message;
          }
          renderResults();
        })
      );
      submitBtn.disabled = false;
      submitBtn.textContent = "Search";
    }

    submitBtn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      doSearch();
    });
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        doSearch();
      }
    });
    input.addEventListener("click", (e) => e.stopPropagation());
    positionPanel(panel, anchor);
    setTimeout(() => {
      input.focus();
      input.select();
    }, 50);
  }

  // Pointer-events drag sorting for the list editor (ported from studioTools; no HTML5 DnD)
  function initListDragDrop(container, onMoved) {
    container.addEventListener("pointerdown", (e) => {
      const handle = e.target.closest(".pqs-drag-handle");
      if (!handle) return;
      if (e.button !== undefined && e.button !== 0) return;
      const dragItem = handle.closest(".pqs-list-item");
      if (!dragItem || dragItem.classList.contains("pqs-list-item-new")) return;
      e.preventDefault();

      let moved = false;
      const startX = e.clientX;
      const startY = e.clientY;
      const ghost = dragItem.cloneNode(true);
      ghost.classList.add("pqs-drag-ghost");
      const origInput = dragItem.querySelector(".pqs-list-input");
      const ghostInput = ghost.querySelector(".pqs-list-input");
      if (origInput && ghostInput) ghostInput.value = origInput.value;
      const rect = dragItem.getBoundingClientRect();
      ghost.style.left = rect.left + "px";
      ghost.style.top = rect.top + "px";
      ghost.style.width = rect.width + "px";
      document.body.appendChild(ghost);
      dragItem.classList.add("pqs-dragging");

      function moveItem(clientY) {
        const items = container.querySelectorAll(".pqs-list-item");
        let ref = null;
        for (const it of items) {
          if (it === dragItem || it.classList.contains("pqs-list-item-new")) continue;
          const r = it.getBoundingClientRect();
          if (clientY < r.top + r.height / 2) {
            ref = it;
            break;
          }
        }
        if (!ref) ref = container.querySelector(".pqs-list-item-new");
        if (!ref || ref === dragItem || dragItem.nextSibling === ref || ref.previousSibling === dragItem) return;
        container.insertBefore(dragItem, ref);
        moved = true;
      }
      function onMove(ev) {
        ghost.style.transform = "translate(" + (ev.clientX - startX) + "px," + (ev.clientY - startY) + "px)";
        moveItem(ev.clientY);
      }
      function onUp() {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onUp);
        ghost.remove();
        dragItem.classList.remove("pqs-dragging");
        if (moved) onMoved();
      }
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onUp);
    });
  }

  // ----- comparison overlay (studioTools merge-dialog style) -----
  async function showCompare(ctx, box, sp) {
    const overlay = h("div", { id: OVERLAY_ID, class: "pqs-overlay" });
    overlay.addEventListener("dragstart", (e) => e.preventDefault());
    const dialog = h("div", { class: "pqs-dialog pqs-dialog-merge" }, h("div", { class: "pqs-loading" }, "Loading..."));
    overlay.appendChild(dialog);
    document.body.appendChild(overlay);

    const onKey = (e) => {
      if (e.key === "Escape") close();
    };
    document.addEventListener("keydown", onKey);
    function close() {
      document.removeEventListener("keydown", onKey);
      overlay.remove();
    }
    overlay.addEventListener("click", (e) => {
      if (e.target === overlay) close();
    });
    function back() {
      close();
      openFlow();
    }

    let built;
    try {
      built = await buildRows(ctx, sp, box);
    } catch (e) {
      dialog.replaceChildren(
        h("h3", { class: "pqs-title" }, "Performer Scrape Results"),
        h("div", { class: "pqs-warning" }, "Error: " + e.message),
        h("div", { class: "pqs-btn-row" }, h("button", { class: "pqs-btn-cancel pqs-btn-back", type: "button", onclick: back }, "Back"), h("button", { class: "pqs-btn-cancel", type: "button", onclick: close }, "Cancel"))
      );
      return;
    }
    const { rows, same } = built;
    const status = h("div", { class: "pqs-status" });
    const applyBtn = h("button", { class: "pqs-btn-apply", type: "button", disabled: !rows.length, onclick: doApply }, "Apply");

    function refreshButtons(r) {
      ["existing", "merged"].forEach((which) => {
        const sel = r.choice === which;
        r._btns[which].classList.toggle("pqs-selected", sel);
        r._btns[which].innerHTML = sel ? ICON_CHECK : ICON_X;
      });
    }
    function setChoice(r, which) {
      r.choice = which;
      refreshButtons(r);
    }
    function preset(kind) {
      rows.forEach((r) => setChoice(r, kind === "keep" ? "existing" : kind === "new" ? "merged" : defaultChoice(r)));
    }

    const roInput = (value, cls) => {
      const el = h("input", { type: "text", class: cls || "pqs-input", readonly: true });
      el.value = value == null ? "" : String(value);
      return el;
    };
    const none = () => h("span", { class: "pqs-merge-val" }, "None");
    const stashIdNode = (endpoint, sid, dest) =>
      h(
        "div",
        { class: "pqs-stash-id-row" + (dest ? " pqs-stash-id-dest" : "") },
        h("span", { class: "pqs-stash-id-badge" }, endpoint.replace(/^https?:\/\//, "").replace(/\/graphql$/, "")),
        h("a", { class: "pqs-stash-id-link", href: endpoint.replace(/\/graphql$/, "") + "/performers/" + sid, target: "_blank", rel: "noopener" }, sid)
      );

    function existingCell(r) {
      switch (r.kind) {
        case "image":
          return r.hasExisting ? h("div", { class: "pqs-image-wrap" }, h("img", { class: "pqs-image-preview", src: r.existingUrl, alt: "" })) : none();
        case "tags":
          return r.existing.length
            ? h("div", { class: "pqs-tags-dest" }, r.existing.map((n) => h("span", { class: "pqs-tag-pill-dest" }, h("span", { class: "pqs-tag-name" }, n))))
            : none();
        case "list":
          return r.existing && r.existing.length
            ? h("div", { class: "pqs-list-dest" }, r.existing.map((v) => h("div", { class: "pqs-list-item-dest" }, roInput(v, "pqs-list-input"))))
            : none();
        case "stashid":
          return r.existing ? h("div", { class: "pqs-stash-dest" }, stashIdNode(r.endpoint, r.existing, true)) : none();
        case "textarea": {
          if (r.existing == null) return none();
          const ta = h("textarea", { class: "pqs-textarea", readonly: true });
          ta.value = r.existing;
          return ta;
        }
        default:
          return r.existing == null ? none() : roInput(r.existing);
      }
    }

    function listEditor(r) {
      const container = h("div", { class: "pqs-list-merged" });
      const makeItem = (value) => {
        const inp = h("input", { type: "text", class: "pqs-list-input" });
        inp.value = value;
        inp.addEventListener("input", () => setChoice(r, "merged"));
        const item = h(
          "div",
          { class: "pqs-list-item" },
          h("button", { class: "pqs-drag-handle", type: "button" }, "≡"),
          inp,
          h("button", { class: "pqs-list-del", type: "button", onclick: () => { item.remove(); setChoice(r, "merged"); } }, "−")
        );
        return item;
      };
      r.merged.forEach((v) => container.appendChild(makeItem(v)));
      const newInput = h("input", { type: "text", class: "pqs-list-input pqs-list-new", placeholder: "Add..." });
      const newRow = h("div", { class: "pqs-list-item pqs-list-item-new" }, newInput);
      container.appendChild(newRow);
      newInput.addEventListener("input", () => {
        if (!newInput.value) return;
        const item = makeItem(newInput.value);
        container.insertBefore(item, newRow);
        newInput.value = "";
        setChoice(r, "merged");
        const inp = item.querySelector(".pqs-list-input");
        inp.focus();
        inp.setSelectionRange(inp.value.length, inp.value.length);
      });
      initListDragDrop(container, () => setChoice(r, "merged"));
      r.getList = () =>
        Array.from(container.querySelectorAll(".pqs-list-item:not(.pqs-list-item-new) .pqs-list-input"))
          .map((i) => i.value.trim())
          .filter(Boolean);
      return container;
    }

    function tagsEditor(r) {
      const wrap = h("div", { class: "pqs-tags-merged" });
      const pills = h("div", { class: "pqs-tags-pills" });
      const ddBtn = h("button", { class: "pqs-tag-dropdown-btn", type: "button", title: "Select tags" }, "▾");
      wrap.appendChild(pills);
      wrap.appendChild(ddBtn);
      let clearBtn = null;

      function render() {
        pills.replaceChildren(
          ...r.tagState.map((it) =>
            h(
              "span",
              { class: "pqs-tag-pill" + (it.id ? "" : " pqs-tag-new") },
              h("span", { class: "pqs-tag-name" }, it.name),
              it.id
                ? null
                : h("label", { class: "pqs-tag-create", title: "Create this tag in Stash" }, h("input", { type: "checkbox", checked: it.create, onchange: (ev) => { it.create = ev.target.checked; setChoice(r, "merged"); } }), " create"),
              h("span", { class: "pqs-tag-del", onclick: () => { r.tagState.splice(r.tagState.indexOf(it), 1); render(); setChoice(r, "merged"); } }, "×")
            )
          )
        );
        if (r.tagState.length && !clearBtn) {
          clearBtn = h("button", { class: "pqs-tag-clear-btn", type: "button", title: "Remove all tags", onclick: () => { r.tagState.length = 0; render(); setChoice(r, "merged"); } }, "×");
          wrap.insertBefore(clearBtn, ddBtn);
        } else if (!r.tagState.length && clearBtn) {
          clearBtn.remove();
          clearBtn = null;
        }
      }
      render();

      ddBtn.addEventListener("click", async () => {
        const open = wrap.querySelector(".pqs-tag-dropdown");
        if (open) {
          open.remove();
          return;
        }
        let all;
        try {
          all = await loadAllTags();
        } catch (e) {
          return;
        }
        const search = h("input", { type: "text", class: "pqs-tag-search", placeholder: "Search tags..." });
        const list = h("div", { class: "pqs-tag-dropdown-list" });
        const dropdown = h("div", { class: "pqs-tag-dropdown" }, search, list);
        wrap.appendChild(dropdown);
        const renderList = () => {
          const f = search.value.toLowerCase();
          const items = all
            .filter((t) => !r.tagState.some((x) => x.id === t.id) && (!f || t.name.toLowerCase().indexOf(f) !== -1))
            .map((t) =>
              h("div", { class: "pqs-tag-dropdown-item", onclick: (ev) => { ev.stopPropagation(); r.tagState.push({ id: t.id, name: t.name }); render(); setChoice(r, "merged"); renderList(); search.focus(); } }, t.name)
            );
          list.replaceChildren(...(items.length ? items : [h("div", { class: "pqs-tag-dropdown-empty" }, "No matching tags")]));
        };
        renderList();
        search.addEventListener("input", (ev) => { ev.stopPropagation(); renderList(); });
        search.focus();
        setTimeout(() => {
          const closer = (ev) => {
            if (!dropdown.contains(ev.target) && !ddBtn.contains(ev.target)) {
              dropdown.remove();
              document.removeEventListener("click", closer);
            }
          };
          document.addEventListener("click", closer);
        }, 0);
      });
      return wrap;
    }

    function mergedCell(r) {
      switch (r.kind) {
        case "image":
          return h(
            "div",
            { class: "pqs-image-merged" },
            r.images.map((u, i) =>
              h("img", {
                class: "pqs-image-thumb" + (i === r.imageIdx ? " pqs-image-picked" : ""),
                src: u,
                alt: "",
                title: "Use image #" + (i + 1),
                onclick: (e) => {
                  r.imageIdx = i;
                  e.target.parentElement.querySelectorAll(".pqs-image-thumb").forEach((el, k) => el.classList.toggle("pqs-image-picked", k === i));
                  setChoice(r, "merged");
                },
              })
            )
          );
        case "tags":
          return tagsEditor(r);
        case "list":
          return listEditor(r);
        case "stashid":
          return h("div", { class: "pqs-stash-merged" }, stashIdNode(r.endpoint, r.scraped, false));
        case "enum":
          return roInput(r.merged);
        case "textarea": {
          const ta = h("textarea", { class: "pqs-textarea" });
          ta.value = r.merged;
          ta.addEventListener("input", () => {
            r.merged = ta.value;
            setChoice(r, "merged");
          });
          return ta;
        }
        default: {
          const el = h("input", { type: "text", class: "pqs-input" });
          el.value = r.merged;
          el.addEventListener("input", () => {
            r.merged = el.value;
            setChoice(r, "merged");
          });
          return el;
        }
      }
    }

    function rowNode(r) {
      r._btns = {};
      const mk = (which) => {
        const b = h("button", { type: "button", class: "pqs-select-btn", onclick: () => setChoice(r, which) });
        r._btns[which] = b;
        return b;
      };
      const node = h(
        "div",
        { class: "pqs-merge-row" },
        h("div", { class: "pqs-merge-lbl" }, r.label),
        h("div", { class: "pqs-merge-dest" }, mk("existing"), existingCell(r)),
        h("div", { class: "pqs-merge-merged" }, mk("merged"), mergedCell(r))
      );
      refreshButtons(r);
      return node;
    }

    async function doApply() {
      applyBtn.disabled = true;
      applyBtn.textContent = "Applying...";
      status.className = "pqs-status";
      status.textContent = "";
      try {
        const input = await buildInput(ctx, rows);
        if (Object.keys(input).length <= 1) throw new Error("Nothing selected to change.");
        await gql(`mutation ($input: PerformerUpdateInput!) { performerUpdate(input: $input) { id } }`, { input });
        applyBtn.textContent = "Applied!";
        setTimeout(() => {
          overlay.remove();
          window.location.reload();
        }, 1000);
      } catch (e) {
        applyBtn.disabled = false;
        applyBtn.textContent = "Apply";
        status.className = "pqs-status pqs-status-error";
        status.textContent = "Error: " + e.message;
      }
    }

    const counts = h(
      "div",
      { class: "pqs-counts" },
      h("span", { class: "pqs-count-item" }, "Fields to review: ", h("strong", {}, String(rows.length))),
      same ? h("span", { class: "pqs-count-item" }, "Already matching: ", h("strong", {}, String(same))) : null
    );
    const presets = h(
      "div",
      { class: "pqs-presets" },
      h("span", { class: "pqs-presets-lbl" }, "Quick choices:"),
      h("button", { class: "pqs-swap-btn", type: "button", onclick: () => preset("fill") }, "Fill empty only"),
      h("button", { class: "pqs-swap-btn", type: "button", onclick: () => preset("new") }, "Use all merged"),
      h("button", { class: "pqs-swap-btn", type: "button", onclick: () => preset("keep") }, "Keep all existing")
    );
    const grid = rows.length
      ? h(
          "div",
          { class: "pqs-merge-grid" },
          h("div", { class: "pqs-merge-header" }),
          h("div", { class: "pqs-merge-header pqs-merge-dest-hdr" }, "Existing"),
          h("div", { class: "pqs-merge-header pqs-merge-merged-hdr" }, "Merged"),
          rows.map(rowNode)
        )
      : h("div", { class: "pqs-loading" }, "Nothing new to add from this result.");

    dialog.replaceChildren(
      h("h3", { class: "pqs-title" }, "Performer Scrape Results"),
      h("div", { class: "pqs-info" }, "Update ", h("strong", {}, ctx.performer.name), " from ", h("strong", {}, sp.name + (sp.disambiguation ? " (" + sp.disambiguation + ")" : "")), " on " + boxLabel(box)),
      counts,
      rows.length ? presets : null,
      grid,
      h("div", { class: "pqs-warning" }, "Applying reloads the page, so any unsaved edits in the performer form will be lost. Merged values can be edited before applying."),
      status,
      h(
        "div",
        { class: "pqs-btn-row" },
        h("button", { class: "pqs-btn-cancel pqs-btn-back", type: "button", onclick: back }, "Back"),
        applyBtn,
        h("button", { class: "pqs-btn-cancel", type: "button", onclick: close }, "Cancel")
      )
    );
  }

  // ---------- button placement ----------
  function findDeleteButton() {
    // Stash's shared details toolbar: language-independent class, same as studioTools relies on
    const direct = document.querySelector("#performer-page .details-edit button.delete") || document.querySelector(".details-edit button.delete");
    if (direct && direct.id !== BTN_ID) return direct;
    const cands = Array.from(document.querySelectorAll("button")).filter((b) => {
      if (b.id === BTN_ID) return false;
      if (!/^\s*delete\s*$/i.test(b.textContent || "")) return false;
      return !b.closest(".modal, .modal-dialog, .filtered-list-toolbar, #" + OVERLAY_ID);
    });
    return cands.find((b) => b.classList.contains("btn-danger")) || cands[0] || null;
  }

  function sync() {
    let btn = document.getElementById(BTN_ID);
    const del = performerIdFromPath() ? findDeleteButton() : null;
    if (!del) {
      if (btn) btn.remove();
      return;
    }
    if (!btn) {
      btn = h("button", { id: BTN_ID, type: "button", class: "pqs-btn", title: TOOLTIP, "aria-label": TOOLTIP, onclick: openFlow });
      btn.innerHTML = ICON_SVG;
    }
    if (btn.nextElementSibling !== del || btn.parentElement !== del.parentElement) {
      del.parentElement.insertBefore(btn, del);
    }
  }

  let timer = null;
  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(sync, 120);
  }

  new MutationObserver((muts) => {
    const outside = muts.some((m) => {
      const el = m.target.nodeType === 1 ? m.target : m.target.parentElement;
      return !(el && el.closest && el.closest("#" + OVERLAY_ID));
    });
    if (outside) schedule();
  }).observe(document.body, { childList: true, subtree: true });

  sync();
})();
