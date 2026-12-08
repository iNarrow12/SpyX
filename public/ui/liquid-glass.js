/* Liquid glass refraction for glass elements (see .liquid-glass in styles.css).
   Falls back to plain blur glass where SVG backdrop filters are unsupported. */
(() => {
  "use strict";

  const clamp = (n, a, b) => Math.max(a, Math.min(b, n));

  // Displacement + reflection maps for a rounded-rect pane. Ported from the
  // supplied component (Snell-style bend at the bevel, fresnel rim light).
  function displacement(width, height, radius, bevel, refraction, edgeHighlight) {
    const factor = Math.min(1, 280 / Math.max(width, height));
    const w = Math.max(2, Math.round(width * factor));
    const h = Math.max(2, Math.round(height * factor));
    const map = document.createElement("canvas");
    map.width = w;
    map.height = h;
    const ctx = map.getContext("2d");
    const reflection = document.createElement("canvas");
    reflection.width = w;
    reflection.height = h;
    const reflectionCtx = reflection.getContext("2d");
    const highlights = reflectionCtx.createImageData(w, h);
    const pixels = ctx.createImageData(w, h);
    const r = clamp(radius, 1, Math.min(width, height) / 2);
    const rim = Math.max(1.5, Math.min(width, height) * bevel);
    const extent = Math.max(
      1,
      (rim * 2.4 + Math.max(width, height) * 0.025) * refraction
    );
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const px = ((x + 0.5) / w) * width - width / 2;
        const py = ((y + 0.5) / h) * height - height / 2;
        const qx = Math.abs(px) - width / 2 + r;
        const qy = Math.abs(py) - height / 2 + r;
        const ax = Math.max(qx, 0);
        const ay = Math.max(qy, 0);
        const length = Math.hypot(ax, ay);
        const inside = -(length + Math.min(Math.max(qx, qy), 0) - r);
        const nx = Math.sign(px) * (length ? ax / length : Number(qx > qy));
        const ny = Math.sign(py) * (length ? ay / length : Number(qy >= qx));
        const curve = clamp(1 - inside / rim, 0, 1);
        const incident = Math.asin(clamp(curve, 0, 0.997));
        const bend =
          Math.tan(incident - Math.asin(Math.sin(incident) / 1.48)) *
          rim *
          refraction;
        const i = y * w + x;
        const dx = -nx * bend - px * 0.04 * refraction;
        const dy = -ny * bend - py * 0.04 * refraction;
        const nz = Math.sqrt(Math.max(0, 1 - curve * curve));
        const fresnel = 0.045 + 0.955 * (1 - nz) ** 5;
        highlights.data.set(
          [244, 249, 255, 255 * curve * 0.65 * fresnel * edgeHighlight],
          4 * i
        );
        pixels.data[4 * i] = clamp(128 + (127 * dx) / extent, 0, 255);
        pixels.data[4 * i + 1] = clamp(128 + (127 * dy) / extent, 0, 255);
        pixels.data[4 * i + 2] = 128;
        pixels.data[4 * i + 3] = 255;
      }
    }
    ctx.putImageData(pixels, 0, 0);
    reflectionCtx.putImageData(highlights, 0, 0);
    return {
      reflection: reflection.toDataURL(),
      map: map.toDataURL(),
      scale: 2 * extent,
    };
  }

  // Does this browser accept an SVG url() in backdrop-filter?
  const probe = document.createElement("div");
  probe.style.backdropFilter = 'url("#liquid-probe") blur(2px)';
  const supportsUrlBackdrop = probe.style.backdropFilter.includes("url(");

  const SVG_NS = "http://www.w3.org/2000/svg";
  let uidCounter = 0;

  function frostFor(el) {
    if (
      el.classList.contains("room-grid") ||
      el.classList.contains("stage") ||
      el.classList.contains("panel") ||
      el.classList.contains("auth-card") ||
      el.classList.contains("sheet-panel")
    ) {
      return 8;
    }
    if (el.classList.contains("room-pill")) return 6;
    return 4;
  }

  function radiusOf(el, box) {
    const value = getComputedStyle(el).borderTopLeftRadius || "0px";
    if (value.includes("%")) {
      return (Math.min(box.width, box.height) * parseFloat(value)) / 100;
    }
    return parseFloat(value) || 0;
  }

  function enhance(el) {
    el.classList.add("liquid-glass");

    // Specular reflection rim layer (sits behind content, above the fill).
    const reflectionLayer = document.createElement("span");
    reflectionLayer.className = "liquid-reflection";
    reflectionLayer.setAttribute("aria-hidden", "true");
    reflectionLayer.style.boxShadow =
      "inset 0 0 0 1px rgba(255,255,255,0.65), inset 0 0 3px rgba(255,255,255,0.29)";
    el.insertBefore(reflectionLayer, el.firstChild);

    // SVG displacement filter (only where backdrop url() is supported).
    let filter = null;
    let feImage = null;
    let feDisplacement = null;
    if (supportsUrlBackdrop) {
      const id = `liquid-glass-${++uidCounter}`;
      const svg = document.createElementNS(SVG_NS, "svg");
      svg.setAttribute("aria-hidden", "true");
      svg.setAttribute("width", "0");
      svg.setAttribute("height", "0");
      svg.style.cssText = "position:absolute;pointer-events:none";
      const defs = document.createElementNS(SVG_NS, "defs");
      filter = document.createElementNS(SVG_NS, "filter");
      filter.setAttribute("id", id);
      filter.setAttribute("x", "0%");
      filter.setAttribute("y", "0%");
      filter.setAttribute("width", "100%");
      filter.setAttribute("height", "100%");
      filter.setAttribute("color-interpolation-filters", "sRGB");
      feImage = document.createElementNS(SVG_NS, "feImage");
      feImage.setAttribute("x", "0%");
      feImage.setAttribute("y", "0%");
      feImage.setAttribute("width", "100%");
      feImage.setAttribute("height", "100%");
      feImage.setAttribute("preserveAspectRatio", "none");
      feImage.setAttribute("result", "surface");
      feDisplacement = document.createElementNS(SVG_NS, "feDisplacementMap");
      feDisplacement.setAttribute("in", "SourceGraphic");
      feDisplacement.setAttribute("in2", "surface");
      feDisplacement.setAttribute("xChannelSelector", "R");
      feDisplacement.setAttribute("yChannelSelector", "G");
      filter.append(feImage, feDisplacement);
      defs.appendChild(filter);
      svg.appendChild(defs);
      el.insertBefore(svg, el.firstChild);
      el.style.backdropFilter = `url("#${id}") saturate(1.15) blur(${frostFor(el)}px)`;
    }

    let scheduled = false;
    let lastKey = "";
    function measure() {
      scheduled = false;
      const box = el.getBoundingClientRect();
      if (box.width < 8 || box.height < 8) return;
      const radius = radiusOf(el, box);
      const key = [
        Math.round(box.width / 4),
        Math.round(box.height / 4),
        Math.round(radius),
      ].join("x");
      if (key === lastKey) return;
      lastKey = key;
      const optics = displacement(box.width, box.height, radius, 0.16, 1.15, 1);
      reflectionLayer.style.backgroundImage = `url("${optics.reflection}")`;
      if (feImage) feImage.setAttribute("href", optics.map);
      if (feDisplacement) feDisplacement.setAttribute("scale", String(optics.scale));
    }
    function queue() {
      if (!scheduled) {
        scheduled = true;
        requestAnimationFrame(measure);
      }
    }
    new ResizeObserver(queue).observe(el);
    queue();
  }

  function init() {
    const targets = document.querySelectorAll(
      [
        ".room-grid",
        ".stage",
        ".panel",
        ".room-pill",
        ".pill-lavender",
        ".icon-button",
        ".chip",
        ".round-button",
        ".tab-button",
        ".join-card",
        ".auth-card",
        ".sheet-panel",
      ].join(", ")
    );
    targets.forEach(enhance);
    initBumpToggle();
  }

  // Bump-corners toggle in Settings (default on, stored in localStorage).
  function initBumpToggle() {
    const toggle = document.getElementById("liquid-bump-toggle");
    if (!toggle) return;
    const root = document.documentElement;
    let enabled = true;
    try {
      enabled = localStorage.getItem("liquid-bump-enabled") !== "0";
    } catch {}
    toggle.checked = enabled;
    root.classList.toggle("bump-on", enabled);
    toggle.addEventListener("change", () => {
      enabled = toggle.checked;
      root.classList.toggle("bump-on", enabled);
      try {
        localStorage.setItem("liquid-bump-enabled", enabled ? "1" : "0");
      } catch {}
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
