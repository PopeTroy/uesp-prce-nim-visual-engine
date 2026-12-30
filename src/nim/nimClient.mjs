function cleanBaseUrl(url) {
  return String(url || "").replace(/\/+$/, "");
}

function joinEndpoint(baseUrl, route) {
  const base = cleanBaseUrl(baseUrl);
  const routePath = route.startsWith("/") ? route : `/${route}`;
  if (base.endsWith("/v1") && routePath.startsWith("/v1/")) {
    return `${base}${routePath.slice(3)}`;
  }
  return `${base}${routePath}`;
}

function stripDataUriPrefix(value) {
  return String(value || "").replace(/^data:[^;]+;base64,/, "");
}

function toDataUri(imageBuffer, mime = "image/png") {
  const b64 = Buffer.from(imageBuffer).toString("base64");
  return `data:${mime};base64,${b64}`;
}

function parseSize(size = "1024x1024") {
  const [w, h] = String(size).split("x").map((n) => Number.parseInt(n, 10));
  return {
    width: Number.isFinite(w) && w > 0 ? w : 1024,
    height: Number.isFinite(h) && h > 0 ? h : 1024,
  };
}

function escapeXml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function buildDiagnosticFallback(prompt = "UESP PRCE", reason = "fallback", stage = "base") {
  // Minimal valid 1x1 PNG header/stub kept for binary compatibility, paired with a readable SVG card
  const pngHex =
    "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000000020001e221bc330000000049454e44ae426082";
  const bytes = Buffer.from(pngHex, "hex");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="576">
    <rect width="100%" height="100%" fill="#0f111a"/>
    <text x="48" y="96" fill="#bc13fe" font-size="36" font-family="monospace">UESP PRCE FALLBACK FRAME (${escapeXml(stage)})</text>
    <text x="48" y="160" fill="#ffffff" font-size="24" font-family="monospace">${escapeXml(prompt.slice(0, 90))}</text>
    <text x="48" y="220" fill="#9aa4b2" font-size="18" font-family="monospace">Reason: ${escapeXml(reason.slice(0, 120))}</text>
  </svg>`;
  return { bytes, svg: Buffer.from(svg, "utf8") };
}

async function parseImageResponse(res) {
  const contentType = res.headers.get("content-type") || "";
  if (contentType.includes("application/json")) {
    const data = await res.json();

    const artifactB64 = data?.artifacts?.[0]?.base64;
    if (artifactB64) {
      return Buffer.from(stripDataUriPrefix(artifactB64), "base64");
    }

    const item = data?.data?.[0] || data;
    if (item?.b64_json) {
      return Buffer.from(stripDataUriPrefix(item.b64_json), "base64");
    }
    if (item?.image) {
      return Buffer.from(stripDataUriPrefix(item.image), "base64");
    }
    if (item?.url) {
      const imgRes = await fetch(item.url);
      if (!imgRes.ok) throw new Error(`Failed to download image URL: ${imgRes.status}`);
      return Buffer.from(await imgRes.arrayBuffer());
    }

    throw new Error(`Unexpected JSON image response keys: ${JSON.stringify(Object.keys(data || {}))}`);
  }

  return Buffer.from(await res.arrayBuffer());
}

export function createNimClient(nimCfg, options = {}) {
  const env = typeof process !== "undefined" ? process.env : {};
  const genaiBaseUrl = cleanBaseUrl(
    options.genaiBaseUrl || env.NIM_GENAI_BASE_URL || "https://ai.api.nvidia.com/v1/genai"
  );
  const inferBaseUrl = cleanBaseUrl(options.inferBaseUrl || env.NIM_INFER_BASE_URL || "");
  const videoBaseUrl = cleanBaseUrl(
    options.videoBaseUrl || env.NIM_VIDEO_URL || nimCfg.endpoints?.videoUrl || ""
  );

  // Default ON for key-only GitHub Actions runs; set NIM_STRICT_REMOTE=true to fail hard
  const strictRemote =
    options.strictRemote ??
    String(env.NIM_STRICT_REMOTE || "false").toLowerCase() === "true";

  const headers = {
    Authorization: `Bearer ${nimCfg.apiKey}`,
    Accept: "application/json",
  };

  async function tryGenAi(model, payload) {
    const url = `${genaiBaseUrl}/${String(model).replace(/^\/+/, "")}`;
    const res = await fetch(url, {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`genai ${res.status} @ ${url}: ${errText}`);
    }
    return parseImageResponse(res);
  }

  async function tryInfer(payload) {
    if (!inferBaseUrl) {
      throw new Error("NIM_INFER_BASE_URL not configured");
    }
    const url = joinEndpoint(inferBaseUrl, "/v1/infer");
    const res = await fetch(url, {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`infer ${res.status} @ ${url}: ${errText}`);
    }
    return parseImageResponse(res);
  }

  return {
    mode: "key-only-fallback",

    async generateBase(prompt, model = "black-forest-labs/flux.1-dev", size = "1024x1024") {
      const { width, height } = parseSize(size);
      const isKlein4B = String(model).toLowerCase().includes("flux.2-klein-4b");
      const steps = Number.parseInt(env.NIM_STEPS || (isKlein4B ? "4" : "30"), 10);
      const seed = Number.parseInt(env.NIM_SEED || "0", 10);
      const cfgScale = Number.parseFloat(env.NIM_CFG_SCALE || "5");

      const genaiPayload = isKlein4B
        ? { prompt, width, height, steps }
        : { prompt, mode: "base", cfg_scale: cfgScale, width, height, seed, steps };

      const inferPayload = isKlein4B
        ? { prompt, seed, steps }
        : { prompt, mode: "base", seed, steps };

      const errors = [];

      try {
        const bytes = await tryGenAi(model, genaiPayload);
        return { bytes, svg: null, source: "genai", error: null };
      } catch (e) {
        errors.push(e.message);
      }

      if (inferBaseUrl) {
        try {
          const bytes = await tryInfer(inferPayload);
          return { bytes, svg: null, source: "infer", error: null };
        } catch (e) {
          errors.push(e.message);
        }
      }

      const combinedError = errors.join(" | ") || "No remote NIM endpoint available";
      if (strictRemote) {
        throw new Error(`NIM generateBase failed: ${combinedError}`);
      }

      const fallback = buildDiagnosticFallback(prompt, combinedError, "base");
      return {
        bytes: fallback.bytes,
        svg: fallback.svg,
        source: "fallback",
        error: combinedError,
      };
    },

    async editDiagnosticState(imageBuffer, prompt, model = "black-forest-labs/flux.1-kontext-dev") {
      const steps = Number.parseInt(env.NIM_EDIT_STEPS || "30", 10);
      const seed = Number.parseInt(env.NIM_SEED || "0", 10);
      const dataUri = toDataUri(imageBuffer, "image/png");
      const errors = [];

      try {
        const bytes = await tryGenAi(model, { prompt, image: [dataUri], steps, seed });
        return { bytes, svg: null, source: "genai", error: null };
      } catch (e) {
        errors.push(e.message);
      }

      if (inferBaseUrl) {
        try {
          const bytes = await tryInfer({ prompt, image: dataUri, seed, steps });
          return { bytes, svg: null, source: "infer", error: null };
        } catch (e) {
          errors.push(e.message);
        }
      }

      const combinedError = errors.join(" | ") || "No remote NIM endpoint available";
      if (strictRemote) {
        throw new Error(`NIM editDiagnosticState failed: ${combinedError}`);
      }

      const fallback = buildDiagnosticFallback(prompt, combinedError, "edit");
      return {
        bytes: fallback.bytes,
        svg: fallback.svg,
        source: "fallback",
        error: combinedError,
      };
    },

    async animateTransition(prompt, model = "wan-ai/wan2.2") {
      if (!videoBaseUrl || videoBaseUrl.includes("integrate.api.nvidia.com")) {
        return {
          bytes: null,
          meta: { source: "skipped", fallback: true, reason: "No dedicated video NIM endpoint" },
        };
      }
      const url = joinEndpoint(videoBaseUrl, "/v1/videos");
      try {
        const res = await fetch(url, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${nimCfg.apiKey}`,
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          body: JSON.stringify({ model, prompt }),
        });
        if (!res.ok) {
          throw new Error(`video ${res.status} @ ${url}`);
        }
        const contentType = res.headers.get("content-type") || "";
        if (contentType.includes("application/json")) {
          const json = await res.json();
          if (json?.url) {
            const clipRes = await fetch(json.url);
            if (clipRes.ok) {
              return {
                bytes: Buffer.from(await clipRes.arrayBuffer()),
                meta: { ...json, source: "remote" },
              };
            }
          }
          return { bytes: null, meta: { ...json, source: "remote" } };
        }
        return {
          bytes: Buffer.from(await res.arrayBuffer()),
          meta: { contentType, source: "remote" },
        };
      } catch (err) {
        if (strictRemote) throw err;
        return { bytes: null, meta: { source: "fallback", fallback: true, reason: err.message } };
      }
    },
  };
}
