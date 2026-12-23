const {
  Plugin,
  PluginSettingTab,
  Setting,
  Modal,
  Menu,
  Notice,
  TFile,
  TFolder,
  requestUrl,
  normalizePath,
} = require("obsidian");

const IMG_EXTS = ["png", "jpg", "jpeg", "gif", "webp", "avif", "svg"];

const SOURCES = [
  { id: "folder", label: "Vault folder" },
  { id: "tagged", label: "Notes with a tag" },
  { id: "aic", label: "Art Institute of Chicago" },
  { id: "met", label: "The Met" },
  { id: "cma", label: "Cleveland Museum of Art" },
  { id: "vam", label: "V&A Museum" },
  { id: "bing", label: "Bing daily" },
  { id: "loc", label: "Library of Congress" },
  { id: "wiki", label: "Wikimedia featured" },
  { id: "landscapes", label: "Wikimedia landscapes" },
  { id: "ukiyoe", label: "Ukiyo-e" },
  { id: "botanical", label: "Botanical prints" },
  { id: "arch", label: "Architecture" },
  { id: "nasa", label: "NASA" },
  { id: "unsplash", label: "Unsplash (API key)" },
  { id: "pexels", label: "Pexels (API key)" },
];

const KEYED_SOURCES = {
  unsplash: "unsplashApiKey",
  pexels: "pexelsApiKey",
};

const DEFAULT_SETTINGS = {
  bannerFolder: "_banners",
  tagQuery: "banner",
  enabledSources: [
    "folder",
    "tagged",
    "aic",
    "met",
    "cma",
    "vam",
    "bing",
    "loc",
    "wiki",
    "landscapes",
    "ukiyoe",
    "botanical",
    "arch",
    "nasa",
  ],
  saveRemoteLocally: false,
  frontmatterKey: "banner",
  bannerHeight: 200,
  mobileBannerHeight: 140,
  fadeBottom: true,
  defaultGrayscale: false,
  skipDashboardNotes: true,
  defaultPositionY: 50,
  iconOffsetY: -14,
  fullWidth: false,
  unsplashApiKey: "",
  pexelsApiKey: "",
};

