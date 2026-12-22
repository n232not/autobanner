const {
  Plugin,
  PluginSettingTab,
  Setting,
  Modal,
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
  { id: "wiki", label: "Wikimedia featured" },
  { id: "nasa", label: "NASA" },
];

const DEFAULT_SETTINGS = {
  bannerFolder: "_banners",
  tagQuery: "banner",
  enabledSources: ["folder", "tagged", "aic", "met", "wiki", "nasa"],
  saveRemoteLocally: false,
  frontmatterKey: "banner",
  bannerHeight: 200,
  mobileBannerHeight: 140,
  fadeBottom: true,
  defaultGrayscale: false,
  skipDashboardNotes: true,
  defaultPositionY: 50,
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

    this.registerEvent(
      this.app.workspace.on("file-menu", (menu, file) => {
        if (!(file instanceof TFile) || file.extension !== "md") return;
        menu.addItem((item) => {
          item
            .setTitle("AutoBanner: Set banner…")
            .setIcon("image")
            .onClick(() => new BannerPickerModal(this.app, this, file).open());
        });
      })
    );

    this.registerEvent(this.app.workspace.on("active-leaf-change", () => this.scheduleRefresh()));
    this.registerEvent(this.app.workspace.on("layout-change", () => this.scheduleRefresh()));
    this.registerEvent(this.app.metadataCache.on("changed", (f) => this.scheduleRefresh(f)));
    this.registerEvent(this.app.vault.on("rename", () => this.scheduleRefresh()));
    this.app.workspace.onLayoutReady(() => this.refreshAllLeaves());
  }

  onunload() {
    clearTimeout(this.refreshTimer);
    document.querySelectorAll(".autobanner-wrap").forEach((el) => el.remove());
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

  async loadCommons(category, landscapeOnly) {
    let best = [];
    for (let attempt = 0; attempt < 4 && best.length < 8; attempt++) {
      const hex =
        Math.floor(Math.random() * 11).toString(16) +
        Array.from({ length: 39 }, () => Math.floor(Math.random() * 16).toString(16)).join("");
      const url =
        "https://commons.wikimedia.org/w/api.php?action=query&format=json&generator=categorymembers" +
        `&gcmtitle=${encodeURIComponent(category)}&gcmtype=file&gcmlimit=50&gcmsort=sortkey&gcmstarthexsortkey=${hex}` +
        "&prop=imageinfo&iiprop=url%7Csize&iiurlwidth=1920";
      const json = await this.wikiJson(url);
      let infos = Object.values(json?.query?.pages ?? {})
        .map((p) => ({ title: p.title?.replace(/^File:/, "") || "Wikimedia", info: p.imageinfo?.[0] }))
        .filter((x) => x.info && (x.info.thumburl || x.info.url));
      if (landscapeOnly) infos = infos.filter((x) => x.info.width / x.info.height >= 1.3);
      if (infos.length > best.length) best = infos;
    }
    return shuffle(best)
      .slice(0, 18)
      .map((x) => {
        const hi = x.info.thumburl || x.info.url;
        if (x.info.url && x.info.url !== hi) this.fallbacks.set(hi, x.info.url);
        return { kind: "url", url: hi, fallback: x.info.url || hi, title: x.title, source: "wiki" };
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
      const ids = shuffle((await requestUrl({ url: base + `&offset=${offset}&limit=30` })).json?.objectIDs ?? []).slice(0, 14);
      const objs = await Promise.allSettled(
        ids.map((id) => requestUrl({ url: `https://collectionapi.metmuseum.org/public/collection/v1/objects/${id}` }))
      );
      const out = objs
        .filter((o) => o.status === "fulfilled" && o.value.json?.isPublicDomain && o.value.json?.primaryImage)
        .map((o) => {
          const orig = o.value.json.primaryImage;
          const hi = orig.replace("/original/", "/web-large/");
          const fb = o.value.json.primaryImageSmall || orig;
          this.fallbacks.set(hi, fb);
          return { kind: "url", url: hi, fallback: fb, title: o.value.json.title || "The Met", source: "met" };
        });
      if (!out.length) throw new Error("The Met returned no public-domain images");
      return out;
    }

    if (sourceId === "wiki") {
      return this.loadCommons("Category:Featured_pictures_on_Wikimedia_Commons", true);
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
      if (opts.positionY !== undefined) fm["banner-y"] = Math.max(0, Math.min(100, Math.round(opts.positionY)));
    });
    this.scheduleRefresh();
  }

  async removeBanner(noteFile) {
    const key = this.settings.frontmatterKey || "banner";
    await this.app.fileManager.processFrontMatter(noteFile, (fm) => {
      delete fm[key];
      delete fm["banner-y"];
      delete fm["banner-bw"];
    });
    this.scheduleRefresh();
  }

  async toggleBannerBw(noteFile) {
    await this.app.fileManager.processFrontMatter(noteFile, (fm) => {
      const cur = typeof fm["banner-bw"] === "boolean" ? fm["banner-bw"] : this.settings.defaultGrayscale;
      fm["banner-bw"] = !cur;
    });
    this.scheduleRefresh();
  }

  async setBannerPositionY(noteFile, pct) {
    const clamped = Math.max(0, Math.min(100, Math.round(pct)));
    await this.app.fileManager.processFrontMatter(noteFile, (fm) => {
      fm["banner-y"] = clamped;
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
      : this.settings.enabledSources.filter((id) => SOURCES.some((s) => s.id === id));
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

  renderLeaf(leaf) {
    const view = leaf?.view;
    const file = view?.file;
    const contentEl = view?.contentEl;
    if (!contentEl) return;

    const previewSizer = contentEl.querySelector(".markdown-preview-view .markdown-preview-sizer");
    const editSizer = contentEl.querySelector(".markdown-source-view.mod-cm6 .cm-sizer");
    const targets = [
      previewSizer && { host: previewSizer, mode: "preview" },
      editSizer && { host: editSizer, mode: "edit" },
    ].filter(Boolean);

    if (!(file instanceof TFile) || file.extension !== "md") {
      targets.forEach(({ host }) => host.querySelector(":scope > .autobanner-wrap")?.remove());
      return;
    }

    const fm = this.app.metadataCache.getFileCache(file)?.frontmatter;
    const cssclasses = [].concat(fm?.cssclasses ?? fm?.cssclass ?? []).map(String);
    if (this.settings.skipDashboardNotes && cssclasses.includes("dashboard-layout")) {
      targets.forEach(({ host }) => host.querySelector(":scope > .autobanner-wrap")?.remove());
      return;
    }

    const info = parseBannerValue(fm?.[this.settings.frontmatterKey || "banner"]);
    const src = this.resolveBannerSrc(info, file);
    if (!src) {
      targets.forEach(({ host }) => host.querySelector(":scope > .autobanner-wrap")?.remove());
      return;
    }

    const posY = typeof fm?.["banner-y"] === "number" ? fm["banner-y"] : this.settings.defaultPositionY;
    const bw = typeof fm?.["banner-bw"] === "boolean" ? fm["banner-bw"] : this.settings.defaultGrayscale;
    const isMobile = document.body.classList.contains("is-mobile");
    const height = isMobile ? this.settings.mobileBannerHeight : this.settings.bannerHeight;
    const sig = `${file.path}|${info.raw}|${src}|${posY}|${bw}|${height}|${this.settings.fadeBottom}`;

    for (const { host } of targets) {
      let wrap = host.querySelector(":scope > .autobanner-wrap");
      if (wrap && wrap.dataset.sig === sig) continue;
      if (wrap) wrap.remove();

      wrap = document.createElement("div");
      wrap.className = "autobanner-wrap" + (this.settings.fadeBottom ? " has-fade" : "") + (bw ? " is-bw" : "");
      wrap.dataset.sig = sig;
      wrap.style.setProperty("--ab-height", `${height}px`);
      wrap.style.setProperty("--ab-pos-y", `${posY}%`);

      const img = document.createElement("img");
      img.className = "autobanner-img";
      img.src = src;
      img.alt = "";
      img.draggable = false;
      img.addEventListener("error", () => {
        const fb = this.fallbacks.get(src);
        if (fb && img.src !== fb) img.src = fb;
      });
      wrap.appendChild(img);

      // Compact hover/tap controls
      const bar = document.createElement("div");
      bar.className = "autobanner-tools";
      const mkBtn = (label, onClick) => {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "autobanner-btn";
        b.textContent = label;
        b.addEventListener("click", (e) => {
          e.preventDefault();
          e.stopPropagation();
          onClick();
        });
        bar.appendChild(b);
        return b;
      };
      mkBtn("Change", () => new BannerPickerModal(this.app, this, file).open());
      mkBtn("Random", () => this.applyRandomFromSources(file));
      mkBtn(bw ? "Color" : "B&W", () => this.toggleBannerBw(file));
      const posBtn = mkBtn("Position", () => {
        const active = wrap.classList.toggle("is-repositioning");
        posBtn.textContent = active ? "Done" : "Position";
      });
      mkBtn("Remove", () => this.removeBanner(file));
      wrap.appendChild(bar);

      // Vertical drag-to-reposition while Position mode is active
      let dragStartY = 0;
      let startPosY = posY;
      let curPosY = posY;
      let dragging = false;
      wrap.addEventListener("pointerdown", (e) => {
        if (!wrap.classList.contains("is-repositioning") || e.target.closest(".autobanner-tools")) return;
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
        if (e.target.closest(".autobanner-tools") || wrap.classList.contains("is-repositioning")) return;
        wrap.classList.toggle("is-tools-open");
      });

      host.insertBefore(wrap, host.firstChild);
    }
  }
}

class BannerPickerModal extends Modal {
  constructor(app, plugin, noteFile) {
    super(app);
    this.plugin = plugin;
    this.noteFile = noteFile;
    this.tab = "folder";
    this.selectedFolder = plugin.settings.bannerFolder || "/";
    this.selectedSource = "aic";
    this.sourceTag = plugin.settings.tagQuery || "banner";
    this.saveLocal = plugin.settings.saveRemoteLocally;
  }

  onOpen() {
    this.modalEl.addClass("autobanner-modal");
    this.titleEl.setText(`Banner for "${this.noteFile.basename}"`);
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
      ["folder", "Vault folder"],
      ["sources", "Dashboard sources"],
      ["url", "URL / Current"],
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

    const saveRow = c.createDiv({ cls: "ab-save-row" });
    const chk = saveRow.createEl("input", { attr: { type: "checkbox", id: "ab-save-local" } });
    chk.checked = this.saveLocal;
    chk.addEventListener("change", () => {
      this.saveLocal = chk.checked;
    });
    saveRow.createEl("label", {
      text: `Download remote banners into "${this.plugin.settings.bannerFolder || "_banners"}"`,
      attr: { for: "ab-save-local" },
    });

    const body = c.createDiv({ cls: "ab-body" });
    if (this.tab === "folder") this.renderFolderTab(body);
    else if (this.tab === "sources") this.renderSourcesTab(body);
    else this.renderUrlTab(body);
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

    const rndBtn = controls.createEl("button", { cls: "mod-cta", text: "Pick random", attr: { type: "button" } });
    rndBtn.addEventListener("click", async () => {
      await this.plugin.applyRandomFromFolder(this.noteFile, this.selectedFolder);
      this.close();
    });

    const grid = body.createDiv({ cls: "ab-grid" });
    const loadGrid = async () => {
      grid.empty();
      const status = grid.createDiv({ cls: "ab-status", text: "Loading folder…" });
      const items = await this.plugin.loadSourceItems("folder", { folder: this.selectedFolder }).catch(() => []);
      status.remove();
      if (!items.length) {
        grid.createDiv({
          cls: "ab-status",
          text: `No images in "${this.selectedFolder}". Add images or pick another folder.`,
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
    const fetchBtn = controls.createEl("button", { text: "Shuffle / Load", attr: { type: "button" } });
    const rndBtn = controls.createEl("button", { cls: "mod-cta", text: "Set random", attr: { type: "button" } });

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
      await this.plugin.applyBannerItem(this.noteFile, pick, { saveLocal: this.saveLocal });
      new Notice(`Banner set: ${pick.title}`);
      this.close();
    });

    runLoad();
  }

  renderUrlTab(body) {
    const info = this.plugin.getCurrentBannerInfo(this.noteFile);
    const fm = this.app.metadataCache.getFileCache(this.noteFile)?.frontmatter || {};
    const curSrc = this.plugin.resolveBannerSrc(info, this.noteFile);

    if (curSrc) {
      const prev = body.createDiv({ cls: "ab-current-prev" });
      const im = prev.createEl("img");
      im.src = curSrc;
      const curPos = typeof fm["banner-y"] === "number" ? fm["banner-y"] : this.plugin.settings.defaultPositionY;
      im.style.objectPosition = `center ${curPos}%`;

      const posRow = body.createDiv({ cls: "ab-controls" });
      posRow.createSpan({ text: `Vertical position: ${curPos}%` });
      const slider = posRow.createEl("input", {
        attr: { type: "range", min: "0", max: "100", value: String(curPos) },
      });
      slider.addEventListener("input", () => {
        im.style.objectPosition = `center ${slider.value}%`;
        posRow.querySelector("span").textContent = `Vertical position: ${slider.value}%`;
      });
      slider.addEventListener("change", () => this.plugin.setBannerPositionY(this.noteFile, Number(slider.value)));

      const actRow = body.createDiv({ cls: "ab-controls" });
      actRow.createEl("button", { text: "Toggle B&W", attr: { type: "button" } }).addEventListener("click", async () => {
        await this.plugin.toggleBannerBw(this.noteFile);
        this.render();
      });
      actRow.createEl("button", { cls: "mod-warning", text: "Remove banner", attr: { type: "button" } }).addEventListener("click", async () => {
        await this.plugin.removeBanner(this.noteFile);
        this.close();
      });
    }

    const urlRow = body.createDiv({ cls: "ab-controls" });
    const inp = urlRow.createEl("input", {
      cls: "ab-input",
      attr: { type: "text", placeholder: "Paste image URL or [[note-image.png]]", spellcheck: "false" },
    });
    if (info?.raw) inp.value = info.raw;
    const setBtn = urlRow.createEl("button", { cls: "mod-cta", text: "Set", attr: { type: "button" } });
    const apply = async () => {
      const v = inp.value.trim();
      if (!v) return;
      const isUrl = /^https?:\/\//i.test(v);
      await this.plugin.applyBannerItem(
        this.noteFile,
        isUrl ? { kind: "url", url: v, title: this.noteFile.basename } : { kind: "raw", raw: v },
        { saveLocal: isUrl && this.saveLocal }
      );
      this.close();
    };
    setBtn.addEventListener("click", apply);
    inp.addEventListener("keydown", (e) => {
      if (e.key === "Enter") apply();
    });
  }

  renderGridCards(grid, items) {
    items.forEach((it) => {
      const card = grid.createDiv({ cls: "ab-card" });
      const img = card.createEl("img", { attr: { loading: "lazy", alt: it.title || "" } });
      img.src = it.url;
      img.addEventListener("error", () => {
        if (it.fallback && img.src !== it.fallback) img.src = it.fallback;
      });
      card.createDiv({ cls: "ab-card-title", text: it.title || "" });
      card.addEventListener("click", async () => {
        await this.plugin.applyBannerItem(this.noteFile, it, { saveLocal: this.saveLocal });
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
        sl.setLimits(80, 420, 10).setValue(s.bannerHeight).setDynamicTooltip().onChange(async (v) => {
          s.bannerHeight = v;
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