function shuffle(arr) {
  const out = [...arr];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

function isImageExt(ext) {
  return IMG_EXTS.includes(String(ext || "").toLowerCase());
}

function stripQuotes(s) {
  return String(s || "").trim().replace(/^["']|["']$/g, "");
}

function parseBannerValue(raw) {
  if (!raw) return null;
  const val = Array.isArray(raw) ? String(raw[0] || "") : String(raw);
  const trimmed = stripQuotes(val);
  if (!trimmed) return null;
  const wiki = trimmed.match(/^\[\[([^\]|#]+)(?:[|#][^\]]*)?\]\]$/);
  if (wiki) return { kind: "wiki", target: wiki[1].trim(), raw: trimmed };
  if (/^https?:\/\//i.test(trimmed)) return { kind: "url", target: trimmed, raw: trimmed };
  return { kind: "path", target: trimmed, raw: trimmed };
}

// Parse compact single-line `banner-style` property (e.g. "y=40 h=220 full nofade bw")
// with fallback to legacy separate `banner-*` keys.
function parseBannerStyle(fm) {
  const out = {};
  if (!fm) return out;
  if (typeof fm["banner-y"] === "number") out.y = fm["banner-y"];
  if (typeof fm["banner-h"] === "number") out.h = fm["banner-h"];
  if (typeof fm["banner-full"] === "boolean") out.full = fm["banner-full"];
  if (typeof fm["banner-fade"] === "boolean") out.fade = fm["banner-fade"];
  if (typeof fm["banner-bw"] === "boolean") out.bw = fm["banner-bw"];
  const raw = fm["banner-style"];
  if (typeof raw === "string" && raw.trim()) {
    for (const tok of raw.trim().split(/\s+/)) {
      const t = tok.toLowerCase();
      if (t.startsWith("y=")) {
        const n = Number(t.slice(2));
        if (Number.isFinite(n)) out.y = Math.max(0, Math.min(100, Math.round(n)));
      } else if (t.startsWith("h=")) {
        const n = Number(t.slice(2));
        if (Number.isFinite(n)) out.h = Math.max(60, Math.min(520, Math.round(n)));
      } else if (t === "full") out.full = true;
      else if (t === "note") out.full = false;
      else if (t === "fade") out.fade = true;
      else if (t === "nofade") out.fade = false;
      else if (t === "bw") out.bw = true;
      else if (t === "color") out.bw = false;
    }
  }
  return out;
}

function parseBannerIcon(fm) {
  const raw = fm?.["banner-icon"] ? String(fm["banner-icon"]).trim() : "";
  if (!raw) return { icon: "", size: null, y: null };
  const parts = raw.split("|").map((s) => s.trim());
  const icon = parts[0] || "";
  let size = typeof fm?.["banner-icon-size"] === "number" ? fm["banner-icon-size"] : null;
  let y = typeof fm?.["banner-icon-y"] === "number" ? fm["banner-icon-y"] : null;
  if (parts.length > 1) {
    const rest = parts.slice(1).join(" ");
    const sm = rest.match(/size\s*=\s*(-?\d+)/i);
    const ym = rest.match(/y\s*=\s*(-?\d+)/i);
    if (sm) size = Number(sm[1]);
    if (ym) y = Number(ym[1]);
  }
  return { icon, size, y };
}

function serializeBannerIcon({ icon, size, y }) {
  const base = (icon || "").trim();
  if (!base) return "";
  const opts = [];
  if (typeof size === "number") opts.push(`size=${Math.max(24, Math.min(140, Math.round(size)))}`);
  if (typeof y === "number") opts.push(`y=${Math.max(-100, Math.min(80, Math.round(y)))}`);
  return opts.length ? `${base} | ${opts.join(" ")}` : base;
}

function serializeBannerStyle(obj) {
  const parts = [];
  if (typeof obj.y === "number" && Number.isFinite(obj.y)) {
    parts.push(`y=${Math.max(0, Math.min(100, Math.round(obj.y)))}`);
  }
  if (typeof obj.h === "number" && Number.isFinite(obj.h)) {
    parts.push(`h=${Math.max(60, Math.min(520, Math.round(obj.h)))}`);
  }
  if (typeof obj.full === "boolean") parts.push(obj.full ? "full" : "note");
  if (typeof obj.fade === "boolean") parts.push(obj.fade ? "fade" : "nofade");
  if (typeof obj.bw === "boolean") parts.push(obj.bw ? "bw" : "color");
  return parts.join(" ");
}

function deriveFallbacks(url, memMap) {
  const list = [];
  const mem = memMap?.get(url);
  if (mem) list.push(mem);
  if (/^https?:\/\/images\.metmuseum\.org\//i.test(url)) {
    const on2 = url.replace("//images.metmuseum.org/", "//images2.metmuseum.org/");
    list.push(on2);
    if (url.includes("/web-large/")) {
      list.push(url.replace("/web-large/", "/original/"));
      list.push(on2.replace("/web-large/", "/original/"));
    } else if (url.includes("/original/")) {
      list.push(url.replace("/original/", "/web-large/"));
      list.push(on2.replace("/original/", "/web-large/"));
    }
  }
  return [...new Set(list.filter((u) => u && u !== url))];
}

function safeFilename(name) {
  return String(name || "banner")
    .replace(/[\\/:*?"<>|#^\[\]]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80) || "banner";
}

function extFromUrl(url, contentType) {
  const ct = String(contentType || "").toLowerCase();
  if (ct.includes("png")) return "png";
  if (ct.includes("webp")) return "webp";
  if (ct.includes("avif")) return "avif";
  if (ct.includes("gif")) return "gif";
  if (ct.includes("svg")) return "svg";
  if (ct.includes("jpeg") || ct.includes("jpg")) return "jpg";
  const m = String(url || "").split("?")[0].match(/\.(png|jpe?g|webp|avif|gif|svg)$/i);
  if (m) return m[1].toLowerCase().replace("jpeg", "jpg");
  return "jpg";
}

class AutoBannerPlugin extends Plugin {
  async onload() {
    this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
    this.pools = new Map();
    this.fallbacks = new Map();
    this.refreshTimer = null;
    this.fullWidthObservers = new Map();
    this.addBtnObservers = new Map();

    this.addSettingTab(new AutoBannerSettingTab(this.app, this));

    this.addCommand({
      id: "set-banner",
      name: "Set banner for current note",
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        if (!file || file.extension !== "md") return false;
        if (!checking) new BannerPickerModal(this.app, this, file).open();
        return true;
      },
    });

    this.addCommand({
      id: "random-banner-folder",
      name: "Set random banner from vault folder",
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        if (!file || file.extension !== "md") return false;
        if (!checking) this.applyRandomFromFolder(file, this.settings.bannerFolder);
        return true;
      },
    });

    this.addCommand({
      id: "random-banner-sources",
      name: "Set random banner from dashboard sources",
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        if (!file || file.extension !== "md") return false;
        if (!checking) this.applyRandomFromSources(file);
        return true;
      },
    });

    this.addCommand({
      id: "remove-banner",
      name: "Remove banner from current note",
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        if (!file || file.extension !== "md") return false;
        if (!checking) this.removeBanner(file);
        return true;
      },
    });

    this.addCommand({
      id: "set-note-icon",
      name: "Set note icon…",
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        if (!file || file.extension !== "md") return false;
        if (!checking) new BannerPickerModal(this.app, this, file, "icon").open();
        return true;
      },
    });

    this.registerEvent(
      this.app.workspace.on("file-menu", (menu, file) => {
        if (!(file instanceof TFile) || file.extension !== "md") return;
        menu.addItem((item) => {
          item
            .setTitle("AutoBanner: Set banner…")
            .setIcon("image")
            .onClick(() => new BannerPickerModal(this.app, this, file, "folder").open());
        });
        menu.addItem((item) => {
          item
            .setTitle("AutoBanner: Set icon…")
            .setIcon("smile")
            .onClick(() => new BannerPickerModal(this.app, this, file, "icon").open());
        });
      })
    );

    this.registerEvent(this.app.workspace.on("active-leaf-change", () => this.scheduleRefresh()));
    this.registerEvent(this.app.workspace.on("file-open", () => this.scheduleRefresh()));
    this.registerEvent(this.app.workspace.on("layout-change", () => this.scheduleRefresh()));
    this.registerEvent(this.app.metadataCache.on("changed", (f) => this.scheduleRefresh(f)));
    this.registerEvent(this.app.vault.on("rename", () => this.scheduleRefresh()));
    this.app.workspace.onLayoutReady(() => this.refreshAllLeaves());
  }

  onunload() {
    clearTimeout(this.refreshTimer);
    for (const ro of this.fullWidthObservers.values()) ro.disconnect();
    this.fullWidthObservers.clear();
    for (const ro of this.addBtnObservers.values()) ro.disconnect();
    this.addBtnObservers.clear();
    document.querySelectorAll(".autobanner-wrap, .autobanner-add-btn").forEach((el) => el.remove());
    document.querySelectorAll(".ab-has-add").forEach((el) => el.classList.remove("ab-has-add"));
  }

  async saveSettings() {
    await this.saveData(this.settings);
    this.refreshAllLeaves();
  }

  scheduleRefresh() {
    clearTimeout(this.refreshTimer);
    this.refreshTimer = setTimeout(() => this.refreshAllLeaves(), 80);
  }

  // ── Folder helpers ──
  getImageFolders() {
    const folders = new Set();
    const def = normalizePath(this.settings.bannerFolder || "");
    if (def && def !== ".") folders.add(def);
    for (const f of this.app.vault.getFiles()) {
      if (!isImageExt(f.extension)) continue;
      folders.add(f.parent?.isRoot() ? "/" : f.parent.path);
    }
    return [...folders].sort((a, b) => {
      if (a === def) return -1;
      if (b === def) return 1;
      return a.localeCompare(b);
    });
  }

  async getImagesInFolder(folderPath) {
    const norm = folderPath === "/" ? "/" : normalizePath(folderPath || "").replace(/\/+$/, "");
    const files = this.app.vault.getFiles().filter((f) => {
      if (!isImageExt(f.extension)) return false;
      if (!norm || norm === "/") return f.parent?.isRoot();
      return f.path === norm || f.path.startsWith(norm + "/");
    });
    if (files.length) return files;
    // Fallback for iCloud folders not yet fully indexed in vault cache
    if (norm && norm !== "/") {
      try {
        const listed = await this.app.vault.adapter.list(norm);
        const out = [];
        for (const p of listed.files || []) {
          const ext = p.split(".").pop();
          if (!isImageExt(ext)) continue;
          const af = this.app.vault.getAbstractFileByPath(p);
          if (af instanceof TFile) out.push(af);
        }
        return out;
      } catch {
        return [];
      }
    }
    return [];
  }

  // ── Remote / tagged loaders (non-anatomy Dashboard sources only) ──
  async wikiJson(url) {
    let firstErr;
    try {
      const r = await requestUrl({
        url,
        headers: {
          "Api-User-Agent": "ObsidianAutoBanner/1.0 (personal use)",
          Accept: "application/json",
        },
      });
      if (r.json && !r.json.error) return r.json;
      firstErr = new Error(r.json?.error?.info || "Bad Wikimedia response");
    } catch (e) {
      firstErr = e;
    }
    const r = await fetch(url + "&origin=*");
    if (!r.ok) throw new Error(`${firstErr?.message || firstErr} / HTTP ${r.status}`);
    const j = await r.json();
    if (j.error) throw new Error(j.error.info || "Wikimedia API error");
    return j;
  }

  async loadCommons(category, landscapeOnly, sourceId = "wiki") {
    let best = [];
    let all = [];
    for (let attempt = 0; attempt < 4 && best.length < 8; attempt++) {
      const hex =
        Math.floor(Math.random() * 11).toString(16) +
        Array.from({ length: 39 }, () => Math.floor(Math.random() * 16).toString(16)).join("");
      const url =
        "https://commons.wikimedia.org/w/api.php?action=query&format=json&generator=categorymembers" +
        `&gcmtitle=${encodeURIComponent(category)}&gcmtype=file&gcmlimit=50&gcmsort=sortkey&gcmstarthexsortkey=${hex}` +
        "&prop=imageinfo&iiprop=url%7Csize&iiurlwidth=1920";
      const json = await this.wikiJson(url);
      const raw = Object.values(json?.query?.pages ?? {})
        .map((p) => ({ title: p.title?.replace(/^File:/, "") || "Wikimedia", info: p.imageinfo?.[0] }))
        .filter((x) => x.info && (x.info.thumburl || x.info.url));
      if (raw.length > all.length) all = raw;
      const infos = landscapeOnly ? raw.filter((x) => x.info.width / x.info.height >= 1.25) : raw;
      if (infos.length > best.length) best = infos;
    }
    const chosen = best.length >= 3 ? best : all;
    if (!chosen.length) throw new Error(`No images returned for ${category}`);
    return shuffle(chosen)
      .slice(0, 18)
      .map((x) => {
        const hi = x.info.thumburl || x.info.url;
        if (x.info.url && x.info.url !== hi) this.fallbacks.set(hi, x.info.url);
        return { kind: "url", url: hi, fallback: x.info.url || hi, title: x.title, source: sourceId };
      });
  }

  async loadSourceItems(sourceId, opts = {}) {
    if (sourceId === "folder") {
      const folder = opts.folder ?? this.settings.bannerFolder;
      const files = await this.getImagesInFolder(folder);
      if (!files.length) throw new Error(`No images found in "${folder || "/"}"`);
      return shuffle(files).map((f) => ({
        kind: "file",
        file: f,
        url: this.app.vault.getResourcePath(f),
        title: f.basename,
        source: "folder",
      }));
    }

    if (sourceId === "tagged") {
      const rawTag = opts.tag ?? this.settings.tagQuery ?? "banner";
      const want = rawTag
        .split(",")
        .map((t) => t.trim().replace(/^#/, "").toLowerCase())
        .filter(Boolean);
      if (!want.length) throw new Error("No tag configured");
      const matches = (t) => {
        const clean = String(t).replace(/^#/, "").toLowerCase();
        return want.some((w) => clean === w || clean.startsWith(w + "/"));
      };
      const seen = new Set();
      const out = [];
      for (const f of this.app.vault.getMarkdownFiles()) {
        const cache = this.app.metadataCache.getFileCache(f);
        if (!cache) continue;
        const tags = (cache.tags ?? [])
          .map((t) => t.tag)
          .concat([].concat(cache.frontmatter?.tags ?? cache.frontmatter?.tag ?? []).map(String));
        if (!tags.some(matches)) continue;
        for (const e of cache.embeds ?? []) {
          let link = e.link.split("#")[0].split("|")[0];
          try { link = decodeURI(link); } catch {}
          if (/^https?:\/\//i.test(link)) {
            if (!seen.has(link) && isImageExt(link.split("?")[0].split(".").pop())) {
              seen.add(link);
              out.push({ kind: "url", url: link, title: f.basename, source: "tagged" });
            }
            continue;
          }
          const dest = this.app.metadataCache.getFirstLinkpathDest(link, f.path);
          if (dest instanceof TFile && isImageExt(dest.extension) && !seen.has(dest.path)) {
            seen.add(dest.path);
            out.push({
              kind: "file",
              file: dest,
              url: this.app.vault.getResourcePath(dest),
              title: `${dest.basename} (${f.basename})`,
              source: "tagged",
            });
          }
        }
      }
      if (!out.length) throw new Error(`No images found in notes tagged ${want.map((w) => "#" + w).join(", ")}`);
      return shuffle(out);
    }

    if (sourceId === "aic") {
      const topics = ["landscape", "seascape", "garden", "mountain", "river", "sunset", "harbor", "winter", "forest"];
      const q = topics[Math.floor(Math.random() * topics.length)];
      const page = 1 + Math.floor(Math.random() * 4);
      const url = `https://api.artic.edu/api/v1/artworks/search?q=${encodeURIComponent(q)}&query%5Bterm%5D%5Bis_public_domain%5D=true&limit=50&page=${page}&fields=id,title,image_id,thumbnail`;
      const res = await requestUrl({ url });
      const items = (res.json?.data ?? []).filter(
        (x) => x.image_id && x.thumbnail?.width && x.thumbnail.width / x.thumbnail.height >= 1.3
      );
      if (!items.length) throw new Error("Art Institute returned no landscape images");
      return shuffle(items)
        .slice(0, 18)
        .map((x) => {
          const hi = `https://www.artic.edu/iiif/2/${x.image_id}/full/1686,/0/default.jpg`;
          const fb = `https://www.artic.edu/iiif/2/${x.image_id}/full/843,/0/default.jpg`;
          this.fallbacks.set(hi, fb);
          return { kind: "url", url: hi, fallback: fb, title: x.title || "Art Institute", source: "aic" };
        });
    }

    if (sourceId === "met") {
      const topics = ["landscape", "seascape", "garden", "mountains", "river", "sky", "harbor"];
      const q = topics[Math.floor(Math.random() * topics.length)];
      const base = `https://collectionapi.metmuseum.org/public/collection/v1.1/search?hasImages=true&isHighlight=true&q=${encodeURIComponent(q)}`;
      const first = await requestUrl({ url: base + "&offset=0&limit=1" });
      const total = first.json?.total ?? 0;
      if (!total) throw new Error("The Met returned no matching works");
      const offset = Math.floor(Math.random() * Math.max(1, total - 30));
      const ids = shuffle((await requestUrl({ url: base + `&offset=${offset}&limit=30` })).json?.objectIDs ?? []).slice(0, 18);
      const out = [];
      // Fetch in small batches to avoid Met API throttling
      for (let i = 0; i < ids.length && out.length < 12; i += 4) {
        const chunk = ids.slice(i, i + 4);
        const objs = await Promise.allSettled(
          chunk.map((id) => requestUrl({ url: `https://collectionapi.metmuseum.org/public/collection/v1/objects/${id}` }))
        );
        for (const o of objs) {
          if (o.status !== "fulfilled") continue;
          const j = o.value.json;
          if (!j?.isPublicDomain || !j?.primaryImage) continue;
          const orig = j.primaryImage.replace("//images.metmuseum.org/", "//images2.metmuseum.org/");
          const hi = orig.includes("/original/") ? orig.replace("/original/", "/web-large/") : orig;
          const fb = j.primaryImageSmall || orig;
          this.fallbacks.set(hi, fb);
          out.push({ kind: "url", url: hi, fallback: fb, title: j.title || "The Met", source: "met" });
        }
      }
      if (!out.length) throw new Error("The Met returned no public-domain images");
      return out;
    }

    if (sourceId === "cma") {
      const topics = ["landscape", "mountain", "sea", "garden", "river", "forest", "harbor", "sky", "print"];
      const q = topics[Math.floor(Math.random() * topics.length)];
      const skip = Math.floor(Math.random() * 3) * 30;
      const url = `https://openaccess-api.clevelandart.org/api/artworks/?has_image=1&cc0=1&q=${encodeURIComponent(q)}&limit=40&skip=${skip}`;
      const res = await requestUrl({ url });
      const rows = (res.json?.data ?? []).filter((x) => x.images?.web?.url);
      const land = rows.filter((x) => {
        const w = Number(x.images.web.width) || 0;
        const h = Number(x.images.web.height) || 0;
        return h > 0 && w / h >= 1.25;
      });
      const chosen = land.length >= 4 ? land : rows;
      if (!chosen.length) throw new Error("Cleveland Museum of Art returned no images");
      return shuffle(chosen)
        .slice(0, 18)
        .map((x) => {
          const webUrl = x.images.web.url;
          const printUrl = x.images.print?.url;
          if (printUrl && printUrl !== webUrl) this.fallbacks.set(webUrl, printUrl);
          return { kind: "url", url: webUrl, fallback: printUrl || webUrl, title: x.title || "Cleveland Museum of Art", source: "cma" };
        });
    }

    if (sourceId === "vam") {
      const topics = ["landscape", "garden", "sea", "architecture", "botanical", "japan", "textile", "interior"];
      const q = topics[Math.floor(Math.random() * topics.length)];
      const page = 1 + Math.floor(Math.random() * 3);
      const url = `https://api.vam.ac.uk/v2/objects/search?images_exist=1&q=${encodeURIComponent(q)}&page_size=30&page=${page}`;
      const res = await requestUrl({ url });
      const recs = (res.json?.records ?? []).filter((r) => r._images?._iiif_image_base_url);
      if (!recs.length) throw new Error("V&A Museum returned no images");
      return shuffle(recs)
        .slice(0, 18)
        .map((r) => {
          const base = r._images._iiif_image_base_url.replace(/\/?$/, "/");
          const hi = `${base}full/1400,/0/default.jpg`;
          const fb = `${base}full/800,/0/default.jpg`;
          this.fallbacks.set(hi, fb);
          return { kind: "url", url: hi, fallback: fb, title: r._primaryTitle || "V&A Museum", source: "vam" };
        });
    }

    if (sourceId === "bing") {
      const url = "https://www.bing.com/HPImageArchive.aspx?format=js&idx=0&n=8&mkt=en-US";
      const res = await requestUrl({ url });
      const imgs = (res.json?.images ?? []).filter((x) => x.url);
      if (!imgs.length) throw new Error("Bing returned no daily images");
      return shuffle(imgs).map((x) => ({
        kind: "url",
        url: `https://www.bing.com${x.url}`,
        title: x.title || x.copyright || "Bing daily",
        source: "bing",
      }));
    }

    if (sourceId === "loc") {
      const topics = [
        { q: "national park landscape", maxPage: 3 },
        { q: "architecture drawing", maxPage: 3 },
        { q: "railroad poster", maxPage: 2 },
        { q: "mountain lake", maxPage: 3 },
        { q: "japanese woodblock landscape", maxPage: 1 },
      ];
      const pick = topics[Math.floor(Math.random() * topics.length)];
      const sp = 1 + Math.floor(Math.random() * pick.maxPage);
      const url = `https://www.loc.gov/pictures/search/?q=${encodeURIComponent(pick.q)}&fo=json&c=30&sp=${sp}`;
      const res = await requestUrl({ url });
      const rows = (res.json?.results ?? []).filter(
        (r) =>
          r.image?.full &&
          /^https?:\/\//i.test(r.image.full) &&
          !/notdigitized|static\/images|_150px\./i.test(r.image.full)
      );
      if (!rows.length) throw new Error("Library of Congress returned no images");
      return shuffle(rows)
        .slice(0, 18)
        .map((r) => {
          const hi = r.image.full;
          const fb = r.image.thumb || hi;
          this.fallbacks.set(hi, fb);
          return { kind: "url", url: hi, fallback: fb, title: r.title || "Library of Congress", source: "loc" };
        });
    }

    if (sourceId === "wiki") {
      return this.loadCommons("Category:Featured_pictures_on_Wikimedia_Commons", true, "wiki");
    }

    if (sourceId === "landscapes") {
      return this.loadCommons("Category:Featured_pictures_of_landscapes", true, "landscapes");
    }

    if (sourceId === "ukiyoe") {
      return this.loadCommons("Category:Ukiyo-e", false, "ukiyoe");
    }

    if (sourceId === "botanical") {
      return this.loadCommons("Category:Botanical_illustrations", false, "botanical");
    }

    if (sourceId === "arch") {
      return this.loadCommons("Category:Featured_pictures_of_architecture", true, "arch");
    }

    if (sourceId === "nasa") {
      const topics = ["nebula", "galaxy", "hubble", "milky way", "aurora", "earth from space", "saturn", "jupiter", "supernova", "mars", "james webb"];
      const q = topics[Math.floor(Math.random() * topics.length)];
      const page = 1 + Math.floor(Math.random() * 3);
      const res = await requestUrl({
        url: `https://images-api.nasa.gov/search?q=${encodeURIComponent(q)}&media_type=image&page=${page}&page_size=40`,
      });
      const items = (res.json?.collection?.items ?? [])
        .map((i) => ({ href: i.links?.[0]?.href, title: i.data?.[0]?.title || "NASA" }))
        .filter((x) => x.href);
      if (!items.length) throw new Error("NASA returned no images");
      return shuffle(items)
        .slice(0, 18)
        .map((x) => {
          const hi = x.href.replace(/~(small|medium|large|thumb)\./, "~orig.");
          this.fallbacks.set(hi, x.href);
          return { kind: "url", url: hi, fallback: x.href, title: x.title, source: "nasa" };
        });
    }

    if (sourceId === "unsplash") {
      const key = (this.settings.unsplashApiKey || "").trim();
      if (!key) throw new Error("Add your Unsplash Access Key in AutoBanner settings.");
      const topics = ["minimal landscape", "mountains", "ocean", "forest", "architecture", "desert", "japan", "night sky"];
      const q = topics[Math.floor(Math.random() * topics.length)];
      const url = `https://api.unsplash.com/photos/random?count=18&orientation=landscape&query=${encodeURIComponent(q)}`;
      const res = await requestUrl({ url, headers: { Authorization: `Client-ID ${key}` } });
      const arr = Array.isArray(res.json) ? res.json : [res.json].filter(Boolean);
      const out = arr
        .filter((p) => p?.urls?.regular || p?.urls?.full)
        .map((p) => {
          const hi = p.urls.regular || p.urls.full;
          const fb = p.urls.small || hi;
          if (fb && fb !== hi) this.fallbacks.set(hi, fb);
          return {
            kind: "url",
            url: hi,
            fallback: fb,
            title: p.alt_description || p.description || "Unsplash",
            source: "unsplash",
          };
        });
      if (!out.length) throw new Error("Unsplash returned no images.");
      return out;
    }

    if (sourceId === "pexels") {
      const key = (this.settings.pexelsApiKey || "").trim();
      if (!key) throw new Error("Add your Pexels API key in AutoBanner settings.");
      const topics = ["landscape", "mountains", "ocean", "forest", "minimal architecture", "sunset", "japan", "stars"];
      const q = topics[Math.floor(Math.random() * topics.length)];
      const page = 1 + Math.floor(Math.random() * 4);
      const url = `https://api.pexels.com/v1/search?query=${encodeURIComponent(q)}&orientation=landscape&per_page=24&page=${page}`;
      const res = await requestUrl({ url, headers: { Authorization: key } });
      const photos = res.json?.photos ?? [];
      const out = photos
        .filter((p) => p?.src?.large2x || p?.src?.landscape || p?.src?.large)
        .map((p) => {
          const hi = p.src.large2x || p.src.landscape || p.src.large;
          const fb = p.src.large || p.src.medium || hi;
          if (fb && fb !== hi) this.fallbacks.set(hi, fb);
          return {
            kind: "url",
            url: hi,
            fallback: fb,
            title: p.alt || p.photographer || "Pexels",
            source: "pexels",
          };
        });
      if (!out.length) throw new Error("Pexels returned no images.");
      return shuffle(out).slice(0, 18);
    }

    throw new Error(`Unknown source: ${sourceId}`);
  }

  async downloadToFolder(url, titleHint, folderPath) {
    const folder = normalizePath(folderPath || this.settings.bannerFolder || "_banners").replace(/\/+$/, "");
    if (!this.app.vault.getAbstractFileByPath(folder)) {
      await this.app.vault.createFolder(folder);
    }
    const res = await requestUrl({ url });
    const ext = extFromUrl(url, res.headers?.["content-type"]);
    const base = safeFilename(titleHint);
    let dest = normalizePath(`${folder}/${base}.${ext}`);
    let n = 2;
    while (this.app.vault.getAbstractFileByPath(dest)) {
      dest = normalizePath(`${folder}/${base} ${n++}.${ext}`);
    }
    return this.app.vault.createBinary(dest, res.arrayBuffer);
  }

  // ── Frontmatter writers ──
  linkValueForFile(imageFile, noteFile) {
    const link = this.app.fileManager.generateMarkdownLink(imageFile, noteFile.path).replace(/^!/, "");
    return link;
  }

  async updateBannerStyle(noteFile, mutator) {
    await this.app.fileManager.processFrontMatter(noteFile, (fm) => {
      const st = parseBannerStyle(fm);
      mutator(st);
      const serialized = serializeBannerStyle(st);
      if (serialized) fm["banner-style"] = serialized;
      else delete fm["banner-style"];
      // Clean up legacy separate keys once migrated into banner-style
      delete fm["banner-y"];
      delete fm["banner-h"];
      delete fm["banner-full"];
      delete fm["banner-fade"];
      delete fm["banner-bw"];
    });
    this.scheduleRefresh();
  }

  async applyBannerItem(noteFile, item, opts = {}) {
    if (!noteFile || !item) return;
    const key = this.settings.frontmatterKey || "banner";
    const saveLocal = opts.saveLocal ?? this.settings.saveRemoteLocally;
    let value = "";
    if (item.kind === "file" && item.file instanceof TFile) {
      value = this.linkValueForFile(item.file, noteFile);
    } else if (item.kind === "url" && item.url) {
      if (saveLocal) {
        try {
          new Notice("Downloading banner…");
          const saved = await this.downloadToFolder(item.url, item.title || noteFile.basename, opts.folder);
          value = this.linkValueForFile(saved, noteFile);
        } catch (e) {
          new Notice(`Download failed (${e.message}); using URL instead.`);
          value = item.url;
        }
      } else {
        value = item.url;
      }
    } else if (item.kind === "raw" && item.raw) {
      value = item.raw;
    }
    if (!value) return;
    await this.app.fileManager.processFrontMatter(noteFile, (fm) => {
      fm[key] = value;
      if (opts.positionY !== undefined) {
        const st = parseBannerStyle(fm);
        st.y = Math.max(0, Math.min(100, Math.round(opts.positionY)));
        fm["banner-style"] = serializeBannerStyle(st);
        delete fm["banner-y"];
        delete fm["banner-h"];
        delete fm["banner-full"];
        delete fm["banner-fade"];
        delete fm["banner-bw"];
      }
    });
    this.scheduleRefresh();
  }

  async setNoteIcon(noteFile, icon) {
    const val = (icon || "").trim();
    await this.app.fileManager.processFrontMatter(noteFile, (fm) => {
      delete fm["banner-icon-y"];
      delete fm["banner-icon-size"];
      if (!val) {
        delete fm["banner-icon"];
        return;
      }
      const cur = parseBannerIcon(fm);
      fm["banner-icon"] = serializeBannerIcon({ icon: val, size: cur.size, y: cur.y });
    });
    this.scheduleRefresh();
  }

  async setNoteIconStyle(noteFile, patch) {
    await this.app.fileManager.processFrontMatter(noteFile, (fm) => {
      const cur = parseBannerIcon(fm);
      delete fm["banner-icon-y"];
      delete fm["banner-icon-size"];
      if (!cur.icon) return;
      const next = {
        icon: cur.icon,
        size: "size" in patch ? (typeof patch.size === "number" ? patch.size : null) : cur.size,
        y: "y" in patch ? (typeof patch.y === "number" ? patch.y : null) : cur.y,
      };
      fm["banner-icon"] = serializeBannerIcon(next);
    });
    this.scheduleRefresh();
  }

  async removeNoteIcon(noteFile) {
    await this.setNoteIcon(noteFile, "");
  }

  mountNoteIcon(parent, file, iconVal, hasBanner) {
    const fmNow = this.app.metadataCache.getFileCache(file)?.frontmatter || {};
    const parsedIcon = parseBannerIcon(fmNow);
    const iconSize = typeof parsedIcon.size === "number" ? Math.max(24, Math.min(140, parsedIcon.size)) : null;
    const iconYOverride = typeof parsedIcon.y === "number" ? parsedIcon.y : null;
    const applySize = (el) => {
      if (iconSize !== null) {
        el.style.setProperty("font-size", `${iconSize}px`, "important");
        const box = Math.round(iconSize * 1.22);
        el.style.setProperty("width", `${box}px`, "important");
        if (!hasBanner) el.style.setProperty("height", `${box}px`, "important");
      } else {
        el.style.removeProperty("font-size");
        el.style.removeProperty("width");
        if (!hasBanner) el.style.removeProperty("height");
      }
    };
    const allExisting = Array.from(parent.querySelectorAll(".autobanner-icon"));
    if (!iconVal) {
      allExisting.forEach((n) => n.remove());
      return;
    }
    const existing = allExisting[0];
    if (allExisting.length > 1) {
      allExisting.slice(1).forEach((n) => n.remove());
    }
    const alignIcon = (el) => {
      if (!el?.isConnected || !hasBanner) return;
      const leafContent = parent.closest(".workspace-leaf-content") || parent;
      const wraps = Array.from(leafContent.querySelectorAll(".autobanner-wrap"));
      const wrap = wraps.find((w) => {
        const r = w.getBoundingClientRect();
        return r.height > 0 && w.closest(".markdown-preview-view, .markdown-source-view") === el.closest(".markdown-preview-view, .markdown-source-view");
      });
      if (!wrap) return;
      const prevTx = Number(el.dataset.tx || 0);
      const prevTy = Number(el.dataset.ty || 0);
      const wr = wrap.getBoundingClientRect();
      const ir = el.getBoundingClientRect();
      if (!ir.height || !wr.height) return;
      const baseTop = ir.top - prevTy;
      const baseLeft = ir.left - prevTx;
      const offset = iconYOverride !== null ? iconYOverride : (typeof this.settings.iconOffsetY === "number" ? this.settings.iconOffsetY : -14);
      const dy = Math.round(wr.bottom - (baseTop + ir.height / 2)) + offset;
      const titleEl = parent.querySelector(".inline-title");
      const dx = titleEl ? Math.round(titleEl.getBoundingClientRect().left - baseLeft) : 0;
      if (dx !== prevTx || dy !== prevTy) {
        el.dataset.tx = String(dx);
        el.dataset.ty = String(dy);
        el.style.transform = `translate(${dx}px, ${dy}px)`;
      }
    };
    if (existing && existing.dataset.icon === iconVal && existing.dataset.hasBanner === String(hasBanner)) {
      applySize(existing);
      if (hasBanner) requestAnimationFrame(() => alignIcon(existing));
      return;
    }
    existing?.remove();
    const el = document.createElement("button");
    el.type = "button";
    el.className = "autobanner-icon" + (hasBanner ? " is-on-banner" : " is-standalone");
    el.dataset.icon = iconVal;
    el.dataset.hasBanner = String(hasBanner);
    el.title = "Change note icon";
    if (iconVal.startsWith("lucide:")) {
      const iconName = iconVal.slice(7).trim();
      el.classList.add("is-lucide");
      try {
        setIcon(el, iconName);
      } catch {
        el.textContent = iconName;
      }
    } else {
      el.textContent = iconVal;
    }
    el.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      new BannerPickerModal(this.app, this, file, "icon").open();
    });
    applySize(el);
    if (hasBanner) {
      const titleEl = parent.querySelector(".inline-title");
      const modHeader = parent.querySelector(".mod-header");
      if (modHeader) modHeader.insertBefore(el, modHeader.firstChild);
      else if (titleEl) parent.insertBefore(el, titleEl);
      else parent.insertBefore(el, parent.firstChild);
      requestAnimationFrame(() => alignIcon(el));
    } else {
      parent.insertBefore(el, parent.firstChild);
    }
  }

  async removeBanner(noteFile) {
    const key = this.settings.frontmatterKey || "banner";
    await this.app.fileManager.processFrontMatter(noteFile, (fm) => {
      delete fm[key];
      delete fm["banner-style"];
      delete fm["banner-y"];
      delete fm["banner-bw"];
      delete fm["banner-h"];
      delete fm["banner-full"];
      delete fm["banner-fade"];
    });
    this.scheduleRefresh();
  }

  async toggleBannerFade(noteFile) {
    await this.updateBannerStyle(noteFile, (st) => {
      const cur = typeof st.fade === "boolean" ? st.fade : this.settings.fadeBottom;
      st.fade = !cur;
    });
  }

  async setBannerHeight(noteFile, px) {
    await this.updateBannerStyle(noteFile, (st) => {
      st.h = Math.max(60, Math.min(520, Math.round(px)));
    });
  }

  async clearBannerHeight(noteFile) {
    await this.updateBannerStyle(noteFile, (st) => {
      delete st.h;
    });
  }

  async toggleBannerFullWidth(noteFile) {
    await this.updateBannerStyle(noteFile, (st) => {
      const cur = typeof st.full === "boolean" ? st.full : this.settings.fullWidth;
      st.full = !cur;
    });
  }

  async toggleBannerBw(noteFile) {
    await this.updateBannerStyle(noteFile, (st) => {
      const cur = typeof st.bw === "boolean" ? st.bw : this.settings.defaultGrayscale;
      st.bw = !cur;
    });
  }

  async setBannerPositionY(noteFile, pct) {
    await this.updateBannerStyle(noteFile, (st) => {
      st.y = Math.max(0, Math.min(100, Math.round(pct)));
    });
  }

  async applyRandomFromFolder(noteFile, folderPath) {
    try {
      const items = await this.loadSourceItems("folder", { folder: folderPath ?? this.settings.bannerFolder });
      const cur = this.getCurrentBannerInfo(noteFile);
      const pick = items.find((i) => !cur || this.linkValueForFile(i.file, noteFile) !== cur.raw) || items[0];
      await this.applyBannerItem(noteFile, pick);
      new Notice(`Banner set: ${pick.title}`);
    } catch (e) {
      new Notice(`AutoBanner: ${e.message}`);
    }
  }

  async applyRandomFromSources(noteFile, specificSourceId = null) {
    const enabled = specificSourceId
      ? [specificSourceId]
      : this.settings.enabledSources.filter((id) => {
          if (!SOURCES.some((s) => s.id === id)) return false;
          const keyField = KEYED_SOURCES[id];
          if (keyField && !(this.settings[keyField] || "").trim()) return false;
          return true;
        });
    if (!enabled.length) {
      new Notice("AutoBanner: No sources enabled in settings.");
      return;
    }
    const order = shuffle(enabled);
    for (const id of order) {
      try {
        const items = await this.loadSourceItems(id);
        if (!items.length) continue;
        const pick = items[0];
        await this.applyBannerItem(noteFile, pick);
        const label = SOURCES.find((s) => s.id === id)?.label || id;
        new Notice(`Banner set from ${label}`);
        return;
      } catch (e) {
        console.warn("AutoBanner source failed:", id, e);
      }
    }
    new Notice("AutoBanner: Could not load a banner from any enabled source.");
  }

  getCurrentBannerInfo(noteFile) {
    const fm = this.app.metadataCache.getFileCache(noteFile)?.frontmatter;
    if (!fm) return null;
    const key = this.settings.frontmatterKey || "banner";
    return parseBannerValue(fm[key]);
  }

  resolveBannerSrc(info, noteFile) {
    if (!info) return null;
    if (info.kind === "url") return info.target;
    const file =
      this.app.metadataCache.getFirstLinkpathDest(info.target, noteFile.path) ||
      this.app.vault.getAbstractFileByPath(normalizePath(info.target));
    if (file instanceof TFile && isImageExt(file.extension)) {
      return this.app.vault.getResourcePath(file);
    }
    return null;
  }

  // ── Rendering into Reading View & Live Preview ──
  refreshAllLeaves() {
    const leaves = this.app.workspace.getLeavesOfType("markdown");
    for (const leaf of leaves) {
      this.renderLeaf(leaf);
    }
  }

  cleanupHost(container) {
    container?.querySelectorAll(".autobanner-wrap, .autobanner-add-btn, .autobanner-icon").forEach((el) => el.remove());
    container?.querySelectorAll(".ab-has-add").forEach((el) => el.classList.remove("ab-has-add"));
    for (const [el, ro] of this.fullWidthObservers.entries()) {
      if (!el.isConnected) {
        ro.disconnect();
        this.fullWidthObservers.delete(el);
      }
    }
    for (const [el, ro] of this.addBtnObservers.entries()) {
      if (!el.isConnected) {
        ro.disconnect();
        this.addBtnObservers.delete(el);
      }
    }
  }

  positionAddBtn(headerEl, titleEl, btn) {
    if (!headerEl || !titleEl || !btn || !headerEl.isConnected || !titleEl.isConnected) return;
    const hRect = headerEl.getBoundingClientRect();
    const tRect = titleEl.getBoundingClientRect();
    if (!hRect.width || !tRect.height) return;
    // Absolute coordinates are relative to anchorParent's padding box
    const originX = hRect.left + headerEl.clientLeft;
    const originY = hRect.top + headerEl.clientTop;
    const titleLeft = Math.max(0, tRect.left - originX);

    let lastRect = null;
    const walker = document.createTreeWalker(titleEl, NodeFilter.SHOW_TEXT);
    let lastNode = null;
    while (walker.nextNode()) {
      if (walker.currentNode.textContent?.trim().length > 0) lastNode = walker.currentNode;
    }
    if (lastNode) {
      const range = document.createRange();
      range.selectNodeContents(lastNode);
      const rects = Array.from(range.getClientRects()).filter((r) => r.width > 0.5 && r.height > 0.5);
      if (rects.length) lastRect = rects[rects.length - 1];
    }

    const rightEdge = lastRect
      ? lastRect.right - originX
      : Math.min(tRect.right - originX, titleLeft + Math.min(tRect.width, 120));
    const btnW = btn.offsetWidth || 72;
    const btnH = btn.offsetHeight || 22;
    const padRight = parseFloat(getComputedStyle(headerEl).paddingRight) || 0;
    const maxLeft = Math.max(0, headerEl.clientWidth - padRight - btnW);
    const fitsBeside = rightEdge + 10 <= maxLeft;

    if (fitsBeside) {
      if (btn.classList.contains("is-stacked")) {
        btn.classList.remove("is-stacked");
        headerEl.appendChild(btn);
      }
      const lineTop = lastRect ? lastRect.top - originY : tRect.top - originY;
      const lineH = lastRect ? lastRect.height : Math.min(tRect.height, 44);
      btn.style.left = `${Math.max(0, Math.min(maxLeft, rightEdge + 10))}px`;
      btn.style.top = `${Math.max(0, lineTop + (lineH - btnH) / 2)}px`;
    } else {
      const spaceAbove = tRect.top - originY;
      if (spaceAbove >= btnH + 6) {
        if (btn.classList.contains("is-stacked")) {
          btn.classList.remove("is-stacked");
          headerEl.appendChild(btn);
        }
        btn.style.left = `${Math.max(0, Math.min(maxLeft, titleLeft))}px`;
        btn.style.top = `${Math.max(0, spaceAbove - btnH - 4)}px`;
      } else {
        // Put in normal flow right above title so narrow/iPad panes never clip into the toolbar
        if (!btn.classList.contains("is-stacked")) {
          btn.classList.add("is-stacked");
          btn.style.left = "";
          btn.style.top = "";
          if (titleEl.parentElement === headerEl && btn.nextSibling !== titleEl) {
            headerEl.insertBefore(btn, titleEl);
          }
        }
      }
    }
  }

  ensureAddButton(host, file, opts = { showBanner: true, showIcon: true }) {
    const showBanner = opts.showBanner !== false;
    const showIcon = opts.showIcon !== false;
    // Reading View wraps .inline-title in .mod-header; Live Preview puts .inline-title directly inside .cm-sizer.
    const titleEl = host.querySelector(".inline-title");
    if (!titleEl) return;
    const anchorParent = host.querySelector(".mod-header") || titleEl.parentElement;
    if (!anchorParent) return;
    if (!showBanner && !showIcon) {
      anchorParent.querySelector(":scope > .autobanner-add-btn")?.remove();
      anchorParent.classList.remove("ab-has-add");
      return;
    }
    const modeSig = `${file.path}|${showBanner ? 1 : 0}|${showIcon ? 1 : 0}`;
    anchorParent.classList.add("ab-has-add");
    let btn = anchorParent.querySelector(":scope > .autobanner-add-btn");
    if (btn && btn.dataset.modeSig === modeSig) {
      this.positionAddBtn(anchorParent, titleEl, btn);
      return;
    }
    if (btn) btn.remove();
    btn = document.createElement("div");
    btn.className = "autobanner-add-btn autobanner-add-group";
    btn.dataset.path = file.path;
    btn.dataset.modeSig = modeSig;

    const mkAdd = (label, tab) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "autobanner-add-chip";
      b.textContent = label;
      b.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        new BannerPickerModal(this.app, this, file, tab).open();
      });
      return b;
    };
    if (showBanner) btn.appendChild(mkAdd("+ banner", "folder"));
    if (showIcon) btn.appendChild(mkAdd("+ icon", "icon"));
    anchorParent.appendChild(btn);

    const show = () => {
      clearTimeout(btn._hideTimer);
      this.positionAddBtn(anchorParent, titleEl, btn);
      btn.classList.add("is-visible");
    };
    const hideSoon = () => {
      clearTimeout(btn._hideTimer);
      btn._hideTimer = setTimeout(() => btn.classList.remove("is-visible"), 260);
    };
    // Bind once per anchorParent using pointermove/pointerover so it works even if cursor is already inside the title area
    if (!anchorParent.dataset.abHoverBound) {
      anchorParent.dataset.abHoverBound = "1";
      const onPointer = (e) => {
        const b = anchorParent.querySelector(":scope > .autobanner-add-btn");
        const t = anchorParent.querySelector(".inline-title");
        if (!b || !t) return;
        const inBtn = e.target === b || b.contains(e.target);
        const inHeader =
          inBtn ||
          e.target === t ||
          t.contains(e.target) ||
          !!e.target.closest?.(".lynx-strip, .mod-header, .metadata-container");
        if (inHeader) {
          // Only show if hovering near the top title/metadata band (not deep in the note body)
          const tRect = t.getBoundingClientRect();
          const nearTop = e.clientY >= tRect.top - 48 && e.clientY <= tRect.bottom + 40;
          if (inBtn || nearTop) {
            clearTimeout(b._hideTimer);
            this.positionAddBtn(anchorParent, t, b);
            b.classList.add("is-visible");
            return;
          }
        }
        clearTimeout(b._hideTimer);
        b._hideTimer = setTimeout(() => b.classList.remove("is-visible"), 260);
      };
      anchorParent.addEventListener("pointermove", onPointer, { passive: true });
      anchorParent.addEventListener("pointerleave", () => {
        const b = anchorParent.querySelector(":scope > .autobanner-add-btn");
        if (!b) return;
        clearTimeout(b._hideTimer);
        b._hideTimer = setTimeout(() => b.classList.remove("is-visible"), 260);
      }, { passive: true });
    }
    btn.addEventListener("pointerenter", show);
    btn.addEventListener("pointerleave", hideSoon);
    const resync = () => {
      if (!btn.isConnected || !titleEl.isConnected) return;
      this.positionAddBtn(anchorParent, titleEl, btn);
    };
    titleEl.addEventListener("input", resync, { passive: true });
    if (!this.addBtnObservers.has(btn)) {
      const ro = new ResizeObserver(resync);
      ro.observe(anchorParent);
      ro.observe(titleEl);
      this.addBtnObservers.set(btn, ro);
    }
    document.fonts?.ready?.then(resync);
    requestAnimationFrame(resync);
    setTimeout(resync, 150);
    setTimeout(resync, 500);
  }

  syncEditorFullWidth(wrap, scroller) {
    if (!wrap || !scroller) return;
    const apply = () => {
      if (!wrap.isConnected || !scroller.isConnected) return;
      const sizer = wrap.parentElement;
      if (!sizer) return;
      const scRect = scroller.getBoundingClientRect();
      const szRect = sizer.getBoundingClientRect();
      const w = Math.max(scroller.clientWidth, sizer.clientWidth || 0);
      if (!w) return;
      const leftOffset = szRect.left - scRect.left + scroller.scrollLeft;
      const padTop = parseFloat(getComputedStyle(scroller).paddingTop) || 0;
      wrap.style.width = `${w}px`;
      wrap.style.marginLeft = scroller.clientWidth >= (sizer.clientWidth || 0) ? `-${leftOffset}px` : "0px";
      wrap.style.marginRight = "0px";
      wrap.style.marginTop = padTop > 0 ? `-${padTop}px` : "";
    };
    apply();
    if (!this.fullWidthObservers.has(wrap)) {
      const ro = new ResizeObserver(apply);
      ro.observe(scroller);
      if (wrap.parentElement) ro.observe(wrap.parentElement);
      this.fullWidthObservers.set(wrap, ro);
    }
  }

  syncPreviewFullWidth(wrap, pv) {
    if (!wrap || !pv) return;
    const apply = () => {
      if (!wrap.isConnected || !pv.isConnected) return;
      const cs = getComputedStyle(pv);
      const padT = parseFloat(cs.paddingTop) || 0;
      const padL = parseFloat(cs.paddingLeft) || 0;
      const padR = parseFloat(cs.paddingRight) || 0;
      wrap.style.marginTop = padT > 0 ? `-${padT}px` : "";
      if (padL > 0 || padR > 0) {
        wrap.style.width = `calc(100% + ${padL + padR}px)`;
        wrap.style.marginLeft = `-${padL}px`;
        wrap.style.marginRight = `-${padR}px`;
      } else {
        wrap.style.width = "100%";
        wrap.style.marginLeft = "";
        wrap.style.marginRight = "";
      }
    };
    apply();
    if (!this.fullWidthObservers.has(wrap)) {
      const ro = new ResizeObserver(apply);
      ro.observe(pv);
      this.fullWidthObservers.set(wrap, ro);
    }
  }

  renderLeaf(leaf) {
    const view = leaf?.view;
    const file = view?.file;
    const contentEl = view?.contentEl;
    if (!contentEl) return;

    const pv = contentEl.querySelector(".markdown-preview-view");
    const previewSizer = pv?.querySelector(".markdown-preview-sizer");
    const scroller = contentEl.querySelector(".markdown-source-view.mod-cm6 .cm-scroller");
    const editSizer = scroller?.querySelector(".cm-sizer");
    const targets = [
      pv && previewSizer && { mode: "preview", host: previewSizer, outer: pv },
      scroller && editSizer && { mode: "edit", host: editSizer, outer: scroller },
    ].filter(Boolean);

    if (!(file instanceof TFile) || file.extension !== "md") {
      this.cleanupHost(contentEl);
      return;
    }

    const fm = this.app.metadataCache.getFileCache(file)?.frontmatter;
    const cssclasses = [].concat(fm?.cssclasses ?? fm?.cssclass ?? []).map(String);
    if (this.settings.skipDashboardNotes && cssclasses.includes("dashboard-layout")) {
      this.cleanupHost(contentEl);
      return;
    }

    const info = parseBannerValue(fm?.[this.settings.frontmatterKey || "banner"]);
    const iconVal = parseBannerIcon(fm).icon;
    const src = this.resolveBannerSrc(info, file);
    if (!src) {
      contentEl.querySelectorAll(".autobanner-wrap").forEach((el) => el.remove());
      for (const [el, ro] of this.fullWidthObservers.entries()) {
        if (!el.isConnected) { ro.disconnect(); this.fullWidthObservers.delete(el); }
      }
      for (const { host } of targets) {
        this.ensureAddButton(host, file, { showBanner: true, showIcon: !iconVal });
        this.mountNoteIcon(host, file, iconVal, false);
      }
      return;
    }

    // Banner exists → show "+ icon" only if no icon is set; remove standalone icons
    contentEl.querySelectorAll(".autobanner-icon.is-standalone").forEach((el) => el.remove());
    for (const { host } of targets) {
      this.ensureAddButton(host, file, { showBanner: false, showIcon: !iconVal });
    }

    const st = parseBannerStyle(fm);
    const posY = typeof st.y === "number" ? st.y : this.settings.defaultPositionY;
    const bw = typeof st.bw === "boolean" ? st.bw : this.settings.defaultGrayscale;
    const fullWidth = typeof st.full === "boolean" ? st.full : this.settings.fullWidth;
    const fade = typeof st.fade === "boolean" ? st.fade : this.settings.fadeBottom;
    const isMobile = document.body.classList.contains("is-mobile");
    const defaultH = isMobile ? this.settings.mobileBannerHeight : this.settings.bannerHeight;
    const height = typeof st.h === "number" ? Math.max(60, Math.min(520, st.h)) : defaultH;
    const sig = `${file.path}|${info.raw}|${src}|${posY}|${bw}|${height}|${fullWidth}|${fade}`;

    for (const { mode, host, outer } of targets) {
      const mountParent = mode === "preview" && fullWidth ? outer : host;
      const altParent = mode === "preview" ? (fullWidth ? host : outer) : null;
      const altWrap = altParent?.querySelector(":scope > .autobanner-wrap");
      let wrap = mountParent.querySelector(":scope > .autobanner-wrap") || altWrap;

      // Reuse the existing DOM node & loaded <img> when moving between full/note width or changing styles!
      if (wrap && wrap.dataset.src === src && wrap.dataset.path === file.path) {
        if (wrap.parentElement !== mountParent) {
          mountParent.insertBefore(wrap, mountParent.firstChild);
        }
        wrap.classList.toggle("has-fade", fade);
        wrap.classList.toggle("is-bw", bw);
        wrap.classList.toggle("is-full-width", fullWidth);
        wrap.style.setProperty("--ab-height", `${height}px`);
        wrap.style.setProperty("--ab-pos-y", `${posY}%`);
        if (fullWidth) {
          if (mode === "edit") this.syncEditorFullWidth(wrap, outer);
          else this.syncPreviewFullWidth(wrap, outer);
        } else {
          const oldRo = this.fullWidthObservers.get(wrap);
          if (oldRo) { oldRo.disconnect(); this.fullWidthObservers.delete(wrap); }
          wrap.style.marginTop = "";
          wrap.style.width = "";
          wrap.style.marginLeft = "";
          wrap.style.marginRight = "";
        }
        wrap.dataset.sig = sig;
        this.mountNoteIcon(host, file, iconVal, true);
        continue;
      }

      if (altWrap && altWrap !== wrap) altWrap.remove();
      if (wrap) {
        const oldRo = this.fullWidthObservers.get(wrap);
        if (oldRo) { oldRo.disconnect(); this.fullWidthObservers.delete(wrap); }
        wrap.remove();
      }

      wrap = document.createElement("div");
      wrap.className =
        "autobanner-wrap" +
        (fade ? " has-fade" : "") +
        (bw ? " is-bw" : "") +
        (fullWidth ? " is-full-width" : "");
      wrap.dataset.sig = sig;
      wrap.dataset.src = src;
      wrap.dataset.path = file.path;
      wrap.style.setProperty("--ab-height", `${height}px`);
      wrap.style.setProperty("--ab-pos-y", `${posY}%`);

      if (fullWidth) {
        const padTop = parseFloat(getComputedStyle(outer).paddingTop) || 0;
        if (padTop > 0) wrap.style.marginTop = `-${padTop}px`;
      }

      const img = document.createElement("img");
      img.className = "autobanner-img";
      img.referrerPolicy = "no-referrer";
      img.alt = "";
      img.draggable = false;
      const tryList = deriveFallbacks(src, this.fallbacks);
      let fbIdx = 0;
      img.addEventListener("error", () => {
        if (fbIdx < tryList.length) {
          img.src = tryList[fbIdx++];
        }
      });
      img.src = src;
      wrap.appendChild(img);

      // Compact hover/tap controls: Change · Random · ⋯ (Done while repositioning)
      const bar = document.createElement("div");
      bar.className = "autobanner-tools";
      const mkBtn = (label, onClick, act) => {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "autobanner-btn";
        b.textContent = label;
        if (act) b.dataset.abAct = act;
        b.addEventListener("click", (e) => {
          e.preventDefault();
          e.stopPropagation();
          onClick(e, b);
        });
        bar.appendChild(b);
        return b;
      };
      mkBtn("Change", () => new BannerPickerModal(this.app, this, file).open());
      mkBtn("Random", () => this.applyRandomFromSources(file));
      const doneBtn = mkBtn("Done", () => {
        wrap.classList.remove("is-repositioning");
        doneBtn.style.display = "none";
      }, "done");
      doneBtn.style.display = "none";
      mkBtn("⋯", (e) => {
        const fmNow = this.app.metadataCache.getFileCache(file)?.frontmatter;
        const stNow = parseBannerStyle(fmNow);
        const curFull = typeof stNow.full === "boolean" ? stNow.full : this.settings.fullWidth;
        const curFade = typeof stNow.fade === "boolean" ? stNow.fade : this.settings.fadeBottom;
        const curBw = typeof stNow.bw === "boolean" ? stNow.bw : this.settings.defaultGrayscale;
        const menu = new Menu();
        menu.addItem((item) =>
          item.setTitle(curFull ? "Note width" : "Full width").setIcon("maximize-2").onClick(() => this.toggleBannerFullWidth(file))
        );
        menu.addItem((item) =>
          item.setTitle(curFade ? "No fade" : "Fade").setIcon("sun-dim").onClick(() => this.toggleBannerFade(file))
        );
        menu.addItem((item) =>
          item.setTitle(curBw ? "Color" : "B&W").setIcon("contrast").onClick(() => this.toggleBannerBw(file))
        );
        menu.addItem((item) =>
          item.setTitle(iconVal ? "Change icon…" : "Add icon…").setIcon("smile").onClick(() => new BannerPickerModal(this.app, this, file, "icon").open())
        );
        if (/^https?:\/\//i.test(src)) {
          const destFolder = this.settings.bannerFolder || "_banners";
          menu.addItem((item) =>
            item.setTitle(`Save to "${destFolder}"`).setIcon("download").onClick(async () => {
              try {
                new Notice(`Downloading banner to "${destFolder}"…`);
                const saved = await this.downloadToFolder(src, file.basename, destFolder);
                await this.applyBannerItem(file, { kind: "file", file: saved });
                new Notice(`Saved: ${saved.path}`);
              } catch (err) {
                new Notice(`Download failed: ${err?.message || err}`);
              }
            })
          );
        }
        menu.addItem((item) =>
          item.setTitle("Position").setIcon("move-vertical").onClick(() => {
            const active = wrap.classList.toggle("is-repositioning");
            doneBtn.style.display = active ? "" : "none";
          })
        );
        menu.addSeparator();
        menu.addItem((item) =>
          item.setTitle("Remove").setIcon("trash-2").onClick(() => this.removeBanner(file))
        );
        menu.showAtMouseEvent(e);
      }, "more");
      wrap.appendChild(bar);

      // Drag bottom edge to resize banner height per note (double-click resets)
      const resizeHandle = document.createElement("div");
      resizeHandle.className = "autobanner-resize";
      resizeHandle.title = "Drag to resize banner height (double-click to reset)";
      let resizing = false;
      let startY = 0;
      let startH = height;
      let curH = height;
      resizeHandle.addEventListener("pointerdown", (e) => {
        e.preventDefault();
        e.stopPropagation();
        resizing = true;
        startY = e.clientY;
        startH = wrap.getBoundingClientRect().height || height;
        curH = startH;
        wrap.classList.add("is-resizing");
        resizeHandle.setPointerCapture?.(e.pointerId);
      });
      resizeHandle.addEventListener("pointermove", (e) => {
        if (!resizing) return;
        curH = Math.max(60, Math.min(520, startH + (e.clientY - startY)));
        wrap.style.setProperty("--ab-height", `${Math.round(curH)}px`);
      });
      resizeHandle.addEventListener("pointerup", () => {
        if (!resizing) return;
        resizing = false;
        wrap.classList.remove("is-resizing");
        this.setBannerHeight(file, curH);
      });
      resizeHandle.addEventListener("dblclick", (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.clearBannerHeight(file);
      });
      wrap.appendChild(resizeHandle);

      // Vertical drag-to-reposition while Position mode is active
      let dragStartY = 0;
      let startPosY = posY;
      let curPosY = posY;
      let dragging = false;
      wrap.addEventListener("pointerdown", (e) => {
        if (
          !wrap.classList.contains("is-repositioning") ||
          e.target.closest(".autobanner-tools") ||
          e.target.closest(".autobanner-resize")
        )
          return;
        dragging = true;
        dragStartY = e.clientY;
        startPosY = curPosY;
        wrap.setPointerCapture?.(e.pointerId);
      });
      wrap.addEventListener("pointermove", (e) => {
        if (!dragging) return;
        const dy = e.clientY - dragStartY;
        curPosY = Math.max(0, Math.min(100, startPosY - (dy / Math.max(1, wrap.clientHeight)) * 100));
        wrap.style.setProperty("--ab-pos-y", `${curPosY}%`);
      });
      wrap.addEventListener("pointerup", () => {
        if (!dragging) return;
        dragging = false;
        this.setBannerPositionY(file, curPosY);
      });
      wrap.addEventListener("click", (e) => {
        if (
          e.target.closest(".autobanner-tools") ||
          e.target.closest(".autobanner-resize") ||
          wrap.classList.contains("is-repositioning")
        )
          return;
        wrap.classList.toggle("is-tools-open");
      });

      mountParent.insertBefore(wrap, mountParent.firstChild);
      this.mountNoteIcon(host, file, iconVal, true);
      if (fullWidth) {
        if (mode === "edit") this.syncEditorFullWidth(wrap, outer);
        else this.syncPreviewFullWidth(wrap, outer);
      }
    }
  }
}

const AB_EMOJI_CATS = [
  { id: "smileys", icon: "😀", label: "Smileys", keys: "smile happy face laugh sad angry love mood emotion", emojis: [
    "😀","😃","😄","😁","😆","😅","🤣","😂","🙂","🙃","😉","😊","😇","🥰","😍","🤩","😘","😗","😚","😙",
    "🥲","😋","😛","😜","🤪","😝","🤑","🤗","🤭","🤫","🤔","🤐","🤨","😐","😑","😶","😏","😒","🙄","😬",
    "😌","😔","😪","🤤","😴","😷","🤒","🤕","🤢","🤮","🤧","🥵","🥶","🥴","😵","🤯","🤠","🥳","🥸","😎",
    "🤓","🧐","😕","😟","🙁","😮","😯","😲","😳","🥺","😦","😧","😨","😰","😥","😢","😭","😱","😖","😣",
    "😞","😓","😩","😫","🥱","😤","😡","😠","🤬","😈","👿","💀","☠️","💩","🤡","👻","👽","👾","🤖","😺",
  ]},
  { id: "people", icon: "👋", label: "People", keys: "hand wave body person people doctor health gesture", emojis: [
    "👋","🤚","🖐️","✋","🖖","👌","🤌","🤏","✌️","🤞","🤟","🤘","🤙","👈","👉","👆","👇","☝️","👍","👎",
    "✊","👊","🤛","🤜","👏","🙌","👐","🤲","🤝","🙏","✍️","💅","💪","🦵","🦶","👂","🦻","👃","🧠","🫀",
    "🫁","🦷","🦴","👀","👁️","👅","👄","👶","🧒","👦","👧","🧑","👨","👩","🧓","👴","👵","🧑‍⚕️","👨‍⚕️","👩‍⚕️",
    "🧑‍🎓","👨‍🎓","👩‍🎓","🧑‍🏫","🧑‍💻","🧑‍🔬","🧑‍🎨","🧑‍🚀","🧑‍🍳","🏃","🚶","🧘","💃","🕺","🫂","👥","👤","🗣️",
  ]},
  { id: "nature", icon: "🌿", label: "Nature", keys: "animal plant flower tree leaf weather sun moon cloud water fire nature", emojis: [
    "🐶","🐱","🐭","🐹","🐰","🦊","🐻","🐼","🐻‍❄️","🐨","🐯","🦁","🐮","🐷","🐸","🐵","🙈","🙉","🙊","🐔",
    "🐧","🐦","🦅","🦉","🦇","🐺","🐴","🦄","🐝","🐛","🦋","🐌","🐞","🐜","🐢","🐍","🦎","🦖","🦕","🐙",
    "🦑","🐬","🐳","🐋","🦈","🐊","🦓","🦒","🐘","🐪","🦘","🐕","🐈","🐓","🦚","🦜","🦢","🦩","🐇","🦔",
    "🌵","🎄","🌲","🌳","🌴","🌱","🌿","☘️","🍀","🎍","🎋","🍃","🍂","🍁","🍄","🌾","💐","🌷","🌹","🥀",
    "🌺","🌸","🌼","🌻","☀️","🌤️","⛅","🌥️","☁️","🌦️","🌧️","⛈️","🌩️","🌨️","❄️","🌬️","🌪️","🌫️","🌈","🌊",
    "💧","🔥","⚡","✨","🌟","⭐","💫","☄️","🌙","🌛","🌜","🌝","🌍","🌎","🌏","🪐","🌌","🏔️","⛰️","🌋",
  ]},
  { id: "food", icon: "🍎", label: "Food", keys: "food drink fruit coffee tea meal snack sweet", emojis: [
    "🍎","🍐","🍊","🍋","🍌","🍉","🍇","🍓","🫐","🍈","🍒","🍑","🥭","🍍","🥥","🥝","🍅","🍆","🥑","🥦",
    "🥬","🥒","🌶️","🌽","🥕","🧄","🧅","🥔","🍠","🥐","🥯","🍞","🥖","🥨","🧀","🥚","🍳","🧈","🥞","🧇",
    "🥓","🥩","🍗","🍖","🌭","🍔","🍟","🍕","🫓","🥪","🌮","🌯","🥗","🍜","🍝","🍣","🍱","🥟","🍚","🍛",
    "🍦","🍧","🍨","🍩","🍪","🎂","🍰","🧁","🥧","🍫","🍬","🍭","🍯","☕","🍵","🧃","🥤","🧋","🍺","🍷",
  ]},
  { id: "travel", icon: "✈️", label: "Places", keys: "travel place building house hospital school car plane city world", emojis: [
    "🏠","🏡","🏢","🏣","🏤","🏥","🏦","🏨","🏩","🏪","🏫","🏬","🏭","🏯","🏰","🗼","🗽","⛪","🕌","🏛️",
    "🏕️","🏖️","🏜️","🏝️","🏟️","🎡","🎢","🎠","⛲","🌅","🌄","🌃","🏙️","🌆","🌉","🚗","🚕","🚙","🚌","🏎️",
    "🚑","🚒","🚲","🛴","🛵","🏍️","🚂","🚆","🚇","✈️","🛫","🛬","🚀","🛸","🚁","⛵","🚢","⚓","🗺️","🧭",
  ]},
  { id: "activities", icon: "⚽", label: "Activity", keys: "sport game music art hobby trophy fun party", emojis: [
    "⚽","🏀","🏈","⚾","🥎","🎾","🏐","🏉","🥏","🎱","🏓","🏸","🏒","🥊","🥋","⛳","🏹","🎣","🤿","🎿",
    "🏂","🏋️","🚴","🏊","🤸","🎯","🎮","🕹️","🎲","🧩","♟️","🎭","🎨","🖌️","🎬","🎤","🎧","🎼","🎹","🥁",
    "🎷","🎺","🎸","🎻","🎪","🎟️","🎫","🏆","🥇","🥈","🥉","🏅","🎖️","🎗️","🎉","🎊","🎈","🎁","🎀","🎂",
  ]},
  { id: "objects", icon: "💡", label: "Objects", keys: "study note book medical pill science tool tech office work", emojis: [
    "🩺","💊","💉","🩸","🩹","🩻","🌡️","🧪","🧫","🧬","🔬","🔭","📡","⚕️","💡","🔦","🕯️","🔋","🔌","💻",
    "🖥️","🖨️","⌨️","🖱️","📱","📞","☎️","📺","📻","🎙️","📷","📸","🎥","🔍","🔎","📚","📖","📕","📗","📘",
    "📙","📓","📔","📒","📝","🗒️","📄","📃","📑","📊","📈","📉","📋","📌","📍","📎","🖇️","📏","📐","✂️",
    "🗂️","📁","📂","🗃️","🗄️","🗑️","🔒","🔓","🔑","🗝️","🔨","🛠️","⚙️","🔧","🔩","⚖️","🧲","⏰","⏱️","⏲️",
    "🕰️","⌛","⏳","🗓️","📅","📆","✉️","📧","📦","🏷️","🔖","✏️","🖊️","🖋️","🖌️","🖍️","💰","💳","💎","👑",
  ]},
  { id: "symbols", icon: "✨", label: "Symbols", keys: "heart arrow check warning star flag shape color symbol", emojis: [
    "❤️","🧡","💛","💚","💙","💜","🖤","🤍","🤎","💔","❣️","💕","💞","💓","💗","💖","💘","💝","💟","☮️",
    "✝️","☪️","🕉️","☸️","✡️","☯️","✅","☑️","✔️","❌","❎","➕","➖","➗","✖️","❓","❔","❕","❗","‼️",
    "⁉️","⚠️","🚫","⛔","♻️","💯","🔔","🔕","🎵","🎶","💤","💬","💭","🗯️","🔴","🟠","🟡","🟢","🔵","🟣",
    "⚫","⚪","🟤","🔺","🔻","🔸","🔹","🔶","🔷","▪️","▫️","◼️","◻️","⭐","🌟","✨","⚡","🔥","💥","💫",
    "⬆️","↗️","➡️","↘️","⬇️","↙️","⬅️","↖️","↕️","↔️","↩️","↪️","🔄","🔀","🔁","▶️","⏸️","⏹️","⏺️","🏁",
    "🚩","🏴","🏳️","🇺🇸","🇮🇳","🇬🇧","🇨🇦","🇯🇵","🇰🇷","🇫🇷","🇩🇪","🇪🇸","🇮🇹","🇧🇷","🇦🇺","🇲🇽","🇨🇳","🇪🇺",
  ]},
];

const AB_LUCIDE_ICONS = [
  "brain","heart","activity","pill","stethoscope","flask-conical","microscope",
  "book-open","notebook","file-text","bookmark","star","flame","target",
  "check-circle","calendar","clock","compass","sparkles","zap","shield",
  "layers","folder","globe","code","lightbulb","award","flag","pin",
  "paperclip","music","camera","image","map-pin","sun","moon","cloud",
  "coffee","anchor","atom","search","pen-line","graduation-cap","clipboard-list",
];

class BannerPickerModal extends Modal {
  constructor(app, plugin, noteFile, initialTab = "folder") {
    super(app);
    this.plugin = plugin;
    this.noteFile = noteFile;
    this.tab = initialTab;
    this.selectedFolder = plugin.settings.bannerFolder || "/";
    this.selectedSource = "aic";
    this.sourceTag = plugin.settings.tagQuery || "banner";
    this.saveLocal = plugin.settings.saveRemoteLocally;
  }

  onOpen() {
    this.modalEl.addClass("autobanner-modal");
    this.titleEl.setText(this.noteFile.basename);
    this.render();
  }

  onClose() {
    this.contentEl.empty();
  }

  render() {
    const c = this.contentEl;
    c.empty();

    const tabs = c.createDiv({ cls: "ab-tabs" });
    [
      ["folder", "Folder"],
      ["sources", "Sources"],
      ["icon", "Icon"],
      ["url", "URL & Style"],
    ].forEach(([id, label]) => {
      const b = tabs.createEl("button", {
        cls: "ab-tab" + (this.tab === id ? " is-active" : ""),
        text: label,
        attr: { type: "button" },
      });
      b.addEventListener("click", () => {
        this.tab = id;
        this.render();
      });
    });

    const body = c.createDiv({ cls: "ab-body" });
    if (this.tab === "folder") this.renderFolderTab(body);
    else if (this.tab === "sources") this.renderSourcesTab(body);
    else if (this.tab === "icon") this.renderIconTab(body);
    else this.renderUrlTab(body);
  }

  renderSaveToggle(parent) {
    const lbl = parent.createEl("label", { cls: "ab-save-inline" });
    const chk = lbl.createEl("input", { attr: { type: "checkbox" } });
    chk.checked = this.saveLocal;
    chk.addEventListener("change", () => {
      this.saveLocal = chk.checked;
    });
    const dest = this.selectedFolder && this.selectedFolder !== "/" ? this.selectedFolder : (this.plugin.settings.bannerFolder || "_banners");
    lbl.createSpan({ text: `Save to ${dest}` });
  }

  async renderFolderTab(body) {
    const folders = this.plugin.getImageFolders();
    if (!folders.includes(this.selectedFolder) && folders.length) {
      this.selectedFolder = folders[0];
    }

    const controls = body.createDiv({ cls: "ab-controls" });
    const sel = controls.createEl("select", { cls: "dropdown ab-select" });
    folders.forEach((f) => {
      const opt = sel.createEl("option", { value: f, text: f === "/" ? "/ (vault root)" : f });
      if (f === this.selectedFolder) opt.selected = true;
    });
    sel.addEventListener("change", () => {
      this.selectedFolder = sel.value;
      loadGrid();
    });

    const rndBtn = controls.createEl("button", { cls: "mod-cta", text: "Random", attr: { type: "button" } });
    rndBtn.addEventListener("click", async () => {
      await this.plugin.applyRandomFromFolder(this.noteFile, this.selectedFolder);
      this.close();
    });

    const grid = body.createDiv({ cls: "ab-grid" });
    const loadGrid = async () => {
      grid.empty();
      const status = grid.createDiv({ cls: "ab-status", text: "Loading…" });
      const items = await this.plugin.loadSourceItems("folder", { folder: this.selectedFolder }).catch(() => []);
      status.remove();
      if (!items.length) {
        grid.createDiv({
          cls: "ab-status",
          text: `No images in "${this.selectedFolder}".`,
        });
        return;
      }
      this.renderGridCards(grid, items);
    };
    loadGrid();
  }

  renderSourcesTab(body) {
    const pills = body.createDiv({ cls: "ab-source-pills" });
    SOURCES.filter((s) => s.id !== "folder").forEach((s) => {
      const b = pills.createEl("button", {
        cls: "ab-pill" + (this.selectedSource === s.id ? " is-active" : ""),
        text: s.label,
        attr: { type: "button" },
      });
      b.addEventListener("click", () => {
        this.selectedSource = s.id;
        this.render();
      });
    });

    const controls = body.createDiv({ cls: "ab-controls" });
    if (this.selectedSource === "tagged") {
      const tagIn = controls.createEl("input", {
        cls: "ab-input",
        attr: { type: "text", placeholder: "Tag(s), e.g. banner, art", spellcheck: "false" },
      });
      tagIn.value = this.sourceTag;
      tagIn.addEventListener("input", () => {
        this.sourceTag = tagIn.value;
      });
    }
    const fetchBtn = controls.createEl("button", { text: "Shuffle", attr: { type: "button" } });
    const rndBtn = controls.createEl("button", { cls: "mod-cta", text: "Set random", attr: { type: "button" } });
    this.renderSaveToggle(controls);

    const grid = body.createDiv({ cls: "ab-grid" });
    let loadedItems = [];

    const runLoad = async () => {
      grid.empty();
      grid.createDiv({ cls: "ab-status", text: "Loading…" });
      try {
        loadedItems = await this.plugin.loadSourceItems(this.selectedSource, { tag: this.sourceTag });
        grid.empty();
        this.renderGridCards(grid, loadedItems);
      } catch (e) {
        grid.empty();
        grid.createDiv({ cls: "ab-status is-err", text: e.message || String(e) });
      }
    };

    fetchBtn.addEventListener("click", runLoad);
    rndBtn.addEventListener("click", async () => {
      if (!loadedItems.length) await runLoad();
      if (!loadedItems.length) return;
      const pick = loadedItems[Math.floor(Math.random() * loadedItems.length)];
      await this.plugin.applyBannerItem(this.noteFile, pick, { saveLocal: this.saveLocal, folder: this.selectedFolder !== "/" ? this.selectedFolder : this.plugin.settings.bannerFolder });
      new Notice(`Banner set: ${pick.title}`);
      this.close();
    });

    runLoad();
  }

  renderIconTab(body) {
    const fm = this.app.metadataCache.getFileCache(this.noteFile)?.frontmatter || {};
    const parsedIcon = parseBannerIcon(fm);
    const curIcon = parsedIcon.icon;

    const controls = body.createDiv({ cls: "ab-controls" });
    const inp = controls.createEl("input", {
      cls: "ab-input",
      attr: {
        type: "text",
        placeholder: "Search category or paste any emoji (⌃⌘Space)…",
        spellcheck: "false",
      },
    });
    const setBtn = controls.createEl("button", { cls: "mod-cta", text: "Set", attr: { type: "button" } });
    const applyCustom = async () => {
      const v = inp.value.trim();
      if (!v) return;
      await this.plugin.setNoteIcon(this.noteFile, v);
      this.close();
    };
    setBtn.addEventListener("click", applyCustom);
    inp.addEventListener("keydown", (e) => {
      if (e.key === "Enter") applyCustom();
    });

    if (curIcon) {
      const rmBtn = controls.createEl("button", { cls: "mod-warning", text: "Remove", attr: { type: "button" } });
      rmBtn.addEventListener("click", async () => {
        await this.plugin.removeNoteIcon(this.noteFile);
        this.close();
      });

      const curSize = typeof parsedIcon.size === "number" ? parsedIcon.size : 68;
      const curY = typeof parsedIcon.y === "number" ? parsedIcon.y : (typeof this.plugin.settings.iconOffsetY === "number" ? this.plugin.settings.iconOffsetY : -14);
      const sliders = body.createDiv({ cls: "ab-sliders" });

      const sRow = sliders.createDiv({ cls: "ab-slider-row" });
      const sLbl = sRow.createSpan({ text: `Size ${curSize}px` });
      const sInp = sRow.createEl("input", { attr: { type: "range", min: "28", max: "120", step: "2", value: String(curSize) } });
      sInp.addEventListener("input", () => { sLbl.textContent = `Size ${sInp.value}px`; });
      sInp.addEventListener("change", () => this.plugin.setNoteIconStyle(this.noteFile, { size: Number(sInp.value) }));

      const yRow = sliders.createDiv({ cls: "ab-slider-row" });
      const yLbl = yRow.createSpan({ text: `Y offset ${curY}px` });
      const yInp = yRow.createEl("input", { attr: { type: "range", min: "-80", max: "60", step: "2", value: String(curY) } });
      yInp.addEventListener("input", () => { yLbl.textContent = `Y offset ${yInp.value}px`; });
      yInp.addEventListener("change", () => this.plugin.setNoteIconStyle(this.noteFile, { y: Number(yInp.value) }));
    }

    let activeCat = "all";
    const catBar = body.createDiv({ cls: "ab-emoji-cats" });
    const catBtns = [];
    const mkCat = (id, label, title) => {
      const b = catBar.createEl("button", {
        cls: "ab-emoji-cat" + (id === activeCat ? " is-active" : ""),
        text: label,
        attr: { type: "button", title },
      });
      b.dataset.cat = id;
      b.addEventListener("click", () => {
        activeCat = id;
        catBtns.forEach((x) => x.classList.toggle("is-active", x.dataset.cat === id));
        renderGrid(inp.value);
      });
      catBtns.push(b);
    };
    mkCat("all", "All", "All emojis");
    AB_EMOJI_CATS.forEach((cat) => mkCat(cat.id, cat.icon, cat.label));

    const scroll = body.createDiv({ cls: "ab-icon-scroll" });
    const renderGrid = (rawQ) => {
      const q = (rawQ || "").trim().toLowerCase();
      scroll.empty();
      const cats = AB_EMOJI_CATS.filter((cat) => {
        if (activeCat !== "all" && cat.id !== activeCat) return false;
        if (!q || !/^[a-z0-9\s]+$/.test(q)) return true;
        return cat.label.toLowerCase().includes(q) || cat.keys.includes(q);
      });
      if (!cats.length) {
        scroll.createDiv({ cls: "ab-status", text: "No matching category — press Set to use pasted emoji." });
        return;
      }
      cats.forEach((cat) => {
        if (activeCat === "all") {
          scroll.createDiv({ cls: "ab-emoji-cat-hdr", text: cat.label });
        }
        const grid = scroll.createDiv({ cls: "ab-icon-grid" });
        [...new Set(cat.emojis)].forEach((em) => {
          const btn = grid.createEl("button", {
            cls: "ab-icon-btn" + (curIcon === em ? " is-active" : ""),
            text: em,
            attr: { type: "button", title: em },
          });
          btn.addEventListener("click", async () => {
            await this.plugin.setNoteIcon(this.noteFile, em);
            this.close();
          });
        });
      });
    };

    inp.addEventListener("input", () => renderGrid(inp.value));
    renderGrid("");
    setTimeout(() => inp.focus(), 10);
  }

  renderUrlTab(body) {
    const info = this.plugin.getCurrentBannerInfo(this.noteFile);
    const fm = this.app.metadataCache.getFileCache(this.noteFile)?.frontmatter || {};
    const curSrc = this.plugin.resolveBannerSrc(info, this.noteFile);

    const urlRow = body.createDiv({ cls: "ab-controls" });
    const inp = urlRow.createEl("input", {
      cls: "ab-input",
      attr: { type: "text", placeholder: "Paste image URL or [[image.png]]", spellcheck: "false" },
    });
    if (info?.raw) inp.value = info.raw;
    const setBtn = urlRow.createEl("button", { cls: "mod-cta", text: "Set", attr: { type: "button" } });
    this.renderSaveToggle(urlRow);
    const apply = async () => {
      const v = inp.value.trim();
      if (!v) return;
      const isUrl = /^https?:\/\//i.test(v);
      await this.plugin.applyBannerItem(
        this.noteFile,
        isUrl ? { kind: "url", url: v, title: this.noteFile.basename } : { kind: "raw", raw: v },
        { saveLocal: isUrl && this.saveLocal, folder: this.selectedFolder !== "/" ? this.selectedFolder : this.plugin.settings.bannerFolder }
      );
      this.close();
    };
    setBtn.addEventListener("click", apply);
    inp.addEventListener("keydown", (e) => {
      if (e.key === "Enter") apply();
    });

    if (curSrc) {
      const prev = body.createDiv({ cls: "ab-current-prev" });
      const im = prev.createEl("img");
      im.src = curSrc;
      const st = parseBannerStyle(fm);
      const curPos = typeof st.y === "number" ? st.y : this.plugin.settings.defaultPositionY;
      const isMobile = document.body.classList.contains("is-mobile");
      const defaultH = isMobile ? this.plugin.settings.mobileBannerHeight : this.plugin.settings.bannerHeight;
      const curH = typeof st.h === "number" ? st.h : defaultH;
      const curFull = typeof st.full === "boolean" ? st.full : this.plugin.settings.fullWidth;
      const curFade = typeof st.fade === "boolean" ? st.fade : this.plugin.settings.fadeBottom;
      im.style.objectPosition = `center ${curPos}%`;

      const sliders = body.createDiv({ cls: "ab-sliders" });
      const hRow = sliders.createDiv({ cls: "ab-slider-row" });
      const hLbl = hRow.createSpan({ text: `Height ${curH}px` });
      const hSlider = hRow.createEl("input", {
        attr: { type: "range", min: "60", max: "520", step: "10", value: String(curH) },
      });
      hSlider.addEventListener("input", () => {
        hLbl.textContent = `Height ${hSlider.value}px`;
      });
      hSlider.addEventListener("change", () => this.plugin.setBannerHeight(this.noteFile, Number(hSlider.value)));

      const posRow = sliders.createDiv({ cls: "ab-slider-row" });
      const pLbl = posRow.createSpan({ text: `Position ${curPos}%` });
      const slider = posRow.createEl("input", {
        attr: { type: "range", min: "0", max: "100", value: String(curPos) },
      });
      slider.addEventListener("input", () => {
        im.style.objectPosition = `center ${slider.value}%`;
        pLbl.textContent = `Position ${slider.value}%`;
      });
      slider.addEventListener("change", () => this.plugin.setBannerPositionY(this.noteFile, Number(slider.value)));

      const actRow = body.createDiv({ cls: "ab-controls ab-style-acts" });
      actRow.createEl("button", { text: curFull ? "Note width" : "Full width", attr: { type: "button" } }).addEventListener("click", async () => {
        await this.plugin.toggleBannerFullWidth(this.noteFile);
        this.render();
      });
      actRow.createEl("button", { text: curFade ? "No fade" : "Fade", attr: { type: "button" } }).addEventListener("click", async () => {
        await this.plugin.toggleBannerFade(this.noteFile);
        this.render();
      });
      actRow.createEl("button", { text: "B&W", attr: { type: "button" } }).addEventListener("click", async () => {
        await this.plugin.toggleBannerBw(this.noteFile);
        this.render();
      });
      actRow.createEl("button", { cls: "mod-warning", text: "Remove", attr: { type: "button" } }).addEventListener("click", async () => {
        await this.plugin.removeBanner(this.noteFile);
        this.close();
      });
    }
  }

  renderGridCards(grid, items) {
    items.forEach((it) => {
      const card = grid.createDiv({ cls: "ab-card" });
      const img = card.createEl("img", { attr: { loading: "lazy", alt: it.title || "", referrerpolicy: "no-referrer" } });
      const tryList = deriveFallbacks(it.url, this.plugin.fallbacks);
      if (it.fallback && !tryList.includes(it.fallback) && it.fallback !== it.url) tryList.unshift(it.fallback);
      let fbIdx = 0;
      img.addEventListener("error", () => {
        if (fbIdx < tryList.length) img.src = tryList[fbIdx++];
      });
      img.src = it.url;
      card.createDiv({ cls: "ab-card-title", text: it.title || "" });
      card.addEventListener("click", async () => {
        await this.plugin.applyBannerItem(this.noteFile, it, { saveLocal: this.saveLocal, folder: this.selectedFolder !== "/" ? this.selectedFolder : this.plugin.settings.bannerFolder });
        new Notice(`Banner set: ${it.title}`);
        this.close();
      });
    });
  }
}

class AutoBannerSettingTab extends PluginSettingTab {
  constructor(app, plugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display() {
    const { containerEl: c } = this;
    c.empty();
    const s = this.plugin.settings;

    new Setting(c)
      .setName("Default banner folder")
      .setDesc("Vault folder used for random folder banners and optional local downloads.")
      .addText((t) =>
        t.setPlaceholder("_banners").setValue(s.bannerFolder).onChange(async (v) => {
          s.bannerFolder = v.trim();
          await this.plugin.saveSettings();
        })
      );

    new Setting(c)
      .setName("Tag(s) for “Notes with a tag”")
      .setDesc("Comma-separated tags whose embedded images can be used as banners.")
      .addText((t) =>
        t.setPlaceholder("banner").setValue(s.tagQuery).onChange(async (v) => {
          s.tagQuery = v.trim();
          await this.plugin.saveSettings();
        })
      );

    new Setting(c)
      .setName("Frontmatter key")
      .setDesc("Property name stored on notes (matches existing `banner:` properties).")
      .addText((t) =>
        t.setPlaceholder("banner").setValue(s.frontmatterKey).onChange(async (v) => {
          s.frontmatterKey = v.trim() || "banner";
          await this.plugin.saveSettings();
        })
      );

    new Setting(c)
      .setName("Icon vertical offset (px)")
      .setDesc("Fine-tune how high or low note icons sit on the banner edge (negative moves up).")
      .addSlider((sl) =>
        sl
          .setLimits(-60, 40, 2)
          .setValue(typeof s.iconOffsetY === "number" ? s.iconOffsetY : -14)
          .setDynamicTooltip()
          .onChange(async (v) => {
            s.iconOffsetY = v;
            await this.plugin.saveSettings();
            this.plugin.scheduleRefresh();
          })
      );

    new Setting(c).setName("API keys (optional)").setHeading();
    new Setting(c)
      .setName("Unsplash Access Key")
      .setDesc("Access Key from unsplash.com/developers (Client-ID).")
      .addText((t) => {
        t.inputEl.type = "password";
        t.setPlaceholder("Paste Unsplash Access Key").setValue(s.unsplashApiKey).onChange(async (v) => {
          s.unsplashApiKey = v.trim();
          await this.plugin.saveSettings();
        });
      });
    new Setting(c)
      .setName("Pexels API key")
      .setDesc("Free key from pexels.com/api.")
      .addText((t) => {
        t.inputEl.type = "password";
        t.setPlaceholder("Paste Pexels API key").setValue(s.pexelsApiKey).onChange(async (v) => {
          s.pexelsApiKey = v.trim();
          await this.plugin.saveSettings();
        });
      });

    new Setting(c).setName("Random sources").setHeading();
    SOURCES.forEach((src) => {
      new Setting(c).setName(src.label).addToggle((tg) =>
        tg.setValue(s.enabledSources.includes(src.id)).onChange(async (on) => {
          const set = new Set(s.enabledSources);
          if (on) set.add(src.id);
          else set.delete(src.id);
          s.enabledSources = [...set];
          await this.plugin.saveSettings();
        })
      );
    });

    new Setting(c).setName("Display").setHeading();
    new Setting(c)
      .setName("Banner height (desktop, px)")
      .addSlider((sl) =>
        sl.setLimits(60, 520, 10).setValue(s.bannerHeight).setDynamicTooltip().onChange(async (v) => {
          s.bannerHeight = v;
          await this.plugin.saveSettings();
        })
      );

    new Setting(c)
      .setName("Full-width banner by default")
      .setDesc("Stretch banners across the full pane width instead of matching the note column width. Can be toggled per note.")
      .addToggle((tg) =>
        tg.setValue(s.fullWidth).onChange(async (v) => {
          s.fullWidth = v;
          await this.plugin.saveSettings();
        })
      );

    new Setting(c)
      .setName("Banner height (mobile, px)")
      .addSlider((sl) =>
        sl.setLimits(60, 260, 10).setValue(s.mobileBannerHeight).setDynamicTooltip().onChange(async (v) => {
          s.mobileBannerHeight = v;
          await this.plugin.saveSettings();
        })
      );

    new Setting(c)
      .setName("Fade bottom edge")
      .addToggle((tg) =>
        tg.setValue(s.fadeBottom).onChange(async (v) => {
          s.fadeBottom = v;
          await this.plugin.saveSettings();
        })
      );

    new Setting(c)
      .setName("Download remote images to banner folder")
      .setDesc("When enabled, choosing a web banner saves a local copy into your default banner folder.")
      .addToggle((tg) =>
        tg.setValue(s.saveRemoteLocally).onChange(async (v) => {
          s.saveRemoteLocally = v;
          await this.plugin.saveSettings();
        })
      );

    new Setting(c)
      .setName("Default grayscale (B&W)")
      .addToggle((tg) =>
        tg.setValue(s.defaultGrayscale).onChange(async (v) => {
          s.defaultGrayscale = v;
          await this.plugin.saveSettings();
        })
      );

    new Setting(c)
      .setName("Skip dashboard notes")
      .setDesc("Do not render AutoBanner on notes with the `dashboard-layout` cssclass.")
      .addToggle((tg) =>
        tg.setValue(s.skipDashboardNotes).onChange(async (v) => {
          s.skipDashboardNotes = v;
          await this.plugin.saveSettings();
        })
      );
  }
}

module.exports = AutoBannerPlugin;
